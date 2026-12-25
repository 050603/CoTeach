import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as organizationAi from "@/lib/organizations/ai-context";
import { emptyResourcePackageDraft } from "@/lib/resource-package/types";
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';
import { loadPblTemplateCourse } from '@/lib/platform/pbl-template-repository';
import { PRIOR_TEACHING_EVIDENCE_POLICY } from '@/lib/course-design/prior-teaching-evidence';
import { COURSE_GENERATION_POLICY_VERSION } from "@/lib/openmaic/generation/course-generation-policy";
import { preparationGenerationSettingsFixture as generationSettings } from "@/lib/collaborative-preparation/fixtures.test-support";

const mocks = vi.hoisted(() => {
  class TestLessonPromotionError extends Error {
    constructor(readonly code: string, message: string, readonly status: number) { super(message); }
  }
  class TestLessonSelectionError extends Error {
    readonly code = "INVALID_TEST_LESSON_SELECTION";
    readonly status = 400;
  }
  class SavedCourseDesignFirstDraftResumeError extends Error {
    constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
  }
  class GenerationRecoveryError extends Error {
    constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
  }
  class PreparationError extends Error {
    constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
  }
  return { speechKey: vi.fn(), speechVoice: vi.fn(), speechProviders: vi.fn(), after: vi.fn(), background: vi.fn(() => true), claim: vi.fn(), run: vi.fn(), find: vi.fn(), packageJob: vi.fn(), create: vi.fn(), update: vi.fn(), replace: vi.fn(), resolve: vi.fn(), preparation: vi.fn(), references: vi.fn(), promote: vi.fn(), resume: vi.fn(), savedResume: vi.fn(), checkpoints: vi.fn(), authorize: vi.fn(), course: vi.fn(), recover: vi.fn(), managedRecover: vi.fn(), recoveryCapability: vi.fn(), textbookEvidence: vi.fn(), GenerationRecoveryError, TestLessonPromotionError, TestLessonSelectionError, SavedCourseDesignFirstDraftResumeError, PreparationError };
});
vi.mock('next/server', async (importOriginal) => ({ ...await importOriginal<typeof import('next/server')>(), after: mocks.after }));
vi.mock("@/lib/platform/template-access", () => ({ authorizeTemplateRequest: mocks.authorize }));
vi.mock("@/lib/platform/pbl-template-repository", () => ({ loadPblTemplateCourse: vi.fn().mockResolvedValue({ id: "course-1" }) }));
vi.mock("@/lib/course-generation/job-storage", () => ({ designGenerationJobs: { findUnique: mocks.find, create: mocks.create, update: mocks.update, replace: mocks.replace }, resourcePackageJobs: { findUnique: mocks.packageJob } }));
vi.mock("@/lib/course-generation/capability", () => ({ isBackgroundCourseGenerationEnabled: mocks.background }));
vi.mock('@/lib/course-generation/checkpoint-storage', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/course-generation/checkpoint-storage')>(),
  loadGenerationCheckpoints: mocks.checkpoints,
}));
vi.mock("@/lib/course-design/job-runner", () => ({
  initialQuickGenerationEstimateSeconds: () => 60,
  cancelCourseDesignJob: vi.fn(),
  pauseCourseDesignForOutlineReview: vi.fn(),
  promoteTestLessonToFullCourse: mocks.promote,
  resumeCourseDesignAfterOutlineReview: mocks.resume,
  claimQueuedCourseDesignJob: mocks.claim,
  runCourseDesignJob: mocks.run,
  resumeRecoverableCourseDesignJob: mocks.recover,
  TestLessonPromotionError: mocks.TestLessonPromotionError,
  TestLessonSelectionError: mocks.TestLessonSelectionError,
}));
vi.mock("@/lib/course-design/saved-first-draft-resume", () => ({
  resumeSavedCourseDesignFirstDraft: mocks.savedResume,
  SavedCourseDesignFirstDraftResumeError: mocks.SavedCourseDesignFirstDraftResumeError,
}));
vi.mock("@/lib/session/server-store", () => ({ getCourse: mocks.course }));
vi.mock("@/lib/course-design/generation-references", () => ({ GenerationReferenceError: class extends Error {}, resolveGenerationReferenceMaterials: mocks.references }));
vi.mock("@/lib/resource-package/server", () => ({ ResourcePackageError: class extends Error {}, resolveConfirmedResourcePackage: mocks.resolve }));
vi.mock('@/lib/collaborative-preparation/server', () => ({ PreparationError: mocks.PreparationError, resolveConfirmedPreparation: mocks.preparation }));
vi.mock("@/lib/openmaic/server/provider-config", () => ({
  findServerDefaultModelString: () => "deepseek:deepseek-v4-flash",
  getServerTTSProviders: mocks.speechProviders,
  getServerImageProviders: () => ({ 'qwen-image': {} }),
  getServerVideoProviders: () => ({ seedance: {} }),
  resolveImageApiKey: () => 'fixture-key',
  resolveVideoApiKey: () => 'fixture-key',
  resolveTTSApiKey: mocks.speechKey,
  resolveTTSBaseUrl: () => undefined,
  resolveTTSModel: (_provider: string, fallback: string) => fallback,
  resolveTTSVoice: mocks.speechVoice,
}));
vi.mock("@/lib/textbook/course-evidence", () => ({
  CourseEvidenceError: class extends Error {},
  resolveCourseEvidenceSnapshot: mocks.textbookEvidence,
}));

vi.mock('@/lib/course-generation/recovery', () => ({ canContinueAutomatically: () => true, recoverCourseGeneration: mocks.managedRecover,
  courseGenerationRecoveryCapability: mocks.recoveryCapability, GenerationRecoveryError: mocks.GenerationRecoveryError }));
import { GET, PATCH, POST } from "./route";

const context = { params: Promise.resolve({ courseId: "course-1" }) };
beforeEach(() => {
  mocks.speechKey.mockReturnValue('fixture-key');
  mocks.speechVoice.mockImplementation((_provider: string, fallback: string) => fallback);
  mocks.speechProviders.mockReturnValue({ 'qwen-tts': {} });
  vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', 'false'); mocks.background.mockReturnValue(true); mocks.claim.mockReset();
  mocks.managedRecover.mockReset(); mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', category: 'infrastructure', strategy: 'resume', stage: 'provider-admission', failureCode: 'PROVIDER_ADMISSION_TIMEOUT', requestState: 'not-started', remainingContentCalls: 0 }); });
function request(body: unknown) {
  return new NextRequest("http://localhost/api/courses/course-1/design-generation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
function patchRequest(body: unknown) {
  return new NextRequest("http://localhost/api/courses/course-1/design-generation", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
function storedJob(request: unknown, status = "completed") {
  return { id: "job-1", courseId: "course-1", version: 3, status, step: "completed", progress: 100, request, trace: [], updatedAt: new Date("2026-09-12T00:00:00Z") };
}

describe("saved course design details", () => {
  const outlinePreview = [{ id: "slide-1", title: "模型评估", type: "slide", lectureSectionId: "section-1" }];
  const blueprintPreview = { schemaVersion: 2, sections: [{ id: "section-1", title: "模型评估", pages: outlinePreview }] };
  const content = {
    knowledgePoints: [{ id: "knowledge-1", title: "模型评估" }],
    knowledgeScopePlan: { sections: [{ id: "section-1" }] },
    courseEvidence: { revisionId: "evidence-1" },
    _openmaicSceneOutlines: outlinePreview,
    teachingBlueprint: blueprintPreview,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorize.mockResolvedValue("teacher-1");
    mocks.find.mockResolvedValue(null);
    mocks.checkpoints.mockResolvedValue({});
    mocks.recover.mockResolvedValue(null);
    mocks.course.mockResolvedValue({ id: "course-1", content });
  });

  it.each([
    { source: 'resource-package', generationScope: 'full-course' },
    { source: 'resource-package', generationScope: 'test-lesson' },
    { source: 'collaborative', generationScope: 'full-course' },
    { source: 'collaborative', generationScope: 'test-lesson' },
  ])('validates new speech before enqueue for $source $generationScope and preserves an identical recovery', async ({ source, generationScope }) => {
    mocks.resolve.mockResolvedValue({ resourcePackage: { schemaVersion: 1, id: 'package-1', revision: 3,
      source: { id: 'zip-1' }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: '2026-11-05T00:00:00Z' }, referenceMaterials: [] });
    mocks.preparation.mockResolvedValue({ sessionId: 'prep-1', revision: 1, plan: { teacherRequirements: [] },
      referenceIds: [], textbookSelections: [] });
    mocks.references.mockResolvedValue([]);
    mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));
    const body = { ...(source === 'resource-package' ? { resourcePackageId: 'package-1', resourcePackageRevision: 3 }
      : { preparationSessionId: 'prep-1', preparationRevision: 1 }), generationScope };
    const noSpeech = { 'browser-native-tts': {}, 'qwen-tts': { disabled: true } };
    mocks.speechProviders.mockReturnValue(noSpeech);
    const blocked = await POST(request(body), context);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: 'TTS_PROVIDER_NOT_CONFIGURED' });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();

    const silent = await POST(request({ ...body, options: { enableTTS: false } }), context);
    expect(silent.status).toBe(202);
    expect(mocks.create.mock.lastCall?.[0].data.request.options.enableTTS).toBe(false);

    mocks.speechProviders.mockReturnValue({ 'qwen-tts': {} });
    expect((await POST(request(body), context)).status).toBe(202);
    const saved = mocks.create.mock.lastCall![0].data.request;
    mocks.find.mockResolvedValue(storedJob(saved, 'failed'));
    mocks.managedRecover.mockResolvedValue(storedJob(saved, 'queued'));
    mocks.speechProviders.mockReturnValue(noSpeech);
    mocks.speechProviders.mockClear();
    expect((await POST(request(body), context)).status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('design', 'course-1',
      { requestId: 'legacy-post:job-1:3', expectedVersion: 3 }, 'teacher-1');
    expect(mocks.speechProviders).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();

    const freshReplacement = await POST(request({ ...body, generationMode: 'deep-interaction' }), context);
    expect(freshReplacement.status).toBe(409);
    expect(await freshReplacement.json()).toMatchObject({ error: 'TTS_PROVIDER_NOT_CONFIGURED' });
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each(['missing key', 'agent-only voice', 'unknown provider'])('rejects a configured but unusable classroom speech runtime (%s)', async reason => {
    mocks.resolve.mockResolvedValue({ resourcePackage: { schemaVersion: 1, id: 'package-1', revision: 3,
      source: { id: 'zip-1' }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: '2026-11-05T00:00:00Z' }, referenceMaterials: [] });
    mocks.references.mockResolvedValue([]);
    if (reason === 'missing key') mocks.speechKey.mockReturnValue('');
    else if (reason === 'unknown provider') mocks.speechProviders.mockReturnValue({ 'unrecognized-speech': {} });
    else {
      mocks.speechProviders.mockReturnValue({ 'voxcpm-tts': {} });
      mocks.speechVoice.mockReturnValue('voxcpm:auto');
    }
    const response = await POST(request({ resourcePackageId: 'package-1', resourcePackageRevision: 3 }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'TTS_PROVIDER_NOT_CONFIGURED' });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('accepts an explicitly configured custom speech provider supported by the transport', async () => {
    mocks.resolve.mockResolvedValue({ resourcePackage: { schemaVersion: 1, id: 'package-1', revision: 3,
      source: { id: 'zip-1' }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: '2026-11-05T00:00:00Z' }, referenceMaterials: [] });
    mocks.references.mockResolvedValue([]);
    mocks.speechProviders.mockReturnValue({ 'custom-tts-campus': {} });
    mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));
    const response = await POST(request({ resourcePackageId: 'package-1', resourcePackageRevision: 3 }), context);
    expect(response.status).toBe(202);
    expect(mocks.create.mock.lastCall?.[0].data.request.options.enableTTS).toBe(true);
  });

  it('pins the organization demo setting at submission, including the media budget, and reuses it on an identical retry', async () => {
    const setting = vi.spyOn(organizationAi, 'templateGenerationPermissions').mockResolvedValue({ demoInteractionPolicy: 'single-best-page-v1', whiteboardAllowed: false });
    try {
      mocks.resolve.mockResolvedValue({ resourcePackage: { schemaVersion: 1, id: 'package-1', revision: 3,
        source: { id: 'zip-1' }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: '2026-11-05T00:00:00Z' }, referenceMaterials: [] });
      mocks.references.mockResolvedValue([]);
      mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));
      const body = { resourcePackageId: 'package-1', resourcePackageRevision: 3, generationMode: 'deep-interaction',
        options: { enableInteractiveWhiteboard: true } };
      expect((await POST(request(body), context)).status).toBe(202);
      const saved = mocks.create.mock.lastCall![0].data.request;
      expect(saved).toMatchObject({ demoInteractionPolicy: 'single-best-page-v1', generationMode: 'deep-interaction', options: { enableInteractiveWhiteboard: false } });
      expect(saved.teachingAnimationPolicy).toBeUndefined();
      expect(saved.whiteboardTeachingPolicy).toBeUndefined();
      setting.mockResolvedValue({ demoInteractionPolicy: undefined, whiteboardAllowed: true });
      mocks.find.mockResolvedValue(storedJob(saved, 'failed'));
      mocks.managedRecover.mockResolvedValue(storedJob(saved, 'queued'));
      expect((await POST(request(body), context)).status).toBe(202);
      expect(setting).toHaveBeenCalledTimes(1);
      expect(mocks.managedRecover).toHaveBeenCalledOnce();
      expect(mocks.replace).not.toHaveBeenCalled();
    } finally { setting.mockRestore(); }
  });

  it.each([undefined, true, false])('persists the whiteboard selection %s for both preparation sources', async (enabled) => {
    mocks.references.mockResolvedValue([]);
    for (const source of ['package', 'collaborative']) {
      const resourcePackage = { schemaVersion: 1, id: 'package-1', revision: 3, source: { id: 'zip-1' },
        documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: '2026-11-05T00:00:00Z' };
      mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
      mocks.preparation.mockResolvedValue({ sessionId: 'prep-1', revision: 1, plan: { teacherRequirements: [] }, referenceIds: [], textbookSelections: [] });
      mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));
      const response = await POST(request({ ...(source === 'package'
        ? { resourcePackageId: 'package-1', resourcePackageRevision: 3 }
        : { preparationSessionId: 'prep-1', preparationRevision: 1 }),
        options: { enableInteractiveWhiteboard: enabled } }), context);
      expect(response.status).toBe(202);
      const created = mocks.create.mock.lastCall?.[0].data.request;
      expect(created.options.enableInteractiveWhiteboard).toBe(enabled !== false);
      expect(Boolean(created.teachingAnimationPolicy)).toBe(enabled !== false);
      expect(Boolean(created.whiteboardTeachingPolicy)).toBe(enabled !== false);
    }
  });

  it.each([undefined, 15, 10, 0])("persists student reserve %s for both preparation sources", async (studentTimeReservePercent) => {
    mocks.references.mockResolvedValue([]);
    const resourcePackage = { schemaVersion: 1, id: "package-1", revision: 3, source: { id: "zip-1" }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: "2026-11-08T00:00:00Z" };
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
    mocks.preparation.mockResolvedValue({ sessionId: "prep-1", revision: 1, plan: { teacherRequirements: [] }, referenceIds: [], textbookSelections: [] });
    mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, "queued")));
    for (const source of ["package", "collaborative"]) {
      const response = await POST(request({ ...(source === "package" ? { resourcePackageId: "package-1", resourcePackageRevision: 3 } : { preparationSessionId: "prep-1", preparationRevision: 1 }), studentTimeReservePercent }), context);
      expect(response.status).toBe(202);
      expect(mocks.create.mock.lastCall?.[0].data.request.studentTimeReservePercent).toBe(studentTimeReservePercent ?? 15);
      expect((await response.json()).job.requestPreview.studentTimeReservePercent).toBe(studentTimeReservePercent ?? 15);
    }
  });

  it.each([-1, 16, 25, 1.5, "10", null])("rejects invalid reserve %s before creating a job", async (studentTimeReservePercent) => {
    const response = await POST(request({ studentTimeReservePercent }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "INVALID_STUDENT_TIME_RESERVE" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([true, false, null, undefined])('reports usage completeness %s with unknown legacy totals left unknown', async (tokenUsageIncomplete) => {
    mocks.find.mockResolvedValue({ ...storedJob({ courseId: 'course-1' }),
      tokenUsage: 1200, tokenUsageCalls: 2, tokenUsageIncomplete });
    const response = await GET(new NextRequest('http://localhost/api/courses/course-1/design-generation'), context);
    expect(response.status).toBe(200);
    expect((await response.json()).job.tokenUsage).toEqual({ totalTokens: 1200, calls: 2, approximate: true,
      complete: typeof tokenUsageIncomplete === 'boolean' ? !tokenUsageIncomplete : null });
  });

  it.each(["queued", "running", "completed", "failed", "cancelling", "cancelled", null])(
    "keeps saved page outlines and blueprints available outside the review window (%s)",
    async (status) => {
      const job = status ? storedJob({ courseId: "course-1" }, status) : null;
      mocks.find.mockResolvedValue(job);
      mocks.recover.mockResolvedValue(job);

      const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({ knowledgePreview: null, outlinePreview, blueprintPreview });
      expect(body.job?.status ?? null).toBe(status);
      expect(mocks.course).toHaveBeenCalledWith("course-1");
      expect(mocks.recover).not.toHaveBeenCalled();
    },
  );

  it.each(["review_available", "paused"])("preserves knowledge review previews during the confirmation window (%s)", async (status) => {
    mocks.find.mockResolvedValue(storedJob({ courseId: "course-1" }, status));

    const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      knowledgePreview: {
        knowledgePoints: content.knowledgePoints,
        knowledgeGraph: { nodes: [], edges: [] },
        knowledgeScopePlan: content.knowledgeScopePlan,
        courseEvidence: content.courseEvidence,
      },
      outlinePreview,
      blueprintPreview,
    });
  });

  it("returns teacher feedback without revealing stored failure or recovery diagnostics", async () => {
    const failed = { ...storedJob({ courseId: "course-1" }, "failed"), error: "JSON parse error at byte 42",
      qualityReport: { diagnostic: "internal-issue" }, currentCall: { details: "internal-call" },
      trace: [{ checks: ["internal-check"], artifacts: [{ id: "saved-card" }] }] };
    mocks.find.mockResolvedValue(failed);
    mocks.recover.mockResolvedValue(failed);
    mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', strategy: 'recompile',
      reason: '优先复用完整首稿并重新编译；必要时只修复失败部分。', category: 'invalid-output', remainingContentCalls: 2 });
    const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);
    const body = await response.json();
    expect(body.job.error).toBe("课程生成异常中断，已保存当前进度，请联系管理员处理。");
    expect(body.job.recovery).toEqual({ available: false, action: 'wait', notice: 'interrupted' });
    expect(body.job.trace).toEqual([{ artifacts: [{ id: "saved-card" }] }]);
    expect(JSON.stringify(body.job)).not.toMatch(/JSON parse error|重新编译|internal-|recompile|invalid-output/);
  });

  it('limits read-only status checks during the worker handoff and does not requeue a stranded draft', async () => {
    const failed = { ...storedJob({ courseId: 'course-1' }, 'failed'), completedAt: new Date() };
    mocks.recoveryCapability.mockResolvedValue({ available: true, strategy: 'recompile', category: 'invalid-output', requestState: 'complete' });
    for (const [elapsed, checkingProgress] of [[0, true], [9_000, false]] as const) {
      mocks.find.mockResolvedValue({ ...failed, completedAt: new Date(Date.now() - elapsed) });
      const response = await GET(new NextRequest('http://localhost/api/courses/course-1/design-generation'), context);
      expect((await response.json()).job).toMatchObject({ status: 'failed', checkingProgress });
    }
    expect(mocks.managedRecover).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("reads the saved failed job without requeueing it or reading a different version", async () => {
    mocks.find.mockResolvedValue(storedJob({ courseId: "course-1" }, "failed"));
    mocks.recover.mockResolvedValue(storedJob({ courseId: "course-1" }, "queued"));

    const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);

    expect(await response.json()).toMatchObject({
      job: { status: "failed" },
      knowledgePreview: null,
      outlinePreview,
      blueprintPreview,
    });
    expect(mocks.recover).not.toHaveBeenCalled();
    expect(mocks.find).toHaveBeenCalledOnce();
  });

  it("returns empty previews before any course design has been saved", async () => {
    mocks.course.mockResolvedValue(undefined);

    const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      job: null,
      knowledgePreview: null,
      outlinePreview: [],
      blueprintPreview: null,
    });
  });

  it("keeps legacy page outlines available when no teaching blueprint was saved", async () => {
    mocks.course.mockResolvedValue({ id: "course-1", content: { _openmaicSceneOutlines: outlinePreview } });

    const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);

    expect(await response.json()).toMatchObject({ outlinePreview, blueprintPreview: null });
  });

  it.each([401, 403, 404])("rejects unauthorized access before reading jobs or saved details (%s)", async (status) => {
    mocks.authorize.mockResolvedValue(Response.json({ error: "ACCESS_DENIED" }, { status }));

    const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: "ACCESS_DENIED" });
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.course).not.toHaveBeenCalled();
    expect(mocks.recover).not.toHaveBeenCalled();
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("resource-package design generation admission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorize.mockResolvedValue("teacher-1");
    mocks.course.mockResolvedValue(undefined);
    mocks.find.mockResolvedValue(null);
    mocks.packageJob.mockResolvedValue(null);
    mocks.references.mockResolvedValue([]);
    mocks.checkpoints.mockResolvedValue({});
  });

  it.each([
    { selected: '', status: 'preparing', pinned: false },
    { selected: 'other-course', status: 'preparing', pinned: false },
    { selected: 'course-1', status: 'ready', pinned: false },
    { selected: 'course-1', status: 'preparing', pinned: true },
  ] as const)('pins prior teaching evidence only at the first isolated draft submission ($selected / $status)', async ({ selected, status, pinned }) => {
    const draft = { ...createPblTemplateCourse('course-1'), status };
    vi.mocked(loadPblTemplateCourse).mockResolvedValueOnce(draft).mockResolvedValueOnce(draft).mockResolvedValueOnce(draft);
    mocks.resolve.mockResolvedValue({ resourcePackage: { schemaVersion: 1, id: 'package-1', revision: 3, source: { id: 'zip-1' },
      documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: '2026-11-05T00:00:00Z' }, referenceMaterials: [] });
    mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));
    mocks.replace.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));
    // An arbitrary client field cannot select the policy.
    const body = { resourcePackageId: 'package-1', resourcePackageRevision: 3, priorTeachingEvidencePolicy: PRIOR_TEACHING_EVIDENCE_POLICY };
    vi.stubEnv('OPENPBL_PRIOR_TEACHING_EVIDENCE_TRIAL_COURSE_ID', selected);
    expect((await POST(request(body), context)).status).toBe(202);
    const saved = mocks.create.mock.lastCall![0].data.request;
    expect(saved.priorTeachingEvidencePolicy).toBe(pinned ? PRIOR_TEACHING_EVIDENCE_POLICY : undefined);
    mocks.find.mockResolvedValue(storedJob(saved, 'failed'));
    mocks.managedRecover.mockResolvedValue(storedJob(saved, 'queued'));
    vi.stubEnv('OPENPBL_PRIOR_TEACHING_EVIDENCE_TRIAL_COURSE_ID', pinned ? '' : 'course-1');
    const resumed = await POST(request(body), context);
    expect(resumed.status).toBe(202);
    expect((await resumed.json()).job.requestPreview.priorTeachingEvidencePolicy).toBe(saved.priorTeachingEvidencePolicy);
    expect(mocks.managedRecover).toHaveBeenCalledTimes(1);
    expect(mocks.replace).not.toHaveBeenCalled();
    expect((await POST(request({ ...body, teacherBrief: '另起一份要求' }), context)).status).toBe(202);
    expect(mocks.replace.mock.lastCall![0].data.request.priorTeachingEvidencePolicy).toBeUndefined();
  });

  it.each(['create', 'resume', 'resume-saved-first-draft'] as const)(
    'schedules request-bound %s only for the atomic claim winner', async (action) => {
      mocks.background.mockReturnValue(false);
      const queued = { ...storedJob({ courseId: 'course-1' }, 'queued'), version: 3, executionId: null };
      const claimed = { ...queued, status: 'running', version: 4, executionId: 'winner' };
      mocks.claim.mockResolvedValueOnce(claimed).mockResolvedValueOnce(null);
      mocks.find.mockImplementation(async ({ where }: { where: { id?: string } }) => where.id ? claimed
        : action === 'resume-saved-first-draft' ? { ...queued, status: 'failed' } : null);
      mocks.create.mockResolvedValue(queued);
      mocks.resume.mockResolvedValue(queued);
      mocks.managedRecover.mockResolvedValue(queued);
      mocks.resolve.mockResolvedValue({ resourcePackage: { schemaVersion: 1, id: 'package-1', revision: 3,
        source: { id: 'zip-1', fileName: '教学.zip', url: '/private/zip' }, documents: {},
        draft: emptyResourcePackageDraft(), confirmedAt: '2026-09-12T00:00:00Z' }, referenceMaterials: [] });
      const invoke = () => action === 'create'
        ? POST(request({ resourcePackageId: 'package-1', resourcePackageRevision: 3 }), context)
        : PATCH(patchRequest({ action }), context);
      const responses = await Promise.all([invoke(), invoke()]);
      for (const response of responses) {
        expect(response.status).toBe(action === 'resume' ? 200 : 202);
        expect(await response.json()).toMatchObject({ backgroundEnabled: false, job: { id: 'job-1',
          status: action === 'resume-saved-first-draft' && response === responses[1] ? 'queued' : 'running' } });
      }
      expect(mocks.claim).toHaveBeenCalledTimes(2);
      expect(mocks.after).toHaveBeenCalledTimes(1);
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.run).not.toHaveBeenCalled();
      await mocks.after.mock.calls[0][0]();
      expect(mocks.run).toHaveBeenCalledExactlyOnceWith(claimed);
    },
  );

  it.each(['recover', 'resume-saved-first-draft', 'post'])('blocks %s when saved design requires a paid replacement', async action => {
    const old = storedJob({ courseId: 'course-1', teacherBrief: '保留原有要求', generationModelString: 'deepseek:deepseek-v4-flash' }, 'failed');
    mocks.find.mockResolvedValue(old);
    mocks.recoveryCapability.mockResolvedValue({ available: true, action: 'recover', requestState: 'unknown',
      category: 'unknown-result', strategy: 'targeted-repair', reason: 'PRIVATE' });
    const response = action === 'post' ? await POST(request({ teacherBrief: '保留原有要求' }), context)
      : await PATCH(patchRequest({ action, expectedVersion: old.version, requestId: 'teacher-recovery-command' }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'GENERATION_RECOVERY_UNAVAILABLE', detail: '课程生成异常中断，已保存当前进度，请联系管理员处理。' });
    expect(mocks.managedRecover).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("continues a saved first draft without replacing the task or creating an authoring request", async () => {
    mocks.find.mockResolvedValue(storedJob({ courseId: "course-1", authoringRequestId: "original-request" }, "failed"));
    mocks.managedRecover.mockResolvedValue({
      ...storedJob({ courseId: "course-1", authoringRequestId: "original-request" }, "queued"),
      tokenUsage: 326863, tokenUsageCalls: 3,
    });
    const response = await PATCH(patchRequest({ action: "resume-saved-first-draft" }), context);
    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledWith('design', 'course-1', { requestId: 'legacy-draft:job-1:3', expectedVersion: 3 }, 'teacher-1');
    expect(mocks.savedResume).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ job: { id: "job-1", status: "queued",
      tokenUsage: { totalTokens: 326863, calls: 3 } } });
    expect(mocks.resume).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([409, 422])("reports saved-draft rejection without starting a replacement request (%s)", async (status) => {
    mocks.find.mockResolvedValue(storedJob({ courseId: "course-1" }, "failed"));
    mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError(
      "SAVED_FIRST_DRAFT_INVALID", "首稿仍有缺失内容，原稿和已完成成果已保留。", status,
    ));
    const response = await PATCH(patchRequest({ action: "resume-saved-first-draft" }), context);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: "GENERATION_RECOVERY_UNAVAILABLE",
      detail: "课程生成异常中断，已保存当前进度，请联系管理员处理。" });
    expect(mocks.resume).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("passes the teacher-selected test section to the durable design task", async () => {
    mocks.resume.mockResolvedValue({
      ...storedJob({ courseId: "course-1", generationScope: "test-lesson", testSectionId: "section-b" }, "queued"),
      reviewStatus: "approved",
    });
    const sceneOutlines = [{ id: "slide-b", title: "模型评估", type: "slide", lectureSectionId: "section-b" }];
    const response = await PATCH(patchRequest({ action: "resume", reviewKind: "outline", sceneOutlines, testSectionId: "section-b" }), context);
    expect(response.status).toBe(200);
    expect(mocks.resume).toHaveBeenCalledWith("course-1", expect.objectContaining({ testSectionId: "section-b", sceneOutlines }));
    expect(await response.json()).toMatchObject({ job: { requestPreview: { testSectionId: "section-b" } } });
  });

  it("returns a correction request for an invalid test-section selection", async () => {
    mocks.resume.mockRejectedValue(new mocks.TestLessonSelectionError("请重新选择测试小节"));
    const response = await PATCH(patchRequest({ action: "resume", reviewKind: "outline", testSectionId: "missing" }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "INVALID_TEST_LESSON_SELECTION", detail: "请重新选择测试小节" });
  });

  it("returns the current streamed-call phase for live progress", async () => {
    mocks.find.mockResolvedValue({
      ...storedJob({ courseId: "course-1", teacherBrief: "" }, "running"),
      step: "knowledgePoints",
      currentCall: {
        stage: "knowledgePoints",
        status: "reasoning",
        attempt: 2,
        maxAttempts: 3,
      },
    });

    const response = await GET(new NextRequest("http://localhost/api/courses/course-1/design-generation"), context);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      job: {
        currentCall: { status: "reasoning", attempt: 2, maxAttempts: 3 },
        requestPreview: { assessmentMode: "adaptive" },
      },
    });
  });

  it("requires a confirmed resource package for new generation", async () => {
    const response = await POST(request({ teacherBrief: "生成新课程" }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "RESOURCE_PACKAGE_REQUIRED" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("validates package revision before starting a durable task", async () => {
    const response = await POST(request({ resourcePackageId: "package-1", resourcePackageRevision: "3" }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "INVALID_RESOURCE_PACKAGE" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps the confirmed snapshot on the original execution path despite the retired encoding gate %s', async (accepted) => {
    vi.stubEnv('COURSE_GENERATION_LOSSLESS_INPUT_QUALITY_ACCEPTED', String(accepted));
    const confirmedPreparation = { sessionId: 'preparation-1', revision: 4, confirmedAt: '2026-10-23T01:00:00Z', confirmedBy: 'teacher-1',
      plan: { teacherRequirements: ['保留推理过程'], knowledgePoints: [] }, referenceIds: ['source-1'], textbookSelections: [] };
    mocks.preparation.mockResolvedValue(confirmedPreparation);
    mocks.create.mockImplementation(({ data }: { data: { request: unknown } }) => Promise.resolve(storedJob(data.request, 'queued')));
    const response = await POST(request({ preparationSessionId: 'preparation-1', preparationRevision: 4, teacherBrief: '未确认的新要求' }), context);
    expect(response.status).toBe(202);
    expect(mocks.preparation).toHaveBeenCalledWith('course-1', 'preparation-1', 4, 'teacher-1');
    expect(mocks.references).toHaveBeenCalledWith({ courseId: 'course-1', uploadIds: ['source-1'], uploadedById: 'teacher-1' });
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.create.mock.calls[0][0].data.request).toMatchObject({ confirmedPreparation, teacherBrief: '保留推理过程', generationContractVersion: 3,
      outputBudgetPolicy: 'course-output-budget-v3', generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION,
      learningEntryPolicy: 'budgeted-concrete-learning-entry-v1',
      sectionLecturePolicy: 'progressive-explanation-v4',
      studentTimeReservePercent: 15 });
    expect(JSON.stringify(mocks.create.mock.calls[0][0].data.request)).not.toMatch(/inputEncodingPolicy|generationSchedulingVersion/);
    expect(mocks.create.mock.calls[0][0].data.request.resourcePackage).toBeUndefined();
    expect(await response.json()).toMatchObject({ job: { requestPreview: { preparationSessionId: 'preparation-1', preparationRevision: 4, confirmedPreparation } } });
  });

  it('retains validated stages and token usage when a confirmed plan returns with different JSON object ordering', async () => {
    const confirmedPreparation = { sessionId: 'preparation-1', revision: 3, confirmedAt: '2026-10-23T00:00:00Z', confirmedBy: 'teacher-1',
      plan: { courseName: '蒸发', grade: '七年级', teacherRequirements: ['保留推理'], knowledgePoints: [{ id: 'kp', name: '蒸发', depth: '观察', teachingApproach: '对照' }] },
      referenceIds: [], textbookSelections: [] };
    const persisted = JSON.parse(JSON.stringify(confirmedPreparation));
    persisted.plan = Object.fromEntries(Object.entries(persisted.plan).reverse());
    persisted.plan.knowledgePoints[0] = Object.fromEntries(Object.entries(persisted.plan.knowledgePoints[0]).reverse());
    const previous = { courseId: 'course-1', teacherBrief: '保留推理', confirmedPreparation: persisted,
      generationModelString: 'deepseek:deepseek-v4-flash', generationContractVersion: 3,
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false } };
    const failed = { ...storedJob(previous, 'failed'), version: 180, tokenUsage: 12345, tokenUsageCalls: 3 };
    mocks.find.mockResolvedValue(failed);
    mocks.preparation.mockResolvedValue(confirmedPreparation);
    mocks.checkpoints.mockResolvedValue({ knowledgeStructure: { status: 'validated' }, aiDuration: { status: 'validated' },
      spokenSections: [{ step: 'design-authoring:spoken-section:1', state: { rawResponse: 'complete saved speech' } }] });
    mocks.managedRecover.mockResolvedValue({ ...failed, status: 'queued', version: 181 });

    const result = await POST(request({ preparationSessionId: 'preparation-1', preparationRevision: 3 }), context);

    expect(result.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('design', 'course-1', {
      requestId: 'legacy-post:job-1:180', expectedVersion: 180,
    }, 'teacher-1');
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(await result.json()).toMatchObject({ job: { tokenUsage: { totalTokens: 12345, calls: 3 } } });
  });

  it.each([2, 3].flatMap(generationContractVersion => [undefined, 'saved-provider:original-model']
    .map(generationModelString => ({ generationContractVersion, generationModelString }))))(
    'keeps saved model $generationModelString and contract v$generationContractVersion when server defaults change for the same confirmed source',
    async ({ generationContractVersion, generationModelString }) => {
    const confirmedPreparation = { sessionId: 'preparation-1', revision: 3, confirmedAt: '2026-10-23T00:00:00Z', confirmedBy: 'teacher-1',
      plan: { teacherRequirements: ['保留推理过程'], knowledgePoints: [] }, referenceIds: [], textbookSelections: [] };
    const previous = { courseId: 'course-1', teacherBrief: '保留推理过程', confirmedPreparation,
      ...(generationModelString ? { generationModelString } : {}), generationContractVersion,
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false } };
    const failed = { ...storedJob(previous, 'failed'), version: 88, tokenUsage: 12345, tokenUsageCalls: 3 };
    mocks.find.mockResolvedValue(failed);
    mocks.preparation.mockResolvedValue(confirmedPreparation);
    mocks.managedRecover.mockResolvedValue({ ...failed, status: 'queued', version: 89 });

    const response = await POST(request({ preparationSessionId: 'preparation-1', preparationRevision: 3 }), context);

    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('design', 'course-1', {
      requestId: 'legacy-post:job-1:88', expectedVersion: 88,
    }, 'teacher-1');
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(previous.generationModelString).toBe(generationModelString);
    expect(previous.generationContractVersion).toBe(generationContractVersion);
    expect(previous).not.toHaveProperty('outputBudgetPolicy');
    expect(previous).not.toHaveProperty('generationPolicyVersion');
    expect(previous).not.toHaveProperty('studentTimeReservePercent');
    expect(await response.json()).toMatchObject({ job: { tokenUsage: { totalTokens: 12345, calls: 3 } } });
  });

  it.each([
    'course-first-pass-v50-scoped-context-and-prerequisite-continuation',
    'course-first-pass-v49-explicit-evidence-and-visible-task-plan',
    'course-first-pass-v48-consistent-contract-and-draft-continuation',
    'course-first-pass-v47-editable-evidence-and-task-timing',
  ] as const)('recovers %s without replacing its policy pins with the fresh51 defaults', async generationPolicyVersion => {
    const confirmedPreparation = { sessionId: 'preparation-1', revision: 3, confirmedAt: '2026-10-23T00:00:00Z', confirmedBy: 'teacher-1',
      plan: { teacherRequirements: ['保留推理过程'], knowledgePoints: [] }, referenceIds: [], textbookSelections: [] };
    const previous = { courseId: 'course-1', teacherBrief: '保留推理过程', confirmedPreparation,
      generationModelString: 'saved-provider:original-model', generationContractVersion: 3,
      outputBudgetPolicy: 'course-output-budget-v3', generationPolicyVersion,
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false } };
    const before = structuredClone(previous);
    const failed = { ...storedJob(previous, 'failed'), version: 88, tokenUsage: 12345, tokenUsageCalls: 3 };
    mocks.find.mockResolvedValue(failed);
    mocks.preparation.mockResolvedValue(confirmedPreparation);
    mocks.managedRecover.mockResolvedValue({ ...failed, status: 'queued', version: 89 });

    const response = await POST(request({ preparationSessionId: 'preparation-1', preparationRevision: 3 }), context);

    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('design', 'course-1', {
      requestId: 'legacy-post:job-1:88', expectedVersion: 88,
    }, 'teacher-1');
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(previous).toEqual(before);
    expect(await response.json()).toMatchObject({ job: { tokenUsage: { totalTokens: 12345, calls: 3 } } });
  });

  it('adopts a newly confirmed source even when the brief and previous contract v2 remain the same', async () => {
    const originalPreparation = { sessionId: 'preparation-1', revision: 3, confirmedAt: '2026-10-23T00:00:00Z', confirmedBy: 'teacher-1',
      plan: { teacherRequirements: ['保留推理过程'], knowledgePoints: [{ id: 'kp-1', name: '原有事实' }] }, referenceIds: [], textbookSelections: [] };
    const confirmedPreparation = { ...originalPreparation, revision: 4, confirmedAt: '2026-10-24T00:00:00Z',
      plan: { ...originalPreparation.plan, knowledgePoints: [{ id: 'kp-1', name: '已确认的修订事实' }] } };
    const previous = { courseId: 'course-1', teacherBrief: '保留推理过程', confirmedPreparation: originalPreparation,
      generationModelString: 'saved-provider:original-model', generationContractVersion: 2,
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false } };
    const failed = { ...storedJob(previous, 'failed'), version: 88 };
    mocks.find.mockResolvedValue(failed);
    mocks.preparation.mockResolvedValue(confirmedPreparation);
    mocks.replace.mockImplementation(({ data }) => Promise.resolve({ ...failed, ...data, version: 89 }));

    const response = await POST(request({ preparationSessionId: 'preparation-1', preparationRevision: 4 }), context);

    expect(response.status).toBe(202);
    expect(mocks.managedRecover).not.toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { id: 'job-1', status: 'failed', version: 88 }, checkpointPolicy: 'all',
      data: expect.objectContaining({ tokenUsage: 0, tokenUsageCalls: 0, request: expect.objectContaining({
        confirmedPreparation, teacherBrief: '保留推理过程', generationModelString: 'deepseek:deepseek-v4-flash',
        teachingAnimationPolicy: 'teaching-animation-v5',
        teachingAnimationAuthoringVersion: 'planned-ppt-routing-v1',
      }) }),
    }));
  });

  it('enqueues generation using the settings saved in the confirmed preparation', async () => {
    const confirmedPreparation = { sessionId: 'preparation-1', revision: 3, plan: { teacherRequirements: [] },
      referenceIds: [], textbookSelections: [], generationSettings };
    mocks.preparation.mockResolvedValue(confirmedPreparation);
    mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));

    const response = await POST(request({
      preparationSessionId: 'preparation-1', preparationRevision: 3,
      generationScope: 'full-course', assessmentMode: 'adaptive', generationMode: 'standard', studentTimeReservePercent: 15,
      options: { enableTTS: true, enableInteractiveWhiteboard: false },
    }), context);

    expect(response.status).toBe(202);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ request: expect.objectContaining({ ...generationSettings, confirmedPreparation }) }),
    }));
  });

  it('rejects mixed sources and changed reference files before enqueuing a task', async () => {
    const mixed = await POST(request({ resourcePackageId: 'package-1', resourcePackageRevision: 3, preparationSessionId: 'preparation-1', preparationRevision: 4 }), context);
    expect(mixed.status).toBe(400);
    expect(await mixed.json()).toMatchObject({ error: 'GENERATION_SOURCE_CONFLICT' });
    mocks.preparation.mockResolvedValue({ sessionId: 'preparation-1', revision: 4, plan: { teacherRequirements: [] }, referenceIds: ['confirmed-source'], textbookSelections: [] });
    const changed = await POST(request({ preparationSessionId: 'preparation-1', preparationRevision: 4, referenceIds: ['unconfirmed-source'] }), context);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: 'PREPARATION_REFERENCES_CHANGED' });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('keeps a stale collaborative confirmation rejected without falling back to a package', async () => {
    mocks.preparation.mockRejectedValue(new mocks.PreparationError('PREPARATION_REVISION_CONFLICT', '方案已更新'));
    const response = await POST(request({ preparationSessionId: 'preparation-1', preparationRevision: 2 }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'PREPARATION_REVISION_CONFLICT' });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it.each([
    ['false', 'teaching-animation-v5', 'planned-ppt-routing-v1'],
    ['true', 'teaching-animation-v6', 'planned-first-pass-v2'],
  ])("persists the package, sources and gated authoring contract (%s) without supplementary brief", async (accepted, policy, authoringVersion) => {
    vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', accepted);
    const resourcePackage = { schemaVersion: 1, id: "package-1", revision: 3, source: { id: "zip-1", fileName: "教学.zip", url: "/private/zip" }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: "2026-09-12T00:00:00Z" };
    const material = { id: "plan-1", fileName: "教案.docx", mimeType: "application/docx", content: "教案关键正文" };
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [material] });
    mocks.create.mockImplementation(({ data }: { data: { request: unknown } }) => Promise.resolve(storedJob(data.request, "queued")));
    const response = await POST(request({ resourcePackageId: "package-1", resourcePackageRevision: 3,
      teachingAnimationAuthoringVersion: 'client-contract', supplementalAnswers: { brief: "" } }), context);
    expect(response.status).toBe(202);
    expect(mocks.resolve).toHaveBeenCalledWith("course-1", "package-1", 3, "teacher-1");
    expect(mocks.create.mock.calls[0][0].data.request).toMatchObject({
      teacherBrief: "",
      whiteboardTeachingPolicy: "reasoning-board-v1",
      teachingAnimationPolicy: policy,
      teachingAnimationAuthoringVersion: authoringVersion,
      imageGuidanceVersion: 'image-grounded-guidance-v1',
      generationModelString: "deepseek:deepseek-v4-flash",
      resourcePackage,
      referenceMaterials: [material],
      supplementalAnswers: { brief: "" },
      generationContractVersion: 3,
      assessmentMode: "adaptive",
    });
    expect(await response.json()).toMatchObject({ job: { requestPreview: { resourcePackageId: "package-1", resourcePackageRevision: 3, assessmentMode: "adaptive" } } });
  });

  it("accepts deep response independently and rejects unknown assessment modes", async () => {
    const resourcePackage = { schemaVersion: 1, id: "package-1", revision: 3, source: { id: "zip-1", fileName: "教学.zip", url: "/private/zip" }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: "2026-09-12T00:00:00Z" };
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
    mocks.create.mockImplementation(({ data }: { data: { request: unknown } }) => Promise.resolve(storedJob(data.request, "queued")));
    const accepted = await POST(request({ resourcePackageId: "package-1", resourcePackageRevision: 3, assessmentMode: "constructed-response" }), context);
    expect(accepted.status).toBe(202);
    expect(mocks.create.mock.calls[0][0].data.request).toMatchObject({
      generationContractVersion: 3,
      assessmentMode: "constructed-response",
    });
    const rejected = await POST(request({ resourcePackageId: "package-1", resourcePackageRevision: 3, assessmentMode: "essay" }), context);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: "INVALID_ASSESSMENT_MODE" });
  });

  it("lets an explicit ordinary check replace a saved deep-response preference", async () => {
    const resourcePackage = { schemaVersion: 1, id: "package-1", revision: 3, source: { id: "zip-1", fileName: "教学.zip", url: "/private/zip" }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: "2026-09-12T00:00:00Z" };
    const previous = {
      courseId: "course-1",
      teacherBrief: "",
      generationModelString: "deepseek:deepseek-v4-flash",
      resourcePackage,
      referenceMaterials: [],
      textbookSelections: [],
      generationScope: "full-course",
      generationMode: "standard",
      generationContractVersion: 3,
      assessmentMode: "constructed-response",
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false },
    };
    mocks.find.mockResolvedValue(storedJob(previous));
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
    mocks.replace.mockImplementation(({ data }: { data: { request: unknown } }) => Promise.resolve(storedJob(data.request, "queued")));

    const response = await POST(request({
      resourcePackageId: "package-1",
      resourcePackageRevision: 3,
      assessmentMode: "adaptive",
    }), context);

    expect(response.status).toBe(202);
    expect(mocks.replace.mock.calls[0][0]).toMatchObject({
      checkpointPolicy: "all",
      data: { request: expect.objectContaining({ assessmentMode: "adaptive", whiteboardTeachingPolicy: "reasoning-board-v1" }) },
    });
    expect(await response.json()).toMatchObject({ job: { requestPreview: { assessmentMode: "adaptive" } } });
  });

  it("delegates a rejected design stage to bounded recovery without directly resetting accepted stages", async () => {
    const resourcePackage = { schemaVersion: 1, id: "package-1", revision: 3, source: { id: "zip-1", fileName: "教学.zip", url: "/private/zip" }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: "2026-09-12T00:00:00Z" };
    const previous = {
      courseId: "course-1",
      teacherBrief: "",
      generationModelString: "deepseek:deepseek-v4-flash",
      resourcePackage,
      referenceMaterials: [],
      textbookSelections: [],
      generationScope: "full-course",
      generationMode: "standard",
      generationContractVersion: 3,
      assessmentMode: "adaptive",
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false },
    };
    const failed = { ...storedJob(previous, "failed"), version: 9, tokenUsage: 12_345, tokenUsageCalls: 2 };
    mocks.find.mockResolvedValue(failed);
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
    mocks.checkpoints.mockResolvedValue({
      knowledgeStructure: { status: 'validated', rawResponse: 'accepted knowledge' },
      knowledgeStructureAttempt: { attemptsStarted: 1 },
      aiDuration: { status: 'invalid-output', rawResponse: 'rejected duration' },
      aiDurationAttempt: { attemptsStarted: 1 },
    });
    mocks.managedRecover.mockResolvedValue({ ...failed, status: "queued", version: 10 });

    const response = await POST(request({ resourcePackageId: "package-1", resourcePackageRevision: 3 }), context);

    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledExactlyOnceWith('design', 'course-1', {
      requestId: 'legacy-post:job-1:9', expectedVersion: 9,
    }, 'teacher-1');
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ job: { tokenUsage: { totalTokens: 12_345, calls: 2 } } });
  });

  it("persists the bounded test scope and rejects unknown generation scopes", async () => {
    const resourcePackage = { schemaVersion: 1, id: "package-1", revision: 3, source: { id: "zip-1", fileName: "教学.zip", url: "/private/zip" }, documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: "2026-09-12T00:00:00Z" };
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
    mocks.create.mockImplementation(({ data }: { data: { request: unknown } }) => Promise.resolve(storedJob(data.request, "queued")));

    const accepted = await POST(request({ resourcePackageId: "package-1", resourcePackageRevision: 3, generationScope: "test-lesson" }), context);
    expect(accepted.status).toBe(202);
    expect(mocks.create.mock.calls[0][0].data.request).toMatchObject({ generationScope: "test-lesson", testLessonPlanning: 'first-section-v1' });
    expect(await accepted.json()).toMatchObject({ job: { requestPreview: { generationScope: "test-lesson", testLessonPlanning: 'first-section-v1' } } });

    const savedRequest = { ...mocks.create.mock.calls[0][0].data.request };
    delete savedRequest.testLessonPlanning;
    mocks.find.mockResolvedValue(storedJob(savedRequest));
    const historical = await POST(request({ resourcePackageId: 'package-1', resourcePackageRevision: 3,
      generationScope: 'test-lesson' }), context);
    expect(historical.status).toBe(202);
    expect((await historical.json()).job.requestPreview.testLessonPlanning).toBeUndefined();
    expect(mocks.replace).not.toHaveBeenCalled();

    delete savedRequest.generationContractVersion;
    mocks.find.mockResolvedValue(storedJob(savedRequest));
    mocks.replace.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, 'queued')));
    const replacement = await POST(request({ resourcePackageId: 'package-1', resourcePackageRevision: 3,
      generationScope: 'test-lesson', teacherBrief: '新的首节生成要求' }), context);
    expect(replacement.status).toBe(202);
    expect(mocks.replace.mock.lastCall?.[0].data.request).toMatchObject({
      generationContractVersion: 3, testLessonPlanning: 'first-section-v1',
    });

    const rejected = await POST(request({ resourcePackageId: "package-1", resourcePackageRevision: 3, generationScope: "shortcut" }), context);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: "INVALID_GENERATION_SCOPE" });
  });

  it("reuses frozen chapter evidence for a repeat submission of the same generation request", async () => {
    const resourcePackage = { schemaVersion: 1, id: "package-1", revision: 3, source: { id: "zip-1" },
      documents: {}, draft: emptyResourcePackageDraft(), confirmedAt: "2026-09-12T00:00:00Z" };
    const textbookSelections = [{ revisionId: "a9792d80-1adb-4b94-a879-9b6a0ffc906f", primary: true,
      sectionIds: ["fa6fe992-36b1-42ae-b5bb-05be21162696"] }];
    const evidence = { fingerprint: "frozen-evidence" };
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
    mocks.textbookEvidence.mockResolvedValue(evidence);
    mocks.create.mockImplementation(({ data }) => Promise.resolve(storedJob(data.request, "queued")));
    const body = { resourcePackageId: "package-1", resourcePackageRevision: 3, textbookSelections };

    expect((await POST(request(body), context)).status).toBe(202);
    expect(mocks.textbookEvidence).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      selections: textbookSelections, includeDescendantSections: true,
    }));
    const saved = mocks.create.mock.lastCall?.[0].data.request;
    expect(saved.textbookEvidence).toEqual(evidence);
    mocks.find.mockResolvedValue(storedJob(saved, "running"));

    expect((await POST(request(body), context)).status).toBe(202);
    expect(mocks.textbookEvidence).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("promotes a completed test lesson through the dedicated continuation action", async () => {
    const promotedJob = storedJob({
      courseId: "course-1",
      teacherBrief: "",
      generationScope: "full-course",
    });
    mocks.promote.mockResolvedValue({ designJob: promotedJob, contentJob: { id: "content-1" } });

    const response = await PATCH(patchRequest({ action: "promote-test-lesson" }), context);

    expect(response.status).toBe(202);
    expect(mocks.promote).toHaveBeenCalledWith("course-1");
    expect(await response.json()).toMatchObject({
      job: { requestPreview: { generationScope: "full-course" } },
    });
  });

  it('starts queued trial expansion through the atomic claim when the background worker is disabled', async () => {
    mocks.background.mockReturnValue(false);
    const queued = storedJob({ courseId: 'course-1', generationScope: 'full-course',
      testLessonPlanning: 'first-section-v1' }, 'queued');
    const claimed = { ...queued, status: 'running', executionId: 'expansion-winner' };
    mocks.promote.mockResolvedValue({ designJob: queued, contentJob: { id: 'trial-content' } });
    mocks.claim.mockResolvedValueOnce(claimed).mockResolvedValueOnce(null);
    const responses = await Promise.all([PATCH(patchRequest({ action: 'promote-test-lesson' }), context),
      PATCH(patchRequest({ action: 'promote-test-lesson' }), context)]);
    expect(responses.every((response) => response.status === 202)).toBe(true);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await mocks.after.mock.calls[0][0]();
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith(claimed);
  });

  it("keeps the test lesson unchanged when it is not ready for full-course promotion", async () => {
    mocks.promote.mockRejectedValue(new mocks.TestLessonPromotionError(
      "TEST_LESSON_NOT_COMPLETED",
      "测试小节尚未完整生成",
      409,
    ));

    const response = await PATCH(patchRequest({ action: "promote-test-lesson" }), context);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "TEST_LESSON_NOT_COMPLETED",
      detail: "测试小节尚未完整生成",
    });
  });

  it.each([undefined, 'teaching-animation-v1', 'teaching-animation-v2', 'teaching-animation-v3', 'teaching-animation-v4'] as const)("resumes the same saved request without migrating its animation policy (%s)", async (teachingAnimationPolicy) => {
    const original = {
      courseId: "course-1",
      teacherBrief: "旧课程要求",
      generationModelString: "deepseek:deepseek-v4-flash",
      ...(teachingAnimationPolicy ? { teachingAnimationPolicy } : {}),
    };
    mocks.find.mockResolvedValue(storedJob(original));
    expect((await POST(request({ teacherBrief: "旧课程要求" }), context)).status).toBe(202);
    expect(mocks.replace).not.toHaveBeenCalled();
    const changed = await POST(request({ teacherBrief: "新课程要求" }), context);
    expect(changed.status).toBe(400);
    expect(await changed.json()).toMatchObject({ error: "RESOURCE_PACKAGE_REQUIRED" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it.each([undefined, 'planned-first-pass-v1', 'planned-first-pass-v2', 'planned-ppt-routing-v1'] as const)('keeps the saved authoring version %s on identical design resume', async (teachingAnimationAuthoringVersion) => {
    vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', 'true');
    const original = { courseId: 'course-1', teacherBrief: '保留已保存设计',
      generationModelString: 'deepseek:deepseek-v4-flash', teachingAnimationPolicy: 'teaching-animation-v5',
      ...(teachingAnimationAuthoringVersion ? { teachingAnimationAuthoringVersion } : {}) };
    const saved = storedJob(original, 'failed');
    mocks.find.mockResolvedValue(saved);
    mocks.managedRecover.mockResolvedValue({ ...saved, status: 'queued' });
    const response = await POST(request({ teacherBrief: '保留已保存设计',
      teachingAnimationAuthoringVersion: 'client-contract' }), context);
    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledOnce();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(saved.request).toEqual(original);
    expect(Object.hasOwn(saved.request as object, 'teachingAnimationAuthoringVersion')).toBe(Boolean(teachingAnimationAuthoringVersion));
  });
  it.each([undefined, 'budgeted-concrete-learning-entry-v1'] as const)('preserves saved v70 learning entry %s and absent efficiency pins on identical resume', async learningEntryPolicy => {
    const original = { courseId: 'course-1', teacherBrief: '保留已付费知识规划',
      generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION,
      generationModelString: 'deepseek:deepseek-v4-flash', ...(learningEntryPolicy ? { learningEntryPolicy } : {}) };
    const saved = storedJob(original, 'failed');
    mocks.find.mockResolvedValue(saved);
    mocks.managedRecover.mockResolvedValue({ ...saved, status: 'queued' });
    const response = await POST(request({ teacherBrief: original.teacherBrief, learningEntryPolicy: 'client-contract', sectionLecturePolicy: 'progressive-explanation-v1',
      inputEncodingPolicy: 'lossless-records-v1', generationSchedulingVersion: 'dependency-ready-v1' }), context);
    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledOnce();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(saved.request).not.toHaveProperty('inputEncodingPolicy');
    expect(saved.request).not.toHaveProperty('generationSchedulingVersion');
    expect(saved.request).toEqual(original);
  });

  it.each([undefined, 'image-grounded-guidance-v1'] as const)('preserves saved image guidance %s on identical resume', async imageGuidanceVersion => {
    const original = { courseId: 'course-1', teacherBrief: '保留图与已保存动作',
      generationModelString: 'deepseek:deepseek-v4-flash', ...(imageGuidanceVersion ? { imageGuidanceVersion } : {}) };
    const saved = storedJob(original, 'failed');
    mocks.find.mockResolvedValue(saved);
    mocks.managedRecover.mockResolvedValue({ ...saved, status: 'queued' });
    const response = await POST(request({ teacherBrief: original.teacherBrief, imageGuidanceVersion: 'client-contract' }), context);
    expect(response.status).toBe(202);
    expect(mocks.managedRecover).toHaveBeenCalledOnce();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(saved.request).toEqual(original);
  });
  it.each(["queued", "running", "needs_selection", "failed", "ready"])("refuses old free-form input once a resource package import exists (%s)", async (status) => {
    mocks.find.mockResolvedValue(storedJob({ courseId: "course-1", teacherBrief: "旧课程要求" }, "failed"));
    mocks.packageJob.mockResolvedValue({ id: "import-1", status });
    const response = await POST(request({ teacherBrief: "旧课程要求" }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "RESOURCE_PACKAGE_REQUIRED" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each(['failed', 'cancelled'])('keeps the durable budget in charge of an unchanged %s POST', async (status) => {
    const resourcePackage = { schemaVersion: 1, id: 'package-1', revision: 3,
      source: { id: 'zip-1', fileName: '教学.zip', url: '/private/zip' }, documents: {},
      draft: emptyResourcePackageDraft(), confirmedAt: '2026-09-12T00:00:00Z' };
    const previous = { courseId: 'course-1', teacherBrief: '', generationModelString: 'deepseek:deepseek-v4-flash',
      resourcePackage, referenceMaterials: [], textbookSelections: [], generationScope: 'full-course',
      generationMode: 'standard', generationContractVersion: 3, assessmentMode: 'adaptive',
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false } };
    mocks.find.mockResolvedValue({ ...storedJob(previous, status), version: 31 });
    mocks.resolve.mockResolvedValue({ resourcePackage, referenceMaterials: [] });
    mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', '该资源已用完局部修复预算。'));
    for (let index = 0; index < 2; index += 1) {
      const response = await POST(request({ resourcePackageId: 'package-1', resourcePackageRevision: 3 }), context);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: 'GENERATION_RECOVERY_UNAVAILABLE' });
    }
    expect(mocks.managedRecover).toHaveBeenCalledTimes(2);
    for (const call of mocks.managedRecover.mock.calls) expect(call).toEqual(['design', 'course-1', {
      requestId: 'legacy-post:job-1:31', expectedVersion: 31,
    }, 'teacher-1']);
    expect(mocks.replace).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled(); expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each(['failed', 'cancelled'].flatMap(status => ['recover', 'resume-saved-first-draft']
    .map(action => ({ status, action }))))('keeps budget exhaustion enforced through $status PATCH $action', async ({ status, action }) => {
    mocks.find.mockResolvedValue({ ...storedJob({ courseId: 'course-1' }, status), version: 19 });
    mocks.managedRecover.mockRejectedValue(new mocks.GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', '该资源已用完局部修复预算。'));
    const response = await PATCH(patchRequest({ action, requestId: 'teacher-recovery-command', expectedVersion: 19 }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'GENERATION_RECOVERY_UNAVAILABLE' });
    expect(mocks.managedRecover).toHaveBeenCalledWith('design', 'course-1', action === 'recover'
      ? expect.objectContaining({ requestId: 'teacher-recovery-command', expectedVersion: 19 })
      : { requestId: 'legacy-draft:job-1:19', expectedVersion: 19 }, 'teacher-1');
    expect(mocks.savedResume).not.toHaveBeenCalled(); expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.after).not.toHaveBeenCalled();
  });

});
