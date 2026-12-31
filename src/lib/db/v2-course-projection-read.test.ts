import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { AiInteractionEvent } from "@/lib/session/types";

const mocks = vi.hoisted(() => ({
  loadAiEvents: vi.fn(),
}));
vi.mock("@/lib/ai-collaboration/audit-read", () => ({ loadCourseAiInteractionEvents: mocks.loadAiEvents }));
vi.mock("@/lib/companion/server-store", () => ({ loadCompanionState: vi.fn(async () => ({})) }));
vi.mock("@/lib/showcase/state", () => ({ loadShowcaseState: vi.fn(async () => ({})) }));
vi.mock("@/lib/project-practice/versions", () => ({ listProjectDocumentVersions: vi.fn(async () => []) }));

import { loadInstanceCourse } from "./v2-course-projection";
import { prisma } from "./client";
import { createPblTemplateCourse, encodePblTemplate } from "@/lib/platform/pbl-template";
import { emptyResourcePackageDraft } from "@/lib/resource-package/types";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";

describe("V2 classroom AI evidence readback", () => {
  it("shares only matching classroom queries and fences both student and roster reads by the captured cursor", async () => {
    let finish!: (result: null) => void;
    const gate = new Promise<null>(resolve => { finish = resolve; });
    const query = vi.spyOn(prisma.classroomInstance, "findUnique").mockReturnValue(gate as ReturnType<typeof prisma.classroomInstance.findUnique>);
    const read = (studentId: string, eventCursor: string, classroom = "one") =>
      loadInstanceCourse(classroom, prisma, { studentId, eventCursor });
    try {
      const reads = [read("a", "0"), read("a", "0"), read("b", "0"), read("a", "new"), read("a", "0", "two")];
      finish(null);
      await Promise.all(reads);
      expect(query.mock.calls.map(([args]) => args.where.id)).toEqual(["one", "one", "two"]);
    } finally { query.mockRestore(); }
  });
  it("restores the server entry in full and personal read projections without changing the teacher stage", async () => {
    const at = new Date("2026-11-09T01:00:00Z");
    const access = { enabled: true, windowId: "window", lockedAt: at.toISOString() };
    const entry = { windowId: "window", enteredAt: at.toISOString(), classroomId: "classroom" };
    const instance = { id: "instance", createdAt: at, updatedAt: at, status: "TEACHING",
      runtimeConfig: { currentStageIndex: 1, earlyProjectAccess: access },
      templateVersionId: "version", templateVersion: { templateId: "template", snapshot: encodePblTemplate(createPblTemplateCourse("template", { aiLearningClassroomId: "classroom" })) },
      activityId: "activity", activity: { title: "Project", config: {}, chapter: { offeringId: "offering", offering: { invitations: [] } } },
      participations: [{ id: "participation", enrollmentId: "enrollment", firstEnteredAt: at, lastEnteredAt: at,
        stageProgress: { progress: { "ai-learning": 100 }, earlyProjectEntry: entry },
        enrollment: { userId: "student", offeringId: "offering", joinedAt: at, user: { id: "student", displayName: "学生" } } },
        { id: "wrong-participation", enrollmentId: "other-enrollment", firstEnteredAt: at, lastEnteredAt: at,
          stageProgress: { progress: { "ai-learning": 3 } },
          enrollment: { userId: "foreign-student", offeringId: "other-offering", joinedAt: at, user: { id: "foreign-student", displayName: "另一班" } } }] };
    mocks.loadAiEvents.mockResolvedValue([]);
    const empty = { findMany: vi.fn(async () => []), count: vi.fn(async () => 1) };
    const db = new Proxy({}, { get: (_, name) => typeof name === "symbol" || name === "then" ? undefined
      : name === "$queryRaw" ? vi.fn(async () => [{ durationRows: [], sceneRows: [] }])
        : name === "classroomInstance" ? { findUnique: vi.fn(async () => instance) } : empty }) as Prisma.TransactionClient;
    for (const scope of [undefined, { studentId: "student" }]) {
      const course = await loadInstanceCourse("instance", db, scope);
      expect(course?.students.map(student => student.id)).toEqual(["student"]);
      expect(course?.classroomPopulation?.enteredCount).toBe(1);
      expect(course?.earlyProjectAccess).toEqual(access);
      expect(course?.students[0]?.earlyProjectEntry).toEqual(entry);
      expect(course?.students[0]?.stageProgress["ai-learning"]).toBe(100);
      expect(course?.currentStageIndex).toBe(1);
    }
  });
  it.each([
    { label: "teacher-input AI only", source: "teacher-input", enabledKeys: ["ai-learning"], stageIndex: 0 },
    { label: "package launch, AI and practice", source: "resource-package", enabledKeys: ["launch", "ai-learning", "make"], stageIndex: 2 },
    { label: "legacy five stages", source: undefined, enabledKeys: ["launch", "ai-learning", "make", "showcase", "reflection"], stageIndex: 4 },
  ] as const)("preserves active stages and runtime indices for $label", async ({ source, enabledKeys, stageIndex }) => {
    const template = createPblTemplateCourse("template");
    if (source) {
      template.content.stagePlan = { schemaVersion: 2, source, stageMode: "configurable", totalMinutes: 135,
        lessonCount: 3, minutesPerLesson: 45, evaluationCriteria: "", reflectionQuestions: [],
        stages: emptyResourcePackageDraft().stages.map((stage) => ({ ...stage,
          enabled: (enabledKeys as readonly string[]).includes(stage.key), durationMin: stage.key === "ai-learning" ? 60 : null })) };
      template.stages = getStagesForCourseStagePlan(template.content.stagePlan);
    }
    const now = new Date("2026-10-28T01:00:00Z");
    const instance = {
      id: "instance", createdAt: now, updatedAt: now, status: "TEACHING",
      runtimeConfig: { evaluationContractVersion: 2, currentStageIndex: stageIndex },
      templateVersionId: "version", templateVersion: { templateId: "template", snapshot: encodePblTemplate(template) },
      activityId: "activity", activity: { title: "Project", config: {}, chapter: { offeringId: "offering", offering: { invitations: [] } } },
      participations: [],
    };
    mocks.loadAiEvents.mockResolvedValue([]);
    const empty = { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) };
    const db = new Proxy({}, { get: (_, name) => typeof name === "symbol" || name === "then" ? undefined
      : name === "classroomInstance" ? { findUnique: vi.fn(async () => instance) } : empty }) as Prisma.TransactionClient;
    for (const studentId of [undefined, "student"]) {
      const course = await loadInstanceCourse("instance", db, studentId ? { studentId } : undefined);
      expect(course?.stages.map(({ key }) => key)).toEqual(enabledKeys);
      expect(course?.currentStageIndex).toBe(stageIndex);
      expect(course?.stages[stageIndex]?.key).toBe(enabledKeys[stageIndex]);
      expect(course?.content.stagePlan?.stages).toEqual(template.content.stagePlan?.stages);
      if (source) expect(course?.content.stagePlan?.stages).toHaveLength(5);
    }
  });

  it.each([undefined, false, true])("reads monitoring only from the run override %s", async (monitoring) => {
    const template = createPblTemplateCourse("template");
    template.pblConfig!.documentPasteMonitoringEnabled = true;
    const now = new Date("2026-09-01T01:00:00Z");
    const instance = {
      id: "instance", createdAt: now, updatedAt: now, status: "TEACHING",
      runtimeConfig: monitoring === undefined ? {} : { documentPasteMonitoringEnabled: monitoring },
      templateVersionId: "version", templateVersion: { templateId: "template", snapshot: encodePblTemplate(template) },
      activityId: "activity", activity: { title: "Project", config: {}, chapter: { offeringId: "offering", offering: { invitations: [] } } },
      participations: [],
    };
    mocks.loadAiEvents.mockResolvedValue([]);
    const empty = { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) };
    const db = new Proxy({}, { get: (_, name) => typeof name === "symbol" || name === "then" ? undefined
      : name === "classroomInstance" ? { findUnique: vi.fn(async () => instance) } : empty }) as Prisma.TransactionClient;
    expect((await loadInstanceCourse("instance", db))?.pblConfig?.documentPasteMonitoringEnabled).toBe(monitoring === true);
  });
  it.each([undefined, 2].flatMap(contractVersion => [undefined, "student"].map(studentId => ({ contractVersion, studentId }))))("keeps the general projection scoped for $contractVersion / $studentId", async ({ contractVersion, studentId }) => {
    const event: AiInteractionEvent = {
      id: "event-1", courseId: "instance", studentId: "student", stageKey: "make",
      conversationId: "conversation", source: "sidebar", eventType: "request",
      actorRole: "student", content: "如何验证？", createdAt: "2026-09-01T01:00:00Z",
    };
    mocks.loadAiEvents.mockResolvedValue([event]);
    const now = new Date("2026-09-01T01:00:00Z");
    const instance = {
      id: "instance", createdAt: now, updatedAt: now, status: "TEACHING", runtimeConfig: contractVersion ? { evaluationContractVersion: contractVersion, posttestAccess: { status: "closed", version: 0 } } : {},
      templateVersionId: "version", templateVersion: { templateId: "template", snapshot: {} },
      activityId: "activity", activity: {
        title: "Project", config: {}, chapter: { offeringId: "offering", offering: { invitations: [] } },
      },
      participations: [],
    };
    const empty = { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) };
    const reflectionView = { id: "new-reflection", courseId: "instance", studentId: "student", studentName: "学生",
      improvementPlan: "补充验证", createdAt: now.toISOString(), updatedAt: now.toISOString() };
    const oldReflection = { ...reflectionView, id: "old-reflection", content: "旧反思正文" };
    const newFeedback = { id: "new-feedback", content: "新格式教师反馈" };
    const oldFeedback = { id: "old-feedback", content: "旧格式教师反馈" };
    const outcomes = {
      reflection: { findMany: vi.fn(async () => [
        { id: reflectionView.id, participationId: "participation", content: "新反思正文", metadata: { collection: "reflections", view: reflectionView }, createdAt: now, updatedAt: now },
        { id: oldReflection.id, participationId: "participation", content: oldReflection.content, metadata: { collection: "reflections", view: oldReflection }, createdAt: now, updatedAt: now },
      ]) },
      evaluation: { findMany: vi.fn(async () => [
        { metadata: { schemaVersion: 2, collection: "feedback" }, result: newFeedback },
        { metadata: { collection: "feedback", view: oldFeedback }, result: null },
        { metadata: { contractVersion: 2 }, result: { id: "unpublished", source: "teacher", privateContent: "unpublished PBL grade" } },
      ]) },
    };
    const supports = { findMany: vi.fn(async () => [{ type: "PBL_PROCESS_REPORT", structuredPayload: { summary: "unpublished PBL report", evidence: [{ content: "private report evidence" }] } }]) };
    const db = new Proxy({}, {
      get: (_, name) => typeof name === "symbol" || name === "then"
        ? undefined
        : name === "classroomInstance" ? { findUnique: vi.fn(async () => instance) }
          : name === "aiSupportRecord" ? supports : name === "reflection" || name === "evaluation" ? outcomes[name] : empty,
    }) as Prisma.TransactionClient;

    const course = await loadInstanceCourse("instance", db, studentId ? { studentId } : undefined);

    expect(mocks.loadAiEvents).toHaveBeenCalledWith("instance", db, studentId);
    expect(course?.aiInteractionEvents).toEqual([event]);
    expect(course?.reflections).toEqual([{ ...reflectionView, content: "新反思正文" }, oldReflection]);
    expect(course?.feedback).toEqual([newFeedback, oldFeedback]);
    expect(JSON.stringify(course)).not.toContain("unpublished PBL");
    expect(JSON.stringify(course)).not.toContain("private report evidence");
    expect(course?.evaluationContractVersion).toBe(contractVersion);
    expect(course?.stages[4].view).toBe(contractVersion === 2 ? "pbl-evaluation" : "experiment-posttest");
  });
});
