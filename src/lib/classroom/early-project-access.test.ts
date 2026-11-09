import { describe, expect, it } from "vitest";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
import type { Course, KnowledgeLectureAttempt } from "@/lib/session/types";
import { canStudentAccessStage, getEarlyProjectAccess, getEarlyProjectEligibility, getStudentPracticeCourse,
  getStudentStageIndex, normalizeEarlyProjectAccess, normalizeEarlyProjectEntry } from "./early-project-access";

const at = "2026-11-09T01:00:00.000Z";
const scenes = [{ id: "scene", outlineId: "outline", type: "slide" }, { id: "quiz-scene", outlineId: "quiz", type: "quiz" }];
function course(): Course {
  const course = createPblTemplateCourse("course");
  return { ...course, status: "teaching", currentStageIndex: course.stages.findIndex(stage => stage.key === "ai-learning"),
    aiLearningClassroomId: "classroom", earlyProjectAccess: { enabled: true, windowId: "window" },
    students: [{ id: "student", name: "学生", joinedAt: at, stageProgress: {} }],
    content: { ...course.content, knowledgeLectureSections: [{ id: "section", title: "一", order: 0, knowledgePointIds: [], sceneOutlineIds: ["outline"], quizOutlineId: "quiz", estimatedMinutes: 2 }] },
    aiLearningProgress: { student: { classroomId: "classroom", studentId: "student", currentSceneIndex: 2, totalScenes: 2,
      completedScenes: scenes.map(scene => scene.id), completionModelVersion: 2, masteryLevel: "completed", lastActiveAt: at,
      knowledgeLectureAttempts: [{ id: "attempt", sectionId: "section", quizOutlineId: "quiz", runtimeSceneId: "quiz-scene",
        submittedAt: at, gradingSource: "server", gradingStatus: "pending", score: 0, maxScore: 10, knowledgePointIds: [], questions: [] }] } } };
}
function entered(course: Course) {
  course.students[0]!.earlyProjectEntry = { windowId: "window", enteredAt: at, classroomId: "classroom" };
  return course;
}
describe("early project admission and personal stage", () => {
  it("defaults old classrooms to disabled and rejects incomplete stored entries", () => {
    expect(getEarlyProjectAccess({ id: "old" })).toEqual({ enabled: false, windowId: "old:initial" });
    expect(normalizeEarlyProjectAccess({ enabled: "true", lockedAt: "invalid" })).toEqual({ enabled: false, windowId: "" });
    expect(normalizeEarlyProjectEntry({ windowId: "window", enteredAt: at })).toBeUndefined();
  });
  it("requires an explicit personal entry without moving the teacher's course or clock", () => {
    const input = course(); const index = input.currentStageIndex;
    expect(getEarlyProjectEligibility(input, "student", scenes).eligible).toBe(true);
    expect(canStudentAccessStage(input, "student", "make")).toBe(false);
    expect(getStudentPracticeCourse(input, "student")).toBe(input);
    entered(input);
    expect(getStudentStageIndex(input, "student")).toBe(index + 1);
    const view = getStudentPracticeCourse(input, "student");
    expect(view.currentStageIndex).toBe(index + 1);
    expect(view.uiState).toBe(input.uiState);
    expect(input.currentStageIndex).toBe(index);
  });
  it.each(["disabled", "window", "classroom", "finished", "other-stage", "non-adjacent"])("invalidates personal access when %s changes", change => {
    const input = entered(course());
    if (change === "disabled") input.earlyProjectAccess!.enabled = false;
    if (change === "window") input.earlyProjectAccess!.windowId = "new";
    if (change === "classroom") input.aiLearningClassroomId = "new";
    if (change === "finished") input.status = "finished";
    if (change === "other-stage") input.currentStageIndex = 0;
    if (change === "non-adjacent") input.stages.splice(input.currentStageIndex + 1, 1);
    expect(getStudentStageIndex(input, "student")).toBe(input.currentStageIndex);
  });
  it.each(["legacy", "foreign-classroom", "missing-scene", "missing-quiz", "unsaved-quiz"])("does not accept %s as completion", change => {
    const input = course(); const progress = input.aiLearningProgress!.student!;
    if (change === "legacy") progress.completionModelVersion = 1;
    if (change === "foreign-classroom") progress.classroomId = "old";
    if (change === "missing-scene") { progress.totalScenes = 1; progress.completedScenes = ["quiz-scene"]; }
    if (change === "missing-quiz") progress.knowledgeLectureAttempts = [];
    if (change === "unsaved-quiz") progress.knowledgeLectureAttempts![0]!.submittedAt = "invalid";
    expect(getEarlyProjectEligibility(input, "student", scenes).eligible).toBe(false);
  });
  it("uses actual required scene identities and never accepts an invented 100 percent", () => {
    const input = course(); input.aiLearningProgress!.student!.completedScenes = ["foreign", "quiz-scene"];
    expect(getEarlyProjectEligibility(input, "student").eligible).toBe(true);
    expect(getEarlyProjectEligibility(input, "student", scenes).eligible).toBe(false);
  });
  it.each(["pending", "failed", "graded"] as KnowledgeLectureAttempt["gradingStatus"][])("allows saved quizzes with %s grading and no score threshold", gradingStatus => {
    const input = course(); input.aiLearningProgress!.student!.knowledgeLectureAttempts![0]!.gradingStatus = gradingStatus;
    input.earlyProjectAccess!.enabled = false;
    expect(getEarlyProjectEligibility(input, "student", scenes).eligible).toBe(true);
  });
});
