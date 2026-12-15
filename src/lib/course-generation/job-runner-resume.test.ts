import { beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceGenerationRecovery, planGenerationRecovery, type SavedGenerationCheckpoints } from './recovery-policy';
import type { CourseGenerationJob } from './job-storage';
import type { Course } from '@/lib/session/types';
import { cancelCourseGeneration, requeueCourseGenerationFromCheckpoints } from './job-runner';

const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), replace: vi.fn(), count: vi.fn(), updateCourse: vi.fn(),
  checkpoints: vi.fn(), getCourse: vi.fn(), external: vi.fn(), cancelResource: vi.fn() }));
vi.mock('./capability', async (importOriginal) => ({
  ...await importOriginal<typeof import('./capability')>(),
  isExternalCourseGenerationWorkerEnabled: mocks.external,
}));
vi.mock('./resource-repair-queue', () => ({ cancelCourseResourceRepair: mocks.cancelResource }));
vi.mock('./job-storage', async (importOriginal) => ({
  ...await importOriginal<typeof import('./job-storage')>(),
  contentGenerationJobs: { findUnique: mocks.findUnique, replace: mocks.replace },
}));
vi.mock('./checkpoint-storage', async (importOriginal) => ({
  ...await importOriginal<typeof import('./checkpoint-storage')>(), countGenerationPageCheckpoints: mocks.count,
  loadGenerationRecoveryCheckpoints: mocks.checkpoints,
}));
vi.mock('@/lib/session/server-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/session/server-store')>(), updateCourse: mocks.updateCourse, getCourse: mocks.getCourse,
}));

const failed = { id: 'job', courseId: 'course', status: 'failed', version: 7, request: { courseId: 'course', managedRecoveryCount: 2, requirement: 'Adopted plan' } };

describe('explicit checkpoint recovery lifecycle notification', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.count.mockResolvedValue(3);
    mocks.getCourse.mockResolvedValue({ content: { knowledgePoints: [] } });
    mocks.checkpoints.mockResolvedValue({ pages: [], stages: [], stageAttempts: [], sourceContents: [] });
  });

  it.each([undefined, 'planned-first-pass-v1', 'planned-first-pass-v2', 'planned-ppt-routing-v1'] as const)('preserves the exact saved authoring version %s across checkpoint resume', async (teachingAnimationAuthoringVersion) => {
    const saved = { ...failed, request: { ...failed.request,
      ...(teachingAnimationAuthoringVersion ? { teachingAnimationAuthoringVersion } : {}) } };
    const queued = { ...saved, status: 'queued', version: 8 };
    mocks.findUnique.mockResolvedValueOnce(saved).mockResolvedValueOnce(queued);
    mocks.replace.mockResolvedValue(queued);
    await requeueCourseGenerationFromCheckpoints('course');
    const request = mocks.replace.mock.calls[0][0].data.request;
    expect(request).toEqual({ ...saved.request, managedRecoveryCount: 0 });
    expect(Object.hasOwn(request, 'teachingAnimationAuthoringVersion')).toBe(Boolean(teachingAnimationAuthoringVersion));
  });

  it('publishes the existing course invalidation only after the guarded queue write succeeds, preserving teaching references', async () => {
    const queued = { ...failed, status: 'queued', version: 8 };
    const classroomContent = { _openmaicClassroomId: 'old-playable-classroom', _openmaicSceneOutlines: [{ id: 'accepted-page' }] };
    const course = { id: 'course', version: 123, aiLearningClassroomId: 'old-playable-classroom', content: classroomContent } as unknown as Course;
    const order: string[] = [];
    mocks.findUnique.mockResolvedValueOnce(failed).mockResolvedValueOnce(queued);
    mocks.replace.mockImplementation(async () => { order.push('queued'); return queued; });
    mocks.updateCourse.mockImplementation(async (id: string, updater: (current: Course) => Course) => {
      order.push('invalidated');
      expect(id).toBe('course');
      expect(updater(course)).toBe(course);
      expect(updater(course).content).toBe(classroomContent);
      expect(updater(course).aiLearningClassroomId).toBe('old-playable-classroom');
    });
    await expect(requeueCourseGenerationFromCheckpoints('course')).resolves.toBe(queued);
    expect(order).toEqual(['queued', 'invalidated']);
    expect(mocks.updateCourse).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'job', status: 'failed', version: 7 },
      checkpointPolicy: { steps: [] },
      data: expect.objectContaining({ status: 'queued', activePages: [], stageProgress: [], currentStage: null,
        request: { ...failed.request, managedRecoveryCount: 0 } }),
    }));
  });

  it('keeps all paid request identities and checkpoints when alignment assembly resumes', async () => {
    const original = { ...failed, error: 'Speech alignment service is busy.', request: {
      ...failed.request, authoringRequestId: 'paid-authoring-request',
    } } as unknown as CourseGenerationJob;
    const snapshots = { pages: [{ pageKey: 'page-1', scene: { id: 'retained-page' } }],
      stages: [{ pageKey: 'page-1', stage: 'content', inputFingerprint: 'compiled' }],
      stageAttempts: [{ pageKey: 'page-1', stage: 'content', attemptsStarted: 1, inputFingerprint: 'source-input' }],
      authoringResponses: [{ pageKey: 'page-1', stage: 'content', complete: true, text: 'saved paid response' }],
      failureMetadata: { code: 'SERVICE_BUSY', artifactId: 'page-1', stage: 'assembling' },
    } as unknown as SavedGenerationCheckpoints;
    const capability = planGenerationRecovery('content', original, snapshots);
    expect(capability.strategy).toBe('resume');
    const generationRecovery = advanceGenerationRecovery(original, capability, 'resume-local-alignment');
    const queued = { ...original, status: 'queued', version: 8 };
    mocks.findUnique.mockResolvedValueOnce(original).mockResolvedValueOnce(queued);
    mocks.replace.mockResolvedValue(queued);
    await requeueCourseGenerationFromCheckpoints('course', { expectedVersion: 7,
      regenerateFailedStages: capability.strategy === 'targeted-repair' || capability.strategy === 'alternate-generation',
      generationRecovery });
    const patch = mocks.replace.mock.calls[0][0];
    expect(patch.checkpointPolicy).toEqual({ steps: [] });
    expect(patch.data.request).toEqual({ ...original.request as object, managedRecoveryCount: 0, generationRecovery });
    expect(patch.data.request.authoringRequestId).toBe('paid-authoring-request');
    expect(patch.data.request).not.toHaveProperty('retryUnknownRequestId');
    expect(mocks.checkpoints).not.toHaveBeenCalled();
  });

  it('does not emit a false course update when the failed/version compare-and-swap loses', async () => {
    mocks.findUnique.mockResolvedValue(failed);
    mocks.replace.mockRejectedValue(new Error('GENERATION_JOB_NOT_FOUND'));
    await expect(requeueCourseGenerationFromCheckpoints('course')).rejects.toThrow('GENERATION_JOB_NOT_FOUND');
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });

  it('gives an explicitly regenerated failed stage a new identity while retaining accepted work and token totals', async () => {
    const queued = { ...failed, status: 'queued', version: 8 };
    mocks.findUnique.mockResolvedValueOnce(failed).mockResolvedValueOnce(queued);
    mocks.replace.mockResolvedValue(queued);
    const identity = { schemaVersion: 1, outlineFingerprint: 'outline', modelFingerprint: 'model', inputFingerprint: 'input' };
    mocks.checkpoints.mockResolvedValue({ pages: [], sourceContents: [], stages: [
      { ...identity, pageKey: 'good', stage: 'content', payload: { content: {} } },
    ], stageAttempts: [
      { ...identity, pageKey: 'good', stage: 'content', attemptsStarted: 1 },
      { ...identity, pageKey: 'failed', stage: 'content', attemptsStarted: 1 },
    ] });
    await requeueCourseGenerationFromCheckpoints('course', { regenerateFailedStages: true });
    const patch = mocks.replace.mock.calls[0][0];
    expect(patch.checkpointPolicy.steps).toEqual([
      'authoring-acceptance:failed:content', 'authoring-response:failed:content', 'stage-attempt:failed:content',
    ]);
    expect(patch.data.request.authoringRequestId).toMatch(/^[\da-f-]{36}$/u);
    expect(patch.data).not.toHaveProperty('tokenUsage');
    expect(patch.data).not.toHaveProperty('tokenUsageCalls');
  });

  it('keeps historical content diagnoses from blocking the normal technical resume', async () => {
    const queued = { ...failed, status: 'queued', version: 8 };
    mocks.findUnique.mockResolvedValueOnce(failed).mockResolvedValueOnce(queued);
    mocks.replace.mockResolvedValue(queued);
    mocks.checkpoints.mockResolvedValue({ pages: [], stages: [], stageAttempts: [],
      sourceContents: [{ status: 'infeasible', sectionId: 'old-section', issues: [] }] });
    await expect(requeueCourseGenerationFromCheckpoints('course', { regenerateFailedStages: true })).resolves.toBe(queued);
    expect(mocks.replace.mock.calls[0][0].checkpointPolicy.steps).toEqual([]);
    expect(mocks.updateCourse).toHaveBeenCalledOnce();
  });

  it('keeps unrelated unknown-started requests when one page receives a bounded replacement', async () => {
    const queued = { ...failed, status: 'queued', version: 8 };
    mocks.findUnique.mockResolvedValueOnce(failed).mockResolvedValueOnce(queued); mocks.replace.mockResolvedValue(queued);
    const identity = { schemaVersion: 1, outlineFingerprint: 'outline', modelFingerprint: 'model', inputFingerprint: 'input' };
    mocks.checkpoints.mockResolvedValue({ pages: [], sourceContents: [], stages: [], stageAttempts: [
      { ...identity, pageKey: 'target', stage: 'content', attemptsStarted: 1 },
      { ...identity, pageKey: 'other', stage: 'content', attemptsStarted: 1 },
    ], auxiliaryAuthoringStates: [{ key: 'search-query', attemptsStarted: 1 }] });
    await requeueCourseGenerationFromCheckpoints('course', { regenerateFailedStages: true, expectedVersion: 7,
      generationRecovery: { schemaVersion: 1, cycles: {}, current: { cycleId: 'cycle', requestId: 'teacher-recovery',
        strategy: 'targeted-repair', artifactId: 'target', stage: 'content', originalJobVersion: 7, failureDetail: 'invalid', automatic: false } } });
    expect(mocks.replace.mock.calls[0][0].checkpointPolicy.steps).toEqual([
      'authoring-acceptance:target:content', 'authoring-response:target:content', 'stage-attempt:target:content',
    ]);
  });

  it.each(['queued', 'running', 'completed'])('does not write or notify an already %s job', async (status) => {
    const existing = { ...failed, status };
    mocks.findUnique.mockResolvedValue(existing);
    await expect(requeueCourseGenerationFromCheckpoints('course')).resolves.toBe(existing);
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });

  it.each(['completed', 'failed', 'cancelled'])('cancels durable resource work even after the main course is %s', async (status) => {
    const existing = { ...failed, status };
    mocks.external.mockReturnValue(true);
    mocks.findUnique.mockResolvedValue(existing);
    mocks.cancelResource.mockResolvedValue(null);
    await expect(cancelCourseGeneration('course')).resolves.toBe(existing);
    expect(mocks.cancelResource).toHaveBeenCalledWith('course');
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('does not claim cancellation succeeded when durable resource cancellation fails', async () => {
    mocks.external.mockReturnValue(true);
    mocks.cancelResource.mockRejectedValue(new Error('resource ownership conflict'));
    await expect(cancelCourseGeneration('course')).rejects.toThrow('resource ownership conflict');
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
});
