import { describe, expect, it } from "vitest";
import { allocateLectureBudget, DEFAULT_STUDENT_TIME_RESERVE_PERCENT, isValidStudentTimeReservePercent, knowledgeLectureBudgetBounds, knowledgeLectureContentBudget, recalculateKnowledgeLectureContentBudget } from "./knowledge-lecture-budget";
import { emptyResourcePackageDraft, RESOURCE_PACKAGE_STAGE_LABELS, type CourseStagePlan, type ResourcePackageStageKey } from "@/lib/resource-package/types";

function explicitStagePlan(stageMinutes: [ResourcePackageStageKey, number][]): CourseStagePlan {
  return {
    schemaVersion: 2, source: "resource-package", stageMode: "explicit", totalMinutes: stageMinutes.reduce((total, [, minutes]) => total + minutes, 0),
    lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
    stages: stageMinutes.map(([key, durationMin]) => ({ key, title: RESOURCE_PACKAGE_STAGE_LABELS[key], durationMin, requirements: "", outputs: "", teacherActions: "", aiActions: "" })),
  };
}

describe("knowledge lecture hard budget", () => {
  it("retains the exact legacy serialized shape while fresh requests can choose a reserve", () => {
    expect(DEFAULT_STUDENT_TIME_RESERVE_PERCENT).toBe(15);
    expect(JSON.stringify(knowledgeLectureContentBudget(3600))).toBe('{"policyVersion":"ai-lecture-content-75-percent-v1","contentRatio":0.75,"totalDurationSec":3600,"contentDurationSec":2700,"studentReserveDurationSec":900}');
  });

  it.each([0, 1, 5, 10, 15])("allocates an explicit %s percent reserve exactly once", (percent) => {
    const budget = knowledgeLectureContentBudget(3600, percent);
    expect(budget).toEqual({ policyVersion: "ai-lecture-content-student-reserve-v2", contentRatio: (100 - percent) / 100,
      totalDurationSec: 3600, contentDurationSec: 36 * (100 - percent), studentReserveDurationSec: 36 * percent });
    expect(isValidStudentTimeReservePercent(percent)).toBe(true);
    expect(recalculateKnowledgeLectureContentBudget(1800, budget)).toEqual(knowledgeLectureContentBudget(1800, percent));
  });

  it.each([-1, 16, 25, 1.5, NaN, Infinity, "10", null])("rejects invalid reserve %s", (percent) => {
    expect(isValidStudentTimeReservePercent(percent)).toBe(false);
    expect(() => knowledgeLectureContentBudget(3600, percent as number)).toThrow();
  });

  it("recalculates historical budgets without adopting the new default", () => {
    expect(recalculateKnowledgeLectureContentBudget(1800, knowledgeLectureContentBudget(3600))).toEqual(knowledgeLectureContentBudget(1800));
    expect(knowledgeLectureContentBudget(61.9, 15)).toMatchObject({ totalDurationSec: 61, contentDurationSec: 51, studentReserveDurationSec: 10 });
  });

  it.each([null, {}, { policyVersion: "unknown", contentRatio: 0.85 },
    { ...knowledgeLectureContentBudget(3600), contentRatio: 0.85 },
    { ...knowledgeLectureContentBudget(3600, 15), contentRatio: 0.75 },
    { ...knowledgeLectureContentBudget(3600, 15), contentRatio: 0.851 },
    { ...knowledgeLectureContentBudget(3600, 15), studentReserveDurationSec: 0 }])("rejects a malformed saved budget %j", (budget) => {
    expect(() => recalculateKnowledgeLectureContentBudget(1800, budget)).toThrow();
  });
  it.each([[60, 2700, 900], [45, 2025, 675], [1, 45, 15], [0, 0, 0]])(
    "reserves student time inside a %s minute classroom slot", (minutes, contentDurationSec, studentReserveDurationSec) => {
      const budget = knowledgeLectureContentBudget(minutes * 60);
      expect(budget).toMatchObject({ totalDurationSec: minutes * 60, contentDurationSec, studentReserveDurationSec, contentRatio: 0.75 });
      expect(budget.contentDurationSec + budget.studentReserveDurationSec).toBe(budget.totalDurationSec);
    },
  );

  it("rounds content down to seconds while preserving the student reserve", () => {
    expect(knowledgeLectureContentBudget(61.9)).toMatchObject({ totalDurationSec: 61, contentDurationSec: 45, studentReserveDurationSec: 16 });
  });

  it.each([-1, NaN, Infinity])("rejects invalid classroom seconds %s", (seconds) => {
    expect(() => knowledgeLectureContentBudget(seconds)).toThrow();
  });

  function configurablePlan(aiMinutes: number | null): CourseStagePlan {
    return { ...explicitStagePlan([]), stageMode: "configurable", totalMinutes: 135,
      stages: emptyResourcePackageDraft().stages.map((stage) => ({ ...stage, enabled: stage.key === "ai-learning" || stage.key === "make",
        durationMin: stage.key === "ai-learning" ? aiMinutes : stage.key === "make" ? 100 : null })) };
  }

  it("keeps an explicit AI budget without requiring optional-stage time conservation", () => {
    expect(knowledgeLectureBudgetBounds(135 / 60, configurablePlan(60))).toEqual({ courseMinutes: 135, minMinutes: 60, maxMinutes: 60, source: "resource-package" });
  });

  it.each([null, 0])("plans an unspecified %s minute knowledge slot in the existing course range", (minutes) => {
    expect(knowledgeLectureBudgetBounds(0, configurablePlan(minutes))).toEqual({ courseMinutes: 135, minMinutes: 27, maxMinutes: 54, source: "recommended" });
  });

  it("rejects an AI budget beyond the full course rather than reducing it silently", () => {
    expect(() => knowledgeLectureBudgetBounds(135 / 60, configurablePlan(136))).toThrow();
  });
  it.each([[2, 24, 48], [1.5, 18, 36], [1, 12, 24], [1.25, 15, 30], [101 / 60, 21, 40]])(
    "rounds the bounds inward for %s course hours", (hours, minMinutes, maxMinutes) => {
      expect(knowledgeLectureBudgetBounds(hours)).toMatchObject({ minMinutes, maxMinutes });
    },
  );

  it.each([0, -1, NaN, Infinity])("rejects invalid course hours %s", (hours) => {
    expect(() => knowledgeLectureBudgetBounds(hours)).toThrow();
  });

  it("uses the actual lecture time from an explicit subset instead of adding absent stages", () => {
    const plan = explicitStagePlan([["launch", 15], ["ai-learning", 60], ["make", 45]]);
    expect(knowledgeLectureBudgetBounds(2, plan)).toEqual({ courseMinutes: 120, minMinutes: 60, maxMinutes: 60, source: "resource-package" });
    expect(knowledgeLectureBudgetBounds(2, explicitStagePlan([["ai-learning", 120]]))).toMatchObject({ minMinutes: 120, maxMinutes: 120 });
  });

  it("does not invent a lecture budget when a confirmed lesson has no knowledge teaching stage", () => {
    const plan = explicitStagePlan([["launch", 15], ["make", 45]]);
    expect(knowledgeLectureBudgetBounds(1, plan)).toEqual({ courseMinutes: 60, minMinutes: 0, maxMinutes: 0, source: "resource-package" });
  });

  it("keeps structural and total-time validation for explicit subsets", () => {
    const plan = explicitStagePlan([["launch", 15], ["ai-learning", 60]]);
    expect(() => knowledgeLectureBudgetBounds(2, { ...plan, totalMinutes: 120 })).toThrow();
    expect(() => knowledgeLectureBudgetBounds(2, explicitStagePlan([["ai-learning", 60], ["ai-learning", 60]]))).toThrow();
    expect(() => knowledgeLectureBudgetBounds(2, { ...plan, stageMode: "default" })).toThrow("五阶段");
  });

  it("preserves totals and minimums even with skewed weights", () => {
    for (const weights of [[1, 1, 1], [10000, 1, 1], [1, 2, 7, 19, 40]]) {
      for (let total = weights.length * 45; total < 2000; total += 17) {
        const allocated = allocateLectureBudget(total, weights, 45);
        expect(allocated.reduce((sum, item) => sum + item, 0)).toBe(total);
        expect(allocated.every((item) => Number.isInteger(item) && item >= 45)).toBe(true);
      }
    }
  });
});
