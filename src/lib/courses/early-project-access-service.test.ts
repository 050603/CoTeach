import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPblTemplateCourse, encodePblTemplate } from "@/lib/platform/pbl-template";
import type { Course } from "@/lib/session/types";
import type { AuthClaims } from "@/lib/auth/session";
import { emptyResourcePackageDraft } from "@/lib/resource-package/types";

const mocks = vi.hoisted(() => ({ lock: vi.fn(), load: vi.fn(), readClassroom: vi.fn(), access: vi.fn(), user: vi.fn(), publish: vi.fn(), admission: vi.fn(),
  tx: { $queryRaw: vi.fn(), classroomInstance: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    classroomParticipation: { findFirst: vi.fn(), update: vi.fn() }, domainEvent: { create: vi.fn() } },
  queue: Promise.resolve() as Promise<unknown> }));
vi.mock("@/lib/db/client", () => ({ prisma: mocks.tx }));
vi.mock("@/lib/db/session-repository", () => ({ lockProjectedCourse: mocks.lock }));
vi.mock("@/lib/db/v2-course-projection", () => ({ loadInstanceCourse: mocks.load, json: (value: unknown) => JSON.parse(JSON.stringify(value)) }));
vi.mock("@/lib/db/transaction-retry", () => ({ runMutationTransaction: (operation: (tx: typeof mocks.tx) => unknown, options?: { lowPriorityCourseId: string }) => {
  mocks.admission(options);
  const result = mocks.queue.then(() => operation(mocks.tx)); mocks.queue = result.catch(() => undefined); return result;
} }));
vi.mock("@/lib/platform/access", () => ({ canAccessLegacyCourse: mocks.access, getPlatformUser: mocks.user }));
vi.mock("@/lib/realtime/event-bus", () => ({ publishCourseEvent: mocks.publish }));
vi.mock("@openmaic/lib/server/classroom-storage", () => ({ readClassroom: mocks.readClassroom }));
import { enterProjectEarly, getEarlyProjectAccessSummary, setEarlyProjectAccess } from "./early-project-access-service";

const teacher: AuthClaims = { sub: "teacher", role: "teacher", sv: 1, username: "teacher", displayName: "教师" };
const student: AuthClaims = { sub: "student", role: "student", sv: 1, username: "student", displayName: "学生", studentName: "学生" };
const at = "2026-11-09T01:00:00.000Z";
let course: Course;
let runtime: Record<string, unknown>;
let stageProgress: Record<string, unknown>;
beforeEach(() => {
  vi.resetAllMocks(); mocks.queue = Promise.resolve();
  const base = createPblTemplateCourse("course");
  course = { ...base, status: "teaching", currentStageIndex: base.stages.findIndex(stage => stage.key === "ai-learning"),
    version: 10, stageVersion: 3, aiLearningClassroomId: "classroom", earlyProjectAccess: { enabled: true, windowId: "window" },
    platformContext: { offeringId: "offering", activityId: "activity", templateId: "template", templateVersionId: "version" },
    students: [{ id: "student", name: "学生", joinedAt: at, stageProgress: { "ai-learning": 100 } }],
    content: { ...base.content, knowledgeLectureSections: [{ id: "section", title: "一", order: 0, sceneOutlineIds: ["outline"], quizOutlineId: "quiz", knowledgePointIds: [], estimatedMinutes: 2 }] },
    aiLearningProgress: { student: { classroomId: "classroom", studentId: "student", currentSceneIndex: 2, totalScenes: 2,
      completedScenes: ["scene", "quiz-scene"], completionModelVersion: 2, lastActiveAt: at, masteryLevel: "completed",
      knowledgeLectureAttempts: [{ id: "attempt", sectionId: "section", quizOutlineId: "quiz", runtimeSceneId: "quiz-scene", submittedAt: at,
        gradingSource: "server", gradingStatus: "failed", score: 0, maxScore: 10, knowledgePointIds: [], questions: [] }] } } };
  runtime = { version: 10, stageVersion: 3, currentStageIndex: course.currentStageIndex, uiState: { untouched: true }, earlyProjectAccess: course.earlyProjectAccess };
  stageProgress = { progress: { "ai-learning": 100 }, untouched: "keep" };
  mocks.user.mockImplementation(async (claims: AuthClaims) => ({ id: claims.sub, role: claims.role, sessionVersion: 1, status: "active" }));
  mocks.access.mockResolvedValue(true); mocks.load.mockImplementation(async () => structuredClone(course));
  mocks.tx.$queryRaw.mockImplementation(async () => [{ status: course.status === "teaching" ? "TEACHING" : "FINISHED", runtime,
    snapshot: encodePblTemplate(course), templateId: "template", templateVersionId: "version", activityId: "activity", title: course.name,
    offeringId: "offering", offeringStatus: "OPEN", activityArchivedAt: null, chapterArchivedAt: null,
    participationId: "participation", studentId: "student", joinedAt: new Date(at), stageProgress, progress: course.aiLearningProgress?.student ?? null }]);
  mocks.readClassroom.mockResolvedValue({ scenes: [
    { id: "scene", outlineId: "outline", type: "slide", stageKey: "ai-learning", audience: "student", generationPurpose: "knowledge-teaching" },
    { id: "quiz-scene", outlineId: "quiz", type: "quiz", stageKey: "ai-learning", audience: "student", generationPurpose: "knowledge-teaching" },
  ] });
  mocks.tx.classroomInstance.findUnique.mockImplementation(async () => ({ runtimeConfig: runtime, status: course.status === "teaching" ? "TEACHING" : "FINISHED",
    activity: { archivedAt: null, chapter: { archivedAt: null, offering: { status: "OPEN" } } } }));
  mocks.tx.classroomInstance.findUniqueOrThrow.mockImplementation(async () => ({ runtimeConfig: runtime }));
  mocks.tx.classroomInstance.update.mockImplementation(async ({ data }: { data: { runtimeConfig: typeof runtime } }) => {
    runtime = data.runtimeConfig; course.earlyProjectAccess = runtime.earlyProjectAccess as Course["earlyProjectAccess"]; course.version = Number(runtime.version);
  });
  mocks.tx.classroomParticipation.findFirst.mockImplementation(async () => ({ id: "participation", stageProgress,
    enrollment: { userId: "student", researchKey: "research" } }));
  mocks.tx.classroomParticipation.update.mockImplementation(async ({ data }: { data: { stageProgress: typeof stageProgress } }) => {
    stageProgress = data.stageProgress; course.students[0]!.earlyProjectEntry = stageProgress.earlyProjectEntry as NonNullable<Course["students"]>[number]["earlyProjectEntry"];
  });
  mocks.tx.domainEvent.create.mockImplementation(async ({ data }) => data);
});
describe("early project server admission", () => {
  it("persists opt-in, locks permission and preserves classroom stage, formal clock and other JSON data", async () => {
    const result = await enterProjectEarly("course", student, "window");
    expect(result.entry).toMatchObject({ windowId: "window", classroomId: "classroom" });
    expect(result.access.lockedAt).toBe(result.entry!.enteredAt);
    expect(runtime).toMatchObject({ version: 11, stageVersion: 3, currentStageIndex: 1, uiState: { untouched: true } });
    expect(stageProgress).toMatchObject({ progress: { "ai-learning": 100 }, untouched: "keep", earlyProjectEntry: result.entry });
    expect(mocks.tx.$queryRaw.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.lock.mock.invocationCallOrder[0]!);
    expect(mocks.publish.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.tx.domainEvent.create.mock.invocationCallOrder[0]!);
  });
  it("queues student entry before opening its transaction and reads only that student's private eligibility", async () => {
    await enterProjectEarly("course", student, "window");
    expect(mocks.admission).toHaveBeenCalledWith({ lowPriorityCourseId: "course" });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.tx.classroomInstance.findUnique).not.toHaveBeenCalled();
    expect(mocks.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(mocks.tx.$queryRaw.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.lock.mock.invocationCallOrder[0]!);
    expect(mocks.tx.$queryRaw.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.access.mock.invocationCallOrder[0]!);
    await getEarlyProjectAccessSummary("course", teacher);
    expect(mocks.load).toHaveBeenLastCalledWith("course", mocks.tx, undefined);
  });
  it("replays repeated clicks without duplicate entries or events", async () => {
    const first = await enterProjectEarly("course", student, "window");
    expect(await enterProjectEarly("course", student, "window")).toEqual(first);
    expect(mocks.tx.domainEvent.create).toHaveBeenCalledOnce();
    expect(mocks.tx.classroomParticipation.update).toHaveBeenCalledOnce();
  });
  it.each(["activityArchivedAt", "chapterArchivedAt", "offeringStatus", "status"])("rejects fresh joined %s before committing an entry", async field => {
    const read = mocks.tx.$queryRaw.getMockImplementation()!;
    mocks.tx.$queryRaw.mockImplementation(async () => (await read()).map((row: Record<string, unknown>) => ({ ...row,
      [field]: field.endsWith("ArchivedAt") ? new Date(at) : "CLOSED" })));
    await expect(enterProjectEarly("course", student, "window")).rejects.toMatchObject({ code: "CLASSROOM_READ_ONLY" });
    expect(mocks.tx.domainEvent.create).not.toHaveBeenCalled();
  });
  it("requires this learner's actual participation even if their enrollment and stale progress remain", async () => {
    const read = mocks.tx.$queryRaw.getMockImplementation()!;
    mocks.tx.$queryRaw.mockImplementation(async () => (await read()).map((row: Record<string, unknown>) => ({ ...row, participationId: null })));
    await expect(enterProjectEarly("course", student, "window")).rejects.toMatchObject({ code: "EARLY_PROJECT_NOT_ELIGIBLE" });
    expect(mocks.tx.classroomParticipation.update).not.toHaveBeenCalled();
  });
  it.each([1, 2])("uses the bound authored stage plan and fresh runtime index under evaluation contract %s", async contract => {
    const draft = emptyResourcePackageDraft();
    course.content.stagePlan = { schemaVersion: 2, source: "resource-package", stageMode: "explicit", totalMinutes: 40,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: ["ai-learning", "make"].map(key => ({ ...draft.stages.find(stage => stage.key === key)!, durationMin: 20 })) };
    // Snapshot stage arrays can be obsolete; the canonical plan controls the
    // stage indices in both the full projection and this admission projection.
    course.stages = [];
    runtime.currentStageIndex = 0; runtime.evaluationContractVersion = contract;
    expect((await enterProjectEarly("course", student, "window")).entry).toBeDefined();
    expect(runtime.currentStageIndex).toBe(0);
    runtime.currentStageIndex = 1;
    await expect(enterProjectEarly("course", student, "window")).rejects.toMatchObject({ code: "EARLY_PROJECT_STAGE_UNAVAILABLE" });
    expect(mocks.tx.domainEvent.create).toHaveBeenCalledOnce();
  });
  it("rechecks revoked identity and membership before replaying an existing entry", async () => {
    await enterProjectEarly("course", student, "window");
    mocks.user.mockResolvedValue({ sessionVersion: 2 });
    await expect(enterProjectEarly("course", student, "window")).rejects.toMatchObject({ code: "FORBIDDEN" });
    mocks.user.mockResolvedValue({ displayName: "学生", sessionVersion: 1 }); mocks.access.mockResolvedValue(false);
    await expect(enterProjectEarly("course", student, "window")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(mocks.tx.domainEvent.create).toHaveBeenCalledOnce();
  });
  it("serializes entry before disable and retains the permanent lock when students leave", async () => {
    const [entry, disable] = await Promise.allSettled([enterProjectEarly("course", student, "window"), setEarlyProjectAccess("course", teacher, false)]);
    expect(entry.status).toBe("fulfilled"); expect(disable).toMatchObject({ status: "rejected", reason: { code: "EARLY_PROJECT_ACCESS_LOCKED" } });
    course.students = [];
    await expect(setEarlyProjectAccess("course", teacher, false)).rejects.toMatchObject({ code: "EARLY_PROJECT_ACCESS_LOCKED" });
  });
  it("serializes disable before entry and permits closing an unused window", async () => {
    const [disable, entry] = await Promise.allSettled([setEarlyProjectAccess("course", teacher, false), enterProjectEarly("course", student, "window")]);
    expect(disable.status).toBe("fulfilled"); expect(entry).toMatchObject({ status: "rejected", reason: { code: "EARLY_PROJECT_ACCESS_DISABLED" } });
    expect(mocks.tx.classroomParticipation.update).not.toHaveBeenCalled();
  });
  it.each(["window", "incomplete", "quiz", "unavailable", "closed", "identity", "membership"])("rejects %s from fresh server evidence", async change => {
    if (change === "window") course.earlyProjectAccess!.windowId = "new";
    if (change === "incomplete") { course.aiLearningProgress!.student!.totalScenes = 1; course.aiLearningProgress!.student!.completedScenes = ["quiz-scene"]; }
    if (change === "quiz") course.aiLearningProgress!.student!.knowledgeLectureAttempts = [];
    if (change === "unavailable") mocks.readClassroom.mockResolvedValue(null);
    if (change === "closed") course.status = "finished";
    if (change === "identity") mocks.user.mockResolvedValue({ sessionVersion: 2 });
    if (change === "membership") mocks.access.mockResolvedValue(false);
    await expect(enterProjectEarly("course", student, "window")).rejects.toBeInstanceOf(Error);
    expect(mocks.tx.domainEvent.create).not.toHaveBeenCalled(); expect(mocks.tx.classroomParticipation.update).not.toHaveBeenCalled();
  });
  it("excludes optional micro-lessons and does not require a grade or passing score", async () => {
    mocks.readClassroom.mockResolvedValue({ scenes: [
      { id: "teacher-intro", type: "slide", stageKey: "launch", audience: "teacher", generationPurpose: "course-introduction" },
      { id: "optional-micro-lesson", type: "slide", stageKey: "ai-learning", audience: "student", generationPurpose: "adaptive-remediation" },
      { id: "scene", outlineId: "outline", type: "slide", stageKey: "ai-learning", audience: "student", generationPurpose: "knowledge-teaching" },
      { id: "quiz-scene", outlineId: "quiz", type: "quiz", stageKey: "ai-learning", audience: "student", generationPurpose: "knowledge-teaching" },
    ] });
    expect((await enterProjectEarly("course", student, "window")).entry).toBeDefined();
  });
  it("reports completion and entry separately while the teacher remains in the lecture", async () => {
    const initial = await getEarlyProjectAccessSummary("course", teacher);
    expect(initial).toMatchObject({ eligibleCount: 1, enteredCount: 0, students: [{ id: "student", eligible: true, entered: false, progress: 100 }] });
    await enterProjectEarly("course", student, "window");
    expect(await getEarlyProjectAccessSummary("course", teacher)).toMatchObject({ enteredCount: 1 });
    expect(course.currentStageIndex).toBe(1);
  });
  it("rejects role substitution before loading a classroom", async () => {
    await expect(setEarlyProjectAccess("course", student, true)).rejects.toMatchObject({ status: 403 });
    await expect(enterProjectEarly("course", teacher, "window")).rejects.toMatchObject({ status: 403 });
    expect(mocks.load).not.toHaveBeenCalled();
  });
});
