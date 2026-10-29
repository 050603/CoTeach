import { describe, expect, it } from "vitest";
import {
  emptyResourcePackageDraft,
  getEnabledResourcePackageStages,
  isConfigurableResourcePackageStagePlan,
  RESOURCE_PACKAGE_STAGE_LABELS,
  resourcePackageDraftIssues,
  resourcePackageStageTimingIssues,
  stagePlanFromResourcePackage,
  type ResourcePackageDraft,
  type ResourcePackageStage,
  type ResourcePackageStageKey,
} from "./types";

function stage(key: ResourcePackageStageKey, durationMin: number): ResourcePackageStage {
  return { key, title: RESOURCE_PACKAGE_STAGE_LABELS[key], durationMin, requirements: "", outputs: "", teacherActions: "", aiActions: "" };
}

function explicitDraft(): ResourcePackageDraft {
  return {
    ...emptyResourcePackageDraft(),
    parsingVersion: 2,
    stageMode: "explicit",
    courseName: "教学方法",
    grade: "大学",
    learningObjectives: ["辨别教学方法的适用情境"],
    knowledgePoints: [{ name: "教学方法", description: "", subPoints: [] }],
    totalMinutes: 120,
    stages: [stage("launch", 15), stage("ai-learning", 60), stage("make", 45)],
  };
}

describe("explicit resource-package teaching stages", () => {
  it("keeps five configurable slots while enabling only knowledge teaching and explicitly selected activities", () => {
    const draft: ResourcePackageDraft = { ...explicitDraft(), stageMode: "configurable", totalMinutes: 135,
      stages: emptyResourcePackageDraft().stages.map((item) => ({ ...item,
        durationMin: item.key === "ai-learning" ? 60 : item.key === "launch" ? 15 : null,
        enabled: item.key === "ai-learning" || item.key === "launch" })) };
    draft.teachingSchedule = [{ title: "教师总结", startMinute: 75, endMinute: 90,
      teacherActions: "总结讲解", studentActions: "", aiActions: "", resources: "", designIntent: "" }];
    expect(resourcePackageDraftIssues(draft)).toEqual([]);
    const plan = stagePlanFromResourcePackage(draft);
    expect(isConfigurableResourcePackageStagePlan(plan)).toBe(true);
    expect(plan.stages).toHaveLength(5);
    expect(getEnabledResourcePackageStages(plan).map(({ key }) => key)).toEqual(["launch", "ai-learning"]);
    plan.stages[0].enabled = undefined;
    expect(getEnabledResourcePackageStages(plan).map(({ key }) => key)).toEqual(["ai-learning"]);
  });

  it("requires the knowledge stage but allows unassigned optional time and does not require a stage-time sum", () => {
    const draft: ResourcePackageDraft = { ...explicitDraft(), stageMode: "configurable", totalMinutes: 135,
      stages: emptyResourcePackageDraft().stages.map((item) => ({ ...item, durationMin: null, enabled: item.key === "ai-learning" })) };
    expect(resourcePackageDraftIssues(draft)).toEqual([]);
    draft.stages[1].enabled = false;
    expect(resourcePackageDraftIssues(draft).map(({ id }) => id)).toContain("ai-stage-required");
    expect(getEnabledResourcePackageStages(draft).map(({ key }) => key)).toEqual(["ai-learning"]);
    draft.stages[1].enabled = true;
    draft.stages[1].durationMin = 136;
    expect(resourcePackageDraftIssues(draft).map(({ id }) => id)).toContain("ai-stage-duration");
    draft.stages[1].durationMin = 0;
    draft.stages.reverse();
    expect(resourcePackageDraftIssues(draft).map(({ id }) => id)).toContain("stage-structure");
  });

  it("leaves optional project and reflection materials for later without blocking knowledge generation", () => {
    const draft: ResourcePackageDraft = { ...explicitDraft(), stageMode: "configurable", totalMinutes: 135,
      stages: emptyResourcePackageDraft().stages.map((item) => ({ ...item, enabled: item.key === "ai-learning" })),
      finalDeliverables: [{ id: "final", name: "待完善作品要求", format: "", requirements: "", required: true }],
      reflectionQuestionSet: { id: "reflection", version: 1, questions: [{ id: "", prompt: "", required: true }] },
      evaluationRubric: { id: "rubric", version: 1, dimensions: [], sourceWeights: { teacher: 0, ai: 0 } } };
    expect(resourcePackageDraftIssues(draft)).toEqual([]);
    expect(stagePlanFromResourcePackage(draft).finalDeliverables).toEqual(draft.finalDeliverables);
  });
  it("keeps only the requested stages and does not require invented project information", () => {
    const draft = explicitDraft();
    expect(resourcePackageDraftIssues(draft)).toEqual([]);
    expect(stagePlanFromResourcePackage(draft)).toMatchObject({
      stageMode: "explicit", totalMinutes: 120, drivingQuestion: "", stages: draft.stages,
    });
  });

  it("supports a single teaching stage and preserves a supplied subset's order", () => {
    const draft = explicitDraft();
    draft.stages = [stage("ai-learning", 120)];
    expect(resourcePackageDraftIssues(draft)).toEqual([]);
    draft.stages = [stage("make", 45), stage("ai-learning", 60), stage("reflection", 15)];
    expect(stagePlanFromResourcePackage(draft).stages.map(({ key }) => key)).toEqual(["make", "ai-learning", "reflection"]);
  });

  it("keeps the five-stage contract when the lesson plan supplies no explicit arrangement", () => {
    const draft = explicitDraft();
    draft.stageMode = "default";
    const ids = resourcePackageDraftIssues(draft).map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining(["driving-question", "expected-outcome", "stage-structure"]));
    expect(emptyResourcePackageDraft().stages).toHaveLength(5);
  });

  it("rejects empty, duplicate and unknown stages without adding any new stage type", () => {
    for (const stages of [[], [stage("launch", 60), stage("launch", 60)], [stage("teacher-review" as ResourcePackageStageKey, 120)]]) {
      expect(resourcePackageStageTimingIssues({ stageMode: "explicit", totalMinutes: 120, stages }).map(({ id }) => id)).toContain("stage-structure");
    }
  });

  it("rejects invalid minutes and preserves the total instead of scaling", () => {
    const draft = explicitDraft();
    draft.stages[0].durationMin = 0;
    expect(resourcePackageDraftIssues(draft).map(({ id }) => id)).toContain("stage-durations");
    draft.stages[0].durationMin = 15;
    draft.totalMinutes = 135;
    expect(resourcePackageDraftIssues(draft).map(({ id }) => id)).toContain("stage-duration-total");
  });

  it("reports the unsupported source activity even if the editable stages otherwise look valid", () => {
    const draft = explicitDraft();
    draft.totalMinutes = 135;
    draft.stages[1].durationMin = 75;
    draft.teachingSchedule = [{ title: "教师总结", startMinute: 75, endMinute: 90, teacherActions: "总结讲解", studentActions: "", aiActions: "", resources: "", designIntent: "" }];
    const issue = resourcePackageDraftIssues(draft).find(({ id }) => id === "unsupported-stage-0");
    expect(issue).toMatchObject({ section: "stages" });
    expect(issue?.message).toContain("教师总结");
    expect(issue?.message).toContain("调整原教案");
    expect(() => stagePlanFromResourcePackage(draft)).toThrow("教师总结");
  });

  it("allows adjacent activities in one stage but rejects interleaved repetitions", () => {
    const draft = explicitDraft();
    const period = (stageKey: ResourcePackageStageKey) => ({ stageKey, title: RESOURCE_PACKAGE_STAGE_LABELS[stageKey], startMinute: null, endMinute: null, teacherActions: "", studentActions: "", aiActions: "", resources: "", designIntent: "" });
    draft.teachingSchedule = [period("launch"), period("ai-learning"), period("ai-learning"), period("make")];
    expect(resourcePackageDraftIssues(draft)).toEqual([]);
    draft.teachingSchedule = [period("launch"), period("ai-learning"), period("make"), period("ai-learning")];
    expect(resourcePackageDraftIssues(draft).map(({ id }) => id)).toContain("repeated-stage-3");
  });
});
