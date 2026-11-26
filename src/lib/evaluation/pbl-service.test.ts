import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";
import { DEFAULT_PBL_RUBRIC, emptyPblAnswers, type PblEvaluationRecord } from "./pbl-contract";
const mocks = vi.hoisted(() => ({ user: vi.fn(), template: vi.fn(), instance: vi.fn(), teacher: vi.fn(), rows: vi.fn(), find: vi.fn(), create: vi.fn(), update: vi.fn(), upsert: vi.fn(), assignments: vi.fn(), assignment: vi.fn(), assign: vi.fn(), cancel: vi.fn(), versions: vi.fn(), reports: vi.fn(), report: vi.fn(), receipt: vi.fn(), event: vi.fn(), instanceUpdate: vi.fn(), participantUpdate: vi.fn(), presenters: vi.fn() }));
const db = vi.hoisted(() => ({ $executeRaw: vi.fn(), $queryRaw: vi.fn(), classroomInstance: { findUnique: mocks.instance, update: mocks.instanceUpdate }, courseTeacher: { findFirst: mocks.teacher },
  evaluation: { findMany: mocks.rows, findUnique: mocks.find, findFirst: mocks.find, create: mocks.create, update: mocks.update, upsert: mocks.upsert },
  peerReviewAssignment: { findMany: mocks.assignments, findFirst: mocks.assignment, upsert: mocks.assign, updateMany: mocks.cancel },
  artifactVersion: { findMany: mocks.versions }, aiSupportRecord: { findMany: mocks.reports, findFirst: mocks.report },
  domainEvent: { findUnique: mocks.receipt, create: mocks.event }, classroomParticipation: { update: mocks.participantUpdate }, showcasePresentation: { findMany: mocks.presenters } }));
vi.mock("./evaluation-template", () => ({ readEvaluationTemplate: mocks.template }));
vi.mock("./latest-process-reports", () => ({ latestProcessReports: mocks.reports }));
vi.mock("@/lib/db/client", () => ({ prisma: db }));
vi.mock("@/lib/db/transaction-retry", () => ({ runMutationTransaction: (fn: (db: unknown) => unknown) => fn(db) }));
vi.mock("@/lib/platform/access", () => ({ getPlatformUser: mocks.user }));
import { getPblEvaluation, mutatePblEvaluation } from "./pbl-service";
const student = { sub: "s1", role: "student" } as AuthClaims;
const teacher = { sub: "t", role: "teacher" } as AuthClaims;
const key = "1b283575-dc73-4f24-98d5-be25ee4bcf3f";
const participants = ["1", "2", "3"].map(n => ({ id: `p${n}`, enrollmentId: `e${n}`, completedAt: null, stageProgress: {}, enrollment: { offeringId: "o", userId: `s${n}`, status: "ACTIVE", user: { id: `s${n}`, displayName: `Student ${n}` } } }));
const instance = () => ({ id: "i", status: "TEACHING", startedAt: new Date(), activityId: "a", runtimeConfig: { evaluationContractVersion: 2, currentStageIndex: 4 }, templateVersionId: "v", activity: { isOpen: true, opensAt: null, archivedAt: null, chapter: { isOpen: true, opensAt: null, archivedAt: null, offeringId: "o", offering: { status: "OPEN" } } }, participations: participants });
const answers = { ...emptyPblAnswers(DEFAULT_PBL_RUBRIC), evidence: "作品事实", learning: "收获", plan: "改进计划", strengths: "优点", improvements: "建议", comment: "教师评语" };
function evaluation(source: "self" | "peer" | "teacher", extra: Partial<PblEvaluationRecord> = {}): PblEvaluationRecord { return { id: "ev", participationId: "p1", source, assignmentId: null, version: 1, status: "submitted", rubric: DEFAULT_PBL_RUBRIC, answers, suggestedScore: null, score: null, submittedAt: "now", returnedReason: null, updatedAt: "now", history: [], ...extra }; }
beforeEach(() => {
  vi.resetAllMocks(); mocks.user.mockImplementation((claims: AuthClaims) => ({ id: claims.sub, role: claims.role, displayName: "Name" }));
  mocks.instance.mockImplementation(() => instance()); mocks.teacher.mockResolvedValue({ id: "t" });
  for (const fn of [mocks.rows, mocks.assignments, mocks.versions, mocks.reports, mocks.presenters]) fn.mockResolvedValue([]);
  mocks.assign.mockImplementation(({ create }) => ({ ...create, id: `${create.reviewerParticipationId}:${create.targetParticipationId}` }));
});
describe("PBL authorization, persistence and publication", () => {
  it("blocks students forging teacher scores, other self evaluations and unassigned peer reviews", async () => {
    for (const command of [{ source: "teacher", participationId: "p1" }, { source: "self", participationId: "p2" }, { source: "peer", participationId: "p2", assignmentId: "unknown" }] as const) {
      await expect(mutatePblEvaluation(student, "i", { action: "submit", ...command, version: 0, answers, idempotencyKey: key })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("saves draft with version and preserves null scores; rejects stale edits and submitted revisions", async () => {
    await mutatePblEvaluation(student, "i", { action: "save", source: "self", participationId: "p1", version: 0, answers, idempotencyKey: key });
    expect(mocks.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "PBL_SELF", score: null, result: expect.objectContaining({ version: 1, status: "draft" }) }) });
    mocks.find.mockResolvedValue({ id: "ev", result: evaluation("self") });
    await expect(mutatePblEvaluation(student, "i", { action: "save", source: "self", participationId: "p1", version: 0, answers, idempotencyKey: key })).rejects.toMatchObject({ code: "DRAFT_VERSION_CONFLICT" });
    await expect(mutatePblEvaluation(student, "i", { action: "save", source: "self", participationId: "p1", version: 1, answers, idempotencyKey: key })).rejects.toMatchObject({ code: "EVALUATION_LOCKED" });
  });
  it("returns locked submissions without discarding the previous submitted answers", async () => {
    mocks.find.mockResolvedValue({ id: "ev", result: evaluation("self") });
    await mutatePblEvaluation(teacher, "i", { action: "return", evaluationId: "ev", version: 1, reason: "请补充", idempotencyKey: key });
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "ev" }, data: { result: expect.objectContaining({ status: "returned", version: 2, history: [expect.objectContaining({ version: 1, status: "submitted", answers })] }) } });
  });
  it("replays the same request without duplicate writes and rejects changed bodies", async () => {
    const command = { action: "save", source: "self", participationId: "p1", version: 0, answers, idempotencyKey: key } as const;
    await mutatePblEvaluation(student, "i", command);
    mocks.receipt.mockResolvedValue({ payload: mocks.event.mock.calls[0][0].data.payload });
    await mutatePblEvaluation(student, "i", command); expect(mocks.create).toHaveBeenCalledTimes(1);
    await expect(mutatePblEvaluation(student, "i", { ...command, answers: { ...answers, comment: "different" } })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });
  it("hides unpublished reports/teacher drafts and never queries private AI records for students", async () => {
    mocks.rows.mockResolvedValue([{ type: "PBL_TEACHER", participationId: "p1", result: evaluation("teacher", { status: "draft" }) }]);
    const result = await getPblEvaluation(student, "i");
    expect(result.participants).toHaveLength(1); expect(result.participants[0].teacherEvaluation).toBeNull(); expect(result.participants[0].processReport).toBeNull(); expect(mocks.reports).not.toHaveBeenCalled();
  });
  it("publishes immutable teacher/report snapshots and hides reviewer identity and history", async () => {
    const frozen = evaluation("teacher", { score: 80, returnedReason: "private return note", history: [{ version: 1, status: "submitted", answers: { ...answers, comment: "unpublished old teacher notes", finalScore: 20 }, at: "before" }] });
    mocks.rows.mockResolvedValue([{ type: "PBL_TEACHER", participationId: "p1", result: evaluation("teacher", { score: 20 }) }, { type: "PBL_PUBLICATION", participationId: "p1", result: { at: "publish", teacherEvaluation: frozen, peerEvaluations: [evaluation("peer", { evaluatorName: "Secret name", assignmentId: "assignment-with-identity", history: [{ version: 1, status: "submitted", answers, at: "now" }] })], processReport: { id: "r", dimensions: [], summary: "published", generatedAt: "now" } } }, { type: "PBL_PEER", participationId: "p1", result: evaluation("peer", { evaluatorName: "Secret name", history: [{ version: 1, status: "submitted", answers, at: "now" }] }) }]);
    const result = await getPblEvaluation(student, "i");
    expect(result.participants[0].teacherEvaluation?.score).toBe(80); expect(JSON.stringify(result)).not.toContain("unpublished old teacher notes"); expect(JSON.stringify(result)).not.toContain("private return note"); expect(result.participants[0].processReport?.summary).toBe("published");
    expect(JSON.stringify(result)).not.toContain("Secret name"); expect(result.participants[0].peerEvaluations[0].history).toEqual([]); expect(result.participants[0].peerEvaluations[0].assignmentId).toBeNull();
  });
  it("reads publication inputs as one class batch and preserves each learner's own submitted feedback", async () => {
    mocks.rows.mockResolvedValue([
      ...["p1", "p2"].map(id => ({ pblKey: `teacher:${id}`, type: "PBL_TEACHER", participationId: id,
        result: evaluation("teacher", { participationId: id, score: id === "p1" ? 90 : 45 }) })),
      ...["p2", "p1", "p1"].map((id, index) => ({ type: "PBL_PEER", participationId: id,
        result: evaluation("peer", { participationId: id, id: `peer-${index}`, status: index === 2 ? "draft" : "submitted" }) })),
    ]);
    await mutatePblEvaluation(teacher, "i", { action: "publish", participationIds: ["p1", "p2"], includeTeacher: true, includeProcess: false, idempotencyKey: key });
    const reads = mocks.rows.mock.calls.filter(([query]) => query.where.OR);
    expect(reads).toHaveLength(1);
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.upsert.mock.calls.map(([op]) => [op.create.participationId, op.update.score, op.update.result.peerEvaluations.map((r: {id: string}) => r.id)]))
      .toEqual([["p1", 90, ["peer-1"]], ["p2", 45, ["peer-0"]]]);
  });
  it("locks rubric after start and disallows publication during learning", async () => {
    const config = { rubric: [{ id: "new", name: "new", description: "", weight: 100 }], peerMode: "off", reviewsPerStudent: 2, anonymous: true } as const;
    await expect(mutatePblEvaluation(teacher, "i", { action: "config", config: { ...config, rubric: [...config.rubric] }, version: 0, idempotencyKey: key })).rejects.toMatchObject({ code: "RUBRIC_FROZEN" });
    mocks.instance.mockImplementation(() => ({ ...instance(), runtimeConfig: { evaluationContractVersion: 2, currentStageIndex: 1 } }));
    await expect(mutatePblEvaluation(teacher, "i", { action: "publish", participationIds: ["p1"], includeTeacher: true, includeProcess: true, idempotencyKey: key })).rejects.toMatchObject({ code: "EVALUATION_LOCKED" });
  });
  it("pins formal versions and retains submitted assignments during redistribution", async () => {
    mocks.instance.mockImplementation(() => ({ ...instance(), runtimeConfig: { ...instance().runtimeConfig, pblEvaluationConfig: { version: 1, rubric: DEFAULT_PBL_RUBRIC, peerMode: "balanced", reviewsPerStudent: 2, anonymous: true } } }));
    mocks.versions.mockResolvedValue(participants.map(p => ({ id: `v-${p.id}`, artifact: { participationId: p.id }, sequence: 1, submittedAt: new Date() })));
    mocks.rows.mockResolvedValue([{ result: evaluation("peer", { assignmentId: "prior", history: [], status: "submitted" }) }]);
    await mutatePblEvaluation(teacher, "i", { action: "assign", idempotencyKey: key });
    expect(mocks.assign).toHaveBeenCalledTimes(6);
    expect(mocks.assign.mock.calls.every(([arg]) => !arg.update.artifactVersionId)).toBe(true);
    expect(mocks.cancel).toHaveBeenCalledWith({ where: { instanceId: "i", id: { notIn: expect.arrayContaining(["prior"]) } }, data: { status: "CANCELLED" } });
  });
  it("includes ended presenters and pins only their submitted work", async () => {
    mocks.instance.mockImplementation(() => ({ ...instance(), runtimeConfig: { ...instance().runtimeConfig, pblEvaluationConfig: { version: 1, rubric: DEFAULT_PBL_RUBRIC, peerMode: "presenters-only", reviewsPerStudent: 2, anonymous: true } } }));
    mocks.versions.mockResolvedValue(participants.map(p => ({ id: `v-${p.id}`, artifact: { participationId: p.id }, sequence: 1, submittedAt: new Date() })));
    mocks.presenters.mockResolvedValue([{ participationId: "p2" }]);
    await mutatePblEvaluation(teacher, "i", { action: "assign", idempotencyKey: key });
    expect(mocks.presenters).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: { in: expect.arrayContaining(["ENDED"]) } }) }));
    expect(mocks.assign).toHaveBeenCalledTimes(2);
    expect(mocks.assign.mock.calls.every(([arg]) => arg.create.targetParticipationId === "p2")).toBe(true);
  });
  it("validates manual targets and excludes self assignments", async () => {
    mocks.instance.mockImplementation(() => ({ ...instance(), runtimeConfig: { ...instance().runtimeConfig, pblEvaluationConfig: { version: 1, rubric: DEFAULT_PBL_RUBRIC, peerMode: "manual", reviewsPerStudent: 2, anonymous: true } } }));
    mocks.versions.mockResolvedValue([{ id: "v", artifact: { participationId: "p2" }, sequence: 1, submittedAt: new Date() }]);
    await mutatePblEvaluation(teacher, "i", { action: "assign", pairs: [{ reviewerParticipationId: "p1", targetParticipationId: "p2" }], idempotencyKey: key });
    expect(mocks.assign).toHaveBeenCalledTimes(1);
    await expect(mutatePblEvaluation(teacher, "i", { action: "assign", pairs: [{ reviewerParticipationId: "p1", targetParticipationId: "p1" }], idempotencyKey: key })).rejects.toMatchObject({ code: "INVALID_ASSIGNMENT" });
    await expect(mutatePblEvaluation(teacher, "i", { action: "assign", pairs: [{ reviewerParticipationId: "p1", targetParticipationId: "p3" }], idempotencyKey: key })).rejects.toMatchObject({ code: "INVALID_ARTIFACT_VERSION" });
  });
  it("opens evaluation by the enabled stage key in a shortened classroom", async () => {
    const data = instance();
    const shortened = { schemaVersion: 2, kind: "pbl-course", design: { name: "课程", stages: [], content: {
      stagePlan: { stages: [{ key: "ai-learning" }, { key: "reflection" }] },
    } } };
    mocks.template.mockResolvedValue(shortened);
    mocks.instance.mockResolvedValue({ ...data, runtimeConfig: { ...data.runtimeConfig, currentStageIndex: 1 } });
    expect(await getPblEvaluation(student, "i")).toMatchObject({ stage: "reflection", canWrite: true });
    expect(await getPblEvaluation(teacher, "i")).toMatchObject({ canPublish: true });
    mocks.instance.mockResolvedValue({ ...data, runtimeConfig: { ...data.runtimeConfig, currentStageIndex: 2 } });
    expect((await getPblEvaluation(student, "i")).canWrite).toBe(false);
  });
  it("freezes reviewed advice, safe evidence and post-analysis facts without sending or regenerating a report", async () => {
    const cutoff = "2026-11-01T00:00:00.000Z";
    const report = { id: "r2", schemaVersion: 2, snapshotAt: cutoff, evidenceThrough: cutoff, generatedAt: cutoff,
      summary: "已说明概念", dimensions: [{ dimensionId: "knowledge-application", name: "知识", level: "observed",
        rationale: "有个人作答", evidenceIds: ["quiz:q"], improvements: ["说明理由"] }],
      evidence: [{ id: "quiz:q", kind: "quiz", actor: "student", studentExcerpt: "学生回答：蒸发", content: "PRIVATE_REFERENCE" }] };
    mocks.reports.mockResolvedValue([{ participationId: "p1", structuredPayload: report }]);
    db.$queryRaw.mockResolvedValue([{ participationId: "p1", id: "self:s1", stageKey: "reflection", label: "学生自评",
      detail: "我计划复测", canInformJudgment: false, occurredAt: new Date("2026-11-01T01:00:00Z") }]);
    const command = { action: "publish" as const, participationIds: ["p1"], includeTeacher: false, includeProcess: true, reportId: "r2", nextStep: "用相同条件复测", idempotencyKey: key };
    await expect(mutatePblEvaluation(teacher, "i", { ...command, reportId: "obsolete" })).rejects.toMatchObject({ code: "PROCESS_REPORT_CHANGED" });
    await mutatePblEvaluation(teacher, "i", command);
    const publication = mocks.upsert.mock.calls.at(-1)![0].create.result;
    expect(JSON.stringify(publication)).not.toContain("PRIVATE_REFERENCE");
    expect(publication.processReport.nextStep).toBe("用相同条件复测");
    mocks.rows.mockResolvedValue([{ participationId: "p1", type: "PBL_PUBLICATION", result: publication }]);
    db.$queryRaw.mockClear();
    const visible = (await getPblEvaluation(student, "i")).participants[0].published?.processReport;
    expect(visible).toMatchObject({ id: "r2", nextStep: "用相同条件复测", laterFacts: [{ detail: "我计划复测" }],
      dimensions: [{ level: "observed", score: null, evidence: [{ detail: "学生回答：蒸发" }] }] });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
  it("rejects stale sessions and closes student writes when the activity is withdrawn", async () => {
    mocks.user.mockResolvedValueOnce({ id: "s1", role: "student", sessionVersion: 2 });
    await expect(getPblEvaluation({ ...student, sv: 1 }, "i")).rejects.toMatchObject({ code: "FORBIDDEN" });
    mocks.instance.mockImplementation(() => ({ ...instance(), activity: { ...instance().activity, isOpen: false } }));
    await expect(mutatePblEvaluation(student, "i", { action: "save", source: "self", participationId: "p1", version: 0, answers, idempotencyKey: key })).rejects.toMatchObject({ code: "EVALUATION_LOCKED" });
  });
  it("stops writes for old contracts, finished classrooms and withdrawn enrollments", async () => {
    mocks.instance.mockResolvedValue({ ...instance(), runtimeConfig: {} });
    await expect(getPblEvaluation(student, "i")).rejects.toMatchObject({ code: "LEGACY_EVALUATION" });
    mocks.instance.mockResolvedValue({ ...instance(), status: "FINISHED" });
    await expect(mutatePblEvaluation(student, "i", { action: "save", source: "self", participationId: "p1", version: 0, answers, idempotencyKey: key })).rejects.toMatchObject({ code: "EVALUATION_LOCKED" });
    mocks.instance.mockResolvedValue({ ...instance(), participations: [] });
    await expect(getPblEvaluation(student, "i")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
