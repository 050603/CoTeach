import { describe, expect, it } from "vitest";
import { evaluateStageGate } from "./stage-gates";
import {
  DEFAULT_EVALUATION_FLOWS,
  DEFAULT_STAGES,
  type Course,
} from "@/lib/session/types";
import { getStagesForSystemMode } from "@/lib/system-mode";

const now = "2026-07-31T00:00:00.000Z";

function course(overrides: Partial<Course> = {}): Course {
  return {
    id: "course-1", name: "城市水循环", subject: "科学", grade: "八年级", hours: 8,
    summary: "研究社区用水", drivingQuestion: "如何减少校园用水浪费？", learningObjectives: ["解释水循环"], expectedOutcome: "节水方案",
    status: "teaching", stages: DEFAULT_STAGES, currentStageIndex: 0, students: [{ id: "s1", name: "小林", joinedAt: now, stageProgress: {} }],
    content: { pblOutline: "", knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "", flows: DEFAULT_EVALUATION_FLOWS } },
    learningEvidence: [], artifactSnapshots: [],
    createdAt: now, updatedAt: now,
    ...overrides,
  };
}

describe("evaluateStageGate", () => {
  it("warns for the current roster including students without progress, without blocking advancement", () => {
    const progress = { classroomId: "current", studentId: "done", completionModelVersion: 2, currentSceneIndex: 0,
      totalScenes: 2, completedScenes: ["a", "b"], lastActiveAt: now, masteryLevel: "completed" as const };
    const gate = evaluateStageGate(course({
      stages: getStagesForSystemMode("new"), currentStageIndex: 1, aiLearningClassroomId: "current",
      students: ["new", "old", "started", "done"].map(id => ({ id, name: id, joinedAt: now, stageProgress: {} })),
      aiLearningProgress: { done: progress, old: { ...progress, studentId: "old", classroomId: "previous" },
        started: { ...progress, studentId: "started", completedScenes: ["a"] },
        removed: { ...progress, studentId: "removed", completedScenes: [] } },
    }));
    expect(gate.canAdvance).toBe(true);
    expect(gate.warnings).toMatchObject([{ code: "unmet-goals", targetIds: ["new", "old", "started"],
      message: expect.stringContaining("未开始 1 人、记录待核实 1 人、学习中 1 人") }]);
  });
  it("warns on missing launch resources and requires a real practice artifact", () => {
    const newStages = getStagesForSystemMode("new");
    const base = course({ stages: newStages, currentStageIndex: 0 });
    const launch = evaluateStageGate(base, 0);
    expect(launch.canAdvance).toBe(true);
    expect(launch.blockers).toEqual([]);
    expect(launch.warnings.map((item) => item.code)).toContain("stage-resources");

    const practice = evaluateStageGate({ ...base, currentStageIndex: 2 }, 2);
    expect(practice.blockers.map((item) => item.code)).toContain("collaboration-artifact");
    const withArtifact = evaluateStageGate({
      ...base,
      currentStageIndex: 2,
      submissions: [{
        id: "submission-1",
        courseId: base.id,
        studentId: "s1",
        stageKey: "make",
        type: "document",
        title: "项目成果协作文档",
        content: "<p>节水方案与测试记录</p>",
        createdAt: now,
        updatedAt: now,
      }],
    }, 2);
    expect(withArtifact.canAdvance).toBe(true);
    expect(withArtifact.completed).toContain("所有学生均已保存项目实践产物");
  });
});
