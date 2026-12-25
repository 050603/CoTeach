import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourseGenerationJob } from './job-storage';
const mocks = vi.hoisted(() => ({ job: {} as CourseGenerationJob, saved: {} as Record<string, unknown>,
  requeue: vi.fn(), replace: vi.fn(), replay: vi.fn(), resolve: vi.fn(), background: vi.fn(), run: vi.fn(),
  animationCapability: vi.fn(), animationRecover: vi.fn(), animationContinue: vi.fn() }));
vi.mock('./job-storage', () => ({ contentGenerationJobs: { findUnique: async () => mocks.job },
  designGenerationJobs: { findUnique: async () => mocks.job, replace: mocks.replace } }));
vi.mock('./checkpoint-storage', () => ({ loadGenerationRecoveryCheckpoints: async () => mocks.saved }));
vi.mock('./job-runner', () => ({ requeueCourseGenerationFromCheckpoints: mocks.requeue, runQueuedCourseGenerationToCompletion: mocks.run }));
vi.mock('./capability', () => ({ isBackgroundCourseGenerationEnabled: mocks.background }));
vi.mock('./teaching-animation-resource-repair', () => ({
  teachingAnimationResourceRecoveryCapability: mocks.animationCapability,
  recoverTeachingAnimationResource: mocks.animationRecover,
  continueTeachingAnimationResourceRecovery: mocks.animationContinue,
}));
vi.mock('@/lib/openmaic/server/resolve-model', () => ({ resolveModel: mocks.resolve }));
import { continueAuthorizedGenerationRecovery, courseGenerationRecoveryCapability, recoverCourseGeneration } from './recovery';

describe('teacher-authorized recovery orchestration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.background.mockReturnValue(true);
    mocks.job = { id: 'content-job', courseId: 'course', status: 'failed', version: 8, error: 'invalid content',
      request: { courseId: 'course', requirement: 'original source' } } as unknown as CourseGenerationJob;
    mocks.saved = { stages: [], authoringResponses: [], spokenSections: [], recoveryCalls: [],
      stageAttempts: [{ pageKey: 'page', stage: 'content', attemptsStarted: 1 }] };
    mocks.requeue.mockImplementation(async (_course, options) => {
      mocks.job = { ...mocks.job, version: mocks.job.version + 1, status: 'queued',
        request: { ...mocks.job.request as object, generationRecovery: options.generationRecovery } } as CourseGenerationJob;
      return mocks.job;
    });
  });
  it('returns a durable command receipt after a lost response without requeueing twice', async () => {
    const command = { requestId: 'teacher-recovery-1', expectedVersion: 8 };
    await recoverCourseGeneration('content', 'course', command, 'teacher');
    const queued = await recoverCourseGeneration('content', 'course', command, 'teacher');
    expect(queued?.status).toBe('queued'); expect(mocks.requeue).toHaveBeenCalledOnce();
    expect(mocks.requeue.mock.calls[0][1]).toMatchObject({ expectedVersion: 8, regenerateFailedStages: true,
      generationRecovery: { current: { strategy: 'targeted-repair', artifactId: 'page' } } });
  });
  it('refuses a stale operator selection even if the job version still matches', async () => {
    const plan = await courseGenerationRecoveryCapability('content', mocks.job);
    const command = { expectedJobId: mocks.job.id, expectedVersion: mocks.job.version, requestId: 'operator-1',
      expectedCycleId: plan.cycleId, expectedStrategy: plan.strategy };
    for (const mismatch of [{ expectedJobId: 'unrelated-job' }, { expectedCycleId: 'another-cycle' }, { expectedStrategy: 'resume' }]) {
      await expect(recoverCourseGeneration('content', 'course', { ...command, ...mismatch })).rejects.toMatchObject({ code: 'GENERATION_JOB_CONFLICT' });
    }
    expect(mocks.requeue).not.toHaveBeenCalled();
  });
  it('rejects a stale version or malformed command before replacing checkpoints', async () => {
    await expect(recoverCourseGeneration('content', 'course', { requestId: 'teacher-recovery-1', expectedVersion: 7 }))
      .rejects.toMatchObject({ code: 'GENERATION_JOB_CONFLICT', status: 409 });
    await expect(recoverCourseGeneration('content', 'course', { requestId: '', expectedVersion: 8 }))
      .rejects.toMatchObject({ code: 'INVALID_RECOVERY_REQUEST', status: 400 });
    expect(mocks.requeue).not.toHaveBeenCalled();
  });
  it('recompiles the saved diagram draft before considering a new page request', async () => {
    mocks.job.error = 'Page page content: Invalid diagram component: node label cannot fit without clipping';
    mocks.saved.authoringResponses = [{ pageKey: 'page', stage: 'content', text: '{"diagram":1}', complete: true }];
    await continueAuthorizedGenerationRecovery('content', 'course', 'content-job');
    expect(mocks.requeue).toHaveBeenCalledWith('course', expect.objectContaining({ regenerateFailedStages: false,
      generationRecovery: expect.objectContaining({ current: expect.objectContaining({ artifactId: 'page', strategy: 'recompile', automatic: true }) }) }));
  });
  it('allows a local replay and one specific correction of a complete invalid page, never a second rewrite', async () => {
    mocks.saved.authoringResponses = [{ pageKey: 'page', stage: 'content', text: '{bad}', complete: true }];
    for (let i = 0; i < 3; i++) {
      await continueAuthorizedGenerationRecovery('content', 'course');
      mocks.job.status = 'failed'; mocks.job.version++;
    }
    expect(mocks.requeue.mock.calls.map(([, request]) => request.generationRecovery.current.strategy))
      .toEqual(['recompile', 'targeted-repair']);
  });
  it.each(['LLM_STREAM_INCOMPLETE', 'LLM_STREAM_TRUNCATED', 'COURSE_GENERATION_PROMPT_UNAVAILABLE',
    'COURSE_GENERATION_INTERACTIVE_RUNTIME_INVALID', 'LLM_STREAM_NO_RESPONSE'])('does not rebuy %s', async code => {
    mocks.saved.failureMetadata = { code, artifactId: 'page', stage: 'content' };
    mocks.saved.authoringResponses = [{ pageKey: 'page', stage: 'content', text: 'partial', complete: false }];
    await continueAuthorizedGenerationRecovery('content', 'course');
    expect(mocks.requeue).not.toHaveBeenCalled();
  });
  it.each(['LLM_STREAM_TRUNCATED', 'LLM_STREAM_INCOMPLETE'])('never treats an older complete draft as proof of a completed %s request', async code => {
    mocks.saved.failureMetadata = { code, artifactId: 'page', stage: 'content' };
    mocks.saved.authoringResponses = [{ pageKey: 'page', stage: 'content', text: 'older draft', complete: true }];
    await continueAuthorizedGenerationRecovery('content', 'course');
    expect(mocks.requeue).not.toHaveBeenCalled();
  });
  it('does not extend a previous permission to a different later page failure', async () => {
    await recoverCourseGeneration('content', 'course', { requestId: 'teacher-recovery-1', expectedVersion: 8 });
    mocks.job.status = 'failed'; mocks.job.version++;
    mocks.saved.stageAttempts = [{ pageKey: 'next-page', stage: 'actions', attemptsStarted: 1 }];
    await continueAuthorizedGenerationRecovery('content', 'course');
    expect(mocks.requeue).toHaveBeenCalledOnce();
  });
  it('queues an explicit cancelled-task recovery with its prior source and allowance', async () => {
    mocks.job.status = 'cancelled';
    await recoverCourseGeneration('content', 'course', { requestId: 'teacher-recovery-cancel', expectedVersion: 8 });
    expect(mocks.job.status).toBe('queued');
    expect(mocks.requeue).toHaveBeenCalledExactlyOnceWith('course', expect.objectContaining({ expectedVersion: 8,
      generationRecovery: expect.objectContaining({ sourceFingerprint: expect.any(String) }) }));
  });
  it('pauses an admission timeout until the next explicit request and retains all checkpoint guards each time', async () => {
    mocks.saved.failureMetadata = { code: 'PROVIDER_ADMISSION_TIMEOUT' };
    for (const requestId of ['resume-admission-one', 'resume-admission-two']) {
      const capability = await courseGenerationRecoveryCapability('content', mocks.job);
      expect(capability).toMatchObject({ available: true, strategy: 'resume', requestState: 'not-started' });
      await recoverCourseGeneration('content', 'course', { requestId, expectedVersion: mocks.job.version });
      mocks.job.status = 'failed';
      mocks.job.version++;
      await continueAuthorizedGenerationRecovery('content', 'course');
    }
    expect(mocks.requeue).toHaveBeenCalledTimes(2);
    expect(mocks.requeue.mock.calls.map(([, opts]) => opts.regenerateFailedStages)).toEqual([false, false]);
  });
  it('retains a previously authorized repair identity when its unsent call waited too long', async () => {
    await recoverCourseGeneration('content', 'course', { requestId: 'teacher-recovery-1', expectedVersion: 8 });
    const original = mocks.requeue.mock.calls[0][1].generationRecovery.current;
    mocks.job.status = 'failed';
    mocks.job.version++;
    mocks.saved.failureMetadata = { code: 'PROVIDER_ADMISSION_TIMEOUT', artifactId: original.artifactId };
    await recoverCourseGeneration('content', 'course', { requestId: 'resume-admission-three', expectedVersion: mocks.job.version });
    expect(mocks.requeue.mock.lastCall![1]).toMatchObject({ regenerateFailedStages: false, generationRecovery: { current: original } });
  });
  it('retains automatic recovery in the request lifetime when no background worker exists', async () => {
    mocks.saved.authoringResponses = [{ pageKey: 'page', stage: 'content', text: 'bad', complete: true }];
    mocks.job.status = 'failed'; mocks.job.version++;
    mocks.background.mockReturnValue(false);
    await continueAuthorizedGenerationRecovery('content', 'course');
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith('course');
  });
  it('routes a completed-course animation failure through its own persisted resource scope', async () => {
    mocks.job.request = { ...mocks.job.request as object, updateTarget: { kind: 'teaching-animation' } };
    const capability = { available: true, action: 'recover', strategy: 'alternate-generation', remainingContentCalls: 1 };
    mocks.animationCapability.mockResolvedValue(capability);
    mocks.animationRecover.mockResolvedValue({ ...mocks.job, status: 'queued' });
    expect(await courseGenerationRecoveryCapability('content', mocks.job)).toBe(capability);
    await recoverCourseGeneration('content', 'course', { requestId: 'teacher-animation-recover', expectedVersion: 8 });
    expect(mocks.animationRecover).toHaveBeenCalledExactlyOnceWith(mocks.job, 'teacher-animation-recover');
    expect(mocks.requeue).not.toHaveBeenCalled();
    mocks.animationContinue.mockResolvedValue({ ...mocks.job, status: 'queued' });
    await continueAuthorizedGenerationRecovery('content', 'course');
    expect(mocks.animationContinue).toHaveBeenCalledExactlyOnceWith('course');
    expect(mocks.requeue).not.toHaveBeenCalled();
  });
  it('does not grant resource repair after its classroom/source baseline changed', async () => {
    mocks.job.request = { ...mocks.job.request as object, updateTarget: { kind: 'teaching-animation' } };
    mocks.animationCapability.mockResolvedValue({ available: false, action: 'confirm-source', reason: '页面已更新' });
    await expect(recoverCourseGeneration('content', 'course', { requestId: 'teacher-animation-stale', expectedVersion: 8 }))
      .rejects.toMatchObject({ code: 'GENERATION_RECOVERY_UNAVAILABLE', message: '页面已更新' });
    expect(mocks.animationRecover).not.toHaveBeenCalled();
    expect(mocks.requeue).not.toHaveBeenCalled();
  });
});
