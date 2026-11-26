import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";
import { emptyPblAnswers, DEFAULT_PBL_RUBRIC } from "@/lib/evaluation/pbl-contract";
import type { LearningProfileSummary, LearningProfileTimeline } from "./learning-profile-contract";

const mocks = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
vi.mock("./access", () => ({ getPlatformUser: mocks.user }));
import { getLearningProfile } from "./learning-profile";

const at = new Date("2026-11-05T06:00:00.000Z");
const teacher = { sub: "teacher", role: "teacher", sv: 2 } as AuthClaims;
const student = { sub: "student", role: "student", sv: 2 } as AuthClaims;
function attempt(overrides: Record<string, unknown> = {}) {
  return { id: "quiz-1", sectionId: "section", quizOutlineId: "outline", submittedAt: at.toISOString(), gradingSource: "server", knowledgePointIds: ["concept"], questions: [{ questionId: "q", prompt: "什么是概念？", answer: "保存的答案", feedback: "需要补充条件", earned: 0, points: 4, correct: false, gradingStatus: "graded", knowledgePointIds: ["concept"], questionType: "single" }], ...overrides };
}
function participation(overrides: Record<string, unknown> = {}) {
  return { id: "participation", firstEnteredAt: at, lastEnteredAt: at, completedAt: null, stageProgress: { progress: { launch: 100, "ai-learning": 30 } },
    instance: { id: "instance", status: "TEACHING", runNo: 1, activityId: "classroom", activity: { title: "第一课" }, templateVersion: { snapshot: { schemaVersion: 2, kind: "pbl-course", design: { name: "课程", stages: [], aiLearningClassroomId: "resource", content: { knowledgePoints: [{ id: "concept", name: "重要概念" }], knowledgeLectureSections: [{ id: "section", title: "概念与条件" }] } } } } },
    workspace: { projectState: { aiLearningProgress: { classroomId: "resource", knowledgeLectureAttempts: [attempt()] } } },
    artifacts: [], submissions: [], reflections: [], ...overrides };
}
function enrollment(overrides: Record<string, unknown> = {}) {
  const activity = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, type: "ASSIGNMENT", isOpen: true, opensAt: null, archivedAt: null, ...extra });
  return { id: "enrollment", status: "ACTIVE", user: { id: "student", displayName: "小林", username: "lin" },
    offering: { id: "offering", name: "设计思维", term: "秋季", status: "OPEN", chapters: [{ id: "chapter", isOpen: true, opensAt: null, archivedAt: null,
      activities: [activity("open"), activity("closed", { isOpen: false }), activity("archived", { archivedAt: at }), activity("future", { opensAt: new Date("2030-01-01") }), activity("classroom", { type: "CLASSROOM" })] }] },
    activityProgress: [{ activityId: "closed", status: "COMPLETED", completedAt: at }], submissions: [], participations: [participation()], ...overrides };
}
function db(row = enrollment()) {
  return { courseTeacher: { findFirst: vi.fn().mockResolvedValue({ id: "teaching" }) }, enrollment: { findFirst: vi.fn().mockResolvedValue(row) },
    evaluation: { findMany: vi.fn().mockResolvedValue([]) }, aiSupportRecord: { findMany: vi.fn().mockResolvedValue([]) },
    activitySubmission: { findMany: vi.fn().mockResolvedValue(row.submissions) }, learningEvent: { findMany: vi.fn().mockResolvedValue([]) },
    classroomParticipation: { findMany: vi.fn().mockResolvedValue([{ instanceId: "instance", workspace: participation().workspace }]) } };
}
function evaluation(type: string, result: unknown) { return { id: type, participationId: "participation", type, evaluatorType: "TEACHER", result, content: null, createdAt: at }; }
function teacherRecord(version = 1) { return { id: "teacher-grade", source: "teacher", status: "submitted", version, rubric: DEFAULT_PBL_RUBRIC, answers: { ...emptyPblAnswers(DEFAULT_PBL_RUBRIC), finalScore: 0, comment: "已发布评语", improvements: "补充验证" }, score: 0, history: [{ private: true }], returnedReason: "私有退回说明" }; }
function report(id: string) { return { report: { id, generatedAt: at.toISOString(), summary: id, dimensions: [{ dimensionId: "knowledge", name: "知识理解与应用", score: 0, rationale: "有待完善", evidenceIds: ["e"], evidenceGaps: ["缺少验证"], improvements: ["补充证据"] }], evidence: [{ id: "e", title: "版本记录", content: "真实修改片段" }] } }; }

beforeEach(() => { vi.clearAllMocks(); mocks.user.mockResolvedValue({ id: "teacher", role: "teacher", sessionVersion: 2 }); });
describe("learning profile authorization", () => {
  it("requires live login and session version before querying enrollment", async () => {
    const database = db(); mocks.user.mockResolvedValue(null);
    await expect(getLearningProfile(teacher, "offering", "enrollment", {}, database as never)).rejects.toMatchObject({ status: 401 });
    mocks.user.mockResolvedValue({ id: "teacher", role: "teacher", sessionVersion: 3 });
    await expect(getLearningProfile(teacher, "offering", "enrollment", {}, database as never)).rejects.toMatchObject({ status: 403 });
    expect(database.enrollment.findFirst).not.toHaveBeenCalled();
  });
  it("rejects a teacher outside the offering and a missing target", async () => {
    const database = db(); database.courseTeacher.findFirst.mockResolvedValue(null);
    await expect(getLearningProfile(teacher, "offering", "enrollment", {}, database as never)).rejects.toMatchObject({ status: 403 });
    database.courseTeacher.findFirst.mockResolvedValue({ id: "teaching" }); database.enrollment.findFirst.mockResolvedValue(null);
    await expect(getLearningProfile(teacher, "offering", "enrollment", {}, database as never)).rejects.toMatchObject({ status: 404 });
  });
  it("binds the student route to the current user and readable enrollment statuses", async () => {
    mocks.user.mockResolvedValue({ id: "student", role: "student", sessionVersion: 2 }); const database = db();
    await getLearningProfile(student, "offering", null, {}, database as never);
    expect(database.enrollment.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { offeringId: "offering", userId: "student", status: { in: ["ACTIVE", "active", "COMPLETED", "completed"] } } }));
    await expect(getLearningProfile(student, "offering", "someone-else", {}, database as never)).rejects.toMatchObject({ status: 403 });
    expect(database.aiSupportRecord.findMany).not.toHaveBeenCalled();
    expect(database.classroomParticipation.findMany).not.toHaveBeenCalled();
    expect(database.evaluation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { participationId: { in: ["participation"] }, type: { in: ["PBL_PUBLICATION", "PBL_PROJECT_GRADE"] } } }));
  });
});
describe("authoritative profile aggregates", () => {
  it("counts only actually open non-classroom activities and formally submitted artifacts", async () => {
    const database = db(enrollment({ participations: [participation({ artifacts: [{ id: "draft", title: "草稿", versions: [{ id: "v-draft", sequence: 1, status: "DRAFT", submittedAt: null, createdAt: at }] }, { id: "formal", title: "作品", versions: [1, 2].map(sequence => ({ id: `version-${sequence}`, sequence, status: "SUBMITTED", submittedAt: at, createdAt: at })) }] })] }));
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, database as never, at) as LearningProfileSummary;
    expect(result.metrics).toEqual({ participatedClassrooms: 1, completedOpenActivities: 0, openActivityCount: 1, submittedArtifacts: 1, publishedEvaluations: 0 });
    expect(result.todos.map(todo => todo.kind)).toEqual(["incomplete_activity", "pending_teacher_evaluation"]);
    expect(result.defaultInstanceId).toBe("instance");
  });
  it("shows the student's published project and process grades in their course profile", async () => {
    mocks.user.mockResolvedValue({ id: "student", role: "student", sessionVersion: 2 });
    const database = db();
    const grade = { status: "published", artifactVersionId: "v1", version: 1, score: 0, processScore: 85, comment: "", updatedAt: at.toISOString() };
    database.evaluation.findMany.mockResolvedValue([{ id: "grade1", participationId: "participation", evaluatorType: "TEACHER", type: "PBL_PROJECT_GRADE", result: grade, createdAt: at }]);
    const result = await getLearningProfile(student, "offering", null, {}, database as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].evaluation).toMatchObject({ teacherStatus: "submitted", publishedAt: at.toISOString(), projectGrade: grade });
    expect(result.metrics.publishedEvaluations).toBe(1);
  });
  it("does not treat pre-created participation or completedAt alone as evidence", async () => {
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, db(enrollment({ participations: [participation({ firstEnteredAt: null, lastEnteredAt: null, completedAt: at, stageProgress: {}, workspace: null })] })) as never, at) as LearningProfileSummary;
    expect(result.metrics.participatedClassrooms).toBe(0); expect(result.classrooms).toEqual([]); expect(result.defaultInstanceId).toBeNull();
  });
  it("uses nested stage progress without inventing records for missing stages", async () => {
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, db() as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].stages.map(stage => [stage.status, stage.progress])).toEqual([["completed", 100], ["in_progress", 30], ["no_record", null], ["no_record", null], ["no_record", null]]);
  });
  it("preserves legacy flat progress and authored stage labels, marking absent stages inapplicable", async () => {
    const row = participation({ stageProgress: { learn: 80 } });
    row.instance.templateVersion.snapshot.design.stages = [{ key: "learn", label: "课堂探究" }] as never;
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, db(enrollment({ participations: [row] })) as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].stages[1]).toMatchObject({ key: "ai-learning", label: "课堂探究", progress: 80, status: "in_progress" });
    expect(result.classrooms[0].stages[0].status).toBe("not_applicable");
  });
  it("renders original raw selections and matching labels instead of replacing saved answers", async () => {
    const saved = attempt();
    saved.questions = [{ ...saved.questions[0], answer: "旧的展示文本", rawAnswer: ["B"], options: [{ value: "B", label: "保持其他条件" }] }] as never;
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, db(enrollment({ participations: [participation({ workspace: { projectState: { aiLearningProgress: { classroomId: "resource", knowledgeLectureAttempts: [saved] } } } })] })) as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].knowledge[0].questions[0].answer).toBe("B. 保持其他条件");
  });
  it("retains verified zero scores, saved answers and valid question denominators", async () => {
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, db() as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].knowledge[0]).toMatchObject({ name: "重要概念", earned: 0, possible: 4, percentage: 0, questionCount: 1, questions: [{ answer: "保存的答案", sectionTitle: "概念与条件" }] });
    expect(result.classrooms[0].evaluation.classDistribution).toEqual({ sampleCount: 1, scores: [0] });
  });
  it("uses the first attempt and ignores stale resources and unverified grades", async () => {
    const first = attempt({ submittedAt: "2026-11-04T00:00:00Z", gradingSource: "legacy-unverified" });
    const row = participation({ workspace: { projectState: { aiLearningProgress: { classroomId: "resource", knowledgeLectureAttempts: [attempt(), first] } } } });
    let result = await getLearningProfile(teacher, "offering", "enrollment", {}, db(enrollment({ participations: [row] })) as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].knowledge).toEqual([]);
    row.workspace.projectState.aiLearningProgress.classroomId = "retired-resource";
    result = await getLearningProfile(teacher, "offering", "enrollment", {}, db(enrollment({ participations: [row] })) as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].knowledge).toEqual([]);
  });
  it("does not convert malformed or pending grades into a zero score", async () => {
    const bad = attempt(); bad.questions[0].gradingStatus = "pending";
    const database = db(enrollment({ participations: [participation({ workspace: { projectState: { aiLearningProgress: { classroomId: "resource", knowledgeLectureAttempts: [bad] } } } })] }));
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, database as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].knowledge).toEqual([]);
  });
  it("does not certify a partially corrupted attempt after dropping malformed questions", async () => {
    const saved = attempt(); saved.questions.push(null as never);
    const row = participation({ workspace: { projectState: { aiLearningProgress: { classroomId: "resource", knowledgeLectureAttempts: [saved] } } } });
    const database = db(enrollment({ participations: [row] })); database.classroomParticipation.findMany.mockResolvedValue([{ instanceId: "instance", workspace: row.workspace }]);
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, database as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].knowledge[0].questionCount).toBe(1);
    expect(result.classrooms[0].evaluation.classDistribution).toEqual({ sampleCount: 0, scores: [] });
  });
});
describe("published snapshots", () => {
  it("uses only the published report and teacher grade for students after private regeneration", async () => {
    mocks.user.mockResolvedValue({ id: "student", role: "student", sessionVersion: 2 }); const database = db();
    database.evaluation.findMany.mockResolvedValue([evaluation("PBL_PUBLICATION", { at: at.toISOString(), teacherEvaluation: teacherRecord(), processReport: report("published"), peerEvaluations: [{ evaluatorName: "秘密评审人" }] })]);
    database.aiSupportRecord.findMany.mockResolvedValue([{ participationId: "participation", structuredPayload: report("private-new") }]);
    const result = await getLearningProfile(student, "offering", null, {}, database as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].evaluation.processReport).toMatchObject({ id: "published", dimensions: [{ score: 0, evidence: [{ detail: "真实修改片段" }] }] });
    expect(result.classrooms[0].evaluation.teacherEvaluation).toMatchObject({ score: 0, history: [], returnedReason: null });
    expect(JSON.stringify(result)).not.toContain("秘密评审人"); expect(JSON.stringify(result)).not.toContain("private-new");
    expect(result.todos.some(todo => todo.kind === "pending_publication")).toBe(false);
    expect(result.todos.some(todo => todo.kind === "improvement")).toBe(true);
    expect(database.aiSupportRecord.findMany).not.toHaveBeenCalled();
  });
  it("keeps unpublished reports private and teacher drafts distinct from submitted evaluation", async () => {
    const database = db(); database.evaluation.findMany.mockResolvedValue([evaluation("PBL_TEACHER", { ...teacherRecord(), status: "draft" })]);
    database.aiSupportRecord.findMany.mockResolvedValue([{ participationId: "participation", structuredPayload: report("private") }]);
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, database as never, at) as LearningProfileSummary;
    expect(result.classrooms[0].evaluation).toMatchObject({ teacherStatus: "draft", publishedAt: null, processReport: { id: "private" } });
    expect(result.todos.some(todo => todo.kind === "pending_publication")).toBe(true);
  });
  it("flags updated teacher versions and reports separately from earlier publication", async () => {
    const database = db(); database.evaluation.findMany.mockResolvedValue([evaluation("PBL_TEACHER", teacherRecord(2)), evaluation("PBL_PUBLICATION", { at: at.toISOString(), teacherEvaluation: teacherRecord(1), processReport: report("old") })]);
    database.aiSupportRecord.findMany.mockResolvedValue([{ participationId: "participation", structuredPayload: report("new") }]);
    const result = await getLearningProfile(teacher, "offering", "enrollment", {}, database as never, at) as LearningProfileSummary;
    expect(result.metrics.publishedEvaluations).toBe(1); expect(result.todos.filter(todo => todo.kind === "pending_publication")).toHaveLength(1);
  });
});
describe("learning timeline", () => {
  it("namespaces reused historical quiz ids by classroom participation", async () => {
    const second = participation({ id: "participation-2" }); second.instance.id = "instance-2";
    const result = await getLearningProfile(teacher, "offering", "enrollment", { view: "timeline" }, db(enrollment({ participations: [participation(), second] })) as never, at) as LearningProfileTimeline;
    const quizzes = result.items.filter(item => item.kind === "quiz");
    expect(quizzes).toHaveLength(2); expect(new Set(quizzes.map(item => item.id)).size).toBe(2);
    expect(quizzes.map(item => item.id)).toEqual(expect.arrayContaining(["quiz:participation:outline", "quiz:participation-2:outline"]));
  });
  it("includes saved launch reading milestones without writing events", async () => {
    const database = db(); database.learningEvent.findMany.mockResolvedValue([{ id: "reading", eventType: "resource-complete", occurredAt: at, classroomInstanceId: "instance", metadata: { legacy: { stageKey: "launch", metadata: { progressPercent: 100, source: "teacher-projection" } } } }]);
    const result = await getLearningProfile(teacher, "offering", "enrollment", { view: "timeline" }, database as never, at) as LearningProfileTimeline;
    expect(result.items.find(item => item.id === "learning:reading")).toMatchObject({ title: "完成材料阅读", detail: "项目启动 · 100% · 课堂投屏", stageKey: "launch" });
    expect(database.learningEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ enrollmentId: "enrollment", offeringId: "offering", userId: "student" }), take: 51 }));
  });
  it("uses a stable 50-item cursor without duplicate or missing same-time records", async () => {
    const submissions = Array.from({ length: 104 }, (_, index) => ({ id: `${index % 2 ? "A" : "a"}${String(index).padStart(3, "0")}`, activityId: "open", submittedAt: at }));
    const database = db(enrollment({ participations: [], submissions }));
    const first = await getLearningProfile(teacher, "offering", "enrollment", { view: "timeline" }, database as never, at) as LearningProfileTimeline;
    const second = await getLearningProfile(teacher, "offering", "enrollment", { view: "timeline", cursor: first.nextCursor! }, database as never, at) as LearningProfileTimeline;
    const third = await getLearningProfile(teacher, "offering", "enrollment", { view: "timeline", cursor: second.nextCursor! }, database as never, at) as LearningProfileTimeline;
    expect(first.items).toHaveLength(50); expect(second.items).toHaveLength(50); expect(third.items).toHaveLength(4); expect(third.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items, ...third.items].map(item => item.id)).size).toBe(104);
  });
  it("filters a classroom, retains saved draft versions and never exposes private feedback to a student", async () => {
    mocks.user.mockResolvedValue({ id: "student", role: "student", sessionVersion: 2 });
    const database = db(enrollment({ submissions: [{ id: "outside", activityId: "open", submittedAt: at }], participations: [participation({ artifacts: [{ id: "artifact", title: "项目迭代", versions: [{ id: "draft", sequence: 1, status: "DRAFT", submittedAt: null, createdAt: at }] }], reflections: [{ id: "reflection", content: "反思原文", createdAt: at }] })] }));
    const result = await getLearningProfile(student, "offering", null, { view: "timeline", instanceId: "instance" }, database as never, at) as LearningProfileTimeline;
    expect(result.items.map(item => item.kind)).toEqual(expect.arrayContaining(["quiz", "stage_progress", "artifact_version", "reflection"]));
    expect(result.items.some(item => item.kind === "activity_submission")).toBe(false);
    expect(result.items.find(item => item.kind === "artifact_version")?.detail).toContain("保存草稿");
    expect(result.items.find(item => item.kind === "quiz")?.evidence).toContain("保存的答案");
  });
  it("rejects invalid cursors and another classroom rather than falling back", async () => {
    await expect(getLearningProfile(teacher, "offering", "enrollment", { view: "timeline", cursor: "garbage" }, db() as never, at)).rejects.toMatchObject({ status: 400 });
    await expect(getLearningProfile(teacher, "offering", "enrollment", { instanceId: "someone-else" }, db() as never, at)).rejects.toMatchObject({ status: 404 });
  });
});
