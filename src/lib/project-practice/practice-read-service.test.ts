// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiInteractionEvent } from "@/lib/session/types";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), instance: vi.fn(), design: vi.fn(), participations: vi.fn(), groups: vi.fn(), submissions: vi.fn(),
  signals: vi.fn(), supports: vi.fn(), conversations: vi.fn(), events: vi.fn(), documents: vi.fn(), external: vi.fn(), counts: vi.fn(),
}));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.authenticate }));
vi.mock("@/lib/db/client", () => ({ prisma: {
  classroomInstance: { findFirst: mocks.instance }, classroomParticipation: { findMany: mocks.participations },
  projectGroup: { findMany: mocks.groups }, classroomSubmission: { findMany: mocks.submissions },
  learningSignal: { findMany: mocks.signals }, aiSupportRecord: { findMany: mocks.supports },
  aiConversation: { findMany: mocks.conversations }, $queryRaw: mocks.counts,
} }));
vi.mock("@/lib/db/classroom-design-cache", () => ({ readClassroomDesign: mocks.design }));
vi.mock("@/lib/ai-collaboration/audit-read", () => ({ loadCourseAiInteractionEvents: mocks.events }));
vi.mock("@/lib/companion/server-store", () => ({ projectCompanionThread: vi.fn() }));
vi.mock("./versions", () => ({ listProjectDocumentVersions: mocks.documents }));
vi.mock("@/lib/showcase/state", () => ({ loadProjectFileVersions: mocks.external }));

import { getProjectPracticeStudentDetail, getProjectPracticeSummary } from "./practice-read-service";
import { invalidateProjectPracticeSummary } from "./practice-summary-cache";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";

const date = new Date("2026-10-29T01:00:00Z");
const instance = {
  id: "course", activityId: "activity", templateVersionId: "template-version", templateVersion: { id: "template-version", status: "PUBLISHED" },
  activity: { title: "课堂", chapter: { offeringId: "offering" } },
  runtimeConfig: { currentStageIndex: 2, stageVersion: 3, makeArtifactMode: "document" }, createdAt: date, updatedAt: date,
};
const participant = (id: string) => ({ id: `p-${id}`, firstEnteredAt: null, lastEnteredAt: date, stageProgress: {},
  enrollment: { userId: id, joinedAt: date, user: { displayName: `学生 ${id}` } } });
const artifact = { id: "saved-work", courseId: "course", studentId: "one", stageKey: "make", type: "document", title: "报告",
  content: "<p>私密正文</p>", status: "submitted", version: 3, submittedAt: date.toISOString(), createdAt: date.toISOString(), updatedAt: date.toISOString() };
const saved = { id: "storage-submission", participationId: "p-one", stageKey: "make:document", payload: { collection: "submissions", view: artifact },
  status: "SUBMITTED", submittedAt: date, createdAt: date, updatedAt: date };
const event = (studentId: string, kind: "request" | "response"): AiInteractionEvent => ({ id: `${studentId}-${kind}`, courseId: "course", studentId,
  stageKey: "make", eventType: kind, actorRole: kind === "request" ? "student" : "ai", source: "sidebar", requestId: `${studentId}-request`,
  conversationId: `${studentId}-conversation`,
  content: "私密协作对话", payload: kind === "response" ? { kind: "boundary" } : {}, createdAt: date.toISOString() });
const request = (studentId?: string, stageIndex = "2") => new Request(`http://localhost/api/courses/course/project-practice/${studentId ? `students/${studentId}` : "summary"}?stageIndex=${stageIndex}`);

beforeEach(() => {
  vi.clearAllMocks();
  invalidateProjectPracticeSummary("course");
  mocks.authenticate.mockResolvedValue({ claims: { role: "teacher", sub: "teacher" } });
  mocks.instance.mockResolvedValue(instance);
  mocks.design.mockResolvedValue(createPblTemplateCourse("template"));
  mocks.participations.mockImplementation(async query => [participant("one"), participant("two")]
    .filter(row => !query.where.enrollment?.userId || query.where.enrollment.userId === row.enrollment.userId));
  mocks.groups.mockResolvedValue([]);
  mocks.submissions.mockResolvedValue([saved]);
  mocks.signals.mockImplementation(async query => query.where.participationId.in.includes("p-one") ? [{ payload: { view: {
    id: "signal", courseId: "course", studentId: "one", stageKey: "make", status: "open", title: "私密提醒", lastDetectedAt: date.toISOString(),
  } } }] : []);
  mocks.supports.mockResolvedValue([{ structuredPayload: { collection: "studentAiDecisions", view: {
    id: "decision", contributionId: "proposal", courseId: "course", studentId: "one", stageKey: "make",
    decision: "adopted", reason: "私密建议处理", decidedAt: date.toISOString(),
  } } }]);
  mocks.conversations.mockResolvedValue([]);
  mocks.events.mockImplementation(async (_courseId, _db, studentId) => [event("one", "request"), event("one", "response"), event("two", "request")]
    .filter(row => !studentId || row.studentId === studentId));
  mocks.documents.mockResolvedValue([]);
  mocks.external.mockResolvedValue([]);
  mocks.counts.mockResolvedValue([{ studentId: "one", pendingCount: 2, reviewedCount: 1, dismissedCount: 3 }]);
});

describe("focused teacher project practice reads", () => {
  it("preserves progress, decisions and collaboration counters without exposing bodies in the overview", async () => {
    const response = await getProjectPracticeSummary(request(), "course");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    const body = await response.json();
    expect(body).toMatchObject({ courseId: "course", stageIndex: 2, stageVersion: 3 });
    expect(body.rows).toHaveLength(2);
    expect(body.rows[0]).toMatchObject({ student: { id: "one" }, contentCharacters: 4, contentCharactersKnown: true,
      submitted: true, submissionCount: 1, progressState: "submitted", dialogueRounds: 1, boundaryTriggerCount: 1,
      signalCount: 1, decisionCounts: { adopted: 1, modified: 0, rejected: 0, pending: 0 },
      reminderCounts: { pendingCount: 2, reviewedCount: 1, dismissedCount: 3 } });
    expect(body.rows[1]).toMatchObject({ progressState: "not-started", submissionCount: 0, dialogueRounds: 1,
      reminderCounts: { pendingCount: 0, reviewedCount: 0, dismissedCount: 0 } });
    expect(JSON.stringify(body)).not.toContain("私密");
    for (const key of ["artifact", "documentVersions", "externalVersions", "aiEvents", "turns", "decisions", "signals"]) expect(body.rows[0]).not.toHaveProperty(key);
    expect(mocks.documents).toHaveBeenCalledWith(expect.objectContaining({ courseId: "course", includeSourceHtml: false }), expect.anything());
  });

  it("reuses computation but authenticates and checks current teacher membership on every request", async () => {
    expect((await getProjectPracticeSummary(request(), "course")).status).toBe(200);
    expect((await getProjectPracticeSummary(request(), "course")).status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledTimes(2);
    expect(mocks.instance).toHaveBeenCalledTimes(2);
    expect(mocks.submissions).toHaveBeenCalledTimes(1);
    expect(mocks.instance).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "course", activity: {
      chapter: { offering: { teachers: { some: { userId: "teacher" } } } },
    } } }));
    mocks.instance.mockResolvedValue(null);
    expect((await getProjectPracticeSummary(request(), "course")).status).toBe(403);
    expect(mocks.submissions).toHaveBeenCalledTimes(1);
  });

  it("keeps the work viewer's two version IDs separate from analytics submission-receipt deduplication", async () => {
    mocks.documents.mockResolvedValue([1, 2].map(sequence => ({
      id: `document-${sequence}`, courseId: "course", studentId: "one", stageKey: "make", submissionId: artifact.id,
      sequence, sourceVersion: 2, title: "报告", sourceHtml: "", status: "submitted", submittedAt: date.toISOString(), createdAt: date.toISOString(),
    })));
    const body = await (await getProjectPracticeSummary(request(), "course")).json();
    expect(body.rows[0]).toMatchObject({ submitted: true, submissionCount: 1, workSubmissionCount: 2 });
    const detail = await (await getProjectPracticeStudentDetail(request("one"), "course", "one")).json();
    expect(detail.row.documentVersions).toHaveLength(2);
    expect(detail.row.submissionCount).toBe(1);
  });

  it("refuses anonymous, student and obsolete-stage requests before reading practice data", async () => {
    mocks.authenticate.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
    expect((await getProjectPracticeSummary(request(), "course")).status).toBe(401);
    mocks.authenticate.mockResolvedValueOnce({ claims: { sub: "student", role: "student" } });
    expect((await getProjectPracticeSummary(request(), "course")).status).toBe(403);
    expect((await getProjectPracticeSummary(request(undefined, "1"), "course")).status).toBe(409);
    expect((await getProjectPracticeSummary(request(undefined, "NaN"), "course")).status).toBe(400);
    expect((await getProjectPracticeSummary(new Request(`${request().url}&stageVersion=2`), "course")).status).toBe(409);
    expect((await getProjectPracticeSummary(new Request(`${request().url}&stageVersion=-1`), "course")).status).toBe(400);
    expect(mocks.submissions).not.toHaveBeenCalled();
    expect(mocks.counts).not.toHaveBeenCalled();
  });

  it("a formal-commit invalidation recomputes the overview without using classroom version as an unchanged signal", async () => {
    await getProjectPracticeSummary(request(), "course");
    mocks.submissions.mockResolvedValue([{ ...saved, payload: { ...saved.payload, view: { ...artifact, content: "<p>更新后的学生作品</p>" } } }]);
    invalidateProjectPracticeSummary("course");
    const body = await (await getProjectPracticeSummary(request(), "course")).json();
    expect(body.rows[0].contentCharacters).toBe(8);
    expect(mocks.submissions).toHaveBeenCalledTimes(2);
  });

  it("reads the selected student's saved artifact, transcript, decisions and learning signals only", async () => {
    const response = await getProjectPracticeStudentDetail(request("one"), "course", "one");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.row).toMatchObject({ student: { id: "one" }, artifact: { content: artifact.content },
      decisions: [{ decision: "adopted", summary: "私密建议处理" }], signals: [{ title: "私密提醒" }] });
    expect(body.row.turns).toHaveLength(1);
    expect(body.row.aiEvents.every((row: AiInteractionEvent) => row.studentId === "one")).toBe(true);
    expect(mocks.participations).toHaveBeenCalledWith(expect.objectContaining({ where: { instanceId: "course", enrollment: { userId: "one" } } }));
    expect(mocks.groups).toHaveBeenCalledWith(expect.objectContaining({ where: { offeringId: "offering", members: { some: { userId: "one", leftAt: null } } } }));
    expect(mocks.signals).toHaveBeenCalledWith(expect.objectContaining({ where: { participationId: { in: ["p-one"] } } }));
    expect(mocks.conversations).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "one", participation: { instanceId: "course" } }) }));
    expect(mocks.events).toHaveBeenCalledWith("course", expect.anything(), "one");
    expect(mocks.documents).toHaveBeenCalledWith(expect.objectContaining({ courseId: "course", studentId: "one", includeSourceHtml: true }), expect.anything());
    expect(mocks.external).toHaveBeenCalledWith("course", expect.anything(), "one");
    expect(mocks.supports).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      AND: expect.arrayContaining([{ structuredPayload: { path: ["view", "studentId"], equals: "one" } }]),
    }) }));
    expect(mocks.submissions).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      participation: { instanceId: "course" }, OR: expect.arrayContaining([{ participationId: { in: ["p-one"] } }]),
    }) }));
    expect(mocks.counts).not.toHaveBeenCalled();
  });

  it("rejects a student outside this classroom without reading any practice record", async () => {
    const response = await getProjectPracticeStudentDetail(request("outsider"), "course", "outsider");
    expect(response.status).toBe(404);
    expect(mocks.submissions).not.toHaveBeenCalled();
    expect(mocks.events).not.toHaveBeenCalled();
  });

  it("keeps group-owned work visible while restricting detail queries to the selected student's groups", async () => {
    mocks.groups.mockResolvedValue([{ id: "offering:grp-team", name: "组", createdAt: date, updatedAt: date,
      members: [{ userId: "one" }, { userId: "two" }] }]);
    mocks.submissions.mockResolvedValue([{ ...saved, participationId: "p-two", payload: { collection: "submissions", view: { ...artifact, studentId: "two", groupId: "grp-team" } } }]);
    const response = await getProjectPracticeStudentDetail(request("one"), "course", "one");
    const body = await response.json();
    expect(body.row.artifact.content).toBe(artifact.content);
    expect(body.row.student.id).toBe("one");
    expect(mocks.submissions).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      OR: expect.arrayContaining([{ payload: { path: ["view", "groupId"], equals: "grp-team" } }]),
    }) }));
  });
});
