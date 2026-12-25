import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  after: vi.fn(), background: vi.fn(), find: vi.fn(), repair: vi.fn(),
  runDesign: vi.fn(), requeueContent: vi.fn(), runContent: vi.fn(),
  loadCourse: vi.fn(), managedRecover: vi.fn(), recoveryCapability: vi.fn(),
  GenerationRecoveryError: class extends Error { constructor(readonly code: string, message: string, readonly status = 409) { super(message); } },
}));
vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(), after: mocks.after,
}));
vi.mock("@/lib/platform/template-access", () => ({ authorizeTemplateRequest: async () => "teacher-1" }));
vi.mock("@/lib/platform/pbl-template-repository", () => ({ loadPblTemplateCourse: mocks.loadCourse }));
vi.mock("@/lib/course-generation/job-storage", () => ({ contentGenerationJobs: { findUnique: mocks.find } }));
vi.mock("@/lib/course-generation/capability", () => ({ isBackgroundCourseGenerationEnabled: mocks.background }));
vi.mock("@/lib/course-design/job-runner", () => ({
  requeueCourseDesignForSourceRepair: mocks.repair, runQueuedCourseDesignSourceRepair: mocks.runDesign,
}));
vi.mock("@/lib/course-generation/job-runner", () => ({
  requeueCourseGenerationFromCheckpoints: mocks.requeueContent,
  runQueuedCourseGenerationToCompletion: mocks.runContent,
}));
vi.mock("@openmaic/lib/server/classroom-media-readiness", () => ({
  assertRequestedClassroomMediaProviders: vi.fn(), classroomMediaConfigurationErrorResponse: vi.fn(),
}));
vi.mock('@/lib/course-generation/recovery', () => ({ recoverCourseGeneration: mocks.managedRecover,
  courseGenerationRecoveryCapability: mocks.recoveryCapability, GenerationRecoveryError: mocks.GenerationRecoveryError }));
import { PATCH } from "./route";

const failed = { id: "content-1", status: "failed", version: 12, scenesGenerated: 0,
  request: { courseId: "course-1", sceneOutlines: [] }, updatedAt: new Date(), error: null };
function resume() {
  return PATCH(new NextRequest("http://localhost/api/courses/course-1/generation", {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "resume-from-checkpoints" }),
  }), { params: Promise.resolve({ courseId: "course-1" }) });
}

describe("first-pass recovery API", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.background.mockReturnValue(false);
    mocks.find.mockResolvedValue(failed);
    mocks.managedRecover.mockResolvedValue({ ...failed, status: 'queued', version: 13 });
    mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', category: 'infrastructure', strategy: 'resume', stage: 'provider-admission', failureCode: 'PROVIDER_ADMISSION_TIMEOUT', requestState: 'not-started', remainingContentCalls: 0 });
  });

  it.each([true, false])("continues saved work without authorizing source repair when background=%s", async (background) => {
    mocks.background.mockReturnValue(background);
    mocks.repair.mockResolvedValue({ id: "design-1", status: "queued" });
    const response = await resume();
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ backgroundEnabled: background, job: { status: "queued" } });
    expect(mocks.managedRecover).toHaveBeenCalledWith('content', 'course-1', {
      requestId: 'legacy:content-1:12:resume-from-checkpoints', expectedVersion: 12,
    }, 'teacher-1');
    expect(mocks.requeueContent).not.toHaveBeenCalled();
    expect(mocks.repair).not.toHaveBeenCalled();
    expect(mocks.runDesign).not.toHaveBeenCalled();
    if (background) expect(mocks.after).not.toHaveBeenCalled();
    else { await mocks.after.mock.calls[0][0](); expect(mocks.runContent).toHaveBeenCalledWith("course-1"); }
  });

  it("routes the failed-stage alias through the same bounded recovery planner", async () => {
    const response = await PATCH(new NextRequest("http://localhost/api/courses/course-1/generation", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "regenerate-failed-stages" }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledWith('content', 'course-1', {
      requestId: 'legacy:content-1:12:regenerate-failed-stages', expectedVersion: 12,
    }, 'teacher-1');
    expect(mocks.requeueContent).not.toHaveBeenCalled();
    expect(mocks.repair).not.toHaveBeenCalled();
  });

  it("does not start missing work", async () => {
    mocks.managedRecover.mockResolvedValue(null);
    const response = await resume();
    expect(response.status).toBe(404);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('does not resume an old content task after the teacher revises the preparation target', async () => {
    mocks.loadCourse.mockResolvedValue({ id: 'course-1', content: { preparationSource: 'collaborative-preparation' } });
    mocks.find.mockResolvedValue({ ...failed, request: { ...failed.request, preparationIdentity: { sessionId: 'preparation-1', revision: 3, fingerprint: 'old-confirmed-target' } } });
    const response = await resume();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'PREPARATION_SOURCE_CHANGED' });
    expect(mocks.requeueContent).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('does not replay an authoring request after a concurrent task replacement', async () => {
    mocks.managedRecover.mockRejectedValue(new Error('GENERATION_JOB_NOT_FOUND'));
    const response = await resume();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'GENERATION_JOB_CONFLICT' });
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('does not leak a compiler source diagnostic through a legacy recovery alias', async () => {
    mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError('COURSE_SOURCE_EDIT_REQUIRED',
      '无法定位缺少来源的已生成页面，请先修改对应大纲。'));
    const response = await PATCH(new NextRequest('http://localhost/api/courses/course-1/generation', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'regenerate-failed-stages' }),
    }), { params: Promise.resolve({ courseId: 'course-1' }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'GENERATION_RECOVERY_UNAVAILABLE', detail: '课程生成异常中断，已保存当前进度，请联系管理员处理。',
    });
    expect(mocks.after).not.toHaveBeenCalled();
  });
});


describe('legacy recovery budget guard', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.find.mockResolvedValue(failed); mocks.background.mockReturnValue(false); mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', category: 'infrastructure', strategy: 'resume', stage: 'provider-admission', failureCode: 'PROVIDER_ADMISSION_TIMEOUT', requestState: 'not-started', remainingContentCalls: 0 }); });
  it.each(['failed', 'cancelled'].flatMap(status => ['recover', 'resume-from-checkpoints', 'regenerate-failed-stages']
    .map(action => ({ status, action }))))(
  'keeps the exhausted server budget enforced through $status PATCH $action', async ({ status, action }) => {
    mocks.find.mockResolvedValue({ ...failed, status });
    mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', '该资源修复预算已用完。'));
    const response = await PATCH(new NextRequest('http://localhost/api/courses/course-1/generation', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, requestId: 'teacher-recovery-request', expectedVersion: 12 }),
    }), { params: Promise.resolve({ courseId: 'course-1' }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'GENERATION_RECOVERY_UNAVAILABLE' });
    expect(mocks.managedRecover).toHaveBeenCalledWith('content', 'course-1', action === 'recover'
      ? expect.objectContaining({ requestId: 'teacher-recovery-request', expectedVersion: 12 })
      : { requestId: `legacy:content-1:12:${action}`, expectedVersion: 12 }, 'teacher-1');
    expect(mocks.requeueContent).not.toHaveBeenCalled(); expect(mocks.repair).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

});

describe('teacher content recovery boundary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.background.mockReturnValue(false);
    mocks.find.mockResolvedValue({ ...failed, error: 'PRIVATE_API_KEY' });
    mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', strategy: 'targeted-repair',
      requestState: 'unknown', category: 'unknown-result', cycleId: 'PRIVATE_CYCLE' });
  });

  it.each(['recover', 'resume-from-checkpoints', 'regenerate-failed-stages'])('prevents %s from repurchasing an uncertain result', async action => {
    const response = await PATCH(new NextRequest('http://localhost/api/courses/course-1/generation', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, requestId: 'teacher-request', expectedVersion: 12, recovery: { available: true, notice: 'queue' } }),
    }), { params: Promise.resolve({ courseId: 'course-1' }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'GENERATION_RECOVERY_UNAVAILABLE', detail: '课程生成异常中断，已保存当前进度，请联系管理员处理。' });
    expect(mocks.managedRecover).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it('cannot substitute a selected page for an unsent job or restart a failed handoff', async () => {
    mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', strategy: 'resume', category: 'infrastructure',
      requestState: 'not-started', stage: 'provider-admission', failureCode: 'PROVIDER_ADMISSION_TIMEOUT' });
    for (const action of ['recover', 'start-persisted-job']) {
      const response = await PATCH(new NextRequest('http://localhost/api/courses/course-1/generation', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, requestId: 'teacher-request', expectedVersion: 12, interruptedPageCycleId: 'a'.repeat(64) }),
      }), { params: Promise.resolve({ courseId: 'course-1' }) });
      expect(response.status).toBe(action === 'recover' ? 409 : 202);
    }
    expect(mocks.managedRecover).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });
});
