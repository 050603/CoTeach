import { teachingInteractionCapabilities } from '@/lib/openmaic/generation/interaction-mode-policy';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from "vitest";
import { DURABLE_GENERATION_TRANSIENT_RETRIES } from "@/lib/llm/request-policy";
import {
  buildKnowledgeStructureAuditMessages,
  buildKnowledgeStructureRepairMessages,
  generateKnowledgeStructureOnce,
  generateReviewedKnowledgeStructure,
  findKnowledgeSourceSequenceIssues,
  KNOWLEDGE_STRUCTURE_POLICY_VERSION,
  KNOWLEDGE_STRUCTURE_COMPATIBLE_POLICY_VERSIONS,
  parseKnowledgeStructureJson,
} from "@/lib/knowledge-structure-generation";
import type { GenerateInput } from "@/lib/llm/types";
import { buildAuthoritativeCourseBasisPrompt, buildKnowledgeGraphPrompt,
  buildLessonOutlinePrompt, buildTeachingOutlinePrompt } from "@/lib/llm/prompts";
import type { CourseEvidenceSnapshot } from "@/lib/textbook/course-evidence-types";
import { buildAuthoringExcerptCatalog } from '@/lib/course-design/knowledge-authoring';
import { indexGenerationReferenceDocument } from '@/lib/course-design/reference-source-context';

const input: GenerateInput = {
  name: "自然语言处理",
  subject: "信息技术",
  grade: "高一",
  hours: 1,
  summary: "理解自然语言处理并完成文本分类项目",
  drivingQuestion: "如何让计算机理解校园文本？",
  learningObjectives: ["理解自然语言处理基本任务", "完成文本分类项目"],
  learnerProfile: { priorKnowledge: "已学人工智能与机器学习基础" },
  stages: [],
};

const candidate = {
  knowledgePoints: [
    { id: "kp-nlp", name: "自然语言处理基本任务", description: "理解文本处理任务", keyInfo: "文本需表示为可计算的数据", masteryBoundary: "能解释两类基本任务", objectiveIndexes: [0], level: "core" },
    { id: "kp-project", name: "文本分类项目", description: "完成分类方案", keyInfo: "依据特征选择并验证算法", masteryBoundary: "能完成并解释分类方案", objectiveIndexes: [1], level: "application" },
  ],
  knowledgeGraph: {
    nodes: [
      { id: "kp-nlp", label: "自然语言处理基本任务", description: "理解文本处理任务", keyInfo: "文本需表示为可计算的数据", masteryBoundary: "能解释两类基本任务", objectiveIndexes: [0], level: "core", instructionalRole: "lesson" },
      { id: "kp-project", label: "文本分类项目", description: "完成分类方案", keyInfo: "依据特征选择并验证算法", masteryBoundary: "能完成并解释分类方案", objectiveIndexes: [1], level: "application", instructionalRole: "lesson" },
      { id: "prereq-ml", label: "监督学习与数据集划分", description: "理解监督学习及训练、验证、测试数据的分工", keyInfo: "三类数据承担不同职责", level: "foundation", instructionalRole: "prerequisite", priorKnowledgeEvidence: "学生画像明确已学机器学习基础", diagnosticBoundary: "能区分三类数据集并概述监督学习过程" },
    ],
    edges: [
      { id: "e-prereq", source: "prereq-ml", target: "kp-project", label: "是训练与验证文本模型的必要前提", type: "required-prerequisite", strength: "required", rationale: "缺失会直接导致训练和评价流程混淆" },
      { id: "e-lesson", source: "kp-nlp", target: "kp-project", label: "支撑文本分类实践", type: "application", strength: "required", rationale: "项目应用自然语言处理基本任务" },
    ],
  },
};

const orderedTextbookEvidence: CourseEvidenceSnapshot = {
  schemaVersion: 2, version: 1, fingerprint: "order", createdAt: "2026-01-01T00:00:00.000Z",
  retrievalMode: "hybrid", warnings: [], mappings: [],
  selections: [{ revisionId: "main", primary: true, sectionIds: [] }],
  items: [1, 2, 3].map((index) => ({
    id: `ev-${index}`, kind: "concept" as const, title: `知识${index}`, content: `正文${index}`,
    source: { textbookId: "book", textbookTitle: "主教材", revisionId: "main", revisionVersion: 1,
      sectionPath: ["第一章"], sectionPosition: 1, sourceBlockPosition: index * 10 },
  })),
};

describe("reviewed knowledge structure generation", () => {
  it("recognizes complete graph siblings after a missing scope delimiter", () => {
    const original = { authoringContract: "knowledge-plan-v1", knowledgeScopePlan: { rationale: '保留「}」和"引号"' },
      knowledgePoints: [{ id: "k1" }], knowledgeGraph: { nodes: [{ id: "k1" }], edges: [] } };
    const raw = JSON.stringify(original).replace('},"knowledgePoints"', ',"knowledgePoints"');
    expect(parseKnowledgeStructureJson(raw)).toEqual(original);
    expect(() => parseKnowledgeStructureJson(raw.slice(0, -1))).toThrow();
  });
  it('preserves unpinned v68/v69/v70 selection-v4 paid planning bytes', () => {
    expect(createHash('sha256').update(JSON.stringify(buildKnowledgeGraphPrompt(input,
      { instructionalDesignPolicy: 'teacher-led-selection-v4' }))).digest('hex'))
      .toBe('c084eb24262aa2884cff7dbd3a81d7c9d7b60eeeb3ad5d483e31f692d36bbac1');
  });

  it.each([12, 40])('plans concrete material within the actual %s-minute content budget in the existing call', async explanationAndActivityMin => {
    const textbookEvidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence,
      items: [{ ...orderedTextbookEvidence.items[0]!, completeSourceBlocks: [
        { sourceBlockId: 'definition', content: '分类依据约定类别判断归属，判断标准需保持一致。' },
        { sourceBlockId: 'entry', content: '校园留言分为失物信息与活动通知。拾到雨伞的留言含有拾物线索，应归入失物信息。' },
        { sourceBlockId: 'comparison', content: '邮件分类时先约定工作与私人类别，根据收件人与任务判断归属。' },
        { sourceBlockId: 'excluded', content: '教师排除的新闻分类旁例。' },
      ] }] };
    const catalog = buildAuthoringExcerptCatalog(textbookEvidence);
    const selected = catalog.evidenceItems[0]!.blocks.slice(0, explanationAndActivityMin === 12 ? 2 : 3)
      .map(block => ({ evidenceItemId: 'ev-1', sourceBlockId: block.sourceBlockId, excerptId: block.wholeBlockExcerptId }));
    const context = { instructionalDesignPolicy: 'teacher-led-selection-v4' as const,
      learningEntryPolicy: 'budgeted-concrete-learning-entry-v1' as const, textbookEvidence,
      teachingCapacity: { durationRangeMin: 20, durationRangeMax: 60, planningDurationMin: explanationAndActivityMin + 8,
        durationSource: 'collaborative-preparation' as const, assessmentReserveMin: 8, explanationAndActivityMin } };
    const raw = JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1',
      knowledgePoints: candidate.knowledgePoints.map(point => ({ ...point, evidenceItemIds: ['ev-1'], teachingDepth: 'detailed',
        teachingSelection: { schemaVersion: 1, purpose: '校园留言引入分类，预算允许时比较邮件分类；不采用新闻旁例', excerptRefs: selected } })) });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce({ ...input, summary: '教师明确排除新闻分类例子' }, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain('时间有限时少选代表例并完整讲透，时间充足时充分采用适用的多个教材例子');
    expect(prompt).toContain('具体学习入口属于本次选材责任');
    expect(prompt).toContain('不强制故事');
    expect(prompt).toContain('教师明确排除的例子或教学安排优先遵守');
    expect(prompt).toContain('跨原文块时选择全部必要片段');
    expect(prompt).toContain('不依赖后续追加整段上下文补回漏选内容');
    expect(result.knowledgePoints[0]!.teachingSelection).toMatchObject({ status: 'selected', excerptRefs: selected });
    expect(result.knowledgePoints[0]!.teachingSelection!.excerptRefs.some(ref => ref.sourceBlockId === 'excluded')).toBe(false);
    const replayCall = vi.fn();
    const replay = await generateKnowledgeStructureOnce({ ...input, summary: '教师明确排除新闻分类例子' }, context,
      { initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall: replayCall });
    expect(replayCall).not.toHaveBeenCalled();
    expect(replay.knowledgePoints).toEqual(result.knowledgePoints);
  });

  it('preserves the paid v67 selection-v3 planning bytes', () => {
    const context = { instructionalDesignPolicy: 'teacher-led-selection-v3' as const };
    expect(createHash('sha256').update(JSON.stringify(buildKnowledgeGraphPrompt(input, context))).digest('hex'))
      .toBe('809ec20c49382f43aa3acf92eb80d622685accd9823073db4a67ce3bd490d1ef');
    expect(createHash('sha256').update(JSON.stringify(buildAuthoritativeCourseBasisPrompt(input, context))).digest('hex'))
      .toBe('e39a11f397108725a4f274f41dab1fcd1001c147b853d474d19e4313b4b0a1f0');
  });

  it('preserves the paid v66 selection-v2 planning bytes', () => {
    const context = { instructionalDesignPolicy: 'teacher-led-selection-v2' as const };
    expect(createHash('sha256').update(JSON.stringify(buildKnowledgeGraphPrompt(input, context))).digest('hex'))
      .toBe('0eb4083d13fdb47c0b35ee29c93981d21356f6368f974715dcf4b0346eca0d1b');
    expect(createHash('sha256').update(JSON.stringify(buildAuthoritativeCourseBasisPrompt(input, context))).digest('hex'))
      .toBe('e39a11f397108725a4f274f41dab1fcd1001c147b853d474d19e4313b4b0a1f0');
  });

  it.each([false, true])('keeps source-case fidelity separate from constructed teaching cases in v4 (textbook=%s)', async textbook => {
    const context = { instructionalDesignPolicy: 'teacher-led-selection-v4' as const,
      ...(textbook ? { textbookEvidence: orderedTextbookEvidence } : {}) };
    const prompt = buildKnowledgeGraphPrompt(input, context).user;
    expect(prompt).toContain('选作教材原例的对象、前提、过程、依据与结果须有完整来源支持');
    expect(prompt).toContain('后续正文可依据教学目标创设或改编案例');
    expect(prompt).toContain('不要求在PPT或讲稿声明假设、虚构或改编');
    expect(prompt).not.toContain('；所选例子的对象');
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1' }));
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.knowledgePoints.every(point => point.teachingDepth === 'brief')).toBe(true);
    if (!textbook) expect(result.knowledgePoints.every(point => point.teachingSelection === undefined)).toBe(true);
  });

  it.each([
    ['teacher-led-selection-v3', 'valid'], ['teacher-led-selection-v3', 'invalid'],
    ['teacher-led-selection-v4', 'valid'], ['teacher-led-selection-v4', 'invalid'],
  ] as const)('persists executable %s / %s source selection in the existing knowledge call and saved replay', async (instructionalDesignPolicy, state) => {
    const textbookEvidence: CourseEvidenceSnapshot = {
      ...orderedTextbookEvidence,
      mappings: [{ sourceKnowledgePointId: 'upstream', sourceKnowledgePointName: '分类', status: 'direct',
        evidenceItemIds: ['ev-1'], rationale: '对应概念和案例' }],
      items: [{ ...orderedTextbookEvidence.items[0]!, completeSourceBlocks: [
        { sourceBlockId: 'definition', content: '分类依据约定类别判断归属，判断标准需保持一致。' },
        { sourceBlockId: 'case', content: '校园留言区分失物信息与活动通知。拾到雨伞的留言依据拾物信息归入失物信息。' },
        { sourceBlockId: 'optional', content: '邮件和新闻也可以分类。' },
      ] }],
    };
    const catalog = buildAuthoringExcerptCatalog(textbookEvidence);
    const selected = catalog.evidenceItems[0]!.blocks.slice(0, 2).map(block => ({ evidenceItemId: 'ev-1',
      sourceBlockId: block.sourceBlockId, excerptId: block.wholeBlockExcerptId }));
    if (state === 'invalid') selected.push({ evidenceItemId: 'ev-1', sourceBlockId: 'optional', excerptId: 'invented' });
    const context = { instructionalDesignPolicy, textbookEvidence };
    const raw = JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1',
      knowledgePoints: candidate.knowledgePoints.map(point => ({ ...point, evidenceItemIds: ['ev-1'], teachingDepth: 'detailed',
        teachingSelection: { schemaVersion: 1, purpose: '完整解释分类含义并用校园留言示范判断', excerptRefs: selected } })),
    });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain('本次知识规划同时决定实际选材');
    expect(prompt).toContain('为概念或判据引用原段不等于采用同段所有说明例子');
    expect(prompt).toContain(instructionalDesignPolicy === 'teacher-led-selection-v4'
      ? '选作教材原例的对象、前提、过程、依据与结果须有完整来源支持'
      : '所选例子的对象、前提、过程、依据与结果须有完整来源支持');
    expect(prompt).toContain(selected[0]!.excerptId);
    const saved = JSON.parse(JSON.stringify(result));
    expect(saved.knowledgePoints[0].teachingSelection.status).toBe(state === 'valid' ? 'selected' : 'unresolved');
    expect(saved.knowledgePoints[0].teachingSelection.excerptRefs).toHaveLength(2);
    expect(saved.knowledgePoints[0].teachingSelection.sourceIdentities[0]).toMatchObject({ textbookId: 'book', revisionId: 'main' });
    if (state === 'invalid') expect(saved.knowledgePoints[0].teachingSelection.diagnostics.join('')).toContain('invented');
    const replayCall = vi.fn();
    const replay = await generateKnowledgeStructureOnce(input, context, { initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall: replayCall });
    expect(replayCall).not.toHaveBeenCalled();
    expect(replay.knowledgePoints).toEqual(result.knowledgePoints);
  });

  it('does not manufacture a selection for a v3 course with no textbook adoption', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1' }));
    const result = await generateKnowledgeStructureOnce(input, { instructionalDesignPolicy: 'teacher-led-selection-v3' }, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.knowledgePoints.every(point => point.teachingSelection === undefined)).toBe(true);
    expect(aiCall.mock.calls[0]![1]).toContain('没有采用教材证据时可以省略 teachingSelection');
  });

  it('preserves the paid v65 material-library planning bytes', () => {
    const context = { instructionalDesignPolicy: 'teacher-led-material-library-v1' as const };
    expect(createHash('sha256').update(JSON.stringify(buildKnowledgeGraphPrompt(input, context))).digest('hex'))
      .toBe('5aaf43ecc68e4b21ae0a9eef82947df5b2d44293e2b4d2ee453d3398dd0c5315');
    expect(createHash('sha256').update(JSON.stringify(buildAuthoritativeCourseBasisPrompt(input, context))).digest('hex'))
      .toBe('229620ad96f21c392696965ee42554f81dd532b1ea1899805b20f45d02dd0a62');
  });

  it.each([
    { textbook: false, minutes: 5 }, { textbook: false, minutes: 30 },
    { textbook: true, minutes: 5 }, { textbook: true, minutes: 30 },
  ])('preserves mapped responsibilities and teaching depth in v2 ($textbook textbook, $minutes minutes)', async ({ textbook, minutes }) => {
    const context = {
      instructionalDesignPolicy: 'teacher-led-selection-v2' as const,
      teacherKnowledgePoints: [
        { id: 'source-meaning', name: '原始概念目录', description: '理解分类基本含义' },
        { id: 'source-rule', name: '原始规则目录', description: '理解分类标准和必要条件' },
      ],
      teachingCapacity: { durationRangeMin: minutes, durationRangeMax: minutes, planningDurationMin: minutes,
        durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: minutes - 1 },
      ...(textbook ? { textbookEvidence: orderedTextbookEvidence } : {}),
    };
    const raw = JSON.stringify({ authoringContract: 'knowledge-plan-v1',
      knowledgeScopePlan: { rationale: '直接比较定义与判据，保留核心解释；拓展作为非必教材料。' },
      knowledgePoints: [
        { id: 'combined', name: '分类的含义与判据', description: '共同解释概念和必要条件',
          sourceKnowledgePointIds: ['source-meaning', 'source-rule'], teachingDepth: 'detailed' },
        { id: 'application', name: '判断标准的应用', description: '简要说明已建立标准的应用',
          sourceKnowledgePointIds: ['source-rule'], teachingDepth: 'brief' },
        { id: 'transfer', name: '分类标准的迁移', description: '时间充足时采用的迁移',
          sourceKnowledgePointIds: [], teachingDepth: 'extension' },
      ].map(point => ({ ...point, evidenceItemIds: textbook ? ['ev-1'] : [], groupId: 'classification',
        groupName: '文本分类', objectiveIndexes: [0], masteryBoundary: '能解释分类依据', level: 'core' })),
      knowledgeGraph: { nodes: [], edges: [] },
    });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(`知识讲授内容预算：按 ${minutes} 分钟规划`);
    expect(prompt).toContain('允许按理解关系重命名、拆分、合并与多对多映射');
    expect(prompt).toContain('按当前知识选择直接解释、推导、比较、示范、探究或情境分析');
    expect(prompt).toContain('不强制贯穿案例、主情境或固定三页');
    expect(prompt).toContain('有教材时优先采用适用的教材概念组织、解释联系和代表案例');
    expect(prompt).not.toContain('教学职责条目必须保留精确 id、name');
    expect(prompt).not.toContain('每个精确 ID 是否都成为本课节点');
    expect(prompt).not.toContain('为当前相互关联的教学目标选择一个能承接');
    if (textbook) expect(prompt).toContain('引用某段原文不自动采用全部附带材料');
    else expect(prompt).toContain('没有教材证据时 evidenceItemIds=[]');
    expect(result.knowledgePoints.map(point => point.id)).toEqual(['combined', 'application', 'transfer']);
    expect(result.knowledgePoints.map(point => point.teachingDepth)).toEqual(['detailed', 'brief', 'extension']);
    expect(result.knowledgeScopePlan?.decisions.map(decision => decision.targetKnowledgePointIds))
      .toEqual([['combined'], ['combined', 'application']]);
    expect(result.knowledgePoints.map(point => point.evidenceItemIds))
      .toEqual(textbook ? [['ev-1'], ['ev-1'], ['ev-1']] : [[], [], []]);
    const replayCall = vi.fn();
    const replay = await generateKnowledgeStructureOnce(input, context, {
      initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall: replayCall,
    });
    expect(replayCall).not.toHaveBeenCalled();
    expect(replay.knowledgePoints).toEqual(result.knowledgePoints);
    expect(replay.knowledgeScopePlan?.decisions).toEqual(result.knowledgeScopePlan?.decisions);
  });

  it.each([
    ['v63', 'goal-led-reference-grounded-v1',
      '7c191bfcba70e3e5c0f8af2f0ef997839a5c6a9d94bcd0b76066f103a5edf8db',
      '7b4f3b685e5acce27dc663f4c535768d6d4b166a6fa72f2c179182a910ade932',
      '5918a14e0ce64ef765e680d493076c804a6c7fce60919042dcde158391268207'],
    ['v64', 'teacher-priority-textbook-progression-v1', '4d8c7c76f008cbfef5f1e527b4a297350ee164a3b3308bfa09fca9c6f0ef21c2', 'e86ebfbcacaee36ffa6e7d3cdeaee21bd448672c265c75cf75275d0e96c070c4', 'c9b0e0f12d12290a8e5798fd97cd9a3ee15c9635db50ac8f48e0ca7a7cb83ccd'],
  ] as const)('preserves %s knowledge planning request bytes', async (_version, instructionalDesignPolicy, productionHash, graphHash, basisHash) => {
    const context = {
      sectionNamingPolicy: 'concise-knowledge-topics-v1' as const,
      contentSelectionPolicy: 'duration-first-clear-explanation-v1' as const,
      instructionalDesignPolicy,
      teachingCapacity: {
        durationRangeMin: 5, durationRangeMax: 6, planningDurationMin: 5,
        durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: 4,
      },
      teacherKnowledgePoints: [{ id: 'teacher-topic', name: '文本分类', description: '解释分类的含义和应用' }],
      textbookEvidence: orderedTextbookEvidence,
    };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(createHash('sha256').update(JSON.stringify(aiCall.mock.calls[0])).digest('hex')).toBe(productionHash);
    expect(createHash('sha256').update(JSON.stringify(buildKnowledgeGraphPrompt(input, context))).digest('hex')).toBe(graphHash);
    expect(createHash('sha256').update(JSON.stringify(buildAuthoritativeCourseBasisPrompt(input, context))).digest('hex')).toBe(basisHash);
  });

  it.each([5, 30])('plans a continuing main context from a material library in the %s minute production request', async minutes => {
    const referenceFact = '文本分类依据约定类别判断文本所属类别。教材先介绍概念，再列举留言、邮件和新闻三个应用，分类标准需要一致。';
    const textbookEvidence: CourseEvidenceSnapshot = {
      ...orderedTextbookEvidence,
      mappings: ['teacher-meaning', 'teacher-task'].map(sourceKnowledgePointId => ({
        sourceKnowledgePointId, sourceKnowledgePointName: '文本分类', status: 'direct',
        evidenceItemIds: ['ev-2', 'ev-1'], rationale: '基本含义及标准的必要应用',
      })),
      items: [
        { ...orderedTextbookEvidence.items[1]!, content: referenceFact },
        { ...orderedTextbookEvidence.items[0]!, content: '依据类别含义，观察文本证据，说明判断标准和理由；资料未规定置信度阈值。' },
      ],
    };
    const context = {
      instructionalDesignPolicy: 'teacher-led-material-library-v1' as const,
      teachingCapacity: { durationRangeMin: minutes, durationRangeMax: minutes, planningDurationMin: minutes,
        durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: minutes - 1 },
      teacherKnowledgePoints: [
        { id: 'teacher-meaning', name: '分类基本含义', description: '建立类别和判断标准' },
        { id: 'teacher-task', name: '分类应用', description: '同一对象上解释文本证据如何支持判断' },
      ],
      textbookEvidence,
    };
    const before = structuredClone(context);
    const raw = JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1',
      knowledgePoints: candidate.knowledgePoints.map((point, index) => ({ ...point,
        evidenceItemIds: [index ? 'ev-1' : 'ev-2'], sourceKnowledgePointIds: [context.teacherKnowledgePoints[index]!.id] })),
    });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(`知识讲授内容预算：按 ${minutes} 分钟规划`);
    expect(prompt).toContain('教师明确提出的目标、范围、顺序和教法优先');
    expect(prompt).toContain('教材作为素材库提供权威定义、事实、边界和解释资源');
    expect(prompt).toContain('其前后逻辑可参考，不能自动固定本课顺序');
    expect(prompt).toContain('系统结合学生基础、理解障碍、目标和可用内容时间自主选择讲法');
    expect(prompt).toContain('选择一个能承接概念建立、区别和机制解释的主情境');
    expect(prompt).toContain('不为覆盖原文的每个例子而切换对象，不拼接一句话案例清单');
    expect(prompt).toContain('后续分析须明确回指已经建立的对象和条件');
    expect(prompt).toContain('说明原情境不能解释什么、新例的解释增益是什么');
    expect(prompt).toContain('只规划这些教学责任与时间，不在此阶段编写案例故事、事实答案');
    expect(prompt).toContain('不自动新增信息缺口审查的目标、节点或达标标准');
    expect(prompt).toContain('时间增加时优先深化主情境的推理、机制和必要应用');
    expect(prompt).toContain('不增加模型阶段、审校调用或质量阻断');
    expect(prompt).toContain(referenceFact);
    expect(prompt).toContain('"primaryRevisionId":"main"');
    expect(prompt).not.toContain('以实际采用主教材原有的概念建立、解释与应用逻辑作为默认路径');
    expect(prompt).not.toContain('未指定的顺序和教法沿实际采用主教材的解释关联');
    expect(prompt).not.toContain('不跟随教材段落的出现顺序');
    expect(prompt).not.toContain('深度规则：从具体例子逐步过渡到抽象解释');
    expect(prompt).not.toContain('允许超出参考时间');
    expect(prompt).not.toContain('扫地机器人');
    expect(prompt).not.toContain('猫门禁');
    const builtPrompt = buildKnowledgeGraphPrompt(input, context).user;
    const schema = JSON.parse(builtPrompt.slice(builtPrompt.lastIndexOf('仅返回 JSON：') + '仅返回 JSON：'.length));
    expect(schema.knowledgeScopePlan.rationale).toContain('自主讲法与连续主情境的教学责任');
    expect(schema.knowledgePoints[0]).not.toHaveProperty('authoring');
    expect(schema.knowledgePoints[0]).not.toHaveProperty('examples');
    expect(result.knowledgePoints.map(point => point.id)).toEqual(['kp-nlp', 'kp-project']);
    expect(result.knowledgeScopePlan?.teachingOrder?.baselineKnowledgePointIds).toEqual(['kp-project', 'kp-nlp']);
    expect(result.knowledgeScopePlan?.decisions.map(decision => decision.targetKnowledgePointIds))
      .toEqual([['kp-nlp'], ['kp-project']]);
    expect(context).toEqual(before);
    const replayCall = vi.fn();
    const restored = await generateKnowledgeStructureOnce(input, context, {
      initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall: replayCall,
    });
    expect(replayCall).not.toHaveBeenCalled();
    expect(restored.knowledgePoints).toEqual(result.knowledgePoints);
  });

  it('keeps explicit teacher methods and a time budget when material-library design has no textbook', async () => {
    const teacherRequest = '采用对比观察法，先比较两段文本，再解释分类含义；不要求新增其他案例。';
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    await generateKnowledgeStructureOnce({ ...input, summary: teacherRequest }, {
      instructionalDesignPolicy: 'teacher-led-material-library-v1',
    }, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(teacherRequest);
    expect(prompt).toContain('教师明确提出的目标、范围、顺序和教法优先');
    expect(prompt).toContain('课程内容预算：1 课时，共 60 分钟');
    expect(prompt).toContain('未选择永久教材；依据教师确认的教学要求规划，不声称具有教材原文证据');
    expect(prompt).not.toContain('知识点数量范围：');
    expect(prompt).not.toContain('"primaryRevisionId"');
    expect(prompt).not.toContain('未指定的顺序和教法沿实际采用主教材的解释关联');
  });

  it.each([5, 30])('uses teacher priority and the adopted textbook progression in the %s minute production request', async minutes => {
    const mainFact = '文本分类先确定类别的含义，再观察文本证据，最后依据同一分类标准作出判断。教材未指定模型置信度阈值。';
    const auxiliaryFact = '另一教材通过校园留言对比说明分类标准，不能用单个关键词保证判断正确。';
    const textbookEvidence: CourseEvidenceSnapshot = {
      ...orderedTextbookEvidence,
      selections: [
        { revisionId: 'auxiliary', primary: false, sectionIds: [] },
        { revisionId: 'main', primary: true, sectionIds: [] },
      ],
      mappings: ['teacher-meaning', 'teacher-task'].map(sourceKnowledgePointId => ({
        sourceKnowledgePointId, sourceKnowledgePointName: '文本分类', status: 'direct',
        evidenceItemIds: ['ev-auxiliary', 'ev-2', 'ev-1'], rationale: '同一分类概念及必要应用',
      })),
      // Retrieval places the supplementary example and later source before the main concept.
      items: [
        { ...orderedTextbookEvidence.items[0]!, id: 'ev-auxiliary', kind: 'example', content: auxiliaryFact,
          source: { ...orderedTextbookEvidence.items[0]!.source, revisionId: 'auxiliary', textbookTitle: '辅助教材' } },
        { ...orderedTextbookEvidence.items[1]!, content: '在已建立的分类标准下分析文本证据并说明判断。' },
        { ...orderedTextbookEvidence.items[0]!, content: mainFact },
      ],
    };
    const context = {
      sectionNamingPolicy: 'concise-knowledge-topics-v1' as const,
      instructionalDesignPolicy: 'teacher-priority-textbook-progression-v1' as const,
      teachingCapacity: { durationRangeMin: minutes, durationRangeMax: minutes, planningDurationMin: minutes,
        durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: minutes - 1 },
      teacherKnowledgePoints: [
        { id: 'teacher-meaning', name: '分类基本含义', description: '先建立含义和必要条件' },
        { id: 'teacher-task', name: '分类应用', description: '依据已建立标准完成分类并说明理由' },
      ],
      textbookEvidence,
    };
    const before = structuredClone(context);
    const raw = JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1',
      knowledgePoints: candidate.knowledgePoints.map((point, index) => ({ ...point,
        evidenceItemIds: [index ? 'ev-2' : 'ev-1'], sourceKnowledgePointIds: [context.teacherKnowledgePoints[index]!.id] })),
    });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(`知识讲授内容预算：按 ${minutes} 分钟规划`);
    expect(prompt).toContain(`课程内容预算：${minutes / 60} 课时，共 ${minutes} 分钟`);
    expect(prompt).toContain('教师明确提出的目标、范围、顺序和教法优先');
    expect(prompt).toContain('以实际采用主教材原有的概念建立、解释与应用逻辑作为默认路径');
    expect(prompt).toContain('"primaryRevisionId":"main"');
    expect(prompt).toContain('"primaryIdentityStatus":"confirmed"');
    expect(prompt).toContain('不能把检索返回顺序当作教学顺序');
    expect(prompt).toContain('多教材沿已选择主教材维持一条解释主线');
    expect(prompt).toContain('先建立学生可见的前提、分析对象、当前要解决的问题、判断标准和必要推理');
    expect(prompt).toContain('沿用前面的案例时明确回指当前对象和已知条件');
    expect(prompt).toContain('不得自动增加“寻找材料信息缺口”或“证据不足审查”的目标、节点或达标标准');
    expect(prompt).toContain('只有教师明确要求或本来学科目标确需边界分析时才安排');
    expect(prompt).toContain('不能只缩句、压缩推理或省略情境来凑时长');
    expect(prompt).toContain(mainFact);
    expect(prompt).toContain(auxiliaryFact);
    expect(prompt).not.toContain('不跟随教材段落的出现顺序');
    expect(prompt).not.toContain('深度规则：从具体例子逐步过渡到抽象解释');
    expect(prompt).not.toContain('以教材概念体系重新形成本课');
    expect(prompt).not.toContain('允许比较、选择或综合主教材与辅助教材');
    expect(prompt).not.toContain('允许超出参考时间');
    const builtPrompt = buildKnowledgeGraphPrompt(input, context).user;
    const schema = JSON.parse(builtPrompt.slice(builtPrompt.lastIndexOf('仅返回 JSON：') + '仅返回 JSON：'.length));
    expect(schema.knowledgeScopePlan.rationale).toContain('教师明确安排及未指定部分所采用的教材解释主线');
    expect(schema.knowledgePoints[0]).not.toHaveProperty('authoring');
    expect(result.knowledgeScopePlan?.teachingOrder?.primaryRevisionId).toBe('main');
    expect(result.knowledgeScopePlan?.decisions.map(decision => decision.targetKnowledgePointIds))
      .toEqual([['kp-nlp'], ['kp-project']]);
    expect(context).toEqual(before);
    const replayCall = vi.fn();
    const restored = await generateKnowledgeStructureOnce(input, context, {
      initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall: replayCall,
    });
    expect(replayCall).not.toHaveBeenCalled();
    expect(restored.knowledgePoints).toEqual(result.knowledgePoints);
  });

  it('retains explicit teacher sequencing and method without inventing a textbook or a fixed knowledge quota', async () => {
    const teacherRequest = '先比较两段学生熟悉的文本，再解释分类含义；采用对比观察法。';
    const teacherInput = { ...input, summary: teacherRequest };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    await generateKnowledgeStructureOnce(teacherInput, {
      instructionalDesignPolicy: 'teacher-priority-textbook-progression-v1',
    }, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(teacherRequest);
    expect(prompt).toContain('教师明确提出的目标、范围、顺序和教法优先');
    expect(prompt).toContain('没有教材时依据实际参考资料与学科必要依赖建立连续讲授，不虚构教材逻辑');
    expect(prompt).toContain('课程内容预算：1 课时，共 60 分钟');
    expect(prompt).toContain('知识目标数量：不预设固定个数');
    expect(prompt).not.toContain('知识点数量范围：');
    expect(prompt).not.toContain('"primaryRevisionId"');
    expect(prompt).not.toContain('不跟随教材段落的出现顺序');
  });

  it.each([
    ['teacher-priority-textbook-progression-v1', 'missing'],
    ['teacher-priority-textbook-progression-v1', 'ambiguous'],
    ['teacher-led-material-library-v1', 'missing'],
    ['teacher-led-material-library-v1', 'ambiguous'],
  ] as const)('keeps %s / %s primary textbook identity unresolved without choosing the first retrieved book', async (instructionalDesignPolicy, state) => {
    const textbookEvidence: CourseEvidenceSnapshot = {
      ...orderedTextbookEvidence,
      selections: state === 'missing' ? [] : [
        { revisionId: 'main', primary: true, sectionIds: [] },
        { revisionId: 'auxiliary', primary: true, sectionIds: [] },
      ],
      mappings: [{ sourceKnowledgePointId: 'teacher-topic', sourceKnowledgePointName: '文本分类', status: 'direct',
        evidenceItemIds: ['ev-1'], rationale: '保留真实来源' }],
    };
    const before = structuredClone(textbookEvidence);
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    const result = await generateKnowledgeStructureOnce(input, {
      instructionalDesignPolicy, textbookEvidence,
    }, { aiCall });
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain('"primaryIdentityStatus":"unresolved"');
    expect(prompt).not.toContain('"primaryRevisionId"');
    expect(prompt).toContain(instructionalDesignPolicy === 'teacher-led-material-library-v1'
      ? '缺失或不唯一则保持不确定' : '主教材身份缺失或不唯一时如实保留身份不确定');
    expect(result.knowledgeScopePlan?.teachingOrder).toBeUndefined();
    expect(textbookEvidence).toEqual(before);
    expect(aiCall).toHaveBeenCalledOnce();
  });

  it('preserves the paid topic-naming and capacity prompt bytes when content selection is not opted in', () => {
    const context = { sectionNamingPolicy: 'concise-knowledge-topics-v1' as const, teachingCapacity: {
      durationRangeMin: 5, durationRangeMax: 6, planningDurationMin: 5,
      durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: 4,
    } };
    expect(createHash('sha256').update(JSON.stringify(buildKnowledgeGraphPrompt(input, context))).digest('hex'))
      .toBe('57eece67cf3695a49bb86caf8b94ba7c6d8ff87126c562622085304718ed4730');
    expect(createHash('sha256').update(JSON.stringify(buildAuthoritativeCourseBasisPrompt(input,
      { teachingCapacity: context.teachingCapacity }))).digest('hex'))
      .toBe('7bec2dafaefdbf4021e6ebc23d36416b2b5ea3b3d9d7d1fcb7084854d5fc49d9');
  });

  it('preserves v62 duration-first prompt bytes when goal-led instructional design is not opted in', () => {
    const context = { sectionNamingPolicy: 'concise-knowledge-topics-v1' as const,
      contentSelectionPolicy: 'duration-first-clear-explanation-v1' as const, teachingCapacity: {
        durationRangeMin: 5, durationRangeMax: 6, planningDurationMin: 5,
        durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: 4,
      } };
    expect(createHash('sha256').update(JSON.stringify(buildKnowledgeGraphPrompt(input, context))).digest('hex'))
      .toBe('75cb87add1fb27268299ec81614701cdfc1841ae056c7b163abba0ba1f7bc2f4');
    expect(createHash('sha256').update(JSON.stringify(buildAuthoritativeCourseBasisPrompt(input, context))).digest('hex'))
      .toBe('a5d524aa87371446d5a843af8c2d6940a47e90e7fb38de0aacdab3638f480b79');
  });

  it('keeps goal-led design governed by time even without an explicit capacity projection', () => {
    const context = { instructionalDesignPolicy: 'goal-led-reference-grounded-v1' as const };
    const prompt = buildKnowledgeGraphPrompt(input, context).user;
    expect(prompt).toContain('先依据可用内容预算选择教学路径');
    expect(prompt).toContain('课程内容预算：1 课时，共 60 分钟');
    expect(prompt).not.toContain('参考时长：');
    expect(prompt).not.toContain('允许超出参考时间');
    expect(prompt).not.toContain('仅供参考');
  });

  it.each([5, 30])('plans learning progression from goals and learners for a %s minute budget while grounding facts in references', async minutes => {
    const sourceFact = '文本分类需要按预先约定的类别分配标签，不能由单个关键词保证判断正确。';
    const textbookEvidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence,
      mappings: ['teacher-meaning', 'teacher-task'].map(sourceKnowledgePointId => ({
        sourceKnowledgePointId, sourceKnowledgePointName: '文本分类', status: 'direct',
        evidenceItemIds: ['ev-1'], rationale: '分类概念与适用边界',
      })), items: [
      { ...orderedTextbookEvidence.items[0]!, title: '文本分类的边界', content: sourceFact },
    ] };
    const context = {
      contentSelectionPolicy: 'duration-first-clear-explanation-v1' as const,
      instructionalDesignPolicy: 'goal-led-reference-grounded-v1' as const,
      teachingCapacity: { durationRangeMin: minutes, durationRangeMax: minutes, planningDurationMin: minutes,
        durationSource: 'collaborative-preparation' as const, assessmentReserveMin: 1, explanationAndActivityMin: minutes - 1 },
      teacherRequiredKnowledgePoints: ['自然语言处理基本任务'],
      teacherKnowledgePoints: [
        { id: 'teacher-meaning', name: '理解文本任务', description: '解释基本含义，不能只列举术语' },
        { id: 'teacher-task', name: '指定分类任务', description: '完成校园文本分类，说明判断依据' },
      ], textbookEvidence,
    };
    const before = structuredClone(context);
    const raw = JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1',
      knowledgePoints: candidate.knowledgePoints.map((point, index) => ({ ...point,
        sourceKnowledgePointIds: [context.teacherKnowledgePoints[index]!.id], evidenceItemIds: ['ev-1'] })),
    });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(`知识讲授内容预算：按 ${minutes} 分钟规划`);
    expect(prompt).toContain(`课程内容预算：${minutes / 60} 课时，共 ${minutes} 分钟`);
    expect(prompt).toContain('课程由目标、学生基础和可用时长设计');
    expect(prompt).toContain('不跟随教材段落的出现顺序');
    expect(prompt).toContain('规划代表性主例如何承接概念建立、功能区别和机制解释');
    expect(prompt).toContain('每一步说明前一步已建立什么、下一步需要回答什么');
    expect(prompt).toContain('同一情境能解释下一概念时先继续展开');
    expect(prompt).toContain('换例必须有明确的解释增益');
    expect(prompt).toContain('也不强制每门课程讲故事');
    expect(prompt).toContain('可在正文创作阶段改编或自建');
    expect(prompt).toContain('不能改变权威定义、适用条件与真实流程关系');
    expect(prompt).toContain('不提前编写案例故事或事实答案');
    expect(prompt).toContain('通过 knowledgePoints 的 sourceKnowledgePointIds 显式映射');
    expect(prompt).toContain('教师明确指定的案例或任务、构成概念边界所必需的对比、实际采用的完整流程及其真实步骤不按可选例子删掉');
    expect(prompt).toContain(sourceFact);
    expect(prompt).toContain('完成校园文本分类，说明判断依据');
    expect(prompt).not.toContain('以教材概念体系重新形成本课');
    expect(prompt).not.toContain('按教材概念体系组织本课');
    expect(prompt).not.toContain('教材化课程节点');
    expect(prompt).not.toContain('参考时长：');
    expect(prompt).not.toContain('仅供参考');
    expect(prompt).not.toContain('允许超出参考时间');
    const schemaPrompt = buildKnowledgeGraphPrompt(input, context).user;
    const schema = JSON.parse(schemaPrompt.slice(schemaPrompt.lastIndexOf('仅返回 JSON：') + '仅返回 JSON：'.length));
    expect(schema.knowledgeScopePlan.rationale).toContain('目标、学生当前认识和内容预算');
    expect(schema.knowledgeScopePlan.rationale).toContain('必要换例的解释价值');
    expect(schema.knowledgePoints[0]).not.toHaveProperty('authoring');
    expect(result.knowledgePoints.map(point => point.sourceKnowledgePointIds)).toEqual([
      ['teacher-meaning'], ['teacher-task'],
    ]);
    expect(result.knowledgeScopePlan?.decisions.map(decision => decision.targetKnowledgePointIds))
      .toEqual([['kp-nlp'], ['kp-project']]);
    expect(context).toEqual(before);
    const replayCall = vi.fn();
    const restored = await generateKnowledgeStructureOnce(input, context, {
      initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall: replayCall,
    });
    expect(replayCall).not.toHaveBeenCalled();
    expect(restored.knowledgePoints).toEqual(result.knowledgePoints);
  });

  it.each([5, 30])('selects optional teaching material before authoring against the %s minute budget in one knowledge call', async minutes => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    const context = {
      contentSelectionPolicy: 'duration-first-clear-explanation-v1' as const,
      teachingCapacity: { durationRangeMin: minutes, durationRangeMax: minutes, planningDurationMin: minutes,
        durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: minutes - 1 },
      teacherRequiredKnowledgePoints: ['自然语言处理基本任务'],
      textbookEvidence: orderedTextbookEvidence,
    };
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(`知识讲授内容预算：按 ${minutes} 分钟规划`);
    expect(prompt).toContain(`约 ${minutes - 1} 分钟用于解释和必要活动`);
    expect(prompt).toContain('该预算已扣除学生机动时间，不再次打折，也不占用学生余量');
    expect(prompt).toContain('不能先穷举教材内容、并列例子和拓展，再靠压缩句子适配时间');
    expect(prompt).toContain('同一作用的并列例子在时间紧时可选一个完整讲透');
    expect(prompt).toContain('优先选择能贯穿相关概念的主例');
    expect(prompt).toContain('没有时间建立新情境就不选它');
    expect(prompt).toContain('时间较充裕时先深化已选主例');
    expect(prompt).toContain('教师明确指定的案例或任务、构成概念边界所必需的对比、实际采用的完整流程及其真实步骤不按可选例子删掉');
    expect(prompt).toContain('已确认教学职责项不得标为 embedded 或 deferred');
    expect(prompt).toContain('本次只规划教师将确认的知识范围');
    expect(prompt).toContain('不要返回本课 keyInfo、authoring、claims、derived、examples');
    expect(prompt).toContain('仅返回 JSON：');
    const schemaPrompt = buildKnowledgeGraphPrompt(input, context).user;
    const schema = JSON.parse(schemaPrompt.slice(schemaPrompt.lastIndexOf('仅返回 JSON：') + '仅返回 JSON：'.length));
    expect(schema.authoringContract).toBe('knowledge-plan-v1');
    expect(schema.knowledgeScopePlan.rationale).toContain('说明可选材料取舍');
    expect(prompt).not.toContain('完整教学可超出参考总课时');
    expect(prompt).not.toContain('课程时长、小节预算与容量估算仅供参考');
    expect(prompt).not.toContain('允许超出参考时间');
    expect(result.knowledgePoints.map(point => point.id)).toEqual(candidate.knowledgePoints.map(point => point.id));
    expect(result.knowledgeScopePlan).toMatchObject({ planningDurationMin: minutes, explanationAndActivityMin: minutes - 1 });
  });

  it('keeps an honest short-budget scope conflict executable and replays it without another call', async () => {
    const rationale = '2分钟不足以完整讲清两个必教目标。只采用一个贯穿主例，暂不安排并列拓展，保留必教解释并记录真实超时。';
    const raw = JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1', knowledgeScopePlan: { rationale } });
    const context = { contentSelectionPolicy: 'duration-first-clear-explanation-v1' as const,
      teachingCapacity: { durationRangeMin: 2, durationRangeMax: 2, planningDurationMin: 2,
        durationSource: 'resource-package' as const, assessmentReserveMin: 1, explanationAndActivityMin: 1 } };
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall });
    expect(result.knowledgeScopePlan?.rationale).toBe(rationale);
    expect(result.knowledgePoints.map(point => point.id)).toEqual(candidate.knowledgePoints.map(point => point.id));
    expect(aiCall).toHaveBeenCalledOnce();
    const replayCall = vi.fn();
    const restored = await generateKnowledgeStructureOnce(input, context, {
      initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall: replayCall,
    });
    expect(restored.knowledgeScopePlan?.rationale).toBe(rationale);
    expect(restored.knowledgePoints).toEqual(result.knowledgePoints);
    expect(replayCall).not.toHaveBeenCalled();
  });

  it.each(['standard', 'deep-interaction'] as const)('plans earliest knowledge responsibilities under %s without another call or content removal', async (generationMode) => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    const result = await generateKnowledgeStructureOnce(input,
      { teachingCapabilities: teachingInteractionCapabilities({ generationMode }) }, { aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const system = aiCall.mock.calls[0]![0] as string;
    expect(system).toContain(generationMode === 'standard' ? '讲授模式的上游教学合同' : '深度交互的上游教学合同');
    expect(system).toContain(generationMode === 'standard' ? '不先设计操作页再转成讲授页' : '没有固定数量或类型配额');
    expect(result.knowledgePoints.map((point) => point.name)).toEqual(candidate.knowledgePoints.map((point) => point.name));
  });

  it('retrieves complete relevant attachment paragraphs for first pass and review without sending the entire document', async () => {
    const unrelated = Array.from({ length: 80 }, (_, i) => `# 几何专题${i}\n${'几何图形的面积计算。'.repeat(70)}`).join('\n');
    const adopted = '# 自然语言处理\n自然语言处理使用文本分类。\n1. 准备数据\n2. 建立分类器\n3. 评价分类结果\n前提是训练与评价数据彼此独立。';
    const content = `${unrelated}\n${adopted}`;
    const referenceMaterials = [{ id: 'upload', fileName: 'teacher.md', mimeType: 'text/markdown', content,
      sourceDocument: indexGenerationReferenceDocument('upload', content) }];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    await generateKnowledgeStructureOnce(input, { referenceMaterials }, { aiCall });
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain(JSON.stringify(adopted));
    expect(prompt).not.toContain('几何图形的面积计算');
    expect(prompt).toContain('sourceBlockIds');
    const review = buildKnowledgeStructureAuditMessages(input, candidate.knowledgePoints as never,
      candidate.knowledgeGraph as never, { referenceMaterials });
    expect(JSON.parse(review[1]!.content).teacherReferenceMaterials[0]).toMatchObject({
      content: adopted, omittedBlockCount: 160, selection: 'topic-retrieval',
    });
    expect(referenceMaterials[0]!.content).toBe(content);
  });

  it.each(['knowledge-v8', undefined])('keeps fresh scope planning independent of a reported %s authoring shape', async (version) => {
    const raw = JSON.stringify({ ...candidate, ...(version ? { authoringContract: version } : {}),
      knowledgePoints: candidate.knowledgePoints.map((point) => ({ ...point,
        authoring: { claims: [{ id: 'invented', kind: 'derived', text: '上游预写的完整讲解' }],
          examples: [{ id: 'story', kind: 'constructed', title: '上游故事' }] },
      })),
    });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const onCandidate = vi.fn();
    const result = await generateKnowledgeStructureOnce(input, {}, { aiCall, onCandidate });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(onCandidate).toHaveBeenCalledWith({ rawResponse: raw, attempt: 1 });
    expect(result.knowledgeScopePlan?.policyVersion).toBe(KNOWLEDGE_STRUCTURE_POLICY_VERSION);
    for (const [index, point] of result.knowledgePoints.entries()) {
      expect(point).not.toHaveProperty('authoring');
      expect(point.description).toBe(candidate.knowledgePoints[index]!.description);
      expect(point.keyInfo).toBe(point.description);
      expect(point.masteryBoundary).toBe(candidate.knowledgePoints[index]!.masteryBoundary);
    }
    const prerequisite = result.knowledgeGraph?.nodes.find((node) => node.instructionalRole === 'prerequisite');
    expect(prerequisite?.keyInfo).toBe(candidate.knowledgeGraph.nodes.find((node) => node.instructionalRole === 'prerequisite')!.keyInfo);
    const replay = await generateKnowledgeStructureOnce(input, {}, {
      initialResponse: raw, responseContract: 'knowledge-plan-v1', aiCall,
    });
    expect(replay.knowledgePoints).toEqual(result.knowledgePoints);
    expect(replay.knowledgeScopePlan?.policyVersion).toBe(KNOWLEDGE_STRUCTURE_POLICY_VERSION);
    expect(aiCall).toHaveBeenCalledOnce();
  });

  it('replays a planning response with its explicit scope identity and no second request', async () => {
    const response = JSON.stringify({ ...candidate, authoringContract: 'knowledge-plan-v1' });
    const aiCall = vi.fn();
    const result = await generateKnowledgeStructureOnce(input, {}, { initialResponse: response, aiCall });
    expect(result.knowledgeScopePlan?.policyVersion).toBe(KNOWLEDGE_STRUCTURE_POLICY_VERSION);
    expect(result.knowledgePoints[0]?.description).toBe(candidate.knowledgePoints[0]!.description);
    expect(result.knowledgePoints[0]).not.toHaveProperty('authoring');
    expect(aiCall).not.toHaveBeenCalled();
  });

  it('replays paid v7 excerpt duties and original conditions while restoring v6 raw unchanged', async () => {
    const sentences = ['分类是按给定属性分组的操作。', '在标记清晰或附有记录时，可以按给定标签读取分组。'];
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence, items: [{
      ...orderedTextbookEvidence.items[0]!, id: 'sort',
      source: { ...orderedTextbookEvidence.items[0]!.source, sourceBlockId: 'classification', quote: sentences.join('') },
    }] };
    const catalog = buildAuthoringExcerptCatalog(evidence);
    const refs = sentences.map((sentence) => ({ evidenceItemId: 'sort', sourceBlockId: 'classification',
      excerptId: catalog.sourceBlocks[0]!.excerpts.find((excerpt) => excerpt.text === sentence)!.excerptId }));
    const raw = JSON.stringify({ authoringContract: 'knowledge-v7', knowledgePoints: [{
      id: 'sort', name: '分类操作', description: '只有标签清晰才能读取所有信息', evidenceItemIds: ['sort'],
      authoring: { claims: [{ id: 'meaning', kind: 'textbook', excerptRefs: refs,
        authoritativeExcerpts: [{ excerptRef: refs[0], role: 'definition' }],
        logicalConditions: ['标记清晰或附有记录', '标签必须始终清晰'] }],
        learningTasks: [{ claimIds: ['meaning'], operation: 'explain' }] },
    }], knowledgeGraph: { nodes: [], edges: [] } });
    const aiCall = vi.fn().mockResolvedValue(raw);
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: evidence }, { initialResponse: raw, aiCall });
    expect(result.knowledgePoints[0]).toMatchObject({ description: '围绕“分类操作”完成所选陈述的解释任务。',
      authoring: { claims: [{ text: sentences.join('\n'), logicalConditions: ['标记清晰或附有记录'],
        authoritativeExcerpts: [{ excerptRef: refs[0], role: 'definition' }] }] } });
    expect(result.knowledgePoints[0]?.authoring?.diagnostics?.join('\n')).toContain('不将生成概括当作教材必要条件');
    const restored = await generateKnowledgeStructureOnce(input, { textbookEvidence: evidence }, { initialResponse: raw, aiCall });
    expect(restored.knowledgePoints).toEqual(result.knowledgePoints);
    const legacy = JSON.parse(raw);
    legacy.authoringContract = 'knowledge-v6';
    delete legacy.knowledgePoints[0].authoring.claims[0].authoritativeExcerpts;
    const old = await generateKnowledgeStructureOnce(input, { textbookEvidence: evidence }, {
      initialResponse: JSON.stringify(legacy), aiCall,
    });
    expect(old.knowledgePoints[0]?.authoring?.claims[0]?.logicalConditions)
      .toEqual(['标记清晰或附有记录', '标签必须始终清晰']);
    expect(old.knowledgePoints[0]?.authoring?.claims[0]).not.toHaveProperty('authoritativeExcerpts');
    expect(aiCall).not.toHaveBeenCalled();
  });

  it('replays paid v6 learning actions as legacy display fields without importing an answer-shaped summary', async () => {
    const sourceText = '在指定温度下加入适量催化剂，反应可能更快达到终点。';
    const strongerAnswer = '只有加入催化剂才能使所有反应达到终点。';
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence, items: [{
      ...orderedTextbookEvidence.items[0]!, id: 'reaction', content: strongerAnswer,
      source: { ...orderedTextbookEvidence.items[0]!.source, sourceBlockId: 'effect', quote: sourceText },
    }] };
    const ref = { evidenceItemId: 'reaction', sourceBlockId: 'effect',
      excerptId: buildAuthoringExcerptCatalog(evidence).evidenceItems[0]!.blocks[0]!.wholeBlockExcerptId };
    const response = JSON.stringify({ authoringContract: 'knowledge-v6', knowledgePoints: [{
      id: 'reaction', name: '反应条件', description: strongerAnswer, keyInfo: strongerAnswer,
      masteryBoundary: `说明为什么${strongerAnswer}`, evidenceItemIds: ['reaction'],
      authoring: { claims: [{ id: 'effect', kind: 'textbook', excerptRefs: [ref] }],
        learningTasks: [{ claimIds: ['effect'], operation: 'explain' }, { claimIds: ['effect'], operation: 'apply' }] },
    }], knowledgeGraph: { nodes: [{ id: 'reaction', description: strongerAnswer }], edges: [] } });
    const aiCall = vi.fn().mockResolvedValue(response);
    const context = { textbookEvidence: evidence };
    const result = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, aiCall });
    const point = result.knowledgePoints[0]!;
    expect(point).toMatchObject({
      description: '围绕“反应条件”完成所选陈述的解释、应用任务。',
      keyInfo: '理解所选陈述及其条件，完成解释、应用。',
      masteryBoundary: '能够依据所选陈述及给定情境解释、应用“反应条件”。',
      authoring: { learningTasks: [{ claimIds: ['effect'], operation: 'explain' }, { claimIds: ['effect'], operation: 'apply' }] },
    });
    expect(point.authoring?.claims[0]?.text).toBe(sourceText);
    expect([point.description, point.keyInfo, point.masteryBoundary].join('\n')).not.toContain(strongerAnswer);
    expect([point.description, point.keyInfo, point.masteryBoundary].join('\n')).not.toContain(sourceText);
    expect(result.knowledgeGraph?.nodes.find((node) => node.id === point.id)).toMatchObject({
      description: point.description, keyInfo: point.keyInfo, masteryBoundary: point.masteryBoundary,
    });
    const restored = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, aiCall });
    expect(restored.knowledgePoints).toEqual(result.knowledgePoints);
    expect(aiCall).not.toHaveBeenCalled();
    const old = await generateKnowledgeStructureOnce(input, context, {
      initialResponse: response.replace('knowledge-v6', 'knowledge-v5'), aiCall,
    });
    expect(old.knowledgePoints[0]).toMatchObject({ description: strongerAnswer, keyInfo: strongerAnswer,
      masteryBoundary: `说明为什么${strongerAnswer}` });
    expect(aiCall).not.toHaveBeenCalled();
  });

  it('replays paid v5 factual identity without treating current planning responsibilities as sources', async () => {
    const sourceText = '在适用条件下，过滤材料通常有利于减少液体中的悬浮颗粒。';
    const upstreamAnswer = '过滤材料是去除全部杂质的唯一必要办法。';
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence,
      mappings: [{ sourceKnowledgePointId: 'teacher-filter', sourceKnowledgePointName: '过滤材料的作用',
        status: 'direct', evidenceItemIds: ['filtration'], rationale: '相关原文' }], items: [{
      ...orderedTextbookEvidence.items[0]!, id: 'filtration',
      content: upstreamAnswer,
      source: { ...orderedTextbookEvidence.items[0]!.source, sourceBlockId: 'filter-definition', quote: sourceText },
    }] };
    const catalog = buildAuthoringExcerptCatalog(evidence);
    const response = JSON.stringify({ authoringContract: 'knowledge-v5', knowledgePoints: [{
      id: 'filter', name: '过滤材料的作用', sourceKnowledgePointIds: ['teacher-filter'], evidenceItemIds: ['filtration'],
      authoring: { claims: [{ id: 'effect', kind: 'textbook',
        excerptRefs: [{ evidenceItemId: 'filtration', sourceBlockId: 'filter-definition',
          excerptId: catalog.evidenceItems[0]!.blocks[0]!.wholeBlockExcerptId }] }] },
    }], knowledgeGraph: { nodes: [], edges: [] } });
    const context = { textbookEvidence: evidence,
      teacherKnowledgePoints: [{ id: 'teacher-filter', name: '过滤材料的作用', description: upstreamAnswer }] };
    const aiCall = vi.fn().mockResolvedValue(response);
    const generated = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, aiCall });
    const prompt = buildKnowledgeGraphPrompt(input, context).user;
    const responsibilities = JSON.parse(prompt.split('教学职责目录：')[1]!.split('\n')[0]!);
    expect(responsibilities).toEqual([{ id: 'teacher-filter', name: '过滤材料的作用', teachingResponsibility: upstreamAnswer }]);
    expect(responsibilities[0]).not.toHaveProperty('description');
    expect(prompt.indexOf('任务与规划输入')).toBeLessThan(prompt.indexOf('事实依据与原文选择目录'));
    expect(generated.knowledgePoints[0]?.description).not.toBe(upstreamAnswer);
    expect(generated.knowledgePoints[0]?.keyInfo).not.toBe(upstreamAnswer);
    expect(generated.knowledgePoints[0]?.authoring?.claims).toEqual([{
      id: 'effect', kind: 'textbook', text: sourceText,
      excerptRefs: [{ evidenceItemId: 'filtration', sourceBlockId: 'filter-definition',
        excerptId: catalog.evidenceItems[0]!.blocks[0]!.wholeBlockExcerptId }],
      sources: [{ evidenceItemId: 'filtration', sourceBlockIds: ['filter-definition'], quote: sourceText,
        textbookId: 'book', revisionId: 'main' }],
    }]);
    const restored = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, aiCall });
    expect(restored.knowledgePoints).toEqual(generated.knowledgePoints);
    expect(aiCall).not.toHaveBeenCalled();
    const older = await generateKnowledgeStructureOnce(input, context, {
      initialResponse: response.replace('knowledge-v5', 'knowledge-v4'), aiCall,
    });
    expect(older.knowledgePoints[0]?.description).toBe(upstreamAnswer);
    expect(aiCall).not.toHaveBeenCalled();
  });

  it('replays paid v2 conditional claims and concrete cases without another request', async () => {
    const sourcePoint = { id: 'source-classification', name: '分类判据', description: '明确判据对分类结果的影响' };
    const logicalConditions = ['当前对象执行预先配置的尺寸判据'];
    const objectAndTask = '一台分拣装置要把两种指定尺寸的物体分到各自位置。';
    const actions = ['输入第一件物体', '观察分类位置', '输入第二件物体', '观察分类位置'];
    const raw = JSON.stringify({ authoringContract: 'knowledge-v2', knowledgePoints: [{
      id: 'classification', name: '分类判据与结果', description: '解释明确的判据如何影响分类结果',
      sourceKnowledgePointIds: ['source-classification'], authoring: {
        claims: [{ id: 'configured-rule', kind: 'derived', text: '在所述配置下，装置按尺寸判据分类。',
          logicalConditions, teachingScope: '本课以这台装置的两种尺寸任务解释分类', basisClaimIds: [], sources: [] }],
        examples: [{ id: 'sorter', kind: 'constructed', title: '一次分拣任务', facts: [], explanation: '',
          objectAndTask, assumptions: ['已配置两种尺寸判据'], actions,
          outcome: '两件物体分别进入对应位置。', conceptMapping: '所配置的判据决定本次分拣结果。',
          claimIds: ['configured-rule'], sources: [] }],
      },
    }], knowledgeGraph: { nodes: [], edges: [] } });
    const modelCall = vi.fn().mockResolvedValue(raw);
    const context = { teacherKnowledgePoints: [sourcePoint] };
    const generated = await generateKnowledgeStructureOnce(input, context, { initialResponse: raw, modelCall });
    const authoring = generated.knowledgePoints[0]?.authoring;
    expect(authoring?.claims[0]).toMatchObject({ logicalConditions,
      teachingScope: '本课以这台装置的两种尺寸任务解释分类', basisClaimIds: [] });
    expect(authoring?.examples[0]).toMatchObject({ objectAndTask, actions,
      outcome: '两件物体分别进入对应位置。', claimIds: ['configured-rule'], facts: [] });
    expect(generated.knowledgePoints[0]?.sourceKnowledgePointIds).toEqual(['source-classification']);
    const restored = await generateKnowledgeStructureOnce(input, context, { initialResponse: raw, modelCall });
    expect(restored.knowledgePoints[0]?.authoring).toEqual(authoring);
    expect(modelCall).not.toHaveBeenCalled();
    expect(buildKnowledgeGraphPrompt(input, context).user).toContain('authoringContract=knowledge-plan-v1');
    expect(KNOWLEDGE_STRUCTURE_COMPATIBLE_POLICY_VERSIONS).toEqual([
      KNOWLEDGE_STRUCTURE_POLICY_VERSION,
      'textbook-evidence-mapping-v17-source-block-readings',
      'textbook-evidence-mapping-v16-authoritative-excerpt-duties',
      'textbook-evidence-mapping-v15-reference-learning-intents',
      'textbook-evidence-mapping-v14-planning-facts-separated',
      'textbook-evidence-mapping-v13-case-element-correspondence',
      'textbook-evidence-mapping-v12-immutable-excerpt-authoring',
      'textbook-evidence-mapping-v11-conditional-case-authoring',
      'textbook-evidence-mapping-v10-source-bound-authoring',
      'textbook-evidence-mapping-v9-single-authoring',
      'textbook-evidence-mapping-v8-complete-source-sequences',
    ]);
  });

  it('replays paid v4 case-element correspondences without another request or an extra case explanation', async () => {
    const context = { teacherKnowledgePoints: [{ id: 'control', name: '条件与输出', description: '观察装置在有效条件下的输出' }] };
    const correspondence = { claimId: 'update', claimPhrase: '有效读数', caseElement: { field: 'actions', index: 0 } };
    const response = JSON.stringify({ authoringContract: 'knowledge-v4', knowledgePoints: [{
      id: 'control', name: '条件与输出', description: '从指定装置的两次操作理解成立前提', sourceKnowledgePointIds: ['control'],
      authoring: { claims: [{ id: 'update', kind: 'derived', text: '本次装置收到有效读数并完成比较后更新输出。',
        logicalConditions: ['有效读数已经取得', '本次比较已经完成'], sources: [] }], examples: [{
        id: 'controller', kind: 'constructed', title: '补齐输入后完成比较', purpose: '演示取得事实后再执行比较的过程',
        objectAndTask: '操作员让已配置装置按目标值更新输出。', assumptions: ['目标值已设定'],
        actions: ['补齐有效读数', '与目标值比较'], outcome: '装置按本次配置更新输出。',
        correspondences: [correspondence],
      }] },
    }], knowledgeGraph: { nodes: [], edges: [] } });
    const modelCall = vi.fn().mockResolvedValue(response);
    const generated = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, modelCall });
    expect(generated.knowledgePoints[0]?.authoring?.examples[0]).toMatchObject({
      explanation: '', actions: ['补齐有效读数', '与目标值比较'], correspondences: [correspondence],
    });
    expect(generated.knowledgePoints[0]?.authoring?.examples[0]?.conceptMapping).toBeUndefined();
    expect(generated.knowledgePoints[0]?.authoring?.examples[0]?.claimIds).toBeUndefined();
    expect(generated.knowledgePoints[0]?.authoring?.claims[0]?.logicalConditions)
      .toEqual(['有效读数已经取得', '本次比较已经完成']);
    const restored = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, modelCall });
    expect(restored.knowledgePoints[0]?.authoring).toEqual(generated.knowledgePoints[0]?.authoring);
    expect(restored.knowledgeScopePlan?.decisions[0]?.targetKnowledgePointIds).toEqual(['control']);
    expect(modelCall).not.toHaveBeenCalled();
  });

  it('replays paid v3 immutable textbook claims and cross-paragraph cases without another request', async () => {
    const definition = '表征方式为处理任务提供可以操作的知识形式。';
    const facts = ['装置只有按颜色分类的规则，输入是一组指定物体。', '执行这组规则后，物体进入各自的颜色位置。'];
    const source = { ...orderedTextbookEvidence.items[0]!.source, sourceBlockId: 'definition', quote: definition };
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence,
      mappings: [{ sourceKnowledgePointId: 'representation', sourceKnowledgePointName: '知识表征',
        status: 'direct', evidenceItemIds: ['representation-evidence'], rationale: '相关原文' }],
      items: [{ ...orderedTextbookEvidence.items[0]!, id: 'representation-evidence', source,
        content: '生成索引不应成为定义', completeSourceBlocks: facts.map((content, index) => ({
          sourceBlockId: `case-${index}`, content, source: { ...source, sourceBlockId: `case-${index}`,
            sourceBlockPosition: 20 + index, quote: undefined },
        })), sourceContext: { policyVersion: 1, status: 'complete',
          sourceBlockIds: ['definition', 'case-0', 'case-1'] } }],
    };
    const catalog = buildAuthoringExcerptCatalog(evidence);
    const ref = (sourceBlockId: string) => ({ evidenceItemId: 'representation-evidence', sourceBlockId,
      excerptId: catalog.evidenceItems[0]!.blocks.find((block) => block.sourceBlockId === sourceBlockId)!.wholeBlockExcerptId });
    const response = JSON.stringify({ authoringContract: 'knowledge-v3', data: {
      knowledgePoints: [{ id: 'representation', name: '知识表征', evidenceItemIds: ['representation-evidence'],
        sourceKnowledgePointIds: ['representation'], description: '比较表示与处理任务之间的关系',
        keyInfo: '说明不同任务怎样使用各自的知识形式', authoring: {
          claims: [{ id: 'definition', kind: 'textbook', excerptRefs: [ref('definition')], logicalConditions: [] }],
          examples: [{ id: 'sorter', kind: 'textbook', title: '一次分类过程', purpose: '说明表示的应用',
            factRefs: [ref('case-0'), ref('case-1')], explanation: '所述颜色规则服务于这次分类任务。', claimIds: ['definition'] }],
          exampleCoverage: [{ revisionId: 'main', status: 'complete', evidenceItemIds: ['representation-evidence'] }],
        } }], knowledgeGraph: { nodes: [], edges: [] },
    } });
    const modelCall = vi.fn().mockResolvedValue(response);
    const context = { textbookEvidence: evidence, teacherKnowledgePoints: [
      { id: 'representation', name: '知识表征', description: '理解表征方式' },
    ] };
    const generated = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, modelCall });
    const authoring = generated.knowledgePoints[0]?.authoring;
    expect(authoring?.claims).toEqual([{ id: 'definition', kind: 'textbook', text: definition,
      excerptRefs: [ref('definition')], logicalConditions: [], sources: [{ evidenceItemId: 'representation-evidence',
        sourceBlockIds: ['definition'], quote: definition, textbookId: 'book', revisionId: 'main' }] }]);
    expect(authoring?.examples[0]).toMatchObject({ kind: 'textbook', facts, factRefs: [ref('case-0'), ref('case-1')],
      explanation: '所述颜色规则服务于这次分类任务。', claimIds: ['definition'] });
    expect(authoring?.examples[0]?.sources.map((binding) => binding.quote)).toEqual(facts);
    expect(authoring?.diagnostics).toBeUndefined();
    expect(generated.knowledgeScopePlan?.decisions[0]?.targetKnowledgePointIds).toEqual(['representation']);
    const prompt = buildKnowledgeGraphPrompt(input, context).user;
    expect(prompt).toContain(definition);
    const restored = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, modelCall });
    expect(restored.knowledgePoints[0]?.authoring).toEqual(authoring);
    expect(modelCall).not.toHaveBeenCalled();
  });

  it('requests only scope and source planning while retaining prerequisite diagnostic content', () => {
    const prompt = buildKnowledgeGraphPrompt(input, { teachingCapacity: {
      durationRangeMin: 5, durationRangeMax: 6, planningDurationMin: 5,
      durationSource: 'resource-package', assessmentReserveMin: 1, explanationAndActivityMin: 4,
    } }).user;
    const schema = JSON.parse(prompt.slice(prompt.lastIndexOf('仅返回 JSON：') + '仅返回 JSON：'.length));
    expect(schema.authoringContract).toBe('knowledge-plan-v1');
    expect(schema.knowledgePoints[0]).toHaveProperty('description');
    expect(schema.knowledgePoints[0]).toHaveProperty('masteryBoundary');
    expect(schema.knowledgePoints[0]).not.toHaveProperty('authoring');
    expect(schema.knowledgePoints[0]).not.toHaveProperty('keyInfo');
    expect(schema.knowledgeGraph.nodes[0]).toMatchObject({ instructionalRole: 'prerequisite',
      description: expect.any(String), keyInfo: expect.any(String), priorKnowledgeEvidence: expect.any(String),
      diagnosticBoundary: expect.any(String) });
    expect(prompt).toContain('不是教材定义、事实结论或题目答案');
    expect(prompt).not.toContain('authoringExcerptCatalog');
    expect(prompt).not.toContain('learningTasks');
    expect(prompt).toContain('知识讲授参考时长：原规划 5 分钟');
    expect(prompt).toContain('完整教学可超出参考总课时');
  });

  it('treats teaching time as reference in resource entry points while retaining nominal allocation contracts', () => {
    const basis = buildAuthoritativeCourseBasisPrompt(input);
    const teaching = buildTeachingOutlinePrompt(input).user;
    const resources = buildLessonOutlinePrompt(input).user;
    for (const prompt of [basis, teaching, resources]) {
      expect(prompt).toContain('允许超出参考时间');
      expect(prompt).not.toContain('内容深度、练习数量和成果复杂度必须与总课时匹配');
      expect(prompt).not.toContain('必须先按知识讲授预算选择能讲清的目标');
    }
    expect(teaching).toContain('各模块 durationMin 合计必须等于该总时长');
    expect(resources).toContain('每个父模块的 targetDurationSec 合计必须等于父级 durationMin×60');
    expect(resources).toContain('预算只作节奏参考');
    expect(resources).toContain('不为贴近预算删减必授内容、加快朗读或凑字数');
    expect(resources).not.toContain('让讲稿贴近模型预算');
  });

  it('replays paid v1 provenance and all case candidates without another request', async () => {
    const definition = '学习者结合已有经验主动建构对新信息的理解。';
    const cases = ['青蛙描述牛有四条腿和角。', '小鱼想象了一条带腿和角的鱼。', '孩子把第一次看到的鲸鱼归入熟悉的鱼类。'];
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence,
      mappings: [{ sourceKnowledgePointId: 'source', sourceKnowledgePointName: '主动建构',
        status: 'direct', evidenceItemIds: ['constructivism'], rationale: '相关原文' }],
      items: [{ ...orderedTextbookEvidence.items[0]!, id: 'constructivism', title: '主动建构',
        content: definition, source: { ...orderedTextbookEvidence.items[0]!.source,
          sourceBlockId: 'definition', sourceBlockPosition: 10, quote: definition, sectionId: 'topic' },
        completeSourceBlocks: cases.map((content, index) => ({ sourceBlockId: `case-${index}`, content })),
        sourceContext: { policyVersion: 1, status: 'complete', sectionId: 'topic',
          sourceBlockIds: ['definition', 'case-0', 'case-1', 'case-2'] },
      }],
    };
    const source = (quote: string, sourceBlockIds: string[]) => ({ evidenceItemId: 'constructivism', sourceBlockIds, quote });
    const response = JSON.stringify({ authoringContract: 'knowledge-v1', knowledgePoints: [{
      id: 'active', name: '主动建构', evidenceItemIds: ['constructivism'],
      keyInfo: '已有经验影响新信息的理解。', authoring: {
        claims: [{ id: 'meaning', kind: 'textbook', text: definition, sources: [source(definition, ['definition'])] },
          { id: 'suggestion', kind: 'textbook', text: '这种方法只适合技能初期。', sources: [source(definition, ['definition'])] }],
        examples: [{ id: 'fish', kind: 'textbook', title: '小鱼想象牛', purpose: '解释已有经验的作用',
          facts: cases.slice(0, 2), explanation: '小鱼借熟悉形象理解新的描述。',
          sources: [source(cases.slice(0, 2).join('\n'), ['case-0', 'case-1'])] },
          { id: 'whale', kind: 'textbook', title: '孩子认识鲸鱼', purpose: '比较旧分类与新观察',
            facts: [cases[2]], explanation: '先用已有分类理解陌生动物。', sources: [source(cases[2], ['case-2'])] }],
        exampleCoverage: [{ revisionId: 'main', status: 'complete', evidenceItemIds: ['constructivism'] }],
      },
    }], knowledgeGraph: { nodes: [], edges: [] } });
    const modelCall = vi.fn().mockResolvedValue(response);
    const context = { textbookEvidence: evidence };
    const result = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, modelCall });
    expect(modelCall).not.toHaveBeenCalled();
    expect(result.knowledgePoints[0]?.authoring?.claims.map((claim) => claim.kind)).toEqual(['textbook', 'derived']);
    expect(result.knowledgePoints[0]?.authoring?.examples.map((example) => example.id)).toEqual(['fish', 'whale']);
    expect(result.knowledgePoints[0]?.authoring?.examples[0]?.facts).toEqual(cases.slice(0, 2));
    expect(result.knowledgePoints[0]?.authoring?.exampleCoverage[0]?.status).toBe('complete');
    const prompt = buildKnowledgeGraphPrompt(input, context).user;
    expect(prompt).toContain(cases[1]);
    const restored = await generateKnowledgeStructureOnce(input, context, { initialResponse: response, modelCall });
    expect(restored.knowledgePoints[0]?.authoring).toEqual(result.knowledgePoints[0]?.authoring);
    expect(modelCall).not.toHaveBeenCalled();
  });

  it('rejects a five-stage knowledge description when the adopted source contains six', () => {
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence, items: [{
      ...orderedTextbookEvidence.items[0]!, id: 'project-evidence',
      sourceSequences: [{ anchorSourceBlockId: 'block-1', kind: 'ordered-steps',
        steps: ['选择项目', '制定计划', '活动探究', '制作作品', '成果交流', '活动评价']
          .map((label, index) => ({ label, sourceBlockId: `block-${index + 1}` })) }],
    }] };
    const point = { id: 'project', name: '项目式教学', keyInfo: '',
      evidenceItemIds: ['project-evidence'], description: '基本流程是选择项目、制定计划、活动探究、制作作品、成果交流等环节。' };
    expect(findKnowledgeSourceSequenceIssues([point], evidence)).toContain(
      '知识点“项目式教学”与教材完整步骤不一致：遗漏教材步骤：活动评价');
    expect(findKnowledgeSourceSequenceIssues([{ ...point,
      description: '基本流程是选择项目、制定计划、活动探究、制作作品、成果交流、活动评价。' }], evidence)).toEqual([]);
  });

  it('adopts complete canonical source identities on the first draft while keeping an accurate concise summary', async () => {
    const labels = ['教学目标分析', '情境创设', '信息资源设计', '自主学习设计', '协作学习环境设计', '学习效果评价设计', '强化练习设计'];
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence, version: 5, fingerprint: 'seven-step-source',
      items: [{ ...orderedTextbookEvidence.items[0], id: 'design-evidence',
        sourceSequences: [{ anchorSourceBlockId: 'seven', kind: 'ordered-steps',
          steps: labels.map((label, index) => ({ label, sourceBlockId: `step-${index}` })) }],
      }],
    };
    const summary = '教材给出目标分析、情境创设、信息资源设计、自主学习、协作环境、效果评价和强化练习七个设计步骤。';
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [{ id: 'design', name: '七步设计流程', description: summary,
        keyInfo: '将理论原则转成可操作的教案骨架。', evidenceItemIds: ['design-evidence'],
        sourceSequenceReferences: [{ resourceId: 'invented', orderedSteps: [{ label: '只有一步' }] }],
      }], knowledgeGraph: { nodes: [], edges: [] },
    }));
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: evidence }, { modelCall });

    expect(modelCall).toHaveBeenCalledTimes(1);
    expect(result.knowledgePoints[0].description).toBe(summary);
    expect(result.knowledgePoints[0].sourceSequenceReferences).toEqual([{
      resourceId: 'source-sequence:seven', sourceEvidenceFingerprint: evidence.fingerprint,
      sourceEvidenceVersion: evidence.version, evidenceItemIds: ['design-evidence'],
      sequenceSemantics: 'ordered-steps', orderedSteps: evidence.items[0].sourceSequences![0].steps,
    }]);
    expect(findKnowledgeSourceSequenceIssues(result.knowledgePoints, evidence)).toEqual([]);
    expect(modelCall.mock.calls[0][0][1].content).toContain('本次仅生成知识规划');
  });

  it.each([
    ['wrong count', '流程有两个步骤：确定目标、设计活动、评价效果。'],
    ['false complete list', '基本流程是确定目标、设计活动等环节。'],
    ['reversed sequence', '基本流程是评价效果、设计活动、确定目标。'],
  ])("preserves a %s first draft for final teacher review without another request", async (_kind, description) => {
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence, items: [{
      ...orderedTextbookEvidence.items[0], id: 'design-evidence',
      sourceSequences: [{ anchorSourceBlockId: 'three', kind: 'ordered-steps',
        steps: ['确定目标', '设计活动', '评价效果'].map((label, index) => ({ label, sourceBlockId: `s-${index}` })) }],
    }] };
    const draft = (text: string) => JSON.stringify({ knowledgePoints: [{
      id: 'design', name: '教学设计', description: text, keyInfo: '理解教学设计流程',
      evidenceItemIds: ['design-evidence'],
    }], knowledgeGraph: { nodes: [], edges: [] } });
    const modelCall = vi.fn().mockResolvedValueOnce(draft(description))
      .mockResolvedValueOnce(draft('基本流程是确定目标、设计活动、评价效果。'));
    const onCandidate = vi.fn();
    const onRejected = vi.fn();
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: evidence }, {
      modelCall, retrySleep: async () => {}, onCandidate, onRejected,
    });
    expect(result.knowledgePoints[0]!.description).toBe(description);
    expect(result.knowledgePoints[0]!.sourceSequenceReferences![0]!.orderedSteps).toHaveLength(3);
    expect(onCandidate).toHaveBeenCalledWith({ rawResponse: draft(description), attempt: 1 });
    expect(onRejected).not.toHaveBeenCalled();
    expect(result.knowledgeGraph?.semanticReview).toBeUndefined();
    expect(modelCall).toHaveBeenCalledTimes(1);
  });
  it("passes the primary textbook's chapter hierarchy and evidence mapping to section planning", () => {
    const snapshot: CourseEvidenceSnapshot = {
      ...orderedTextbookEvidence,
      mappings: [{ sourceKnowledgePointId: "source-theory", sourceKnowledgePointName: "建构主义",
        status: "direct", evidenceItemIds: ["ev-1"], rationale: "教材正文支持" }],
      items: [{ ...orderedTextbookEvidence.items[0]!, source: {
        ...orderedTextbookEvidence.items[0]!.source,
        sectionId: "section-principles",
        sectionPath: ["学习理论", "建构主义", "基本原理"],
        sectionHierarchy: [
          { id: "chapter-theory", title: "学习理论", kind: "CHAPTER", level: 1 },
          { id: "section-constructivism", title: "建构主义", kind: "SECTION", level: 2 },
          { id: "section-principles", title: "基本原理", kind: "SUBSECTION", level: 3 },
        ],
      } }],
    };
    const prompt = buildKnowledgeGraphPrompt(input, { textbookEvidence: snapshot });
    expect(prompt.user).toContain('"primaryRevisionId":"main"');
    expect(prompt.user).toContain('"id":"section-constructivism","title":"建构主义"');
    expect(prompt.user).toContain('"sourceKnowledgePointId":"source-theory"');
    expect(prompt.user).toContain("教材末级标题仅列出原理、机制或步骤时，不机械地各立一节");
    expect(prompt.user).toContain("整体概念须有完整权威语境");
    expect(prompt.user).not.toContain("约 10 分钟以上");
  });

  it("preserves the planned teaching path and groups while keeping the textbook order only for provenance", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "third", name: "知识3", evidenceItemIds: ["ev-3"], groupId: "C", groupName: "组C" },
        { id: "second", name: "知识2", evidenceItemIds: ["ev-2"], groupId: "B", groupName: "组B" },
        { id: "first", name: "知识1", evidenceItemIds: ["ev-1"], groupId: "A", groupName: "组A" },
      ], knowledgeGraph: { nodes: [], edges: [] },
    }));
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: orderedTextbookEvidence }, { modelCall });
    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["third", "second", "first"]);
    expect(result.knowledgePoints.map((point) => [point.groupId, point.groupName]))
      .toEqual([["C", "组C"], ["B", "组B"], ["A", "组A"]]);
    expect(result.knowledgeScopePlan?.teachingOrder?.baselineKnowledgePointIds).toEqual(["first", "second", "third"]);
    expect(result.knowledgeScopePlan?.teachingOrder?.knowledgePointIds).toEqual(["third", "second", "first"]);
    expect(result.knowledgeScopePlan?.teachingOrder?.adjustments).toEqual([]);
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it("moves a declared parent before its dependent concept while preserving unrelated planned topics", async () => {
    const source = orderedTextbookEvidence.items[0]!.source;
    const evidence: CourseEvidenceSnapshot = { ...orderedTextbookEvidence, items: [
      { id: "intro", kind: "source-block", title: "教学理论与方法",
        content: "教学理论、教学模式、教学方法的基本含义及关系。",
        source: { ...source, sectionPosition: 0, sourceBlockPosition: 1 } },
      { id: "theory", kind: "concept", title: "建构主义", content: "学习理论。",
        source: { ...source, sectionPosition: 1, sourceBlockPosition: 10 } },
      { id: "mode", kind: "concept", title: "项目式教学模式", content: "教学模式。",
        source: { ...source, sectionPosition: 2, sourceBlockPosition: 20 } },
      { id: "method", kind: "concept", title: "任务驱动式教学法", content: "教学方法。",
        source: { ...source, sectionPosition: 3, sourceBlockPosition: 30 } },
    ] };
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "theory-point", name: "建构主义", evidenceItemIds: ["theory"], groupId: "theory" },
        { id: "mode-point", name: "项目式教学模式", evidenceItemIds: ["mode"], groupId: "mode",
          parentKnowledgePointIds: ["overview"] },
        { id: "method-point", name: "任务驱动式教学法", evidenceItemIds: ["method"], groupId: "method" },
        { id: "overview", name: "教学理论、教学模式与教学方法的概念界定",
          evidenceItemIds: ["method", "intro"], groupId: "overview" },
      ], knowledgeGraph: { nodes: [], edges: [] },
    }));
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: evidence }, { modelCall });
    expect(result.knowledgePoints.map((point) => point.id))
      .toEqual(["theory-point", "method-point", "overview", "mode-point"]);
    expect(result.knowledgeScopePlan?.teachingOrder?.anchors.find((anchor) => anchor.knowledgePointId === "overview"))
      .toMatchObject({ evidenceItemId: "intro", sectionPosition: 0 });
  });

  it("does not turn legacy textbook-order comments into prerequisite constraints on the actual plan", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "first", name: "知识1", evidenceItemIds: ["ev-1"] },
        { id: "second", name: "知识2", evidenceItemIds: ["ev-2"] },
        { id: "third", name: "知识3", evidenceItemIds: ["ev-3"] },
      ],
      knowledgeScopePlan: { teachingOrderAdjustments: [
        { knowledgePointId: "second", beforeKnowledgePointId: "first", obstacle: "更合理", basis: "教材内容" },
        { knowledgePointId: "third", beforeKnowledgePointId: "second",
          obstacle: "学生尚不能辨认第三步的观察对象，先看第三步的具体现象才能理解第二步的抽象比较",
          basis: "主教材第一章相关示例给出了可先观察的具体现象，适合本学段学生" },
      ] },
      knowledgeGraph: { nodes: [], edges: [] },
    }));
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: orderedTextbookEvidence }, { modelCall });
    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["first", "second", "third"]);
    expect(result.knowledgeScopePlan?.teachingOrder?.adjustments).toEqual([]);
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it.each(["main", "alternative"])("keeps the same teacher-goal plan when %s is primary and textbooks explain topics in opposite orders", async (primaryRevisionId) => {
    const evidence: CourseEvidenceSnapshot = {
      ...orderedTextbookEvidence,
      selections: ["main", "alternative"].map((revisionId) => ({ revisionId, primary: revisionId === primaryRevisionId, sectionIds: [] })),
      items: [...orderedTextbookEvidence.items, ...orderedTextbookEvidence.items.map((item, index) => ({
        ...item, id: `alternative-${index + 1}`, content: `另一教材用不同的情境解释知识${index + 1}`,
        source: { ...item.source, textbookId: "alternative-book", textbookTitle: "另一教材", revisionId: "alternative",
          sourceBlockPosition: (3 - index) * 10 },
      }))],
    };
    const points = [3, 1, 2].map((index) => ({ id: `point-${index}`, name: `知识${index}`,
      description: `依据课程目标解释知识${index}`, evidenceItemIds: [`ev-${index}`, `alternative-${index}`],
      groupId: `planned-group-${index}`, groupName: `计划主题${index}` }));
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({ authoringContract: "knowledge-v1",
      knowledgePoints: points, knowledgeScopePlan: { rationale: "依据教师目标先比较熟悉情境，再建立概念和检验依据。" },
      knowledgeGraph: { nodes: [], edges: [] } }));
    const original = structuredClone(evidence);
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: evidence }, { modelCall });

    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["point-3", "point-1", "point-2"]);
    expect(result.knowledgePoints.map((point) => point.groupId)).toEqual(points.map((point) => point.groupId));
    expect(result.knowledgePoints.map((point) => point.evidenceItemIds)).toEqual(points.map((point) => point.evidenceItemIds));
    expect(result.knowledgeScopePlan?.teachingOrder).toMatchObject({ primaryRevisionId,
      baselineKnowledgePointIds: primaryRevisionId === "main"
        ? ["point-1", "point-2", "point-3"] : ["point-3", "point-2", "point-1"],
      knowledgePointIds: ["point-3", "point-1", "point-2"], adjustments: [] });
    expect(evidence).toEqual(original);
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it("keeps a coherent authored path and group identities without any textbook", async () => {
    const points = [3, 1, 2].map((index) => ({ id: `point-${index}`, name: `知识${index}`,
      description: `解释知识${index}`, groupId: `planned-${index}`, groupName: `计划主题${index}` }));
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({ authoringContract: "knowledge-v1",
      knowledgePoints: points, knowledgeGraph: { nodes: [], edges: [] } }));
    const result = await generateKnowledgeStructureOnce(input, {}, { modelCall });
    expect(result.knowledgePoints.map((point) => point.id)).toEqual(points.map((point) => point.id));
    expect(result.knowledgePoints.map((point) => [point.groupId, point.groupName]))
      .toEqual(points.map((point) => [point.groupId, point.groupName]));
    expect(result.knowledgeGraph?.nodes.filter((node) => node.instructionalRole === "lesson").map((node) => node.id))
      .toEqual(points.map((point) => point.id));
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it.each(["required-prerequisite", "supports", "application", "transfer"])("keeps a declared required %s dependency before its application with and without textbooks", async (type) => {
    for (const textbookEvidence of [undefined, orderedTextbookEvidence]) {
      const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
        knowledgePoints: [
          { id: "application", name: "应用判断", description: "用已建立的概念作判断", evidenceItemIds: ["ev-1"], groupId: "application" },
          { id: "foundation", name: "操作对象", description: "先认识判断对象", evidenceItemIds: ["ev-3"], groupId: "foundation" },
        ], knowledgeGraph: { nodes: [], edges: [{ source: "foundation", target: "application",
          type, strength: "required", label: "构成必要基础", rationale: "没有认识操作对象就无法判断应用条件。" }] },
      }));
      const result = await generateKnowledgeStructureOnce(input, { textbookEvidence }, { modelCall });
      expect(result.knowledgePoints.map((point) => point.id)).toEqual(["foundation", "application"]);
      expect(modelCall).toHaveBeenCalledOnce();
    }
  });

  it("moves a required cross-group dependency ahead of its textbook location and records why", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "application", name: "知识1", evidenceItemIds: ["ev-1"], groupId: "application", groupName: "应用" },
        { id: "foundation", name: "知识3", evidenceItemIds: ["ev-3"], groupId: "foundation", groupName: "基础" },
      ],
      knowledgeGraph: { nodes: [], edges: [{ source: "foundation", target: "application",
        type: "supports", strength: "required", label: "构成必要基础",
        rationale: "没有先理解知识3的操作对象，就无法判断知识1的适用条件" }] },
    }));
    const result = await generateKnowledgeStructureOnce(input, { textbookEvidence: orderedTextbookEvidence }, { modelCall });
    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["foundation", "application"]);
    expect(result.knowledgeScopePlan?.teachingOrder?.adjustments).toEqual([
      expect.objectContaining({ knowledgePointId: "foundation", beforeKnowledgePointId: "application",
        kind: "necessary-dependency", basis: "没有先理解知识3的操作对象，就无法判断知识1的适用条件" }),
    ]);
  });
  it("accepts a complete knowledge structure with a minor JSON syntax error on the first response", async () => {
    const raw = '{"knowledgePoints":[{"id":"kp","name":"概念","description":"具体说明"}],"knowledgeGraph":{"nodes":[{"id":"kp","instructionalRole":"lesson"}],"edges":[],}}';
    const aiCall = vi.fn().mockResolvedValue(raw);

    const result = await generateKnowledgeStructureOnce(input, {}, { aiCall });

    expect(result.knowledgePoints[0]?.name).toBe("概念");
    expect(aiCall).toHaveBeenCalledOnce();
  });

  it("does not turn a truncated response into a plausible structure", () => {
    expect(() => parseKnowledgeStructureJson('{"knowledgePoints":[')).toThrow("LLM 返回非 JSON");
    expect(() => parseKnowledgeStructureJson('{"knowledgePoints":[}')).toThrow("LLM 返回非 JSON");
  });

  it("does not repeat the source catalog in the knowledge structure request", async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    await generateKnowledgeStructureOnce(input, {
      teacherKnowledgePoints: [{ id: "source-1", name: "自然语言处理基本任务", description: "唯一来源说明" }],
    }, { aiCall });
    const prompt = aiCall.mock.calls[0]?.[1] as string;
    expect(prompt.split("唯一来源说明")).toHaveLength(2);
  });

  it("does not fabricate prerequisite edges or objective mappings to make the draft look complete", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({ ...candidate, knowledgePoints: candidate.knowledgePoints.map((point) => ({ ...point, objectiveIndexes: [] })), knowledgeGraph: { ...candidate.knowledgeGraph, edges: [] } }));
    const result = await generateKnowledgeStructureOnce(input, {}, { modelCall });
    expect(result.knowledgeGraph?.edges).toEqual([]);
    expect(result.knowledgePoints.every((point) => !point.objectiveIndexes?.length)).toBe(true);
    expect(new Set(result.knowledgePoints.map((point) => point.groupId))).toEqual(new Set(["section-unplanned"]));
    expect(result.knowledgePoints.every((point) => point.groupName === "本课核心知识")).toBe(true);
  });

  it("keeps source identity and every authored graph node without a scope correction", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({ ...candidate, knowledgeGraph: { ...candidate.knowledgeGraph, nodes: [...candidate.knowledgeGraph.nodes, { id: "group", label: "语言理解", instructionalRole: "lesson" }] } }));
    const result = await generateKnowledgeStructureOnce(input, { teacherKnowledgePoints: [{ id: "stable-leaf", name: "自然语言处理基本任务", description: "原文说明", groupId: "group", groupName: "语言理解" }] }, { modelCall });
    expect(result.knowledgePoints).toHaveLength(2);
    expect(result.knowledgePoints[0]).toMatchObject({ id: "stable-leaf", groupId: "group", groupName: "语言理解" });
    expect(result.knowledgeGraph?.nodes.find((node) => node.id === "group"))
      .toMatchObject({ label: "语言理解", instructionalRole: "lesson" });
    expect(result.knowledgeGraph?.nodes.find((node) => node.id === "stable-leaf")?.groupName).toBe("语言理解");
  });

  it("keeps source identities while using the model's coherent teaching group", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      ...candidate,
      knowledgePoints: candidate.knowledgePoints.map((point) => ({
        ...point, groupId: "constructivism", groupName: "建构主义",
      })),
    }));
    const result = await generateKnowledgeStructureOnce(input, {
      teacherKnowledgePoints: candidate.knowledgePoints.map((point, index) => ({
        id: point.id, name: point.name, description: point.description,
        groupId: `source-${index + 1}`, groupName: `来源目录${index + 1}`,
      })),
    }, { modelCall });
    expect(result.knowledgePoints.map((point) => point.sourceKnowledgePointIds)).toEqual([["kp-nlp"], ["kp-project"]]);
    expect(result.knowledgePoints.map((point) => point.groupId)).toEqual(["constructivism", "constructivism"]);
    expect(result.knowledgePoints.map((point) => point.groupName)).toEqual(["建构主义", "建构主义"]);
  });

  it("preserves a substantive parent concept and its prerequisite relation to detail concepts", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "constructivism", name: "建构主义学习理论", description: "学习者主动建构意义。" },
        { id: "assimilation", name: "同化与顺应", description: "认知结构通过同化和顺应发生变化。" },
      ],
      knowledgeGraph: { nodes: [], edges: [] },
    }));
    const result = await generateKnowledgeStructureOnce(input, {
      teacherKnowledgePoints: [
        { id: "constructivism", name: "建构主义学习理论", description: "学习者主动建构意义。", groupId: "constructivism", groupName: "建构主义学习理论", teachingRole: "core-concept" },
        { id: "assimilation", name: "同化与顺应", description: "认知结构的变化机制。", groupId: "constructivism", groupName: "建构主义学习理论", teachingRole: "detail-concept", parentKnowledgePointId: "constructivism" },
      ],
    }, { modelCall });

    expect(result.knowledgePoints).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "constructivism", teachingRole: "core-concept" }),
      expect.objectContaining({ id: "assimilation", teachingRole: "detail-concept", parentKnowledgePointIds: ["constructivism"] }),
    ]));
    expect(result.knowledgeGraph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "constructivism", teachingRole: "core-concept" }),
      expect.objectContaining({ id: "assimilation", parentKnowledgePointIds: ["constructivism"] }),
    ]));
    expect(modelCall.mock.calls[0][0][0].content).toContain("core-concept");
  });

  it("does not turn a shared textbook parent mapping into reciprocal prerequisites", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "target-a", name: "概念的第一种机制", sourceKnowledgePointIds: ["source-parent", "source-a"], evidenceItemIds: ["ev-1"] },
        { id: "target-b", name: "概念的第二种机制", sourceKnowledgePointIds: ["source-parent", "source-b"],
          parentKnowledgePointIds: ["target-a"], evidenceItemIds: ["ev-2"] },
      ],
      knowledgeGraph: { nodes: [], edges: [] },
    }));
    const result = await generateKnowledgeStructureOnce(input, {
      textbookEvidence: orderedTextbookEvidence,
      teacherKnowledgePoints: [
        { id: "source-parent", name: "上位概念", description: "有独立教学含义的上位概念", teachingRole: "core-concept" },
        { id: "source-a", name: "第一种机制", description: "第一种机制", parentKnowledgePointId: "source-parent" },
        { id: "source-b", name: "第二种机制", description: "第二种机制", parentKnowledgePointId: "source-parent" },
      ],
    }, { modelCall });

    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["target-a", "target-b"]);
    expect(result.knowledgePoints[0]?.parentKnowledgePointIds).toBeUndefined();
    expect(result.knowledgePoints[1]?.parentKnowledgePointIds).toEqual(["target-a"]);
    expect(result.knowledgePoints.every((point) => point.sourceKnowledgePointIds?.includes("source-parent"))).toBe(true);
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it("does not treat a reorganized source parent as a prerequisite of its own foundations", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "target-a", name: "理论的含义", sourceKnowledgePointIds: ["source-a"], evidenceItemIds: ["ev-1"] },
        { id: "target-b", name: "模式的含义", sourceKnowledgePointIds: ["source-b"], evidenceItemIds: ["ev-2"] },
        { id: "target-c", name: "理论与模式的辨析", sourceKnowledgePointIds: ["source-parent"], evidenceItemIds: ["ev-3"] },
      ],
      knowledgeGraph: { nodes: [], edges: [
        { source: "target-a", target: "target-b", type: "supports", strength: "required" },
        { source: "target-b", target: "target-c", type: "supports", strength: "required" },
      ] },
    }));
    const result = await generateKnowledgeStructureOnce(input, {
      textbookEvidence: orderedTextbookEvidence,
      teacherKnowledgePoints: [
        { id: "source-parent", name: "教学概念体系", description: "理论与模式的关系", teachingRole: "core-concept" },
        { id: "source-a", name: "教学理论", description: "理论的含义", parentKnowledgePointId: "source-parent" },
        { id: "source-b", name: "教学模式", description: "模式的含义", parentKnowledgePointId: "source-parent" },
      ],
    }, { modelCall });

    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["target-a", "target-b", "target-c"]);
    expect(result.knowledgePoints.every((point) => !point.parentKnowledgePointIds?.length)).toBe(true);
    expect(result.knowledgeGraph!.edges.map((edge) => [edge.source, edge.target]))
      .toEqual([["target-a", "target-b"], ["target-b", "target-c"]]);
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it("stably orders parent concepts before their children while preserving group boundaries", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "independent", name: "独立分支", description: "独立内容", groupId: "independent-group", groupName: "独立分支" },
        { id: "child", name: "下位机制", description: "依赖上位概念", parentKnowledgePointIds: ["parent"], groupId: "child-group", groupName: "机制" },
        { id: "child-peer", name: "机制边界", description: "同组独立内容", groupId: "child-group", groupName: "机制" },
        { id: "parent", name: "上位概念", description: "先建立基本含义", groupId: "parent-group", groupName: "概念" },
        { id: "parent-peer", name: "概念背景", description: "同组独立内容", groupId: "parent-group", groupName: "概念" },
      ],
      knowledgeGraph: { nodes: [], edges: [] },
    }));

    const result = await generateKnowledgeStructureOnce(input, {}, { modelCall });

    expect(result.knowledgePoints.map((point) => point.id)).toEqual([
      "independent",
      "parent",
      "parent-peer",
      "child",
      "child-peer",
    ]);
    expect(result.knowledgeGraph?.nodes
      .filter((node) => node.instructionalRole === "lesson")
      .map((node) => node.id)).toEqual(result.knowledgePoints.map((point) => point.id));
    expect(result.knowledgePoints.find((point) => point.id === "child")?.parentKnowledgePointIds)
      .toEqual(["parent"]);
  });

  it("keeps the original order for helpful relationships", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "application", name: "应用", description: "应用练习", groupId: "application", groupName: "应用" },
        { id: "concept", name: "概念", description: "概念说明", groupId: "concept", groupName: "概念" },
      ],
      knowledgeGraph: {
        nodes: [],
        edges: [{
          id: "helpful",
          source: "concept",
          target: "application",
          label: "有助于理解",
          type: "supports",
          strength: "helpful",
          rationale: "仅提供辅助说明",
        }],
      },
    }));

    const result = await generateKnowledgeStructureOnce(input, {}, { modelCall });

    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["application", "concept"]);
  });

  it("preserves a necessary parent cycle and the complete authored path for final review", async () => {
    const cyclic = {
      knowledgePoints: [
        { id: "a", name: "概念 A", description: "A", parentKnowledgePointIds: ["b"] },
        { id: "b", name: "概念 B", description: "B", parentKnowledgePointIds: ["a"] },
      ],
      knowledgeGraph: { nodes: [], edges: [] },
    };
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify(cyclic));

    const onRejected = vi.fn();
    const result = await generateKnowledgeStructureOnce(input, {}, {
      modelCall,
      retrySleep: async () => undefined,
      onRejected,
    });
    expect(result.knowledgePoints.map((point) => [point.id, point.parentKnowledgePointIds]))
      .toEqual([["a", ["b"]], ["b", ["a"]]]);
    expect(result.knowledgeGraph?.nodes.map((node) => node.id)).toEqual(["a", "b"]);
    expect(onRejected).not.toHaveBeenCalled();
    expect(modelCall).toHaveBeenCalledTimes(1);
  });

  it("keeps every edge of a required prerequisite cycle without deleting content or regenerating", async () => {
    const cyclic = {
      knowledgePoints: [{ id: "lesson", name: "本课概念", description: "本课内容" }],
      knowledgeGraph: {
        nodes: [
          { id: "lesson", label: "本课概念", instructionalRole: "lesson" },
          { id: "prereq-a", label: "先修 A", instructionalRole: "prerequisite" },
          { id: "prereq-b", label: "先修 B", instructionalRole: "prerequisite" },
        ],
        edges: [
          { id: "a-b", source: "prereq-a", target: "prereq-b", type: "required-prerequisite", strength: "required" },
          { id: "b-a", source: "prereq-b", target: "prereq-a", type: "required-prerequisite", strength: "required" },
        ],
      },
    };
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify(cyclic));

    const onCandidate = vi.fn();
    const result = await generateKnowledgeStructureOnce(input, {}, {
      modelCall,
      retrySleep: async () => undefined,
      onCandidate,
    });
    expect(result.knowledgeGraph?.nodes.map((node) => node.id)).toEqual(["lesson", "prereq-a", "prereq-b"]);
    expect(result.knowledgeGraph?.edges).toEqual(cyclic.knowledgeGraph.edges.map((edge) => ({
      ...edge, label: "关系待核对", rationale: "关系依据未提供，请教师核对，不能由节点顺序推断必要性。",
    })));
    expect(onCandidate).toHaveBeenCalledWith({ rawResponse: JSON.stringify(cyclic), attempt: 1 });
    expect(modelCall).toHaveBeenCalledTimes(1);
  });

  it("retains the original path and group identities when necessary group dependencies conflict", async () => {
    const cyclicGroups = {
      knowledgePoints: [
        { id: "a-parent", name: "A 上位概念", description: "A", groupId: "group-a", groupName: "A" },
        { id: "a-child", name: "A 下位概念", description: "A2", parentKnowledgePointIds: ["b-parent"], groupId: "group-a", groupName: "A" },
        { id: "b-parent", name: "B 上位概念", description: "B", groupId: "group-b", groupName: "B" },
        { id: "b-child", name: "B 下位概念", description: "B2", parentKnowledgePointIds: ["a-parent"], groupId: "group-b", groupName: "B" },
      ],
      knowledgeGraph: { nodes: [], edges: [] },
    };
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify(cyclicGroups));

    const result = await generateKnowledgeStructureOnce(input, {}, {
      modelCall,
      retrySleep: async () => undefined,
    });
    expect(result.knowledgePoints.map((point) => [point.id, point.groupId, point.parentKnowledgePointIds]))
      .toEqual(cyclicGroups.knowledgePoints.map((point) => [point.id, point.groupId, point.parentKnowledgePointIds]));
    expect(modelCall).toHaveBeenCalledOnce();
  });

  it('preserves every authored relationship including cycles, self relations, reverse levels and distinct claims on one pair', async () => {
    const knowledgePoints = [
      { id: 'application', name: '实际应用', description: '应用正文保持原样。', level: 'application', groupId: 'a' },
      { id: 'foundation', name: '基础概念', description: '基础正文保持原样。', level: 'foundation', groupId: 'b' },
    ];
    const edges = [
      { id: 'application-foundation', source: 'application', target: 'foundation', type: 'application', strength: 'required', label: '原稿的逆层级应用关系' },
      { id: 'foundation-application', source: 'foundation', target: 'application', type: 'supports', strength: 'required', label: '原稿的必要支撑关系' },
      { id: 'self', source: 'application', target: 'application', type: 'supports', strength: 'required', label: '原稿自关系' },
      { id: 'parallel-contrast', source: 'application', target: 'foundation', type: 'contrast', strength: 'helpful', label: '同端点另一种辨析关系' },
      { id: 'reverse-prerequisite', source: 'foundation', target: 'prerequisite', type: 'required-prerequisite', strength: 'required', label: '原稿反向先修关系' },
      { id: 'prerequisite-application', source: 'prerequisite', target: 'application', type: 'required-prerequisite', strength: 'required', label: '原稿先修关系' },
      { id: 'extra-transfer', source: 'application', target: 'foundation', type: 'transfer', strength: 'helpful', label: '额外迁移关系' },
    ];
    const rawResponse = JSON.stringify({ authoringContract: 'knowledge-v1', knowledgePoints,
      knowledgeGraph: { nodes: [{ id: 'prerequisite', label: '既有基础', instructionalRole: 'prerequisite' }], edges } });
    const aiCall = vi.fn().mockResolvedValue(rawResponse);
    const onCandidate = vi.fn();
    const onRejected = vi.fn();
    const result = await generateKnowledgeStructureOnce(input, {}, { aiCall, onCandidate, onRejected });

    expect(result.knowledgePoints.map((point) => [point.id, point.name, point.description, point.groupId]))
      .toEqual(knowledgePoints.map((point) => [point.id, point.name, point.description, point.groupId]));
    expect(result.knowledgeGraph?.edges.map(({ rationale, ...edge }) => {
      expect(rationale).toContain('关系依据未提供');
      return edge;
    })).toEqual(edges);
    expect(result.knowledgeGraph?.semanticReview).toBeUndefined();
    expect(aiCall).toHaveBeenCalledOnce();
    expect(onCandidate).toHaveBeenCalledWith({ rawResponse, attempt: 1 });
    expect(onRejected).not.toHaveBeenCalled();
  });

  it('keeps distinct authored nodes with identical names and does not auto-fill an omitted teacher target', async () => {
    const rawResponse = JSON.stringify({ authoringContract: 'knowledge-v1', knowledgePoints: [
      { id: 'first-context', name: '模型解释', description: '第一种情境中的完整解释。', sourceKnowledgePointIds: [] },
      { id: 'second-context', name: '模型解释', description: '第二种情境中的完整解释。', sourceKnowledgePointIds: [] },
    ], knowledgeGraph: { nodes: [], edges: [] } });
    const aiCall = vi.fn().mockResolvedValue(rawResponse);
    const result = await generateKnowledgeStructureOnce(input, { teacherRequiredKnowledgePoints: ['教师指定目标'],
      teacherKnowledgePoints: [{ id: 'required-source', name: '教师指定目标', description: '明确教学责任' }] }, { aiCall });
    expect(result.knowledgePoints.map((point) => [point.id, point.name, point.description])).toEqual([
      ['first-context', '模型解释', '第一种情境中的完整解释。'],
      ['second-context', '模型解释', '第二种情境中的完整解释。'],
    ]);
    expect(result.knowledgeGraph?.nodes.map((node) => node.id)).toEqual(['first-context', 'second-context']);
    expect(result.knowledgeScopePlan?.decisions[0]).toMatchObject({ disposition: 'deferred', targetKnowledgePointIds: [] });
    expect(aiCall).toHaveBeenCalledOnce();
  });

  it("keeps actual authored composite targets and source references without replacing them with generated leaf placeholders", async () => {
    const teacherKnowledgePoints = Array.from({ length: 20 }, (_, index) => ({
      id: `source-${index + 1}`,
      name: `来源概念${index + 1}`,
      description: `来源说明${index + 1}`,
      groupId: `group-${Math.floor(index / 5) + 1}`,
      groupName: `主题${Math.floor(index / 5) + 1}`,
    }));
    const compiledPoints = Array.from({ length: 4 }, (_, index) => ({
      id: `target-${index + 1}`,
      name: `核心目标${index + 1}`,
      description: `讲清一组相关概念${index + 1}`,
      keyInfo: `这一组的关键关系${index + 1}`,
      masteryBoundary: `能够解释并判断核心目标${index + 1}`,
      objectiveIndexes: [index % 2],
      level: index < 2 ? "core" : "application",
      sourceKnowledgePointIds: teacherKnowledgePoints.slice(index * 5, index * 5 + 5).map((point) => point.id),
    }));
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgeScopePlan: {
        rationale: "30分钟只独立建立四个核心目标，其余术语并入关系讲解。",
        decisions: teacherKnowledgePoints.map((point, index) => ({
          sourceKnowledgePointId: point.id,
          disposition: index % 5 === 0 ? "standalone" : "embedded",
          targetKnowledgePointId: `target-${Math.floor(index / 5) + 1}`,
          rationale: "按概念关系合并。",
        })),
      },
      knowledgePoints: compiledPoints,
      knowledgeGraph: {
        nodes: compiledPoints.map((point) => ({ ...point, label: point.name, instructionalRole: "lesson" })),
        edges: [],
      },
    }));

    const result = await generateKnowledgeStructureOnce(input, {
      teacherKnowledgePoints,
      teachingCapacity: {
        durationRangeMin: 30,
        durationRangeMax: 30,
        planningDurationMin: 30,
        durationSource: "resource-package",
        assessmentReserveMin: 4,
        explanationAndActivityMin: 26,
      },
    }, { modelCall });

    expect(result.knowledgePoints).toHaveLength(4);
    expect(result.knowledgePoints.map((point) => point.id)).toEqual(
      compiledPoints.map((point) => point.id),
    );
    expect(result.knowledgePoints.map((point) => point.name)).toEqual(
      compiledPoints.map((point) => point.name),
    );
    expect(result.knowledgePoints.every((point) => point.sourceKnowledgePointIds?.length === 5)).toBe(true);
    expect(result.knowledgePoints.map((point) => point.keyInfo)).toEqual(
      compiledPoints.map((point) => point.description),
    );
    expect(result.knowledgePoints.flatMap((point) => point.sourceKnowledgePointIds ?? []))
      .toEqual(teacherKnowledgePoints.map((point) => point.id));
    expect(result.knowledgeScopePlan).toMatchObject({
      policyVersion: KNOWLEDGE_STRUCTURE_POLICY_VERSION,
      planningDurationMin: 30,
      assessmentReserveMin: 4,
      explanationAndActivityMin: 26,
      sourcePointCount: 20,
      targetPointCount: 4,
    });
    expect(result.knowledgeScopePlan?.decisions).toHaveLength(20);
    expect(result.knowledgeScopePlan?.decisions.every((decision) => (
      decision.disposition === "mapped"
      && compiledPoints.some((point) => point.id === decision.targetKnowledgePointId)
    ))).toBe(true);
    expect(result.knowledgeScopePlan?.rationale).toContain("30分钟只独立建立四个核心目标");
    expect(modelCall).toHaveBeenCalledOnce();
  });
  it("allows textbook concepts to split one upstream requirement while preserving evidence and coverage", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [
        { id: "target-body", name: "身体参与认知", description: "身体经验参与概念形成", sourceKnowledgePointIds: ["source-embodied"], evidenceItemIds: ["evidence-1"], teachingDepth: "detailed" },
        { id: "target-environment", name: "环境互动认知", description: "环境互动影响认知", sourceKnowledgePointIds: ["source-embodied"], evidenceItemIds: ["evidence-2"], teachingDepth: "brief" },
      ],
      knowledgeGraph: { nodes: [], edges: [] },
      knowledgeScopePlan: { decisions: [{ sourceKnowledgePointId: "source-embodied", rationale: "教材分为身体和环境两个角度。" }] },
    }));
    const result = await generateKnowledgeStructureOnce(input, {
      teacherKnowledgePoints: [{ id: "source-embodied", name: "具身认知", description: "理解具身认知" }],
      textbookEvidence: {
        schemaVersion: 2, version: 1, fingerprint: "f", createdAt: new Date(0).toISOString(), retrievalMode: "hybrid",
        selections: [], warnings: [], mappings: [], items: [
          { id: "evidence-1", kind: "concept", title: "身体经验", content: "身体经验", source: { textbookId: "b", textbookTitle: "教材", revisionId: "r", revisionVersion: 1, sectionPath: [] } },
          { id: "evidence-2", kind: "concept", title: "环境互动", content: "环境互动", source: { textbookId: "b", textbookTitle: "教材", revisionId: "r", revisionVersion: 1, sectionPath: [] } },
        ],
      },
      teachingCapacity: { durationRangeMin: 30, durationRangeMax: 30, planningDurationMin: 30, durationSource: "resource-package", assessmentReserveMin: 4, explanationAndActivityMin: 26 },
    }, { modelCall });
    expect(result.knowledgePoints).toHaveLength(2);
    expect(result.knowledgePoints.every((point) => point.sourceKnowledgePointIds?.includes("source-embodied"))).toBe(true);
    expect(result.knowledgePoints.map((point) => point.evidenceItemIds)).toEqual([["evidence-1"], ["evidence-2"]]);
    expect(result.knowledgeScopePlan?.decisions[0]).toMatchObject({
      disposition: "mapped", targetKnowledgePointIds: ["target-body", "target-environment"],
    });
    expect(modelCall.mock.calls[0][0][1].content).toContain("允许拆分、合并和多对多映射");
  });
  it("preserves an unmapped first draft without inventing a source target or blocking generation", async () => {
    const incomplete = {
      knowledgePoints: [{ id: "textbook-target", name: "教材概念", description: "教材解释", evidenceItemIds: ["evidence-1"] }],
      knowledgeGraph: { nodes: [], edges: [] },
    };
    const complete = {
      ...incomplete,
      knowledgePoints: [{ ...incomplete.knowledgePoints[0], sourceKnowledgePointIds: ["source-requirement"] }],
    };
    const modelCall = vi.fn()
      .mockResolvedValueOnce(JSON.stringify(incomplete))
      .mockResolvedValueOnce(JSON.stringify(complete));
    const result = await generateKnowledgeStructureOnce(input, {
      teacherKnowledgePoints: [{ id: "source-requirement", name: "教师要求", description: "需要实质覆盖" }],
      textbookEvidence: {
        schemaVersion: 2, version: 1, fingerprint: "f", createdAt: new Date(0).toISOString(), retrievalMode: "hybrid",
        selections: [], warnings: [], mappings: [], items: [
          { id: "evidence-1", kind: "concept", title: "教材概念", content: "教材解释", source: { textbookId: "book", textbookTitle: "教材", revisionId: "revision", revisionVersion: 1, sectionPath: [] } },
        ],
      },
    }, { modelCall, retrySleep: async () => undefined });
    expect(result.knowledgePoints.map((point) => point.id)).toEqual(["textbook-target"]);
    expect(result.knowledgePoints[0]!.sourceKnowledgePointIds).toBeUndefined();
    expect(result.knowledgeScopePlan?.decisions[0]).toMatchObject({ disposition: "deferred", targetKnowledgePointIds: [] });
    expect(result.knowledgeScopePlan?.decisions[0]!.targetKnowledgePointId).toBeUndefined();
    expect(modelCall).toHaveBeenCalledTimes(1);
  });
  it("does not create a self dependency when a textbook target merges a parent and its child", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify({
      knowledgePoints: [{
        id: "kp-concept-system",
        name: "教学概念体系",
        description: "统一解释理论、模式与方法的层级关系。",
        sourceKnowledgePointIds: ["source-parent", "source-child"],
        evidenceItemIds: ["evidence-1"],
      }],
      knowledgeGraph: { nodes: [], edges: [] },
    }));
    const result = await generateKnowledgeStructureOnce(input, {
      teacherKnowledgePoints: [
        { id: "source-parent", name: "教学概念体系", description: "上位概念" },
        { id: "source-child", name: "教学方法", description: "下位概念", parentKnowledgePointId: "source-parent" },
      ],
      textbookEvidence: {
        schemaVersion: 2, version: 1, fingerprint: "f", createdAt: new Date(0).toISOString(), retrievalMode: "hybrid",
        selections: [], warnings: [], mappings: [], items: [
          { id: "evidence-1", kind: "concept", title: "概念体系", content: "理论、模式与方法构成层级关系。", source: { textbookId: "book", textbookTitle: "教材", revisionId: "revision", revisionVersion: 1, sectionPath: [] } },
        ],
      },
    }, { modelCall });

    expect(modelCall).toHaveBeenCalledOnce();
    expect(result.knowledgePoints).toHaveLength(1);
    expect(result.knowledgePoints[0]).toMatchObject({ id: "kp-concept-system" });
    expect(result.knowledgePoints[0]?.parentKnowledgePointIds).toBeUndefined();
    expect(result.knowledgeGraph!.nodes[0]).toMatchObject({ id: "kp-concept-system" });
    expect(result.knowledgeGraph!.nodes[0]?.parentKnowledgePointIds).toBeUndefined();
  });
  it("generates the new-system teacher checkpoint without an AI review call", async () => {
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));

    const result = await generateKnowledgeStructureOnce(input, {}, { modelCall });

    expect(result.knowledgePoints).toHaveLength(2);
    expect(result.knowledgeGraph?.semanticReview).toBeUndefined();
    expect(modelCall).toHaveBeenCalledTimes(1);
    expect(modelCall.mock.calls[0][1]?.requestClass).toBe("long-generation");
  });

  it("uses the injected streaming call without changing the normalized graph", async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate));
    const modelCall = vi.fn();

    const streamed = await generateKnowledgeStructureOnce(input, {}, { aiCall, modelCall });
    const legacy = await generateKnowledgeStructureOnce(input, {}, {
      modelCall: vi.fn().mockResolvedValue(JSON.stringify(candidate)),
    });

    expect(streamed).toEqual(legacy);
    expect(aiCall).toHaveBeenCalledOnce();
    expect(aiCall).toHaveBeenCalledWith(expect.stringContaining("知识"), expect.any(String));
    expect(aiCall.mock.calls[0]?.[1]).toContain("驱动问题、最终成果和资料中的“任务关联”不自动成为每个节点");
    expect(aiCall.mock.calls[0]?.[1]).toContain("不能因为某知识将来可用于成果制作");
    expect(aiCall.mock.calls[0]?.[1]).toContain("已确认教学职责项不得标为 embedded 或 deferred");
    expect(aiCall.mock.calls[0]?.[0]).toContain("masteryBoundary 表示学生完成本课后");
    expect(aiCall.mock.calls[0]?.[0]).toContain("跨概念综合判断只能安排在相关概念均已建立之后");
    expect(aiCall.mock.calls[0]?.[1]).toContain("讲解、例子、比较、练习不得依赖尚未讲授的后续概念");
    expect(modelCall).not.toHaveBeenCalled();
  });

  it("retries an invalid completed JSON response as a hard-output failure", async () => {
    const aiCall = vi.fn().mockResolvedValue('{"knowledgePoints":[');

    await expect(generateKnowledgeStructureOnce(input, {}, {
      aiCall,
      retrySleep: async () => undefined,
    })).rejects.toThrow();

    expect(aiCall).toHaveBeenCalledTimes(1);
  });

  it("keeps relationship types and labels even when their content merits final teacher review", async () => {
    const malformed = {
      ...candidate,
      knowledgeGraph: {
        ...candidate.knowledgeGraph,
        edges: [
          {
            id: "e-prereq",
            source: "prereq-ml",
            target: "kp-nlp",
            label: "关联",
            type: "application",
          },
          {
            id: "e-wrong-level",
            source: "kp-project",
            target: "kp-nlp",
            label: "迁移",
            type: "transfer",
          },
        ],
      },
    };
    const modelCall = vi.fn().mockResolvedValue(JSON.stringify(malformed));

    const result = await generateKnowledgeStructureOnce(input, {}, { modelCall });

    expect(modelCall).toHaveBeenCalledTimes(1);
    expect(result.knowledgeGraph?.semanticReview).toBeUndefined();
    expect(result.knowledgeGraph?.edges.length).toBeGreaterThan(0);
    expect(result.knowledgeGraph?.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target,
      label: edge.label, type: edge.type }))).toEqual(malformed.knowledgeGraph.edges);
  });

  it("rejects empty authored knowledge rather than turning objectives into a successful placeholder", async () => {
    const rawResponse = JSON.stringify({ knowledgePoints: [], knowledgeGraph: { nodes: [], edges: [] } });
    const modelCall = vi.fn().mockResolvedValue(rawResponse);
    const onRejected = vi.fn();
    await expect(generateKnowledgeStructureOnce(input, {}, { modelCall, onRejected })).rejects.toThrow("缺少模型实际生成的知识点");
    expect(modelCall).toHaveBeenCalledOnce();
    expect(onRejected).toHaveBeenCalledWith(expect.objectContaining({ rawResponse }));
  });

  it("asks an independent reviewer to separate lesson scope, prerequisites and necessity", () => {
    const messages = buildKnowledgeStructureAuditMessages(
      input,
      candidate.knowledgePoints as never,
      candidate.knowledgeGraph as never,
    );
    const content = messages.map((message) => message.content).join("\n");
    expect(content).toContain("本课目标边界");
    expect(content).toContain("课程体系先修");
    expect(content).toContain("训练/验证/测试集");
    expect(content).toContain("仅降低难度或帮助理解");
  });

  it("directly edits the current graph when review rejects a prerequisite", async () => {
    const modelCall = vi.fn()
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify({
        status: "failed",
        summary: "先修依据不足",
        lessonDecisions: [
          { knowledgePointId: "kp-nlp", verdict: "accept", issues: [] },
          { knowledgePointId: "kp-project", verdict: "accept", issues: [] },
        ],
        prerequisiteDecisions: [{ nodeId: "prereq-ml", verdict: "reject", issues: ["不能只靠模型猜测既往课程"] }],
        relationshipDecisions: [
          { edgeId: "e-prereq", verdict: "accept", issues: [] },
          { edgeId: "e-lesson", verdict: "accept", issues: [] },
        ],
      }))
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify({
        status: "passed",
        summary: "目标、先修和递进关系均合理",
        lessonDecisions: [
          { knowledgePointId: "kp-nlp", verdict: "accept", issues: [] },
          { knowledgePointId: "kp-project", verdict: "accept", issues: [] },
        ],
        prerequisiteDecisions: [{ nodeId: "prereq-ml", verdict: "accept", issues: [] }],
        relationshipDecisions: [
          { edgeId: "e-prereq", verdict: "accept", issues: [] },
          { edgeId: "e-lesson", verdict: "accept", issues: [] },
        ],
      }));

    const result = await generateReviewedKnowledgeStructure(input, {}, { modelCall, maxAttempts: 2 });

    expect(result.revisionCount).toBe(1);
    expect(result.knowledgeGraph?.semanticReview?.status).toBe("passed");
    expect(modelCall.mock.calls[2][0][1].content).toContain("先修依据不足");
    expect(modelCall).toHaveBeenCalledTimes(4);
    expect(modelCall.mock.calls.map((call) => call[1]?.requestClass)).toEqual([
      "long-generation",
      "quality-review",
      "standard",
      "quality-review",
    ]);
    expect(modelCall.mock.calls.every((call) => (
      call[1]?.maxTransientRetries === DURABLE_GENERATION_TRANSIENT_RETRIES
    )))
      .toBe(true);
  });

  it("keeps failed semantic reviews inside the current Agent editing loop", async () => {
    const failedReview = {
      status: "failed",
      summary: "仍需定向修订",
      lessonDecisions: candidate.knowledgePoints.map((point) => ({
        knowledgePointId: point.id,
        verdict: point.id === "kp-nlp" ? "reject" : "accept",
        issues: point.id === "kp-nlp" ? ["掌握边界需要补充对比要求"] : [],
      })),
      prerequisiteDecisions: [{ nodeId: "prereq-ml", verdict: "accept", issues: [] }],
      relationshipDecisions: candidate.knowledgeGraph.edges.map((edge) => ({
        edgeId: edge.id,
        verdict: "accept",
        issues: [],
      })),
    };
    const passedReview = {
      ...failedReview,
      status: "passed",
      summary: "定向修订后通过",
      lessonDecisions: candidate.knowledgePoints.map((point) => ({
        knowledgePointId: point.id,
        verdict: "accept",
        issues: [],
      })),
    };
    const modelCall = vi.fn()
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify(failedReview))
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify(failedReview))
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify(passedReview));

    const result = await generateReviewedKnowledgeStructure(input, {}, { modelCall, maxAttempts: 3 });

    expect(result.revisionCount).toBe(2);
    expect(result.knowledgeGraph?.semanticReview?.status).toBe("passed");
    expect(modelCall).toHaveBeenCalledTimes(6);
    expect(modelCall.mock.calls.map((call) => call[1]?.requestClass)).toEqual([
      "long-generation",
      "quality-review",
      "standard",
      "quality-review",
      "standard",
      "quality-review",
    ]);
  });

  it("directly edits a structurally invalid graph instead of asking the producer for a new draft", async () => {
    const withoutPrerequisites = {
      ...candidate,
      knowledgeGraph: {
        ...candidate.knowledgeGraph,
        nodes: candidate.knowledgeGraph.nodes.filter((node) => node.instructionalRole !== "prerequisite"),
        edges: candidate.knowledgeGraph.edges.filter((edge) => edge.source !== "prereq-ml"),
      },
    };
    const modelCall = vi.fn()
      .mockResolvedValueOnce(JSON.stringify(withoutPrerequisites))
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify({
        status: "passed",
        summary: "直接编辑后通过",
        lessonDecisions: candidate.knowledgePoints.map((point) => ({ knowledgePointId: point.id, verdict: "accept", issues: [] })),
        prerequisiteDecisions: [{ nodeId: "prereq-ml", verdict: "accept", issues: [] }],
        relationshipDecisions: candidate.knowledgeGraph.edges.map((edge) => ({ edgeId: edge.id, verdict: "accept", issues: [] })),
      }));

    const result = await generateReviewedKnowledgeStructure(input, {}, { modelCall, maxAttempts: 2 });

    expect(result.knowledgeGraph!.nodes.some((node) => node.id === "prereq-ml")).toBe(true);
    expect(modelCall.mock.calls.map((call) => call[1]?.requestClass)).toEqual([
      "long-generation",
      "standard",
      "quality-review",
    ]);
  });

  it("repairs a malformed producer payload with the standard editor", async () => {
    const modelCall = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ knowledgePoints: "invalid", knowledgeGraph: null }))
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify({
        status: "passed",
        summary: "结构修复后通过",
        lessonDecisions: candidate.knowledgePoints.map((point) => ({ knowledgePointId: point.id, verdict: "accept", issues: [] })),
        prerequisiteDecisions: [{ nodeId: "prereq-ml", verdict: "accept", issues: [] }],
        relationshipDecisions: candidate.knowledgeGraph.edges.map((edge) => ({ edgeId: edge.id, verdict: "accept", issues: [] })),
      }));

    const result = await generateReviewedKnowledgeStructure(input, {}, { modelCall, maxAttempts: 2 });

    expect(result.knowledgeGraph?.semanticReview?.status).toBe("passed");
    expect(modelCall.mock.calls.map((call) => call[1]?.requestClass)).toEqual([
      "long-generation",
      "standard",
      "quality-review",
    ]);
    expect(modelCall.mock.calls[1][0][0].content).toContain("直接修复当前数据");
  });

  it("keeps unverifiable Agent concerns advisory after hard graph rules pass", async () => {
    const modelCall = vi.fn()
      .mockResolvedValueOnce(JSON.stringify(candidate))
      .mockResolvedValueOnce(JSON.stringify({
        status: "failed",
        summary: "建议结合真实班级基础再确认案例难度",
        lessonDecisions: candidate.knowledgePoints.map((point) => ({ knowledgePointId: point.id, verdict: "accept", issues: [] })),
        prerequisiteDecisions: [{ nodeId: "prereq-ml", verdict: "reject", issues: ["无法确认学生是否已经掌握"] }],
        relationshipDecisions: candidate.knowledgeGraph.edges.map((edge) => ({ edgeId: edge.id, verdict: "accept", issues: [] })),
      }));

    const result = await generateReviewedKnowledgeStructure(input, {}, { modelCall, maxAttempts: 1 });

    expect(result.knowledgeGraph!.semanticReview?.status).toBe("passed");
    expect(result.knowledgeGraph!.semanticReview?.advisoryIssues).toContain("无法确认学生是否已经掌握");
  });

  it("asks the Agent to directly edit a rejected relationship before re-reviewing", () => {
    const review = {
      status: "failed" as const,
      summary: "边缘关系必要性不足，建议降级为 supports/helpful",
      sourceSignature: "kgs-test",
      lessonDecisions: candidate.knowledgePoints.map((point) => ({
        knowledgePointId: point.id,
        verdict: "accept" as const,
        issues: [],
      })),
      prerequisiteDecisions: [{ nodeId: "prereq-ml", verdict: "accept" as const, issues: [] }],
      relationshipDecisions: [
        {
          edgeId: "e-prereq",
          verdict: "reject" as const,
          issues: ["按步骤操作即可达成目标，建议降级为 supports/helpful"],
        },
        { edgeId: "e-lesson", verdict: "accept" as const, issues: [] },
      ],
    };

    const messages = buildKnowledgeStructureRepairMessages(
      input,
      candidate.knowledgePoints as never,
      candidate.knowledgeGraph as never,
      review,
    );
    const content = messages.map((message) => message.content).join("\n");

    expect(content).toContain("直接修订当前知识结构");
    expect(content).toContain("supports/helpful");
    expect(content).toContain("e-prereq");
    expect(content).toContain("按步骤操作即可达成目标");
  });
});
