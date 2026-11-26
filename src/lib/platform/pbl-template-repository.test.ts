import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), template: vi.fn(), findVersion: vi.fn(), createTemplate: vi.fn(), updateTemplate: vi.fn(), createVersion: vi.fn(), updateVersion: vi.fn(), files: vi.fn(), transaction: vi.fn(), lock: vi.fn(), readClassroom: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/lib/openmaic/server/classroom-storage", () => ({ readClassroom: mocks.readClassroom, isValidClassroomId: (value: string) => Boolean(value) }));
import { createPblTemplateCourse, encodePblTemplate } from "./pbl-template";
import { getPblTemplatePublicationState, getPblTemplateVersionHistory, restorePblTemplateVersion, savePblTemplateCourse } from "./pbl-template-repository";
const now = new Date("2026-09-01T00:00:00Z");
const course = createPblTemplateCourse("template", { name: "Original" });
function template(status = "DRAFT") { return { id: "template", ownerId: "teacher", status: "ACTIVE", createdAt: now, updatedAt: now, versions: [{ id: "v1", version: 1, status, snapshot: encodePblTemplate(course) }] }; }
beforeAll(async () => {
  // Load the real publication guard before timing persistence behavior.
  await import("@/lib/course-quality-review/review-service");
}, 30_000);
beforeEach(() => {
  vi.resetAllMocks(); mocks.user.mockResolvedValue({role: "TEACHER", status: "ACTIVE"}); mocks.template.mockResolvedValue(template()); mocks.files.mockResolvedValue([]); mocks.readClassroom.mockResolvedValue({ id: "classroom" });
  mocks.transaction.mockImplementation((fn) => fn({
    $executeRaw: mocks.lock, user: { findUnique: mocks.user }, classroomTemplate: { findUnique: mocks.template, create: mocks.createTemplate, update: mocks.updateTemplate },
    classroomTemplateVersion: { findUnique: mocks.findVersion, create: mocks.createVersion, update: mocks.updateVersion }, fileAsset: { findMany: mocks.files },
  }));
});
describe("V2 PBL template persistence", () => {
  it("reports the immutable published version separately from the editable draft", async () => {
    const state = await getPblTemplatePublicationState("template", {
      classroomTemplate: {
        findUnique: vi.fn().mockResolvedValue({
          versions: [
            { version: 3, status: "DRAFT" },
            { version: 2, status: "PUBLISHED" },
          ],
        }),
      },
    } as never);
    expect(state).toEqual({ latestVersion: 3, publishedVersion: 2, draftVersion: 3 });
  });

  it("uses the immutable published snapshot as the source of a new editable draft", async () => {
    mocks.template.mockResolvedValue(template("PUBLISHED"));
    await savePblTemplateCourse({ ...course, name: "Revised", version: now.getTime(), status: "ready" }, "teacher");
    expect(mocks.updateVersion).not.toHaveBeenCalled();
    expect(mocks.createVersion).toHaveBeenCalledWith({ data: expect.objectContaining({ templateId: "template", version: 2, status: "DRAFT", snapshot: expect.objectContaining({ design: expect.objectContaining({ name: "Revised" }) }) }) });
  });
  it("saves a monitoring default into a new draft while preserving the published classroom source", async () => {
    const published = template("PUBLISHED");
    mocks.template.mockResolvedValue(published);
    await savePblTemplateCourse({ ...course, version: now.getTime(), status: "ready",
      pblConfig: { ...course.pblConfig!, documentPasteMonitoringEnabled: true } }, "teacher");
    expect(mocks.updateVersion).not.toHaveBeenCalled();
    expect(mocks.createVersion).toHaveBeenCalledWith({ data: expect.objectContaining({ status: "DRAFT", version: 2,
      snapshot: expect.objectContaining({ design: expect.objectContaining({ pblConfig: expect.objectContaining({ documentPasteMonitoringEnabled: true }) }) }),
    }) });
    expect(published.versions[0].snapshot.design.pblConfig?.documentPasteMonitoringEnabled).toBe(false);
  });
  it("publishes a draft without mutating any previous version", async () => {
    await savePblTemplateCourse({ ...course, version: now.getTime(), status: "ready" }, "teacher");
    expect(mocks.updateVersion).toHaveBeenCalledWith({ where: { id: "v1" }, data: expect.objectContaining({ status: "PUBLISHED" }) });
    expect(mocks.createVersion).not.toHaveBeenCalled();
  });
  it("rejects stale authoring writes before touching the template", async () => {
    await expect(savePblTemplateCourse({ ...course, version: now.getTime() - 1 }, "teacher")).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(mocks.updateTemplate).not.toHaveBeenCalled();
  });
  it("requires ownership of the template and referenced upload assets", async () => {
    await expect(savePblTemplateCourse(course, "other")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(savePblTemplateCourse({ ...course, resources: [{ id: "foreign", title: "Private file", type: "PDF", size: "1 MB", downloadedBy: [] }] }, "teacher")).rejects.toMatchObject({ code: "INVALID_TEMPLATE_RESOURCE" });
    expect(mocks.files).toHaveBeenCalledWith({ where: { id: { in: ["foreign"] }, OR: expect.arrayContaining([{ uploadedById: "teacher" }, { regenerationRecipe: { path: ["courseId"], equals: "template" } }]), deletedAt: null }, select: { id: true } });
  });
  it("preserves published version identity on a content-identical save", async () => {
    const snapshot = JSON.parse(JSON.stringify(encodePblTemplate(course)));
    mocks.template.mockResolvedValue({ ...template("PUBLISHED"), versions: [{ ...template("PUBLISHED").versions[0], snapshot }] });
    await savePblTemplateCourse(course, "teacher");
    expect(mocks.updateVersion).not.toHaveBeenCalled(); expect(mocks.createVersion).not.toHaveBeenCalled();
  });

  it("queues newly saved classroom questions before publication without reading resources inside the transaction", async () => {
    const generated = { ...course, aiLearningClassroomId: "classroom", content: { ...course.content,
      knowledgeLectureSections: [{ id: "section", quizOutlineId: "quiz", knowledgePointIds: ["kp"], title: "概念", order: 0, sceneOutlineIds: [], estimatedMinutes: 1 }],
      knowledgePoints: [{ id: "kp", name: "概念", description: "" }],
      teacherReviewVersion: { classroomId: "classroom", classroomRevision: 1, generationPolicyVersion: "test", generatedAt: now.toISOString() },
    } };
    await savePblTemplateCourse(generated, "teacher");
    const queued = mocks.lock.mock.calls.filter(call => call[0].join("").includes('INSERT INTO "KnowledgeExplanationWarmup"'));
    expect(queued).toHaveLength(1);
    expect(JSON.parse(queued[0][3])).toMatchObject({ classroomId: "classroom", classroomRevision: 1 });
    expect(mocks.readClassroom).not.toHaveBeenCalled();
  });

  it("reuses a receipt for unrelated saves and changes it when an adopted question revision changes", async () => {
    const generated = { ...course, aiLearningClassroomId: "classroom", content: { ...course.content,
      knowledgeLectureSections: [{ id: "section", quizOutlineId: "quiz", knowledgePointIds: [], title: "概念", order: 0, sceneOutlineIds: [], estimatedMinutes: 1 }],
      teacherReviewVersion: { classroomId: "classroom", classroomRevision: 1, generationPolicyVersion: "test", generatedAt: now.toISOString() },
    } };
    await savePblTemplateCourse(generated, "teacher");
    await savePblTemplateCourse({ ...generated, name: "只更新标题" }, "teacher");
    await savePblTemplateCourse({ ...generated, content: { ...generated.content,
      teacherReviewVersion: { ...generated.content.teacherReviewVersion, classroomRevision: 2 },
    } }, "teacher");
    const ids = mocks.lock.mock.calls.filter(call => call[0].join("").includes('INSERT INTO "KnowledgeExplanationWarmup"')).map(call => call[1]);
    expect(ids[0]).toBe(ids[1]); expect(ids[2]).not.toBe(ids[0]);
  });

  it("lists immutable versions with their own pages and measured audio", async () => {
    const historical = createPblTemplateCourse("template", {
      name: "旧版课程",
      aiLearningClassroomId: "classroom",
      content: {
        ...course.content,
        teachingTimingAudit: { schemaVersion: 1, totalBudgetSec: 1200, plannedSubstantiveTeachingSec: 900, plannedAssessmentSec: 100, plannedLearnerActivitySec: 200,
          substantiveTeachingDurationSec: 430, assessmentAudioDurationSec: 70, narrationDurationSource: "actual-audio", measuredSegmentCount: 2,
          narrationSegmentCount: 2, complete: true, substantiveTeachingRatio: 0.5, teachingRatioValid: true, generatedAt: now.toISOString() },
      },
    });
    const current = createPblTemplateCourse("template", { name: "当前草稿" });
    const database = { $queryRaw: vi.fn().mockResolvedValue([
      { version: 2, status: "DRAFT", updatedAt: now, createdAt: now, snapshot: encodePblTemplate(current), selected: false, pageCount: 3, resourceCount: 2 },
      { version: 1, status: "PUBLISHED", updatedAt: now, createdAt: now, snapshot: encodePblTemplate(historical), selected: true, pageCount: 2, resourceCount: 1 },
    ]) } as never;
    const result = await getPblTemplateVersionHistory("template", 1, database);
    expect(result.versions.map(({ version, pageCount, resourceCount }) => [version, pageCount, resourceCount])).toEqual([[2, 3, 2], [1, 2, 1]]);
    expect(result.selected).toMatchObject({ name: "旧版课程", classroomId: "classroom", measuredSpeechSeconds: 500, classroomAvailable: true });
    expect(mocks.readClassroom).toHaveBeenCalledWith("classroom");
  });

  it("restores a published snapshot as a new draft and keeps the current draft immutable", async () => {
    const current = createPblTemplateCourse("template", { name: "当前草稿" });
    const old = createPblTemplateCourse("template", { name: "旧版课程", aiLearningClassroomId: "classroom",
      content: { ...course.content, teacherReview: { signature: "old-signature" } as never } });
    mocks.template.mockResolvedValue({ ...template(), versions: [{ id: "v2", version: 2, status: "DRAFT", snapshot: encodePblTemplate(current) }] });
    mocks.findVersion.mockResolvedValue({ id: "v1", version: 1, status: "PUBLISHED", snapshot: encodePblTemplate(old), mediaRefs: null });
    const result = await restorePblTemplateVersion("template", "teacher", 1, now.getTime());
    expect(mocks.updateVersion).toHaveBeenCalledWith({ where: { id: "v2" }, data: { status: "SUPERSEDED" } });
    expect(mocks.createVersion).toHaveBeenCalledWith({ data: expect.objectContaining({ templateId: "template", version: 3, status: "DRAFT", snapshot: expect.objectContaining({ design: expect.objectContaining({ name: "旧版课程", content: expect.not.objectContaining({ teacherReview: expect.anything() }) }) }) }) });
    expect(mocks.updateTemplate).toHaveBeenCalledWith({ where: { id: "template" }, data: expect.objectContaining({ title: "旧版课程" }) });
    expect(result.version).toBe(3);
  });

  it("rejects a stale restore before changing any version", async () => {
    await expect(restorePblTemplateVersion("template", "teacher", 1, now.getTime() - 1)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(mocks.updateVersion).not.toHaveBeenCalled();
    expect(mocks.createVersion).not.toHaveBeenCalled();
  });

  it("refuses to restore when the historical classroom file is missing", async () => {
    const old = createPblTemplateCourse("template", { name: "旧版", aiLearningClassroomId: "classroom" });
    mocks.template.mockResolvedValue({ ...template("PUBLISHED"), versions: [{ id: "v2", version: 2, status: "PUBLISHED" }] });
    mocks.findVersion.mockResolvedValue({ id: "v1", version: 1, status: "PUBLISHED", snapshot: encodePblTemplate(old) });
    mocks.readClassroom.mockResolvedValue(null);
    await expect(restorePblTemplateVersion("template", "teacher", 1, now.getTime())).rejects.toMatchObject({ code: "MISSING_VERSION_CLASSROOM" });
    expect(mocks.createVersion).not.toHaveBeenCalled();
  });
});

describe('administrator template persistence', () => {
  it('updates a foreign course without transferring ownership and retains stale-version rejection', async () => {
    mocks.user.mockResolvedValue({ role: 'ADMIN', status: 'ACTIVE' });
    await savePblTemplateCourse({ ...course, name: 'Admin edit', version: now.getTime(), status: 'draft' }, 'admin');
    expect(mocks.updateTemplate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title: 'Admin edit' }) }));
    expect(mocks.updateTemplate.mock.calls[0][0].data).not.toHaveProperty('ownerId');
    await expect(savePblTemplateCourse({ ...course, version: now.getTime() - 1 }, 'admin')).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('denies a disabled former administrator', async () => {
    mocks.user.mockResolvedValue({ role: 'ADMIN', status: 'DISABLED' });
    await expect(savePblTemplateCourse(course, 'admin')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.updateTemplate).not.toHaveBeenCalled();
  });
});
