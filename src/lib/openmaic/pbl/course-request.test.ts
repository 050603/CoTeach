import { describe, expect, it } from "vitest";
import { buildCourseTeachingConstraints, buildPblCourseRequirement } from "./course-request";
import { knowledgeLectureContentBudget } from "@/lib/classroom/knowledge-lecture-budget";

const course = {
  name: "自然语言处理基础",
  subject: "人工智能通识",
  grade: "高二",
  hours: 2,
  summary: "处理校园真实语言数据。",
  drivingQuestion: "我们如何为校园社团设计有证据支持的文本分类方案？",
  learningObjectives: ["比较两种文本分类方法"],
  learnerProfile: {
    priorKnowledge: "理解分类的直观含义",
    learningNeeds: "需要图示和分步示例",
    familiarContexts: "校园通知",
  },
  pblConfig: undefined,
};

describe("course generation requirements", () => {
  it("uses the same hour-scaled teaching constraints for final OpenMAIC generation", () => {
    const constraints = buildCourseTeachingConstraints(course);
    const requirement = buildPblCourseRequirement(course);

    expect(constraints.totalMinutes).toBe(120);
    expect(constraints.recommendedKnowledgePointRange).toEqual({ min: 8, max: 12 });
    expect(requirement).toContain('"learningObjectives"');
    expect(requirement).toContain('"totalMinutes": 120');
    expect(requirement).toContain("理解分类的直观含义");
  });

  it("preserves a saved AI-learning allocation without a content policy marker", () => {
    const constraints = buildCourseTeachingConstraints({ ...course, hours: 2.25 }, {
      moduleTimingPlan: {
        schemaVersion: 1,
        totalMinutes: 135,
        status: "confirmed",
        allocations: [{
          id: "knowledge",
          stageKey: "ai-learning",
          activityKind: "knowledge",
          durationMin: 30,
          recommendedDurationMin: 30,
        }],
        recommendedStageTotals: {
          launch: 0, knowledge: 30, proposal: 0, practice: 0, showcase: 0, reflection: 0, other: 0,
        },
        generatedAt: "2026-09-20T00:00:00.000Z",
      },
    });

    expect(constraints.courseHours).toBe(0.5);
    expect(constraints.totalMinutes).toBe(30);
    expect(constraints.recommendedKnowledgePointRange).toEqual({ min: 2, max: 5 });
  });

  it("designs a nominal 60-minute AI lesson as 45 minutes without changing the course facts", () => {
    const content = {
      moduleTimingPlan: {
        schemaVersion: 1 as const,
        totalMinutes: 60,
        knowledgeLectureContentBudget: knowledgeLectureContentBudget(3600),
        status: "confirmed" as const,
        allocations: [{ id: "knowledge", stageKey: "ai-learning" as const, activityKind: "knowledge" as const,
          durationMin: 60, recommendedDurationMin: 60 }],
        recommendedStageTotals: { launch: 0, knowledge: 60, proposal: 0, practice: 0, showcase: 0, reflection: 0, other: 0 },
        generatedAt: "2026-10-28T00:00:00.000Z",
      },
    };
    const constraints = buildCourseTeachingConstraints(course, content);

    expect(constraints.courseHours).toBe(0.75);
    expect(constraints.totalMinutes).toBe(45);
    expect(content.moduleTimingPlan.totalMinutes).toBe(60);
    expect(content.moduleTimingPlan.allocations[0]!.durationMin).toBe(60);
    expect(buildPblCourseRequirement(course, content)).toContain('"totalMinutes": 45');
  });

  it.each([0, 10, 15])("uses the saved %s percent reserve when teaching constraints are rebuilt", (percent) => {
    const content = {
      moduleTimingPlan: {
        schemaVersion: 1 as const, totalMinutes: 60,
        knowledgeLectureContentBudget: knowledgeLectureContentBudget(3600, percent),
        status: "confirmed" as const,
        allocations: [{ id: "knowledge", stageKey: "ai-learning" as const, activityKind: "knowledge" as const,
          durationMin: 60, recommendedDurationMin: 60 }],
        recommendedStageTotals: { launch: 0, knowledge: 60, proposal: 0, practice: 0, showcase: 0, reflection: 0, other: 0 },
        generatedAt: "2026-11-08T00:00:00.000Z",
      },
    };
    const before = structuredClone(content);
    const constraints = buildCourseTeachingConstraints(course, content);
    expect(constraints.totalMinutes).toBe(60 * (100 - percent) / 100);
    expect(constraints.courseHours).toBe((100 - percent) / 100);
    expect(content).toEqual(before);
    const edited = { moduleTimingPlan: { ...content.moduleTimingPlan,
      allocations: content.moduleTimingPlan.allocations.map((allocation) => ({ ...allocation, durationMin: 30 })) } };
    const editedConstraints = buildCourseTeachingConstraints(course, edited);
    expect(editedConstraints.courseHours).toBe((100 - percent) / 200);
    expect(editedConstraints.totalMinutes).toBe(Math.round(30 * (100 - percent) / 100));
  });

  it("removes legacy resource selections before serializing confirmed modules", () => {
    const requirement = buildPblCourseRequirement(course, {
      teachingOutline: [
        {
          id: "module-launch",
          stageKey: "launch",
          title: "Project launch",
          durationMin: 10,
          teachingGoal: "Understand the challenge",
          teacherRole: "Frame the challenge",
          platformRole: "Show the prompt",
          aiRole: "None",
          studentActivity: "Record an initial idea",
          resourceTypes: ["interactive-demo", "worksheet", "project-brief"],
        },
        {
          id: "module-ai",
          stageKey: "ai-learning",
          title: "AI learning",
          durationMin: 20,
          teachingGoal: "Learn the core concept",
          teacherRole: "Coach",
          platformRole: "Present learning pages",
          aiRole: "Explain and check",
          studentActivity: "Learn and answer",
          resourceTypes: ["ppt", "interactive-demo", "script", "rubric"],
        },
      ],
    });

    expect(requirement).not.toContain('"worksheet"');
    expect(requirement).not.toContain('"rubric"');
    expect(requirement).not.toContain('"project-brief"');
    expect(requirement).toMatch(/"resourceTypes": \[\s*"ppt",\s*"script"\s*\]/);
    expect(requirement).toMatch(
      /"resourceTypes": \[\s*"ppt",\s*"interactive-demo",\s*"code-interactive"\s*\]/,
    );
  });
});
