import { describe, expect, it, vi } from "vitest";
import { lectureSectionGroupId } from "@/lib/resource-package/types";
import {
  buildNewSystemAiDurationMessages,
  deriveKnowledgeTeachingClusters,
  generateNewSystemAiDurationRecommendation,
  parseNewSystemAiDurationResponse,
  normalizeNewSystemAiDurationRecommendation,
  type NewSystemAiDurationInput,
} from "./new-system-ai-duration";

function durationInput(): NewSystemAiDurationInput {
  return {
    course: {
      name: "校园节能",
      subject: "科学",
      grade: "初中",
      hours: 2,
      summary: "理解能耗并提出节能判断。",
      learningObjectives: ["解释能耗", "判断节能方案"],
      learnerProfile: { priorKnowledge: "认识常见用电设备" },
    },
    teacherBrief: "两课时完成校园节能主题 PBL 课程。",
    generationMode: "standard",
    knowledgePoints: [
      { id: "kp-1", name: "能耗", description: "理解能耗", level: "foundation" },
      { id: "kp-2", name: "节能判断", description: "比较方案", level: "application" },
    ],
    knowledgeGraph: {
      nodes: [
        { id: "kp-1", label: "能耗", description: "理解能耗", instructionalRole: "lesson" },
        { id: "kp-2", label: "节能判断", description: "比较方案", instructionalRole: "lesson" },
      ],
      edges: [{
        id: "edge-1",
        source: "kp-1",
        target: "kp-2",
        label: "支持",
        type: "supports",
      }],
    },
  };
}

describe("new-system AI duration judgment", () => {
  it("selects an existing point across the course only for organizational demos", () => {
    const plain = durationInput();
    const demo = { ...plain, demoInteractionPolicy: 'single-best-page-v1' as const, generationMode: 'deep-interaction' as const };
    const target = { knowledgePointId: 'kp-2', reason: '改变方案，比较能耗读数' };
    const raw = { authoringContract: 'duration-v1', durationMin: 30, rationale: '按共同解释分配',
      teachingClusterBudgets: [{ clusterId: 'teaching-cluster-1', relativeWeight: 1 }], demoInteractionTarget: target };
    expect(buildNewSystemAiDurationMessages(plain)[0].content).not.toContain('demoInteractionTarget');
    expect(buildNewSystemAiDurationMessages(demo)[0].content).toContain('demoInteractionTarget');
    const parse = (value: unknown, input: NewSystemAiDurationInput) =>
      parseNewSystemAiDurationResponse(JSON.stringify({ ...raw, demoInteractionTarget: value }), input).demoInteractionTarget;
    expect(parse(target, demo)).toEqual(target);
    expect(parse({ ...target, knowledgePointId: 'unknown' }, demo)).toBeNull();
    expect(parse(null, demo)).toBeNull();
    expect(parse(target, plain)).toBeUndefined();
  });

  it("accepts the complete budget and final conflict object with one missing outer brace", () => {
    const raw = JSON.stringify({ authoringContract: "duration-v1", durationMin: 30, rationale: "按共同解释分配",
      teachingClusterBudgets: [{ clusterId: "teaching-cluster-1", relativeWeight: 1 }],
      evidence: [], assumptions: [], capacityConflict: { unresolvedClusterIds: [], reason: "材料齐全", compressionTried: "共用图表" } });
    expect(parseNewSystemAiDurationResponse(raw.slice(0, -1), durationInput())).toEqual(parseNewSystemAiDurationResponse(raw, durationInput()));
    expect(() => parseNewSystemAiDurationResponse(raw.slice(0, -2), durationInput())).toThrow();
  });
  it("reserves the teacher's locked minutes before weighing the remaining sections", () => {
    const input = durationInput();
    input.stagePlan = { schemaVersion: 2, source: "collaborative-preparation", stageMode: "explicit", totalMinutes: 90,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: [{ key: "ai-learning", title: "知识讲授", durationMin: 90, requirements: "", outputs: "", teacherActions: "", aiActions: "" }],
      lectureSections: [{ title: "能耗", durationMin: 60 }, { title: "节能判断", durationMin: null }, { title: "节能方案", durationMin: null }] };
    input.knowledgePoints = [...input.knowledgePoints, { id: "kp-3", name: "节能方案", description: "提出方案" }]
      .map((point, index) => ({ ...point, groupId: lectureSectionGroupId(index) }));
    const raw = { authoringContract: "duration-v1", rationale: "按教师安排分配预算", teachingClusterBudgets: [100, 2, 1]
      .map((relativeWeight, index) => ({ clusterId: lectureSectionGroupId(index), relativeWeight })) };
    const planned = normalizeNewSystemAiDurationRecommendation(raw, input);
    expect(planned.teachingClusterBudgets.map((budget) => budget.durationMin)).toEqual([60, 20, 10]);
    expect(normalizeNewSystemAiDurationRecommendation(planned, input).teachingClusterBudgets).toEqual(planned.teachingClusterBudgets);

    const unresolved = normalizeNewSystemAiDurationRecommendation(raw, { ...input, knowledgePoints: input.knowledgePoints.slice(0, 2) },
      { qualityMode: "diagnostic" });
    expect(unresolved.qualityDiagnostics?.join("\n")).toContain("未能完整对应教师指定的讲授分段");
    expect(unresolved.teachingClusterBudgets.flatMap((budget) => budget.knowledgePointIds)).toEqual(["kp-1", "kp-2"]);
  });

  it.each([0, 10, 15])("plans the chosen %s percent reserve while retaining nominal teacher minutes", (percent) => {
    const input = durationInput();
    input.studentTimeReservePercent = percent;
    input.stagePlan = { schemaVersion: 2, source: "resource-package", stageMode: "explicit", totalMinutes: 60,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: [{ key: "ai-learning", title: "知识讲授", durationMin: 60, requirements: "", outputs: "", teacherActions: "", aiActions: "" }] };
    const messages = buildNewSystemAiDurationMessages(input);
    const payload = JSON.parse(messages[1].content);
    expect(payload.course.contentDesignBudget).toMatchObject({ policyVersion: "ai-lecture-content-student-reserve-v2",
      totalDurationSec: 3600, contentDurationSec: 36 * (100 - percent), studentReserveDurationSec: 36 * percent });
    expect(payload.course.knowledgeLectureBudget).toMatchObject({ minMinutes: 60, maxMinutes: 60 });
    expect(messages[0].content).toContain(`仅按其中 ${100 - percent}%`);
    expect(messages[0].content).toContain(`教师已选择学生机动时间预留 ${percent}%`);
    expect(messages[0].content).not.toContain("原计划 45 分钟");
    expect(messages[0].content).not.toContain("75%");
    expect(messages[0].content).toContain("必要解释可以超出参考时间");
    expect(messages[0].content).toContain("不在返回值里重复打折");
  });

  it("uses the configured reserve for both ends of an unspecified AI-stage range", () => {
    const messages = buildNewSystemAiDurationMessages({ ...durationInput(), studentTimeReservePercent: 15 });
    const budgets = JSON.parse(messages[1].content).course.contentDesignBudget;
    expect(budgets.min).toMatchObject({ totalDurationSec: 1440, contentDurationSec: 1224 });
    expect(budgets.max).toMatchObject({ totalDurationSec: 2880, contentDurationSec: 2448 });
    expect(messages[0].content).toContain("85% 设计预设课程内容，15% 留给学生");
  });

  it("plans 45 minutes of content inside a confirmed 60 minute AI stage without shortening the slot", () => {
    const input = durationInput();
    input.stagePlan = { schemaVersion: 2, source: "resource-package", stageMode: "explicit", totalMinutes: 60,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: [{ key: "ai-learning", title: "知识讲授", durationMin: 60, requirements: "", outputs: "", teacherActions: "", aiActions: "" }] };
    const messages = buildNewSystemAiDurationMessages(input);
    const payload = JSON.parse(messages[1].content);
    expect(payload.course.contentDesignBudget).toMatchObject({ totalDurationSec: 3600, contentDurationSec: 2700, studentReserveDurationSec: 900 });
    expect(payload.course.knowledgeLectureBudget).toMatchObject({ minMinutes: 60, maxMinutes: 60 });
    expect(messages[0].content).toContain("75%（45 分钟）");
    expect(messages[0].content).toContain("另留 15 分钟给学生");
    expect(messages[0].content).toContain("不在返回值里重复打折");
    expect(normalizeNewSystemAiDurationRecommendation({ authoringContract: "duration-v1", rationale: "共同解释",
      teachingClusterBudgets: [{ clusterId: "teaching-cluster-1", relativeWeight: 1, rationale: "概念" },
        { clusterId: "teaching-cluster-2", relativeWeight: 1, rationale: "应用" }] }, input).durationMin).toBe(60);
  });

  it("keeps the nominal 20–40 percent allocation while allowing a complete explanation to take longer", () => {
    const messages = buildNewSystemAiDurationMessages(durationInput());
    expect(messages[0].content).toContain("20%–40%");
    expect(messages[0].content).toContain("24–48 分钟");
    expect(messages[0].content).toContain("确定总时长后再分配知识簇预算");
    expect(messages[0].content).toContain("不得输出逐知识点时间表");
    expect(messages[0].content).toContain("不得套用固定讲解比例");
    expect(messages[0].content).toContain("必要解释可以超出参考时间");
    expect(messages[0].content).toContain("需要更多实际讲授时间不构成 capacityConflict");
    expect(messages[0].content).not.toContain("不可突破的硬约束");
    expect(messages[0].content).not.toContain("不得套用固定讲解比例或在总预算外追加时间");
    expect(messages[0].content).not.toContain("68%");
    expect(messages[1].content).toContain('"availableMinutes":120');
    expect(messages[1].content).toContain('"assessmentMode":"adaptive"');
  });

  it("gives each teaching cluster a deterministic learning boundary instead of treating mastery as prior knowledge", () => {
    const input = durationInput();
    input.course.learnerProfile = { priorKnowledge: "能观察并描述熟悉的课堂活动" };
    input.knowledgePoints = [
      {
        id: "kp-framework",
        name: "教学理论、模式与方法",
        description: "根据课堂安排辨析三个层次",
        masteryBoundary: "能将建构主义与项目式学习分别归类",
        level: "foundation",
      },
      {
        id: "kp-constructivism",
        name: "建构主义",
        description: "理解学习者如何主动建构意义",
        masteryBoundary: "能判断教学安排是否体现主动建构",
        level: "core",
      },
      {
        id: "kp-pbl",
        name: "项目式学习",
        description: "理解围绕真实问题完成项目的教学模式",
        masteryBoundary: "能判断一项完整课堂任务是否属于项目式学习",
        level: "application",
      },
    ];
    input.knowledgeGraph = {
      nodes: [
        {
          id: "pre-observation",
          label: "描述熟悉的课堂活动",
          description: "用日常语言描述教师和学生做了什么",
          instructionalRole: "prerequisite",
          priorKnowledgeEvidence: "学生有课堂活动经验",
          diagnosticBoundary: "能说出课堂片段中的具体行为",
        },
        ...input.knowledgePoints.map((point) => ({
          id: point.id,
          label: point.name,
          description: point.description,
          instructionalRole: "lesson" as const,
          masteryBoundary: point.masteryBoundary,
        })),
      ],
      edges: [
        {
          id: "pre-framework",
          source: "pre-observation",
          target: "kp-framework",
          label: "为层次辨析提供具体对象",
          type: "required-prerequisite",
          strength: "required",
          rationale: "先能描述行为，才能辨析抽象层次",
        },
        {
          id: "framework-constructivism",
          source: "kp-framework",
          target: "kp-constructivism",
          label: "提供理论层次",
          type: "required-prerequisite",
          strength: "required",
          rationale: "先区分概念层次，再学习具体理论",
        },
        {
          id: "constructivism-pbl",
          source: "kp-constructivism",
          target: "kp-pbl",
          label: "支持比较",
          type: "supports",
          strength: "helpful",
          rationale: "课后可比较理论与教学模式",
        },
      ],
    };

    const messages = buildNewSystemAiDurationMessages(input);
    const payload = JSON.parse(messages[1].content) as {
      teachingClusters: Array<{ title: string; learningBoundary: Record<string, unknown> }>;
    };

    expect(payload.teachingClusters).toHaveLength(3);
    expect(payload.teachingClusters[0]).toMatchObject({
      title: "教学理论、模式与方法",
      learningBoundary: {
        prerequisiteKnowledge: [{
          id: "pre-observation",
          name: "描述熟悉的课堂活动",
          priorKnowledgeEvidence: "学生有课堂活动经验",
          diagnosticBoundary: "能说出课堂片段中的具体行为",
        }],
        previouslyTaughtKnowledge: [],
        currentKnowledge: [{ id: "kp-framework", name: "教学理论、模式与方法" }],
        futureKnowledge: [
          { id: "kp-constructivism", name: "建构主义" },
          { id: "kp-pbl", name: "项目式学习" },
        ],
      },
    });
    expect(payload.teachingClusters[1]?.learningBoundary).toMatchObject({
      prerequisiteKnowledge: [],
      previouslyTaughtKnowledge: [{ id: "kp-framework", name: "教学理论、模式与方法" }],
      currentKnowledge: [{ id: "kp-constructivism", name: "建构主义" }],
      futureKnowledge: [{ id: "kp-pbl", name: "项目式学习" }],
    });
    expect(messages[0].content).toContain("masteryBoundary");
    expect(messages[0].content).toContain("课程完成后");
    expect(messages[0].content).toContain("futureKnowledge");
    expect(messages[0].content).toContain("不得作为当前理解前提");
  });

  it("uses the model judgment as the AI classroom duration", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      durationMin: 42,
      rationale: "概念讲解较短，方案比较需要完整练习与反馈。",
      confidence: "high",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 12, rationale: "概念与例证" },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 30, rationale: "比较、练习与检测" },
      ],
      evidence: ["知识图谱包含一条从概念到应用的依赖"],
      assumptions: ["学生已认识常见电器"],
    }));

    const result = await generateNewSystemAiDurationRecommendation(durationInput(), { modelCall });

    expect(result.durationMin).toBe(42);
    expect(result.teachingClusterBudgets.map((item) => item.durationMin)).toEqual([12, 30]);
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it("uses the injected streaming call and preserves duration normalization", async () => {
    const payload = JSON.stringify({
      durationMin: 42,
      rationale: "概念讲解与方案比较需要完整练习。",
      confidence: "high",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 12, rationale: "概念" },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 30, rationale: "应用" },
      ],
    });
    const aiCall = vi.fn().mockResolvedValue(payload);
    const modelCall = vi.fn();

    const result = await generateNewSystemAiDurationRecommendation(durationInput(), {
      aiCall,
      modelCall,
    });

    expect(parseNewSystemAiDurationResponse(payload, durationInput())).toEqual(result);
    expect(() => parseNewSystemAiDurationResponse("", durationInput())).toThrow("知识讲授时长结果无法解析");
    expect(result.durationMin).toBe(42);
    expect(result.teachingClusterBudgets.map((item) => item.durationMin)).toEqual([12, 30]);
    expect(aiCall).toHaveBeenCalledOnce();
    expect(modelCall).not.toHaveBeenCalled();
  });

  it("stops only when the duration response cannot be parsed", async () => {
    const aiCall = vi.fn()
      .mockResolvedValueOnce('{"durationMin":')
      .mockResolvedValueOnce(JSON.stringify({
        durationMin: 36,
        rationale: "概念讲解和应用判断均需要课堂时间。",
        confidence: "medium",
        teachingClusterBudgets: [
          { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 12, rationale: "概念" },
          { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 24, rationale: "应用" },
        ],
      }));

    await expect(generateNewSystemAiDurationRecommendation(durationInput(), {
      aiCall,
      retrySleep: async () => undefined,
    })).rejects.toThrow();
    expect(aiCall).toHaveBeenCalledTimes(1);
  });

  it.each([79, 150])("keeps a %i minute need visible while preserving the nominal 40 percent allocation", (durationMin) => {
    const result = normalizeNewSystemAiDurationRecommendation({
      durationMin,
      rationale: "完整展开需要更长时间。",
      confidence: "medium",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 50, rationale: "概念" },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 100, rationale: "应用" },
      ],
      evidence: [],
      assumptions: [],
    }, durationInput());

    expect(result.durationMin).toBe(48);
    expect(result.scopeWarning).toBeUndefined();
    expect(result.assumptions.join(" ")).toContain(`模型原建议 ${durationMin} 分钟`);
    expect(result.assumptions.join(" ")).toContain("名义计划按整课 40% 参考份额记录为 48 分钟");
    expect(result.assumptions.join(" ")).toContain("完整实际讲授可超过参考时间");
    expect(result.teachingClusterBudgets.reduce((sum, item) => sum + item.durationMin, 0)).toBe(48);
  });

  it("fills missing point budgets without dropping a confirmed knowledge point", () => {
    const result = normalizeNewSystemAiDurationRecommendation({
      durationMin: 36,
      rationale: "需要讲解、练习和检测。",
      confidence: "low",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 10, rationale: "概念" },
      ],
    }, durationInput());

    expect(result.teachingClusterBudgets.map((item) => item.clusterId))
      .toEqual(["teaching-cluster-1", "teaching-cluster-2"]);
    expect(result.teachingClusterBudgets[1]?.durationMin).toBeGreaterThan(0);
    expect(result.teachingClusterBudgets.reduce((sum, item) => sum + item.durationMin, 0)).toBe(36);
  });

  it("preserves the nominal 20 percent allocation without requiring the speech to fill it", () => {
    const input = durationInput();
    input.knowledgePoints = Array.from({ length: 30 }, (_, i) => ({ id: `kp-${i}`, name: `知识${i}`, description: "" }));
    const result = normalizeNewSystemAiDurationRecommendation({ durationMin: 5, rationale: "精简讲解" }, input);
    expect(result.durationMin).toBe(24);
    expect(result.teachingClusterBudgets.reduce((sum, item) => sum + item.durationMin, 0)).toBeCloseTo(24);
    expect(result.assumptions.join(" ")).toContain("20% 参考份额");
    expect(result.assumptions.join(" ")).toContain("不要求重复内容填满时间");
  });

  it("assigns one shared budget to several related knowledge points", () => {
    const input = durationInput();
    input.knowledgePoints = Array.from({ length: 4 }, (_, index) => ({
      id: `related-${index + 1}`,
      name: `相关概念 ${index + 1}`,
      description: "共同解释同一机制",
      groupId: "shared-mechanism",
      groupName: "同一机制",
    }));
    const clusters = deriveKnowledgeTeachingClusters(input.knowledgePoints);
    const result = normalizeNewSystemAiDurationRecommendation({
      durationMin: 24,
      rationale: "四个概念通过一张关系图和同一个案例共同讲解。",
      teachingClusterBudgets: [{
        clusterId: "teaching-cluster-1",
        knowledgePointIds: input.knowledgePoints.map((point) => point.id),
        durationMin: 24,
        rationale: "共享引入、关系解释、案例与检测。",
      }],
      scopeWarning: "平均每个知识点只有 6 分钟，因此讲不完。",
    }, input);

    expect(clusters).toEqual([{
      id: "teaching-cluster-1",
      title: "同一机制",
      knowledgePointIds: input.knowledgePoints.map((point) => point.id),
      learningBoundary: {
        prerequisiteKnowledge: [],
        previouslyTaughtKnowledge: [],
        currentKnowledge: input.knowledgePoints.map((point) => ({ id: point.id, name: point.name })),
        futureKnowledge: [],
      },
    }]);
    expect(result.teachingClusterBudgets).toEqual([expect.objectContaining({
      knowledgePointIds: input.knowledgePoints.map((point) => point.id),
      durationMin: 24,
    })]);
    expect(result.scopeWarning).toBeUndefined();
  });

  it("keeps a structured cluster-level capacity conflict for teacher resolution", () => {
    const result = normalizeNewSystemAiDurationRecommendation({
      durationMin: 30,
      rationale: "先合并共同讲解，再检查最低掌握边界。",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 10, rationale: "共享概念讲解" },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 20, rationale: "应用练习" },
      ],
      capacityConflict: {
        unresolvedClusterIds: ["teaching-cluster-2"],
        reason: "仍缺少一次完整的方案判断与反馈",
        compressionTried: "合并概念引入并取消第二个扩展示例",
      },
    }, durationInput());

    expect(result.scopeWarning).toContain("仍缺少一次完整的方案判断与反馈");
    expect(result.scopeWarning).toContain("节能判断");
    expect(result.scopeWarning).toContain("合并概念引入并取消第二个扩展示例");
  });

  it("keeps the fixed budget while tracing highlights and concrete difficulty strategies", () => {
    const input = durationInput();
    input.knowledgePoints[0]!.sourceKnowledgePointIds = ["source-energy"];
    input.teachingRequirements = {
      schemaVersion: 1,
      items: [
        { id: "highlight-energy", kind: "highlight", source: "resource-package", text: "能耗的含义与计算是教学重点。", sourceKnowledgePointIds: ["source-energy"] },
        { id: "difficulty-energy", kind: "difficulty", source: "resource-package", text: "学生容易把功率和能耗混为一谈。", sourceKnowledgePointIds: ["source-energy"] },
      ],
      conflicts: [],
    };
    const result = normalizeNewSystemAiDurationRecommendation({
      durationMin: 36,
      rationale: "保持总预算，在概念簇中增加对比和判断证据。",
      teachingClusterBudgets: [
        {
          clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 16,
          rationale: "用相同设备的功率与运行时间对比，展开重点概念。",
          requirementIds: ["highlight-energy", "difficulty-energy"],
          difficultyStrategies: [{ requirementId: "difficulty-energy", learnerObstacle: "把瞬时功率当成累计能耗", teachingApproach: "固定功率，分步比较运行一小时与两小时的累计用电量", understandingEvidence: "能说明运行时间改变时功率不变但能耗增加" }],
        },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 20, rationale: "比较方案并检测" },
      ],
    }, input);

    expect(result.durationMin).toBe(36);
    expect(result.teachingClusterBudgets[0]).toMatchObject({
      requirementIds: ["highlight-energy", "difficulty-energy"],
      difficultyStrategies: [expect.objectContaining({ requirementId: "difficulty-energy" })],
    });
    expect(result.teachingClusterBudgets[0]!.durationMin).toBeGreaterThan(16);
    expect(result.teachingClusterBudgets.reduce((sum, item) => sum + item.durationMin, 0)).toBe(36);
    expect(() => normalizeNewSystemAiDurationRecommendation({
      durationMin: 36,
      rationale: "缺少重点落实。",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 16, rationale: "概念" },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 20, rationale: "应用" },
      ],
    }, input)).toThrow("未进入任何知识簇预算");
  });

  it("assigns shared-source priorities to one cluster while requiring every distinct source topic", () => {
    const input = durationInput();
    input.knowledgePoints[0]!.sourceKnowledgePointIds = ["source-theory"];
    input.knowledgePoints[1]!.sourceKnowledgePointIds = ["source-theory"];
    input.teachingRequirements = {
      schemaVersion: 1,
      items: [
        { id: "highlight-theory", kind: "highlight", source: "resource-package", text: "解释共同理论。", responsibility: "instruction", sourceKnowledgePointIds: ["source-theory"] },
        { id: "difficulty-theory", kind: "difficulty", source: "resource-package", text: "抽象机制难以理解。", responsibility: "instruction", sourceKnowledgePointIds: ["source-theory"] },
        { id: "student-task", kind: "stage-requirement", source: "resource-package", text: "向 AI 提问并记录定义。", responsibility: "learner-activity", sourceKnowledgePointIds: [] },
      ],
      conflicts: [],
    };
    const raw = {
      durationMin: 36,
      rationale: "两个知识簇共享理论介绍，后续知识簇用于练习。",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 16, rationale: "讲解共同理论和具体障碍", requirementIds: ["highlight-theory", "difficulty-theory"], difficultyStrategies: [{ requirementId: "difficulty-theory", learnerObstacle: "将变化误当成静态定义", teachingApproach: "比较同一场景的两轮判断并解释差异", understandingEvidence: "能指出变化发生在哪一步" }] },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 20, rationale: "用已建立的概念作练习" },
      ],
    };
    expect(normalizeNewSystemAiDurationRecommendation(raw, input).teachingClusterBudgets[1]?.requirementIds).toBeUndefined();
    const messages = buildNewSystemAiDurationMessages(input);
    expect(messages[0].content).toContain("不要求每个相关簇重复落实");
    expect(messages[1].content).not.toContain('"id":"student-task"');

    input.knowledgePoints[1]!.sourceKnowledgePointIds = ["source-activity"];
    input.teachingRequirements.items[0]!.sourceKnowledgePointIds = ["source-theory", "source-activity"];
    expect(() => normalizeNewSystemAiDurationRecommendation(raw, input)).toThrow('知识主题“source-activity”未进入任何知识簇预算');
    const bothTopics = {
      ...raw,
      teachingClusterBudgets: [raw.teachingClusterBudgets[0], { ...raw.teachingClusterBudgets[1], requirementIds: ["highlight-theory"] }],
    };
    expect(normalizeNewSystemAiDurationRecommendation(bothTopics, input).teachingClusterBudgets[1]?.requirementIds).toEqual(["highlight-theory"]);
    input.knowledgePoints[1]!.sourceKnowledgePointIds = ["unrelated-topic"];
    expect(() => normalizeNewSystemAiDurationRecommendation(raw, input)).toThrow('知识主题“source-activity”未纳入本次知识讲授范围');
  });

  it("assigns a global priority requirement to exactly one relevant cluster", () => {
    const input = durationInput();
    input.teachingRequirements = {
      schemaVersion: 1,
      items: [{
        id: "highlight-global",
        kind: "highlight",
        source: "resource-package",
        text: "重点比较两种方案的判断依据。",
        sourceKnowledgePointIds: [],
      }],
      conflicts: [],
    };
    const raw = {
      durationMin: 36,
      rationale: "在方案判断知识簇中落实全局重点。",
      teachingClusterBudgets: [
        { clusterId: "teaching-cluster-1", knowledgePointIds: ["kp-1"], durationMin: 16, rationale: "概念解释" },
        { clusterId: "teaching-cluster-2", knowledgePointIds: ["kp-2"], durationMin: 20, rationale: "比较两种方案并说明判断依据", requirementIds: ["highlight-global"] },
      ],
    };

    const result = normalizeNewSystemAiDurationRecommendation(raw, input);
    expect(result.teachingClusterBudgets[1]?.requirementIds).toEqual(["highlight-global"]);
    expect(() => normalizeNewSystemAiDurationRecommendation({
      ...raw,
      teachingClusterBudgets: raw.teachingClusterBudgets.map((budget) => ({
        ...budget,
        requirementIds: ["highlight-global"],
      })),
    }, input)).toThrow("必须只安排到一个最相关的知识簇");
  });
});

it("authors only relative effort once and does not add a second difficulty multiplier", async () => {
  const input = durationInput();
  input.knowledgePoints[0]!.sourceKnowledgePointIds = ["source-energy"];
  input.teachingRequirements = { schemaVersion: 1, conflicts: [], items: [
    { id: "difficulty-energy", kind: "difficulty", source: "resource-package", responsibility: "instruction",
      text: "区分功率与能耗。", sourceKnowledgePointIds: ["source-energy"] },
  ] };
  const raw = { authoringContract: "duration-v1", durationMin: 36, rationale: "投入已经考虑概念难点和判断练习。",
    teachingClusterBudgets: [
      { clusterId: "teaching-cluster-1", relativeWeight: 1, rationale: "区分功率和累计能耗需要具体比较。", requirementIds: ["difficulty-energy"] },
      { clusterId: "teaching-cluster-2", relativeWeight: 1, rationale: "用相同投入完成方案判断。" },
    ] };
  const aiCall = vi.fn().mockResolvedValue(JSON.stringify(raw));
  const result = await generateNewSystemAiDurationRecommendation(input, { aiCall });
  expect(aiCall).toHaveBeenCalledOnce();
  expect(result.teachingClusterBudgets.map((budget) => budget.durationMin)).toEqual([18, 18]);
  expect(result.teachingClusterBudgets[0]?.difficultyStrategies).toBeUndefined();
  expect(normalizeNewSystemAiDurationRecommendation(JSON.parse(JSON.stringify(result)), input)).toEqual(result);
  const historicalNormalized = JSON.parse(JSON.stringify(result));
  delete historicalNormalized.normalizationVersion;
  expect(normalizeNewSystemAiDurationRecommendation(historicalNormalized, input, { normalized: true })).toEqual(result);
  const withConflict = normalizeNewSystemAiDurationRecommendation({ ...raw, capacityConflict: {
    unresolvedClusterIds: ["teaching-cluster-2"], reason: "还需一次完整反馈", compressionTried: "已合并重复引入",
  } }, input);
  expect(normalizeNewSystemAiDurationRecommendation(JSON.parse(JSON.stringify(withConflict)), input)).toEqual(withConflict);
  const withoutMarker = { ...raw, authoringContract: undefined };
  expect(normalizeNewSystemAiDurationRecommendation(withoutMarker, input)).toEqual(result);
  const fixedInput: NewSystemAiDurationInput = { ...input, stagePlan: {
    schemaVersion: 2, source: "resource-package", totalMinutes: 120, lessonCount: 2, minutesPerLesson: 60,
    evaluationCriteria: "", reflectionQuestions: [],
    stages: (["launch", "ai-learning", "make", "showcase", "reflection"] as const).map((key) => ({
      key, title: key, durationMin: key === "ai-learning" ? 36 : 21,
      requirements: "", outputs: "", teacherActions: "", aiActions: "",
    })),
  } };
  const fixedResult = normalizeNewSystemAiDurationRecommendation({ ...raw, durationMin: undefined }, fixedInput);
  expect(fixedResult.durationMin).toBe(36);
  expect(fixedResult.teachingClusterBudgets.map((budget) => budget.durationMin)).toEqual([18, 18]);
  expect(buildNewSystemAiDurationMessages(fixedInput)[0].content.split("只返回 JSON：")[1]).not.toContain('"durationMin":');
  expect(result.teachingClusterBudgets.map((budget) => budget.knowledgePointIds)).toEqual([["kp-1"], ["kp-2"]]);
  expect(buildNewSystemAiDurationMessages(input)[1].content).not.toContain('"applicableRequirements"');
  expect(() => normalizeNewSystemAiDurationRecommendation({ ...raw, teachingClusterBudgets: raw.teachingClusterBudgets.slice(1) }, input)).toThrow("缺少知识簇投入");
  expect(() => normalizeNewSystemAiDurationRecommendation({ ...raw, teachingClusterBudgets: raw.teachingClusterBudgets.map((budget) => ({ ...budget, requirementIds: [] })) }, input)).toThrow("未进入任何知识簇预算");
});
