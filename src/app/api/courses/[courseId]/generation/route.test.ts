import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  loadCourse: vi.fn(),
  findJob: vi.fn(),
  createJob: vi.fn(),
  replaceJob: vi.fn(),
  managedRecover: vi.fn(),
  recoveryCapability: vi.fn(),
  GenerationRecoveryError: class extends Error { constructor(readonly code: string, message: string, readonly status = 409) { super(message); } },
}));

vi.mock("@/lib/platform/template-access", () => ({ authorizeTemplateRequest: mocks.authorize }));
vi.mock("@/lib/platform/pbl-template-repository", () => ({ loadPblTemplateCourse: mocks.loadCourse }));
vi.mock("@/lib/course-generation/job-storage", () => ({
  contentGenerationJobs: { findUnique: mocks.findJob, create: mocks.createJob, replace: mocks.replaceJob },
}));
vi.mock("@/lib/course-generation/capability", () => ({ isBackgroundCourseGenerationEnabled: () => true }));
vi.mock("@/lib/course-generation/job-runner", () => ({
  estimatePersistedCourseGenerationSeconds: () => 120,
  runQueuedCourseGenerationToCompletion: vi.fn(),
}));
vi.mock("@/lib/course-design/job-runner", () => ({
  requeueCourseDesignForSourceRepair: vi.fn(),
  runQueuedCourseDesignSourceRepair: vi.fn(),
}));
vi.mock("@openmaic/lib/server/classroom-media-readiness", () => ({
  assertRequestedClassroomMediaProviders: vi.fn(),
  classroomMediaConfigurationErrorResponse: () => null,
}));

vi.mock('@/lib/course-generation/recovery', () => ({ recoverCourseGeneration: mocks.managedRecover,
  courseGenerationRecoveryCapability: mocks.recoveryCapability, GenerationRecoveryError: mocks.GenerationRecoveryError }));
import { GET, POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', 'false');
  vi.stubEnv('COURSE_GENERATION_LOSSLESS_INPUT_QUALITY_ACCEPTED', 'false');
  mocks.managedRecover.mockReset();
  mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', category: 'infrastructure', strategy: 'resume', stage: 'provider-admission', failureCode: 'PROVIDER_ADMISSION_TIMEOUT', requestState: 'not-started', remainingContentCalls: 0 });
  mocks.authorize.mockResolvedValue("teacher-1");
  mocks.loadCourse.mockResolvedValue({ id: "course-1" });
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['false', 'teaching-animation-v5', 'planned-ppt-routing-v1'],
  ['true', 'teaching-animation-v6', 'planned-first-pass-v2'],
])('pins the server authoring version using the existing quality gate %s on a fresh request', async (accepted, policy, authoringVersion) => {
  vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', accepted);
  mocks.findJob.mockResolvedValue(null);
  mocks.createJob.mockImplementation(({ data }) => Promise.resolve({ id: 'fresh-job', ...data,
    status: 'queued', version: 1, updatedAt: new Date() }));
  const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseId: 'course-1',
      requirement: '使用完整已确认来源', teachingAnimationPolicy: 'teaching-animation-v6',
      inputEncodingPolicy: 'lossless-records-v1', generationSchedulingVersion: 'client-policy',
      teachingAnimationAuthoringVersion: 'planned-first-pass-v1', sceneOutlines: [] }),
  }), { params: Promise.resolve({ courseId: 'course-1' }) });
  expect(response.status).toBe(202);
  expect(mocks.createJob.mock.lastCall?.[0].data.request).toMatchObject({
    teachingAnimationPolicy: policy, teachingAnimationAuthoringVersion: authoringVersion,
    imageGuidanceVersion: 'image-grounded-guidance-v1',
  });
  expect(mocks.createJob.mock.lastCall?.[0].data.request.inputEncodingPolicy).toBeUndefined();
  expect(mocks.createJob.mock.lastCall?.[0].data.request.generationSchedulingVersion).toBeUndefined();
  expect(JSON.stringify(mocks.createJob.mock.lastCall?.[0].data.request)).not.toMatch(/inputEncodingPolicy|generationSchedulingVersion/);
  expect(mocks.managedRecover).not.toHaveBeenCalled();
});

it('starts a new request when the teacher disables whiteboards instead of resuming the enabled job', async () => {
  const previous = { courseId: 'course-1', requirement: '保留讲解', sceneOutlines: [{ id: 'p1' }] };
  const old = { id: 'job-1', courseId: 'course-1', status: 'failed', version: 3, request: previous, updatedAt: new Date() };
  mocks.findJob.mockResolvedValue(old);
  mocks.replaceJob.mockResolvedValue({ ...old, status: 'queued' });
  const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...previous, enableInteractiveWhiteboard: false }),
  }), { params: Promise.resolve({ courseId: 'course-1' }) });
  expect(response.status).toBe(202);
  expect(mocks.managedRecover).not.toHaveBeenCalled();
  expect(mocks.replaceJob.mock.lastCall?.[0].data.request.enableInteractiveWhiteboard).toBe(false);
});

it.each([true, false, null, undefined])('exposes token usage completeness %s without claiming legacy totals were verified', async (tokenUsageIncomplete) => {
  mocks.findJob.mockResolvedValue({ id: 'job-1', status: 'completed', request: {}, updatedAt: new Date(),
    tokenUsage: 1200, tokenUsageCalls: 2, tokenUsageIncomplete });
  const response = await GET(new NextRequest('http://localhost/api/courses/course-1/generation'),
    { params: Promise.resolve({ courseId: 'course-1' }) });
  expect(response.status).toBe(200);
  expect((await response.json()).job.tokenUsage).toEqual({ totalTokens: 1200, calls: 2, approximate: true,
    complete: typeof tokenUsageIncomplete === 'boolean' ? !tokenUsageIncomplete : null });
});

it.each(["cancelled", "failed"])("clears old progress and checkpoints when %s work is explicitly resubmitted", async (status) => {
  const old = {
    id: "job-1", courseId: "course-1", status, version: 3,
    stageProgress: [{ stage: "content", completedPages: [1, 2] }],
    activePages: [{ index: 1, stage: "restoring" }],
    preparedOutlines: [{ id: "old-page" }],
    trace: [{ step: "old-content" }],
    updatedAt: new Date("2026-09-23T00:00:00Z"),
    request: { courseId: "course-1", requirement: "old" },
  };
  mocks.findJob.mockResolvedValue(old);
  mocks.replaceJob.mockResolvedValue({ ...old, status: "queued", updatedAt: new Date() });
  const response = await POST(new NextRequest("http://localhost/api/courses/course-1/generation", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ courseId: "course-1", requirement: "new", generationScope: "full-course", sceneOutlines: [{ id: "new-page" }] }),
  }), { params: Promise.resolve({ courseId: "course-1" }) });

  expect(response.status).toBe(202);
  expect(mocks.replaceJob).toHaveBeenCalledOnce();
  expect(mocks.replaceJob.mock.calls[0]?.[0]).toMatchObject({
    where: { id: "job-1", version: 3, status },
    checkpointPolicy: "all",
    data: {
      status: "queued", scenesGenerated: 0, progress: 0,
      activePages: [], stageProgress: [], currentStage: null,
      preparedOutlines: [], trace: [], stepIndex: 0,
      events: [], request: { requirement: "new", whiteboardTeachingPolicy: "reasoning-board-v1", teachingAnimationPolicy: "teaching-animation-v5", teachingAnimationAuthoringVersion: "planned-ppt-routing-v1", sceneOutlines: [{ id: "new-page" }] },
    },
  });
});


it.each(['failed', 'cancelled'])('routes an unchanged %s POST through the versioned planner without clearing saved work', async (status) => {
  const submitted = { courseId: 'course-1', requirement: 'Original accepted facts', sceneOutlines: [{ id: 'original-page' }] };
  const previous = { id: 'job-1', courseId: 'course-1', status, version: 17, request: submitted, updatedAt: new Date(),
    tokenUsage: 700, tokenUsageCalls: 1 };
  mocks.findJob.mockResolvedValue(previous);
  mocks.managedRecover.mockResolvedValue({ ...previous, status: 'queued', version: 18 });
  const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...submitted,
      generationRecovery: { schemaVersion: 1, cycles: {}, sourceFingerprint: 'client-cannot-reset-budget' } }),
  }), { params: Promise.resolve({ courseId: 'course-1' }) });
  expect(response.status).toBe(202);
  expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('content', 'course-1', {
    requestId: 'legacy-post:job-1:17', expectedVersion: 17,
  }, 'teacher-1');
  expect(mocks.replaceJob).not.toHaveBeenCalled();
  expect(await response.json()).toMatchObject({ job: { status: 'queued', version: 18,
    tokenUsage: { totalTokens: 700, calls: 1 } } });
});

it.each([undefined, 'planned-first-pass-v1', 'planned-first-pass-v2', 'planned-ppt-routing-v1'] as const)(
  'keeps the saved authoring version %s when the fresh-request gate changes', async (teachingAnimationAuthoringVersion) => {
    vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', 'true');
    const saved = { courseId: 'course-1', requirement: '保留已确认来源和首稿', sceneOutlines: [{ id: 'saved-page' }],
      teachingAnimationPolicy: teachingAnimationAuthoringVersion?.startsWith('planned-first-pass-')
        ? 'teaching-animation-v6' : 'teaching-animation-v5',
      ...(teachingAnimationAuthoringVersion ? { teachingAnimationAuthoringVersion } : {}) };
    const previous = { id: 'saved-job', courseId: 'course-1', status: 'failed', version: 19,
      request: structuredClone(saved), updatedAt: new Date() };
    mocks.findJob.mockResolvedValue(previous);
    mocks.managedRecover.mockResolvedValue({ ...previous, status: 'queued' });
    const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...saved,
        teachingAnimationAuthoringVersion: 'planned-first-pass-v2' }),
    }), { params: Promise.resolve({ courseId: 'course-1' }) });
    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('content', 'course-1', {
      requestId: 'legacy-post:saved-job:19', expectedVersion: 19,
    }, 'teacher-1');
    expect(mocks.replaceJob).not.toHaveBeenCalled();
    expect(mocks.createJob).not.toHaveBeenCalled();
    expect(previous.request).toEqual(saved);
    expect(Object.hasOwn(previous.request, 'teachingAnimationAuthoringVersion')).toBe(Boolean(teachingAnimationAuthoringVersion));
  },
);

it('does not let repeated legacy POSTs reopen an exhausted recovery budget', async () => {
  const submitted = { courseId: 'course-1', requirement: 'Original accepted facts', sceneOutlines: [{ id: 'original-page' }] };
  mocks.findJob.mockResolvedValue({ id: 'job-1', status: 'failed', version: 21, request: submitted, updatedAt: new Date() });
  mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', '两次局部修复已用完。'));
  for (let index = 0; index < 2; index += 1) {
    const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(submitted),
    }), { params: Promise.resolve({ courseId: 'course-1' }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'GENERATION_RECOVERY_UNAVAILABLE' });
  }
  expect(mocks.managedRecover).toHaveBeenCalledTimes(2);
  expect(mocks.managedRecover.mock.calls.map(call => call[2])).toEqual([
    { requestId: 'legacy-post:job-1:21', expectedVersion: 21 }, { requestId: 'legacy-post:job-1:21', expectedVersion: 21 },
  ]);
  expect(mocks.replaceJob).not.toHaveBeenCalled();
});


it.each([
  ['referenceMaterials', [{ id: 'source-1', content: 'Original definition' }], [{ id: 'source-1', content: 'Corrected definition' }]],
  ['teachingSourceContext', { textbook: 'Original adopted passage' }, { textbook: 'Revised adopted passage' }],
  ['pdfContent', 'Original page text', 'Corrected page text'],
])('starts a fresh request when %s changes even if the requirement and outline stay the same', async (field, before, after) => {
  const base = { courseId: 'course-1', requirement: 'Teach the accepted definition', sceneOutlines: [{ id: 'original-page' }] };
  const previous = { id: 'job-1', courseId: 'course-1', status: 'failed', version: 29,
    request: { ...base, [field as string]: before }, updatedAt: new Date() };
  mocks.findJob.mockResolvedValue(previous);
  mocks.replaceJob.mockImplementation(({ data }) => Promise.resolve({ ...previous, ...data, version: 30, updatedAt: new Date() }));
  const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...base, [field as string]: after }),
  }), { params: Promise.resolve({ courseId: 'course-1' }) });
  expect(response.status).toBe(202);
  expect(mocks.managedRecover).not.toHaveBeenCalled();
  expect(mocks.replaceJob).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where: { id: 'job-1', version: 29, status: 'failed' }, checkpointPolicy: 'all',
    data: expect.objectContaining({ request: expect.objectContaining({ [field as string]: after }),
      preparedOutlines: [], tokenUsage: 0, tokenUsageCalls: 0 }),
  }));
});

it('keeps incidental client fields and changed runtime configuration from creating a fresh budget', async () => {
  const original = { courseId: 'course-1', requirement: 'Original accepted facts', sceneOutlines: [{ id: 'original-page' }],
    teachingAnimationPolicy: 'teaching-animation-v2', generationModelString: 'old-provider:old-model' };
  const previous = { id: 'job-1', status: 'failed', version: 30, request: original, updatedAt: new Date() };
  mocks.findJob.mockResolvedValue(previous);
  mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', '该资源修复预算已用完。'));
  const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...original,
      teachingAnimationPolicy: 'teaching-animation-v5', generationModelString: 'new-provider:new-model',
      teachingAnimationAuthoringVersion: 'planned-first-pass-v1',
      clientRequestId: 'arbitrary-refresh-id' }),
  }), { params: Promise.resolve({ courseId: 'course-1' }) });
  expect(response.status).toBe(409);
  expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('content', 'course-1', {
    requestId: 'legacy-post:job-1:30', expectedVersion: 30,
  }, 'teacher-1');
  expect(mocks.replaceJob).not.toHaveBeenCalled();
});


it('treats a legacy full-course POST as recovery when only the internal animation repair target was added', async () => {
  const submitted = { courseId: 'course-1', requirement: 'Original accepted facts', sceneOutlines: [{ id: 'page-a' }, { id: 'page-b' }] };
  const previous = { id: 'job-1', status: 'failed', version: 35, updatedAt: new Date(), request: { ...submitted,
    updateTarget: { kind: 'teaching-animation', baseClassroomId: 'original', baseClassroomRevision: 2,
      baseDesignRevision: 0, affectedOutlineIds: ['page-a'], affectedSectionIds: [] } } };
  mocks.findJob.mockResolvedValue(previous);
  mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', '动画修复预算已用完。'));
  const response = await POST(new NextRequest('http://localhost/api/courses/course-1/generation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(submitted),
  }), { params: Promise.resolve({ courseId: 'course-1' }) });
  expect(response.status).toBe(409);
  expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('content', 'course-1', {
    requestId: 'legacy-post:job-1:35', expectedVersion: 35,
  }, 'teacher-1');
  expect(mocks.replaceJob).not.toHaveBeenCalled();
});

it('keeps failed progress and previews while removing provider diagnostics and refusing an unchanged POST', async () => {
  const submitted = { courseId: 'course-1', requirement: '保留课程要求', sceneOutlines: [{ id: 'page-1' }] };
  mocks.findJob.mockResolvedValue({ id: 'job-1', status: 'failed', version: 21, request: submitted, updatedAt: new Date(),
    error: 'PRIVATE_JSON', events: [{ message: 'PRIVATE_LOG' }], qualityReport: { checks: ['PRIVATE_DIAGNOSTIC'] },
    scenesGenerated: 1, totalScenes: 2, activePages: [{ title: 'PRIVATE_ACTIVE' }], result: { error: 'PRIVATE_RESULT' },
    stageProgress: [{ stage: 'content', total: 2, completedPages: [1], failedPages: [{ title: 'PRIVATE_FAILED' }] }] });
  mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', category: 'invalid-output',
    strategy: 'targeted-repair', requestState: 'complete', artifactId: 'PRIVATE_ID' });
  const url = 'http://localhost/api/courses/course-1/generation';
  const context = { params: Promise.resolve({ courseId: 'course-1' }) };
  const payload = await (await GET(new NextRequest(url), context)).json();
  expect(payload.job).toMatchObject({ recovery: { available: false, action: 'wait', notice: 'interrupted' },
    preview: { scenesCount: 1 }, stageProgress: [{ stage: 'content', total: 2, completedPages: [1] }] });
  expect(JSON.stringify(payload.job)).not.toMatch(/PRIVATE_|targeted-repair|invalid-output/);
  const response = await POST(new NextRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(submitted) }), context);
  expect(response.status).toBe(409);
  expect(mocks.managedRecover).not.toHaveBeenCalled();
  expect(mocks.replaceJob).not.toHaveBeenCalled();
});
