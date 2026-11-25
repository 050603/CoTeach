import { describe, expect, it } from "vitest";
import { normalizePreparationResult, preparationMissingFields, preparationMutationSchema, preparationPlanSchema } from "./schema";
import { preparationPlanFixture, preparationScheduleFixture } from "./fixtures.test-support";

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
  it.each(["是否可以取消成果展示？", "取消成果展示？", "取消成果展示，恢复成果展示", "请保留成果展示", undefined])(
    "does not infer an omitted stage mode without a clear teacher decision (%s)",
    (teacherMessage) => {
      const previous = preparationPlanFixture();
      const stages = previous.stagePlan.stages.filter(({ key }) => key !== "showcase");
      const totalMinutes = stages.reduce((sum, { durationMin }) => sum + (durationMin ?? 0), 0);
      const stagePlan = { ...previous.stagePlan, stages, totalMinutes, minutesPerLesson: totalMinutes };
      const plan = { ...previous, totalMinutes, stagePlan };
      const answer = { message: "建议确认。", question: null, readyToConfirm: true, plan };
      expect(() => normalizePreparationResult(answer, {
        previous: { plan: previous, fieldOrigins: {} }, teacherMessage,
      })).toThrow("下一步问题");
    },
  );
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
  it("confirms two chosen stages and keeps the teacher's two lecture budgets", () => {
    const plan = preparationScheduleFixture();
    expect(preparationPlanSchema.parse(plan)).toEqual(plan);
    expect(preparationMissingFields({ ...plan, stagePlan: { ...plan.stagePlan, stageMode: undefined } })).toContain("请按项目启动、知识讲授、项目实践、成果展示、反思评价排列五阶段。");
    expect(preparationMissingFields({ ...plan, stagePlan: { ...plan.stagePlan, stages: [...plan.stagePlan.stages].reverse() } })).toContain("所选阶段须按课堂顺序排列，每个阶段只使用一次。");
    expect(preparationMissingFields({ ...plan, stagePlan: { ...plan.stagePlan, stages: plan.stagePlan.stages.slice(0, 1) } })).toContain("教学安排须包含知识讲授。");
  });
  it("keeps a 90-minute lecture with two sections in a single classroom stage", () => {
    const plan = preparationScheduleFixture();
    plan.totalMinutes = plan.stagePlan.totalMinutes = 90;
    plan.stagePlan.stages = plan.stagePlan.stages.slice(1);
    expect(preparationPlanSchema.parse(plan)).toEqual(plan);
  });
  it("adopts explicit revised stage membership and removal of lecture sections", () => {
    const plan = preparationScheduleFixture();
    const result = normalizePreparationResult({ message: "保留知识讲授，按新的 80 分钟总时长备课。", question: null,
      plan: { totalMinutes: 80, stagePlan: { totalMinutes: 80, stages: [{ key: "ai-learning", durationMin: 80 }], lectureSections: null } },
      fieldOrigins: { totalMinutes: "teacher-stated", stagePlan: "teacher-stated" }, readyToConfirm: true,
    }, { previous: { plan, fieldOrigins: { stagePlan: "teacher-stated", totalMinutes: "teacher-stated" } } });
    expect(result.readyToConfirm).toBe(true);
    expect(result.plan.stagePlan?.stages).toEqual([{ ...plan.stagePlan.stages[1], durationMin: 80 }]);
    expect(result.plan.stagePlan?.lectureSections).toBeUndefined();
    expect(result.plan.totalMinutes).toBe(80);
  });
  it("keeps a draft's conflicting minutes for discussion and checks room for unassigned sections", () => {
    const plan = preparationScheduleFixture();
    const sections = plan.stagePlan.lectureSections!;
    sections[0].durationMin = 65;
    const question = { id: "lecture-minutes", prompt: "知识讲授的两段时长合计为95分钟，怎么安排？", options: [
      { id: "longer", label: "延长讲授", description: "讲授改为95分钟，两段时长照原安排。" },
      { id: "shorter", label: "调整第二段", description: "保留第一段65分钟，第二段改为25分钟。" },
    ] };
    expect(normalizePreparationResult({ message: "两段安排需要核对。", plan, readyToConfirm: true, question })).toMatchObject({ plan, readyToConfirm: false, question });
    expect(preparationMissingFields(plan)).toEqual([expect.stringContaining("知识讲授的 90 分钟")]);
    sections[1].durationMin = null;
    expect(preparationMissingFields(plan)).toEqual([]);
    sections[0].durationMin = 90;
    expect(preparationMissingFields(plan)).toEqual([expect.stringContaining("待分配时间")]);
  });
  it.each([["k1"], ["unknown-point"]])("validates section membership %s against the prepared knowledge scope", (id) => {
    const plan = preparationScheduleFixture();
    plan.stagePlan.lectureSections![1].knowledgePointIds = [id];
    expect(preparationMissingFields(plan)).toEqual([expect.stringContaining("只能引用方案中的知识点")]);
  });
  it("does not accept invented textbook evidence fields or missing primary selections", () => {
    expect(preparationMutationSchema.safeParse({ revision: 0, requestId: "a", message: "蒸发", textbookSelections: [{ revisionId: "12345678-1234-4234-8234-123456789012", primary: false, sectionIds: [] }] }).success).toBe(false);
    const result = preparationPlanSchema.parse({ ...preparationPlanFixture(), evidenceStatus: "SUPPORTED" });
    expect(result).not.toHaveProperty("evidenceStatus");
  });
});
