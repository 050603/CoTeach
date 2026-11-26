import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import type { CoursePreparationSession, CoursePreparationTurn } from "@prisma/client";
import type { PreparationModelResult } from "./types";
import { preparationGenerationSettingsFixture as generationSettings, preparationPlanFixture, preparationScheduleFixture } from "./fixtures.test-support";
import { preparationMutationSchema } from "./schema";
import * as sourceProjection from '@/lib/course-design/reference-source-context';
import { indexGenerationReferenceDocument } from '@/lib/course-design/reference-source-context';

const mocks = vi.hoisted(() => ({ sessionFind: vi.fn(), sessionCreate: vi.fn(), sessionUpdate: vi.fn(), sessionUpdateMany: vi.fn(), turnCreate: vi.fn(), turnFind: vi.fn(), turnUpdateMany: vi.fn(), owner: vi.fn(), actor: vi.fn(), admin: vi.fn(), running: vi.fn(), load: vi.fn(), save: vi.fn(), model: vi.fn(), refs: vi.fn(), evidence: vi.fn(), revisions: vi.fn(), search: vi.fn() }));
vi.mock("@/lib/platform/access", () => ({ isActiveAdministrator: mocks.admin }));
vi.mock("@/lib/db/client", () => ({ isDatabaseConfigured: () => true, prisma: {
  user: { findUnique: mocks.actor },
  coursePreparationSession: { findUnique: mocks.sessionFind, create: mocks.sessionCreate, update: mocks.sessionUpdate, updateMany: mocks.sessionUpdateMany },
  coursePreparationTurn: { findUnique: mocks.turnFind, create: mocks.turnCreate, updateMany: mocks.turnUpdateMany },
  classroomTemplate: { findUnique: mocks.owner }, generationJob: { findFirst: mocks.running }, textbookRevision: { findMany: mocks.revisions }, $executeRaw: vi.fn(),
} }));
vi.mock("@/lib/db/transaction-retry", () => ({ runMutationTransaction: async (work: (db: unknown) => unknown) => { const { prisma } = await import("@/lib/db/client"); return work(prisma); } }));
vi.mock("@/lib/platform/pbl-template-repository", () => ({ loadPblTemplateCourse: mocks.load, savePblTemplateCourse: mocks.save }));
vi.mock("@/lib/course-design/generation-references", () => ({ resolveGenerationReferenceMaterials: mocks.refs, formatGenerationReferenceContext: () => "", GenerationReferenceError: class extends Error {} }));
vi.mock("@/lib/textbook/course-evidence", () => ({ resolveCourseEvidenceSnapshot: mocks.evidence, CourseEvidenceError: class extends Error {} }));
vi.mock("@/lib/textbook/service", () => ({ searchLibraryTextbookEvidence: mocks.search, createTextbookSearchContext: () => ({ dispose: vi.fn() }) }));
vi.mock("./model", async (original) => ({ ...await original<typeof import("./model")>(), generatePreparationTurn: mocks.model }));
import { isPreparationStillProcessing, loadPreparationSession, resolveConfirmedPreparation, runPreparationTurn, submitPreparationMutation } from "./server";

let row: CoursePreparationSession | null;
let turns: CoursePreparationTurn[];
let course: Course;
const result = (): PreparationModelResult => ({ message: "方案已经明确，可以确认，也可以继续讨论。", plan: preparationPlanFixture(), fieldOrigins: { grade: "teacher-stated", totalMinutes: "teacher-stated", stagePlan: "ai-proposed" }, question: null, readyToConfirm: true, suggestions: ["五阶段时间分配为AI建议，请确认。"] });
const matches = (record: object, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) => {
  const actual = (record as Record<string, unknown>)[key];
  return value instanceof Date && actual instanceof Date ? value.getTime() === actual.getTime() : actual === value;
});
const read = () => row ? structuredClone({ ...row, turns }) : null;
beforeEach(() => {
  vi.resetAllMocks(); row = null; turns = [];
  mocks.admin.mockImplementation(async (id: string) => id === "admin");
  course = { id: "course", status: "draft", content: { resourcePackage: { id: "existing-package", revision: 1 } } } as Course;
  mocks.owner.mockResolvedValue({ ownerId: "teacher", status: "ACTIVE" }); mocks.running.mockResolvedValue(null);
  mocks.load.mockImplementation(async () => course);
  mocks.save.mockImplementation(async (next: Course) => { course = next; return course; });
  mocks.refs.mockResolvedValue([]);
  mocks.search.mockResolvedValue({ hits: [] });
  mocks.revisions.mockResolvedValue([]);
  mocks.sessionFind.mockImplementation(async () => read());
  mocks.sessionCreate.mockImplementation(async ({ data }) => { row = { id: "session", revision: 0, status: "DISCUSSING", error: null, confirmedSnapshot: null, createdAt: new Date(), updatedAt: new Date(), ...data }; return read(); });
  const update = (data: Record<string, unknown>) => {
    const patch = { ...data };
    if (patch.confirmedSnapshot && typeof patch.confirmedSnapshot === "object" && !("sessionId" in patch.confirmedSnapshot)) patch.confirmedSnapshot = null;
    row = { ...row!, ...patch, updatedAt: new Date() } as CoursePreparationSession;
  };
  mocks.sessionUpdate.mockImplementation(async ({ data }) => { update(data); return read(); });
  mocks.sessionUpdateMany.mockImplementation(async ({ where, data }) => { if (!row || !matches(row, where)) return { count: 0 }; update(data); return { count: 1 }; });
  mocks.turnCreate.mockImplementation(async ({ data }) => {
    const turn = { id: `turn-${turns.length + 1}`, status: "PENDING", result: null, error: null, executionId: null, leaseExpiresAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
    turns.push(turn); return structuredClone(turn);
  });
  mocks.turnUpdateMany.mockImplementation(async ({ where, data }) => { let count = 0; turns = turns.map((turn) => { if (!matches(turn, where)) return turn; count++; return { ...turn, ...data, updatedAt: new Date() }; }); return { count }; });
  mocks.turnFind.mockImplementation(async ({ where }) => { const turn = turns.find((turn) => turn.id === where.id); return turn ? { ...structuredClone(turn), session: read() } : null; });
  mocks.model.mockImplementation(async ({ onResponse }) => { const response = result(); await onResponse?.(JSON.stringify(response), "draft-fingerprint"); return response; });
});
async function firstTurn() {
  return submitPreparationMutation("course", "teacher", { revision: 0, requestId: "first", message: "四年级，45分钟，讲授蒸发", generationSettings });
}

describe("durable collaborative preparation", () => {
  it("rejects new model work before queuing a turn for an organization without a model", async () => {
    mocks.actor.mockResolvedValueOnce({ id: "teacher", role: "TEACHER", status: "ACTIVE", organization: { id: "org", aiSettings: {} } });
    await expect(firstTurn()).rejects.toMatchObject({ status: 403, code: "ORGANIZATION_CAPABILITY_DISABLED" });
    expect(mocks.turnCreate).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("requires generation settings before creating a preparation session", async () => {
    await expect(submitPreparationMutation("course", "teacher", { revision: 0, requestId: "first", message: "讲授蒸发" }))
      .rejects.toMatchObject({ code: "PREPARATION_SETTINGS_REQUIRED", status: 400 });
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.turnCreate).not.toHaveBeenCalled();
  });

  it("uses relevant books from the first discussion, keeps the strongest once, and confirms the same references", async () => {
    const primary = { revisionId: "main-book", primary: true, sectionIds: [] };
    const supplemental = { revisionId: "other-book", primary: false, sectionIds: [] };
    mocks.search.mockResolvedValue({ hits: [
      { revisionId: "noise", title: "学生", content: "学生学会阅读。", lexicalRank: 1, semanticRank: null },
      { revisionId: primary.revisionId, title: "蒸发", content: "蒸发发生在液体表面。", lexicalRank: 2, semanticRank: null },
      { revisionId: primary.revisionId, title: "蒸发", content: "蒸发的生活例子。", lexicalRank: 3, semanticRank: null },
      { revisionId: supplemental.revisionId, title: "汽化", content: "从液态变成气态。", lexicalRank: null, semanticRank: 1 },
    ] });
    mocks.revisions.mockResolvedValue([
      { id: supplemental.revisionId, status: "WAITING_EMBEDDING", textbook: { status: "ACTIVE", title: "物态变化" }, sections: [] },
      { id: primary.revisionId, status: "READY", textbook: { status: "ACTIVE", title: "小学科学" }, sections: [] },
    ]);
    const first = await firstTurn();
    expect(mocks.search).not.toHaveBeenCalled();
    await runPreparationTurn(first.turnId!);
    expect(mocks.search).toHaveBeenCalledWith(expect.objectContaining({ query: expect.stringContaining("蒸发"), maxSemanticDistance: 0.4 }));
    expect(mocks.evidence).toHaveBeenCalledWith(expect.objectContaining({ selections: [primary, supplemental] }));
    expect(mocks.model.mock.calls[0][0].sourceContext).toContain("系统按课程需求匹配的教材");
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({
      textbookSelections: [], resolvedTextbooks: [{ ...primary, title: "小学科学" }, { ...supplemental, title: "物态变化" }],
    });
    const next = await submitPreparationMutation("course", "teacher", { revision: 1, requestId: "continue", message: "补充一个案例", textbookSelections: [] });
    await runPreparationTurn(next.turnId!);
    expect(mocks.search).toHaveBeenCalledTimes(1);
    const confirmed = await submitPreparationMutation("course", "teacher", { revision: 2, requestId: "confirm", action: "confirm", textbookSelections: [] });
    expect(confirmed.session.confirmed?.textbookSelections).toEqual([primary, supplemental]);
    expect((await resolveConfirmedPreparation("course", "session", 3, "teacher")).textbookSelections).toEqual([primary, supplemental]);
  });

  it("honors teacher-selected versions and chapters before answering without a library-wide match", async () => {
    const textbookSelections = [{ revisionId: "teacher-book", primary: true, sectionIds: ["selected-chapter"] }];
    mocks.revisions.mockResolvedValue([{ id: "teacher-book", textbook: { title: "指定教材" } }]);
    const first = await submitPreparationMutation("course", "teacher", { revision: 0, requestId: "chosen", message: "讲授蒸发", generationSettings, textbookSelections });
    await runPreparationTurn(first.turnId!);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.evidence).toHaveBeenCalledWith(expect.objectContaining({ selections: textbookSelections }));
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({ textbookSelections, resolvedTextbooks: [{ ...textbookSelections[0], title: "指定教材" }] });
  });

  it("continues with no textbook when only incidental keyword matches are found", async () => {
    mocks.search.mockResolvedValue({ hits: [{ revisionId: "unrelated", title: "四年级", content: "每节课持续45分钟。", lexicalRank: 1, semanticRank: null }] });
    const first = await firstTurn();
    await runPreparationTurn(first.turnId!);
    expect(mocks.evidence).not.toHaveBeenCalled();
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({ status: "ready", resolvedTextbooks: [] });
  });

  it("skips retrieval for legacy materials whose saved rendering uses the original text", async () => {
    const project = vi.spyOn(sourceProjection, "projectGenerationReferenceMaterials");
    try {
      mocks.refs.mockResolvedValue([{ id: "legacy", fileName: "lesson.txt", content: "教师资料", mimeType: "text/plain" }]);
      const submitted = await firstTurn();
      await runPreparationTurn(submitted.turnId!);
      expect(mocks.model).toHaveBeenCalledOnce();
      expect(project).not.toHaveBeenCalled();
    } finally {
      project.mockRestore();
    }
  });

  it('retrieves complete uploaded source sections from the teacher goals instead of sending the whole file', async () => {
    const content = `${Array.from({ length: 80 }, (_, i) => `# 光学${i}\n${'光的反射遵循规律。'.repeat(80)}`).join('\n')}\n# 蒸发\n蒸发发生在液体表面。\n条件是分子能够离开表面。\n案例：湿布变干。`;
    mocks.refs.mockResolvedValue([{ id: 'upload', fileName: 'reference.md', mimeType: 'text/markdown', content,
      sourceDocument: indexGenerationReferenceDocument('upload', content) }]);
    const submitted = await firstTurn();
    await runPreparationTurn(submitted.turnId!);
    const sourceContext = mocks.model.mock.calls[0]![0].sourceContext as string;
    expect(sourceContext).toContain('蒸发发生在液体表面');
    expect(sourceContext).toContain('条件是分子能够离开表面');
    expect(sourceContext).toContain('案例：湿布变干');
    expect(sourceContext).not.toContain('光的反射遵循规律');
    expect(sourceContext).toContain('sourceBlockIds');
    expect(sourceContext).toContain('"omittedBlockCount":160');
    expect(mocks.model).toHaveBeenCalledTimes(1);
  });

  it("lets administrators prepare and confirm another teacher course under their own identity", async () => {
    const submitted = await submitPreparationMutation("course", "admin", { revision: 0, requestId: "admin-answer", message: "继续教师的原课程", generationSettings });
    expect(row?.ownerId).toBe("teacher");
    expect(turns[0].request).toMatchObject({ actorId: "admin" });
    await runPreparationTurn(submitted.turnId!);
    expect(mocks.refs).toHaveBeenCalledWith(expect.objectContaining({ courseId: "course", uploadedById: "admin" }));
    expect(await loadPreparationSession("course", "stranger")).toBeNull();
    expect(await loadPreparationSession("course", "admin")).toMatchObject({ status: "ready" });
    const confirmed = await submitPreparationMutation("course", "admin", { revision: 1, requestId: "admin-confirm", action: "confirm" });
    expect(confirmed.session.confirmed).toMatchObject({ confirmedBy: "admin" });
    expect(mocks.save).toHaveBeenLastCalledWith(expect.anything(), "admin", expect.anything());
    await expect(resolveConfirmedPreparation("course", "session", 2, "admin")).resolves.toMatchObject({ confirmedBy: "admin" });
  });
  it("rejects request identifier replay from a different authorized actor", async () => {
    await firstTurn();
    await expect(submitPreparationMutation("course", "admin", { revision: 0, requestId: "first", message: "四年级，45分钟，讲授蒸发" }))
      .rejects.toMatchObject({ code: "PREPARATION_REQUEST_CONFLICT" });
  });
  it("persists the original answer before model work and restores it after leaving", async () => {
    const submitted = await firstTurn();
    expect(submitted.session).toMatchObject({ revision: 1, status: "processing", generationSettings, turns: [{ role: "user", content: "四年级，45分钟，讲授蒸发" }] });
    expect(mocks.model).not.toHaveBeenCalled();
    expect((await loadPreparationSession("course", "teacher"))?.turns[0].content).toContain("45分钟");
    expect(course.content.preparationSource).toBe("collaborative-preparation");
    expect(course.content.resourcePackage?.id).toBe("existing-package");
    await runPreparationTurn(submitted.turnId!);
    const saved = await loadPreparationSession("course", "teacher");
    expect(saved).toMatchObject({ status: "ready", generationSettings, readyToConfirm: true, plan: { totalMinutes: 45 } });
    expect(saved?.turns).toHaveLength(2);
    expect(turns[0].result).toHaveProperty("rawResponse");
  });
  it("deduplicates retries of the same request and rejects reuse for another answer", async () => {
    const first = await firstTurn();
    const duplicate = await firstTurn();
    expect(duplicate.turnId).toBe(first.turnId); expect(turns).toHaveLength(1);
    await expect(submitPreparationMutation("course", "teacher", { revision: 0, requestId: "first", message: "另一门课程" })).rejects.toMatchObject({ code: "PREPARATION_REQUEST_CONFLICT" });
    await runPreparationTurn(first.turnId!); await runPreparationTurn(first.turnId!);
    expect(mocks.model).toHaveBeenCalledTimes(1);
  });
  it("prevents concurrent stale answers and changes during a generation job", async () => {
    await firstTurn();
    await expect(submitPreparationMutation("course", "teacher", { revision: 0, requestId: "second", message: "改成高中" })).rejects.toMatchObject({ code: "PREPARATION_REVISION_CONFLICT" });
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "second", message: "改成高中" })).rejects.toMatchObject({ code: "PREPARATION_BUSY" });
    await runPreparationTurn(turns[0].id);
    mocks.running.mockResolvedValue({ id: "generation" });
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "confirm", action: "confirm" })).rejects.toMatchObject({ code: "PREPARATION_GENERATION_RUNNING" });
  });
  it("confirms a revision-bound snapshot, then invalidates it on a new answer", async () => {
    const first = await firstTurn(); await runPreparationTurn(first.turnId!);
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "new-settings", message: "继续讨论",
      generationSettings: { ...generationSettings, generationScope: "full-course" } })).rejects.toMatchObject({ code: "PREPARATION_SETTINGS_LOCKED" });
    const confirmed = await submitPreparationMutation("course", "teacher", { revision: 1, requestId: "confirm", action: "confirm" });
    expect(confirmed.session.confirmed).toMatchObject({ sessionId: "session", revision: 2, confirmedBy: "teacher", generationSettings, plan: { totalMinutes: 45 } });
    expect(await resolveConfirmedPreparation("course", "session", 2, "teacher")).toEqual(confirmed.session.confirmed);
    await expect(resolveConfirmedPreparation("course", "session", 1, "teacher")).rejects.toMatchObject({ code: "PREPARATION_REVISION_CONFLICT" });
    const revised = await submitPreparationMutation("course", "teacher", { revision: 2, requestId: "change", action: "revise", message: "保留实验，改为两课时" });
    expect(revised.session.generationSettings).toEqual(generationSettings);
    expect(course.content.confirmedPreparation).toBeUndefined();
    expect(course.content.resourcePackage?.id).toBe("existing-package");
    await expect(resolveConfirmedPreparation("course", "session", 2, "teacher")).rejects.toMatchObject({ code: "PREPARATION_CONFIRMATION_REQUIRED" });
  });
  it("freezes the selected stages, two lecture budgets and teaching priorities for generation", async () => {
    const plan = preparationScheduleFixture();
    plan.teachingHighlights = ["常温蒸发：结合观察说明蒸发在液体表面发生。"];
    plan.teachingDifficulties = ["影响蒸发快慢的因素：用控制变量区分不同条件的影响。"];
    mocks.model.mockResolvedValueOnce({ ...result(), plan, suggestions: [] });
    const first = await submitPreparationMutation("course", "teacher", {
      revision: 0, requestId: "teacher-schedule", message: "只安排启动和讲授，启动10分钟，讲授按60分钟和30分钟分两段。", generationSettings,
    });
    await runPreparationTurn(first.turnId!);
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({ plan, status: "ready" });
    const { session } = await submitPreparationMutation("course", "teacher", { revision: 1, requestId: "confirm-schedule", action: "confirm" });
    expect(session.confirmed?.plan).toEqual(plan);
    await expect(resolveConfirmedPreparation("course", "session", 2, "teacher")).resolves.toEqual(session.confirmed);
  });
  it("reframes a saved unsupported question and lets the teacher resume without losing the discussion", async () => {
    const first = await firstTurn();
    const legacy = result();
    legacy.plan.stagePlan!.stages[2].requirements = "全班同步短实验，学生现场领取实验器材。";
    legacy.question = { id: "station", prompt: "选择班级的小组组织形式", options: [
      { id: "physical", label: "全班同步短实验", description: "使用实物" },
      { id: "groups", label: "小组三轮换站", description: "每组轮流到实验台" },
    ] };
    mocks.model.mockResolvedValueOnce(legacy);
    await runPreparationTurn(first.turnId!);
    mocks.model.mockClear();

    const saved = await loadPreparationSession("course", "teacher");
    expect(saved).toMatchObject({ status: "discussing", readyToConfirm: false, currentQuestion: { id: "screen-experiment" } });
    expect(saved?.turns.at(-1)?.question).toEqual(legacy.question);
    expect(saved?.plan).toEqual(legacy.plan);
    expect(mocks.model).not.toHaveBeenCalled();
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "stale-choice", selectedOptionId: "groups" }))
      .rejects.toMatchObject({ code: "PREPARATION_QUESTION_CHANGED" });
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "stale-confirm", action: "confirm" }))
      .rejects.toMatchObject({ code: "PREPARATION_CLASSROOM_ADAPTATION_REQUIRED" });
    const next = await submitPreparationMutation("course", "teacher", { revision: 1, requestId: "screen-choice", selectedOptionId: "compare-results" });
    expect(next.session.turns.at(-1)?.content).toContain("并排比较实验材料");
    await runPreparationTurn(next.turnId!);
    const confirmed = await submitPreparationMutation("course", "teacher", { revision: 2, requestId: "confirm-screen-plan", action: "confirm" });
    expect(confirmed.session.confirmed?.plan).toEqual(preparationPlanFixture());
  });
  it("keeps the previous plan and original answer on failure and retries without duplicating teacher turns", async () => {
    const first = await firstTurn(); await runPreparationTurn(first.turnId!);
    const change = await submitPreparationMutation("course", "teacher", { revision: 1, requestId: "change", action: "revise", message: "希望增加生活案例" });
    mocks.model.mockImplementationOnce(async ({ onResponse }) => { await onResponse("invalid json"); throw new Error("invalid output"); });
    await runPreparationTurn(change.turnId!);
    const failed = await loadPreparationSession("course", "teacher");
    expect(failed).toMatchObject({ status: "failed", plan: { totalMinutes: 45 } });
    expect(failed?.turns.at(-1)?.content).toBe("希望增加生活案例");
    expect(turns.at(-1)?.result).toMatchObject({ rawResponse: "invalid json", diagnostic: { message: "invalid output" } });
    const retry = await submitPreparationMutation("course", "teacher", { revision: 2, requestId: "retry", action: "retry" });
    await runPreparationTurn(retry.turnId!);
    const replay = await loadPreparationSession("course", "teacher");
    expect(replay?.turns.filter((turn) => turn.role === "user")).toHaveLength(2);
    expect(replay).toMatchObject({ status: "failed", retryRequiresGeneration: true });
    expect(mocks.model).toHaveBeenCalledTimes(2);
  });
  it("checks a processing revision using only the owner and current lease, including old turns without a lease", async () => {
    mocks.sessionFind.mockResolvedValue({ ownerId: "teacher" });
    expect(await isPreparationStillProcessing("course", "stranger", "session", 3)).toBe(false);
    expect(await isPreparationStillProcessing("course", "admin", "session", 3)).toBe(true);
    expect(await isPreparationStillProcessing("course", "teacher", "session", 3)).toBe(true);
    const { where, select, include } = mocks.sessionFind.mock.calls[0][0];
    expect(select).toEqual({ ownerId: true });
    expect(include).toBeUndefined();
    expect(where).toMatchObject({ templateId: "course", id: "session", revision: 3, status: "PROCESSING", turns: { none: {
      status: { in: ["PENDING", "RUNNING"] }, revision: 3,
    } } });
    const [leased, legacy] = where.turns.none.OR;
    expect(legacy.leaseExpiresAt).toBeNull();
    expect(leased.leaseExpiresAt.lt.getTime() - legacy.createdAt.lt.getTime()).toBe(60_000);
    expect(mocks.model).not.toHaveBeenCalled();
  });
  it("marks an expired execution retryable without issuing a model call", async () => {
    await firstTurn(); turns[0].leaseExpiresAt = new Date(0);
    expect((await loadPreparationSession("course", "teacher"))?.status).toBe("failed");
    expect(mocks.model).not.toHaveBeenCalled();
  });
  it("revalidates frozen sources and recovers both paid responses after an interrupted completion", async () => {
    const first = await firstTurn();
    mocks.model.mockImplementationOnce(async ({ onResponse, onRepairResponse }) => {
      await onResponse(JSON.stringify(result()), "main");
      await onRepairResponse('{"activities":{}}', "repair");
      throw new Error("interrupted completion");
    });
    await runPreparationTurn(first.turnId!);
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({ status: "failed", retryRequiresGeneration: false });
    const retry = await submitPreparationMutation("course", "teacher", { revision: 1, requestId: "retry", action: "retry" });
    mocks.model.mockImplementationOnce(async ({ saved }) => {
      expect(saved).toEqual({ draft: { rawResponse: JSON.stringify(result()), fingerprint: "main" },
        repair: { rawResponse: '{"activities":{}}', fingerprint: "repair" } });
      return JSON.parse(saved.draft.rawResponse);
    });
    await runPreparationTurn(retry.turnId!);
    expect(mocks.search).toHaveBeenCalledTimes(1);
    expect(mocks.refs).toHaveBeenCalledTimes(2);
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({ status: "ready", plan: result().plan });
  });
  it("requires an explicit new response after a saved attachment changes", async () => {
    const first = await submitPreparationMutation("course", "teacher", { revision: 0, requestId: "first", message: "讲授蒸发", generationSettings, referenceIds: ["ref"] });
    const reference = { id: "ref", fileName: "example.md", mimeType: "text/markdown", content: "旧材料" };
    mocks.refs.mockResolvedValue([reference]);
    mocks.model.mockImplementationOnce(async ({ onResponse }) => { await onResponse(JSON.stringify(result()), "main"); throw new Error("interrupted"); });
    await runPreparationTurn(first.turnId!);
    mocks.refs.mockResolvedValue([{ ...reference, content: "新材料" }]);
    const retry = await submitPreparationMutation("course", "teacher", { revision: 1, requestId: "retry", action: "retry" });
    await runPreparationTurn(retry.turnId!);
    expect(mocks.model).toHaveBeenCalledTimes(1);
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({ status: "failed", retryRequiresGeneration: true });
    const fresh = await submitPreparationMutation("course", "teacher", { revision: 2, requestId: "new", action: "regenerate" });
    await runPreparationTurn(fresh.turnId!);
    expect(mocks.model).toHaveBeenCalledTimes(2);
    expect(mocks.model.mock.calls.at(-1)![0].saved).toBeUndefined();
    expect(await loadPreparationSession("course", "teacher")).toMatchObject({ status: "ready" });
  });
  it("checks teacher ownership and refuses a changed source set at confirmation", async () => {
    mocks.owner.mockResolvedValueOnce({ ownerId: "other", status: "ACTIVE" });
    await expect(firstTurn()).rejects.toMatchObject({ status: 404 });
    const first = await firstTurn(); await runPreparationTurn(first.turnId!);
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "confirm", action: "confirm", referenceIds: ["new-upload"] })).rejects.toMatchObject({ code: "PREPARATION_SOURCES_CHANGED" });
    await expect(resolveConfirmedPreparation("course", "session", 1, "other")).rejects.toMatchObject({ status: 404 });
  });
  it("confirms the same textbook after JSONB key ordering and request-schema projection without repeating retrieval", async () => {
    const first = await firstTurn(); await runPreparationTurn(first.turnId!);
    const state = row!.state as unknown as { textbookSelections: Array<{ revisionId: string; primary: boolean; sectionIds: string[] }> };
    const revisionId = "b0f10612-a5eb-40d7-a00f-bbb448392972";
    const sectionId = "2f1755b7-b8e3-57b8-b458-2dc2f11c464a";
    // PostgreSQL JSONB returned primary before revisionId in the real acceptance run.
    state.textbookSelections = JSON.parse(JSON.stringify([{ primary: true, revisionId, sectionIds: [sectionId] }]));
    mocks.revisions.mockResolvedValue([{ id: revisionId, status: "READY", textbook: { status: "ACTIVE" }, sections: [{ id: sectionId }] }]);
    const input = preparationMutationSchema.parse({ revision: 1, requestId: "confirm", action: "confirm", referenceIds: [], textbookSelections: state.textbookSelections });
    expect(Object.keys(state.textbookSelections[0])).not.toEqual(Object.keys(input.textbookSelections![0]));
    await submitPreparationMutation("course", "teacher", input);
    const confirmedRevision = row!.revision;
    await submitPreparationMutation("course", "teacher", input);
    expect(row!.revision).toBe(confirmedRevision);
    expect(mocks.evidence).not.toHaveBeenCalled();
    expect(course.content.confirmedPreparation?.textbookSelections[0].revisionId).toBe(revisionId);
    expect(course.content.confirmedPreparation?.textbookSelections[0].sectionIds).toEqual([sectionId]);
  });
  it("still rejects a real textbook scope change rather than treating key normalization as a new confirmation", async () => {
    const first = await firstTurn(); await runPreparationTurn(first.turnId!);
    const state = row!.state as unknown as { textbookSelections: Array<{ revisionId: string; primary: boolean; sectionIds: string[] }> };
    state.textbookSelections = [{ primary: true, revisionId: "revision", sectionIds: ["section"] }];
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "confirm", action: "confirm", textbookSelections: [{ revisionId: "revision", primary: true, sectionIds: ["different-section"] }] })).rejects.toMatchObject({ code: "PREPARATION_SOURCES_CHANGED" });
  });
  it("compares attachment and section sets and normalizes missing nonprimary metadata", async () => {
    const first = await firstTurn(); await runPreparationTurn(first.turnId!);
    const state = row!.state as unknown as { referenceIds: string[]; textbookSelections: Array<{ revisionId: string; primary?: boolean; sectionIds: string[] }> };
    state.referenceIds = ["a", "b"];
    state.textbookSelections = [{ primary: true, revisionId: "primary", sectionIds: ["s1", "s2"] }, { revisionId: "secondary", sectionIds: [] }];
    mocks.revisions.mockResolvedValue([
      { id: "primary", status: "READY", textbook: { status: "ACTIVE" }, sections: [{ id: "s1" }, { id: "s2" }] },
      { id: "secondary", status: "READY", textbook: { status: "ACTIVE" }, sections: [] },
    ]);
    await expect(submitPreparationMutation("course", "teacher", { revision: 1, requestId: "confirm", action: "confirm", referenceIds: ["b", "a", "a"], textbookSelections: [{ revisionId: "secondary", primary: false, sectionIds: [] }, { revisionId: "primary", primary: true, sectionIds: ["s2", "s1", "s1"] }] })).resolves.toMatchObject({ session: { status: "confirmed" } });
  });
});
