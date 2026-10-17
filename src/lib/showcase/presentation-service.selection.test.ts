// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";

const mocks = vi.hoisted(() => ({ canAccess: vi.fn(), course: {} as Record<string, unknown>, rows: [] as Array<Record<string, unknown>>, store: {
  loadCourse: vi.fn(), listStudents: vi.fn(), listMembers: vi.fn(), listDocuments: vi.fn(), listFiles: vi.fn(), listPresentations: vi.fn(),
  findPresentation: vi.fn(), findGroup: vi.fn(), findMember: vi.fn(), findDocument: vi.fn(), findFile: vi.fn(), findParticipation: vi.fn(),
  createPresentation: vi.fn(), updatePresentation: vi.fn(), updatePresentations: vi.fn(), lock: vi.fn(), updateCourse: vi.fn(), transaction: vi.fn(),
} }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
vi.mock("./persistence", () => ({ showcaseStore: mocks.store }));
vi.mock("./state", () => ({ rowToSnapshot: (row: unknown) => row, loadShowcaseState: vi.fn() }));
vi.mock("@/lib/platform/access", () => ({ canAccessLegacyCourse: mocks.canAccess }));
vi.mock("@/lib/realtime/event-bus", () => ({ publishCourseEvent: vi.fn(async () => undefined) }));

import { executeShowcaseAction, getShowcaseData } from "./presentation-service";
const teacher = { sub: "teacher", role: "teacher" } as AuthClaims;
const student = { sub: "s2", role: "student" } as AuthClaims;
const action = { action: "save-queue" as const, selectionMode: "teacher-selected" as const, selectedStudentIds: ["s1"], orderedStudentIds: ["s1"], minutesPerStudent: 2, presentationSec: 80, discussionSec: 30, transitionSec: 10 };

describe("selected showcase lifecycle", () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.canAccess.mockResolvedValue(true);
    mocks.course = { id: "course", status: "teaching", currentStageIndex: 3, stages: ["launch", "ai-learning", "make", "showcase", "reflection"].map((key) => ({ key })),
      presentingStudentId: null, presentingGroupId: null, uiState: {}, content: { stagePlan: { schemaVersion: 2, stages: [{ key: "showcase", durationMin: 3 }] } } };
    mocks.rows = [];
    mocks.store.loadCourse.mockImplementation(async () => mocks.course);
    mocks.store.listStudents.mockResolvedValue([{ id: "s1", name: "甲" }, { id: "s2", name: "乙" }]);
    mocks.store.listMembers.mockResolvedValue([{ groupId: "g1", studentId: "s1", studentName: "甲" }, { groupId: "g2", studentId: "s2", studentName: "乙" }]);
    mocks.store.listDocuments.mockResolvedValue([]); mocks.store.listFiles.mockResolvedValue([]);
    mocks.store.listPresentations.mockImplementation(async () => mocks.rows);
    mocks.store.findPresentation.mockResolvedValue(null);
    mocks.store.transaction.mockImplementation(async (fn) => fn(mocks.store));
    mocks.store.updateCourse.mockImplementation(async ({ data }) => { mocks.course = { ...mocks.course, ...data }; });
    mocks.store.findGroup.mockResolvedValue({ id: "g2" });
    mocks.store.findMember.mockResolvedValue({ studentId: "s2", studentName: "乙", groupId: "g2" });
    mocks.store.findParticipation.mockResolvedValue({ id: "participation-s2" });
    mocks.store.updatePresentations.mockResolvedValue({ count: 0 });
    mocks.store.createPresentation.mockImplementation(async ({ data }) => ({ ...data, revision: 1, requestedAt: new Date(), updatedAt: new Date(), rejectionReason: null, endedAt: null, evaluatedAt: null, evaluatedBy: null, evaluationNote: null }));
  });
  it("checks live access once and does not load archives when access was revoked", async () => {
    mocks.canAccess.mockResolvedValue(false);
    await expect(getShowcaseData("course", student)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(mocks.canAccess).toHaveBeenCalledOnce();
    expect(mocks.store.loadCourse).not.toHaveBeenCalled();
    expect(mocks.store.listDocuments).not.toHaveBeenCalled();
  });
  it("uses summaries while preserving shared queue order and student artifact privacy", async () => {
    mocks.course.content = { stagePlan: { schemaVersion: 1, stages: [] } };
    mocks.store.listDocuments.mockResolvedValue(["s1", "s2"].map((studentId, i) => ({ id: `version-${i}`, courseId: "course", submissionId: `submission-${i}`, studentId, stageKey: "make", sequence: 1, sourceVersion: 1, title: `private-${studentId}`, sourceHtml: "", status: "submitted", createdAt: new Date(1_000 + i), submittedAt: new Date(1_000 + i) })));
    const teacherView = await getShowcaseData("course", teacher);
    const studentView = await getShowcaseData("course", student);
    expect(mocks.store.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ where: { courseId: "course", stageKey: "make" }, select: { sourceHtml: false } }));
    expect(studentView.queue.map(row => row.studentId)).toEqual(teacherView.queue.map(row => row.studentId));
    expect(JSON.stringify(studentView)).not.toContain("private-s1");
    expect(JSON.stringify(studentView)).toContain("private-s2");
  });
  it("joins identical student GET inputs only while pending, then independently redacts complete results", async () => {
    const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };
    const roster = deferred<Array<{ id: string; name: string }>>();
    const documents = deferred<Array<Record<string, unknown>>>();
    const presentations = deferred<Array<Record<string, unknown>>>();
    mocks.course.content = { stagePlan: { schemaVersion: 1, stages: [] } };
    mocks.store.listStudents.mockImplementation(() => roster.promise);
    mocks.store.listDocuments.mockImplementation(() => documents.promise);
    mocks.store.listPresentations.mockImplementation(() => presentations.promise);
    const a = getShowcaseData("course", { role: "student", sub: "s1" } as AuthClaims);
    const b = getShowcaseData("course", student);
    await vi.waitFor(() => expect(mocks.store.listStudents).toHaveBeenCalledOnce());
    expect(mocks.canAccess).toHaveBeenCalledTimes(2);
    expect(mocks.store.loadCourse).toHaveBeenCalledTimes(2);
    expect(mocks.store.listMembers).toHaveBeenCalledOnce();
    roster.resolve([{ id: "s1", name: "甲" }, { id: "s2", name: "乙" }]);
    await vi.waitFor(() => expect(mocks.store.listDocuments).toHaveBeenCalledOnce());
    expect(mocks.store.listFiles).toHaveBeenCalledOnce();
    const docRows = ["s1", "s2"].flatMap(studentId => [1, 2].map(sequence => ({ id: `${studentId}-${sequence}`, courseId: "course", submissionId: studentId,
      studentId, stageKey: "make", sequence, sourceVersion: sequence, title: `private-${studentId}-${sequence}`, sourceHtml: "", status: "submitted", createdAt: new Date(sequence * 1000), submittedAt: new Date(sequence * 1000) })));
    documents.resolve(docRows);
    await vi.waitFor(() => expect(mocks.store.listPresentations).toHaveBeenCalledOnce());
    const presentationRows = ["s1", "s2"].flatMap(studentId => ["ended", "rejected"].map(status => ({ id: `${studentId}-${status}`, studentId, status, updatedAt: "2026-10-01T00:00:00Z", evaluationNote: "teacher-private", evaluatedBy: "teacher" })));
    presentations.resolve(presentationRows);
    const [left, right] = await Promise.all([a, b]);
    expect(left.queue.map(row => row.studentId)).toEqual(right.queue.map(row => row.studentId));
    expect(left.presentations.map(row => row.id)).toEqual(["s1-ended", "s1-rejected"]);
    expect(right.presentations.map(row => row.id)).toEqual(["s2-ended", "s2-rejected"]);
    expect(JSON.stringify(left)).not.toContain("private-s2");
    expect(JSON.stringify(right)).not.toContain("private-s1");
    expect(JSON.stringify([left, right])).not.toContain("teacher-private");
    left.queue[0].studentName = "mutated response";
    expect(right.queue[0].studentName).not.toBe("mutated response");
    expect(presentationRows[0].evaluationNote).toBe("teacher-private");
    // No settled response reuse: complete underlying history is read again.
    mocks.store.listPresentations.mockResolvedValue([...presentationRows, { id: "new", studentId: "s2", status: "ended", updatedAt: "2026-10-02T00:00:00Z" }]);
    const fresh = await getShowcaseData("course", student);
    expect(fresh.presentations.map(row => row.id)).toContain("new");
    for (const read of [mocks.store.listStudents, mocks.store.listMembers, mocks.store.listDocuments, mocks.store.listFiles, mocks.store.listPresentations]) expect(read).toHaveBeenCalledTimes(2);
  });
  it("does not share teacher or mutation readback inputs and never shares an access decision", async () => {
    let release!: (value: Array<{ id: string; name: string }>) => void;
    const roster = new Promise<Array<{ id: string; name: string }>>(yes => { release = yes; });
    mocks.store.listStudents.mockImplementation(() => roster);
    const reads = [getShowcaseData("course", student), getShowcaseData("course", teacher), getShowcaseData("course", student, false)];
    await vi.waitFor(() => expect(mocks.store.listStudents).toHaveBeenCalledTimes(3));
    mocks.canAccess.mockResolvedValueOnce(false);
    await expect(getShowcaseData("course", student)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.store.listStudents).toHaveBeenCalledTimes(3);
    release([{ id: "s1", name: "甲" }, { id: "s2", name: "乙" }]);
    await Promise.all(reads);
    expect(mocks.canAccess).toHaveBeenCalledTimes(4);
    for (const read of [mocks.store.listMembers, mocks.store.listDocuments, mocks.store.listFiles, mocks.store.listPresentations]) expect(read).toHaveBeenCalledTimes(3);
  });
  it("starts with an empty shortlist, keeps the complete roster and persists selected seconds", async () => {
    expect((await getShowcaseData("course", teacher)).queue).toEqual([]);
    const result = await executeShowcaseAction("course", action, teacher);
    expect(result).toMatchObject({ students: [{ studentId: "s1" }, { studentId: "s2" }], queue: [{ studentId: "s1" }], budget: { plannedRemainingSec: 120, stageRemainingSec: 180, overrunSec: 0 } });
    expect((await getShowcaseData("course", teacher)).queue.map((item) => item.studentId)).toEqual(["s1"]);
  });
  it("uses the confirmed resource-package presenter count and timings before the teacher saves a queue", async () => {
    mocks.course.content = { stagePlan: { schemaVersion: 2, stages: [{ key: "showcase", durationMin: 10, requirements: "每位学生汇报90秒，点评30秒，衔接5秒", teacherActions: "选取5名学生现场汇报", aiActions: "", outputs: "" }] } };
    const result = await getShowcaseData("course", teacher);
    expect(result.queueConfig).toMatchObject({ presenterCount: 5, presentationSec: 90, discussionSec: 30, transitionSec: 5, minutesPerStudent: 125 / 60 });
  });
  it("rejects a shortlist exceeding the stage budget and rejects foreign students", async () => {
    await expect(executeShowcaseAction("course", { ...action, selectedStudentIds: ["s1", "s2"] }, teacher)).rejects.toMatchObject({ code: "SHOWCASE_BUDGET_EXCEEDED" });
    await expect(executeShowcaseAction("course", { ...action, selectedStudentIds: ["foreign"] }, teacher)).rejects.toMatchObject({ code: "INVALID_QUEUE" });
    expect(mocks.store.updateCourse).not.toHaveBeenCalled();
  });
  it("checks the live remaining stage budget after refresh without resetting elapsed time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-12T10:01:00Z"));
    const clock = { schemaVersion: 1, status: "running", sessionStartedAt: "2026-09-12T10:00:00Z", lastResumedAt: "2026-09-12T10:00:00Z", activeStageKey: "showcase", updatedAt: "2026-09-12T10:00:00Z", stages: [{ stageKey: "showcase", label: "汇报", basePlannedSec: 180, adjustmentSec: 0, elapsedSec: 10, status: "active" }] };
    mocks.course.uiState = { classroomTiming: clock };
    expect((await getShowcaseData("course", teacher)).budget?.stageRemainingSec).toBe(110);
    await expect(executeShowcaseAction("course", action, teacher)).rejects.toMatchObject({ code: "SHOWCASE_BUDGET_EXCEEDED" });
    const saved = await executeShowcaseAction("course", { ...action, presentationSec: 70 }, teacher);
    expect("budget" in saved && saved.budget).toMatchObject({ stageRemainingSec: 110, plannedRemainingSec: 110 });
    expect((mocks.course.uiState as Record<string, unknown>).classroomTiming).toEqual(clock);
  });
  it("rejects assigning or starting projection for an unselected student and blocks student-side starts", async () => {
    await expect(executeShowcaseAction("course", { action: "assign", groupId: "g2", studentId: "s2" }, teacher)).rejects.toMatchObject({ code: "STUDENT_NOT_SELECTED" });
    await expect(executeShowcaseAction("course", { action: "start", studentId: "s2", artifactKind: "pdf", artifactVersionId: "artifact", displayMode: "slides" }, teacher)).rejects.toMatchObject({ code: "STUDENT_NOT_SELECTED" });
    await expect(executeShowcaseAction("course", { action: "start", studentId: "s2", artifactKind: "pdf", artifactVersionId: "artifact", displayMode: "slides" }, student)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("creates an active projection directly from the teacher-selected student's material", async () => {
    mocks.course.presentingStudentId = "s2";
    mocks.course.presentingGroupId = "g2";
    mocks.course.uiState = { showcaseReporting: { schemaVersion: 2, selectionMode: "teacher-selected", selectedStudentIds: ["s2"], orderedStudentIds: ["s2"] } };
    mocks.store.findFile.mockResolvedValue({ id: "artifact", title: "乙的汇报.pdf" });
    const result = await executeShowcaseAction("course", { action: "start", studentId: "s2", artifactKind: "pdf", artifactVersionId: "artifact", displayMode: "slides" }, teacher);
    expect(result).toMatchObject({ studentId: "s2", artifactVersionId: "artifact", status: "active", displayMode: "slides" });
    expect(mocks.store.createPresentation).toHaveBeenCalledWith({ data: expect.objectContaining({
      studentId: "s2",
      groupId: "g2",
      artifactKind: "pdf",
      artifactVersionId: "artifact",
      status: "active",
      reviewedBy: "teacher",
    }) });
  });
  it("keeps old v1 classrooms on their original roster queue and preserves started history", async () => {
    mocks.course.content = { stagePlan: { schemaVersion: 1, stages: [] } };
    expect((await getShowcaseData("course", teacher)).queue.map((item) => item.studentId).sort()).toEqual(["s1", "s2"]);
    mocks.course.content = { stagePlan: { schemaVersion: 2, stages: [{ key: "showcase", durationMin: 3 }] } };
    mocks.course.uiState = { showcaseReporting: { schemaVersion: 2, selectedStudentIds: ["s1"], orderedStudentIds: ["s1"] } };
    mocks.rows = [{ studentId: "s1", status: "ended", updatedAt: "2026-09-12T10:00:00Z" }];
    await expect(executeShowcaseAction("course", { ...action, selectedStudentIds: [], orderedStudentIds: [] }, teacher)).rejects.toMatchObject({ code: "QUEUE_LOCKED" });
  });
});
