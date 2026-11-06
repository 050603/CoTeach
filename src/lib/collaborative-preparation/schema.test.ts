import { describe, expect, it } from "vitest";
import { normalizePreparationResult, preparationMissingFields, preparationMutationSchema, preparationPlanSchema } from "./schema";
import { preparationPlanFixture } from "./fixtures.test-support";

describe("collaborative preparation contracts", () => {
  it("keeps a 45 minute lesson and the full knowledge depth and teaching approach", () => {
    const plan = preparationPlanSchema.parse(preparationPlanFixture());
    expect(plan.totalMinutes / 60).toBe(0.75);
    expect(plan.knowledgePoints[0]).toMatchObject({ depth: expect.stringContaining("不要求粒子"), teachingApproach: expect.stringContaining("湿手帕") });
    expect(preparationMissingFields(plan)).toEqual([]);
  });
  it("allows incomplete initial plans and conservatively labels missing provenance", () => {
    const result = normalizePreparationResult({ message: "先明确授课对象。", plan: { courseName: "蒸发" }, question: { id: "grade", prompt: "面对哪个年级？", options: [{ id: "a", label: "小学四年级", description: "采用生活观察与简单实验" }, { id: "b", label: "初中", description: "讨论蒸发条件与实验变量" }] } });
    expect(result.fieldOrigins).toEqual({ courseName: "ai-proposed" });
    expect(result.suggestions).toEqual([]);
    expect(result.readyToConfirm).toBe(false);
    expect(preparationMissingFields(result.plan)).toContain("课程总分钟数");
  });
  it("cannot confirm missing essentials merely because the model says ready", () => {
    expect(() => normalizePreparationResult({ message: "可以生成。", plan: { courseName: "蒸发" }, question: null, readyToConfirm: true })).toThrow("下一步问题");
  });
  it("recovers response fields misplaced inside a complete plan without changing teaching content", () => {
    const plan = preparationPlanFixture();
    const result = normalizePreparationResult({
      message: "方案已完整，建议确认。", question: null,
      plan: { ...plan, fieldOrigins: { totalMinutes: "teacher-stated" }, readyToConfirm: true, suggestions: ["请核对阶段安排。"] },
    });
    expect(result.plan).toEqual(plan);
    expect(result.readyToConfirm).toBe(true);
    expect(result.fieldOrigins.totalMinutes).toBe("teacher-stated");
    expect(result.fieldOrigins.stagePlan).toBe("ai-proposed");
    expect(result.suggestions).toEqual(["请核对阶段安排。"]);
  });
  it("keeps explicit response fields authoritative over misplaced plan fields", () => {
    const question = { id: "depth", prompt: "是否保留实验？", options: [{ id: "a", label: "保留", description: "比较观察结果" }, { id: "b", label: "调整", description: "先讨论变量" }] };
    const result = normalizePreparationResult({
      message: "还需讨论实验安排。", question, readyToConfirm: false, fieldOrigins: {}, suggestions: [],
      plan: { ...preparationPlanFixture(), readyToConfirm: true, fieldOrigins: { stagePlan: "teacher-stated" }, suggestions: ["已就绪"] },
    });
    expect(result.readyToConfirm).toBe(false);
    expect(result.question).toEqual(question);
    expect(result.fieldOrigins.stagePlan).toBe("ai-proposed");
    expect(result.suggestions).toEqual([]);
  });
  it("still validates misplaced readiness and the complete plan before offering confirmation", () => {
    expect(() => normalizePreparationResult({ message: "可以生成。", question: null, plan: { courseName: "蒸发", readyToConfirm: true } })).toThrow("下一步问题");
    const plan = preparationPlanFixture();
    plan.stagePlan.stages[1].durationMin = 16;
    expect(() => normalizePreparationResult({ message: "方案完整。", question: null, plan: { ...plan, readyToConfirm: true } })).toThrow();
    expect(() => normalizePreparationResult({ message: "方案完整。", question: null, plan: { ...preparationPlanFixture(), readyToConfirm: "true" } })).toThrow();
  });
  it("rejects inconsistent stage minutes and incomplete instructional stages", () => {
    const plan = preparationPlanFixture();
    plan.stagePlan.stages[1].durationMin = 20;
    expect(preparationMissingFields(plan)).toContain("五阶段分钟数之和须等于课程总时长。");
    plan.stagePlan.stages[1].durationMin = 15;
    plan.stagePlan.stages[1].requirements = "";
    expect(preparationPlanSchema.safeParse(plan).success).toBe(false);
  });
  it("does not accept invented textbook evidence fields or missing primary selections", () => {
    expect(preparationMutationSchema.safeParse({ revision: 0, requestId: "a", message: "蒸发", textbookSelections: [{ revisionId: "12345678-1234-4234-8234-123456789012", primary: false, sectionIds: [] }] }).success).toBe(false);
    const result = preparationPlanSchema.parse({ ...preparationPlanFixture(), evidenceStatus: "SUPPORTED" });
    expect(result).not.toHaveProperty("evidenceStatus");
  });
});
