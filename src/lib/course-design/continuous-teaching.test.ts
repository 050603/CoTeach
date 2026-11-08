import { describe, expect, it, vi } from 'vitest';
import {
  buildSpokenSectionRequest, compileSpokenSection, generateSpokenTeachingBlueprint,
  PREVIOUS_MANUSCRIPT_FIRST_SPOKEN_SECTION_POLICY, PREVIOUS_GUIDED_SPOKEN_SECTION_POLICY,
  PREVIOUS_ILLUSTRATED_SPOKEN_SECTION_POLICY, PREVIOUS_CASE_STATE_SPOKEN_SECTION_POLICY,
  PREVIOUS_VISUAL_SPOKEN_SECTION_POLICY, PREVIOUS_BACKGROUND_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY,
} from './teaching-section-authoring';
import { teachingBlueprintToOutlines, validateTeachingBlueprintBudget, type TeachingBlueprintInput } from './teaching-blueprint';
import { bindTeachingManuscript, teachingManuscripts } from './teaching-manuscript';

type CaseFixture = {
  title: string;
  origin: 'source' | 'adapted' | 'fictional';
  principle: string;
  situation: string;
  question: string;
  explanation: string;
};

const fixtures: Array<{ subject: string; cases: CaseFixture[] }> = [
  { subject: '物理', cases: [
    { title: '摆长与周期', origin: 'fictional', principle: '研究某因素的影响时，应保持其余相关条件相同。',
      situation: '小林用同一小球分别制作摆长为20厘米和40厘米的两个单摆，保持起始摆角相同，准备分别测量十次全振动的时间。',
      question: '在开始计时之前，为什么还需要统一起始摆角？',
      explanation: '我们要比较摆长的影响，所以需要保持其余相关条件相同；统一起始摆角有助于排除另一因素的干扰。' },
    { title: '重复测量', origin: 'source', principle: '多次测量求平均值可以减小随机误差的影响。',
      situation: '一组同学对同一实验重复计时三次，分别记录时间，然后计算平均值。',
      question: '如果某一次按表稍慢，为什么不能只保留这一次的结果？',
      explanation: '单次计时可能受随机因素影响。保留各次记录并计算平均值，可以减小随机误差对结果的影响。' },
  ] },
  { subject: '信息科技', cases: [
    { title: '智能导航的路线选择', origin: 'fictional', principle: '智能决策需要结合目标、感知信息和约束条件选择行动。',
      situation: '送货机器人需要在十分钟内到达图书馆。路线甲长600米，但有一段临时封闭；路线乙长750米，目前畅通且剩余电量足够。',
      question: '如果只选地图上最短的路线，机器人一定能完成送货吗？',
      explanation: '路线甲虽然较短，却受到封闭条件的限制。结合送货目标、道路信息与剩余电量，机器人可以选择当前可通行的路线乙。' },
    { title: '自适应学习的练习安排', origin: 'adapted', principle: '系统可以依据学习表现调整后续任务，同时保留教师和学习者的选择。',
      situation: '小周完成三道分数比较练习，前两题正确，第三题把分母大小直接当作分数大小。学习系统准备提供一道同分子对比题，并允许小周查看解释或请教师帮助。',
      question: '这时立即增加同类题目的数量，能保证小周理解分数大小吗？',
      explanation: '错误记录揭示了具体的比较依据问题。先通过有针对性的对比与解释帮助小周检查理解，再依据后续表现安排练习；题量本身不能证明理解。' },
  ] },
];

function sourceInput(fixture: typeof fixtures[number]): TeachingBlueprintInput {
  return {
    courseTitle: `${fixture.subject}：从情境到推理`, subject: fixture.subject, grade: '高中',
    learningObjectives: fixture.cases.map((item) => item.principle), projectContext: '',
    generationMode: 'standard', generationPolicyVersion: 'course-first-pass-v53-upfront-capabilities-and-illustrated-cases',
    assessmentMode: 'adaptive', totalDurationSec: 600, enableInteractiveWhiteboard: true,
    resourceCapabilities: { imageGenerationEnabled: false, videoGenerationEnabled: false },
    knowledgePoints: fixture.cases.map((item, index) => ({ id: `k${index}`, name: item.title,
      description: '', level: 'core', evidenceItemIds: [`e${index}`] })),
    sectionPlans: fixture.cases.map((item, index) => ({ title: item.title, knowledgePointIds: [`k${index}`], teachingBudgetSec: 264 })),
    sourceEvidence: { schemaVersion: 2, version: 1, fingerprint: 'minimal-continuous-teaching-source', createdAt: '',
      retrievalMode: 'hybrid', selections: [], mappings: [], warnings: [],
      items: fixture.cases.map((item, index) => ({ id: `e${index}`, kind: 'source-block', title: item.title, content: item.principle,
        source: { textbookId: `book${index}`, textbookTitle: `${fixture.subject}教材${index + 1}`,
          revisionId: `r${index}`, revisionVersion: 1, sectionPath: [item.title], sourceBlockId: `b${index}` },
        completeSourceBlocks: [{ sourceBlockId: `b${index}`, content: item.origin === 'source'
          ? `${item.principle}${item.situation}` : item.principle }] })) },
  };
}

function sectionResponse(item: CaseFixture, index: number) {
  return {
    learningObjective: item.principle, assessmentPlan: { questionTypes: ['single', 'multiple'] },
    interactionDecision: { selected: true, reason: '原首稿安排在同一情境中比较条件与决策。' },
    sharedContext: { caseFacts: [item.situation] },
    segments: [
      { id: 'situation', kind: 'example', text: item.situation, knowledgePointIds: [`k${index}`],
        sourceRefs: [`e${index}:b${index}`], caseOrigin: item.origin, pauseAfter: 'observation' },
      { id: 'question', kind: 'mechanism', text: item.question, knowledgePointIds: [`k${index}`], sourceRefs: [], pauseAfter: 'thinking' },
      { id: 'analysis', kind: 'mechanism', text: item.explanation, knowledgePointIds: [`k${index}`], sourceRefs: [`e${index}:b${index}`] },
    ],
    pages: [{ title: item.title, type: 'interactive', segmentIds: ['situation', 'question', 'analysis'],
      description: `先建立${item.title}的具体情境，再分析判断所依据的条件。`, teachingObjective: item.principle,
      displayGroups: [{ kind: 'statement', text: item.principle }],
      casePresentation: { title: item.title, origin: item.origin,
        parts: [{ text: item.situation, segmentIds: ['situation'] }], analysisSegmentId: 'analysis' },
      learningTask: { learnerAction: '比较给定条件，并说明自己的判断依据' },
      widgetType: 'simulation', widgetOutline: { concept: item.title, keyVariables: ['条件'] },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['case'], estimatedOperationSec: 60,
        stages: [{ id: 'compare', targetIds: ['case'], segmentIds: ['situation', 'question', 'analysis'],
          operation: '比较给定条件', feedback: '展示原输入与对应反馈', completion: '说明判断依据并查看反馈' }] },
      resourceNeeds: [],
    }],
  };
}

describe('continuous lecture and saved guided metadata compatibility', () => {
  it.each(['standard', 'deep-interaction'] as const)('authors %s without mandatory questions, waits or case-board switches', (generationMode) => {
    const request = buildSpokenSectionRequest({ ...sourceInput(fixtures[0]!), generationMode }, 0);
    expect(request.authoringPolicy).toBe(SPOKEN_SECTION_POLICY);
    expect(request.system).not.toContain('pauseAfter');
    expect(request.system).not.toContain('每个承担新概念、因果推理或案例分析的小节，都选择一处');
    expect(request.system).not.toContain('宿主直接排版案例图文板');
    expect(request.system).not.toContain('短暂思考后说明');
    expect(request.system).toContain('先保留必教目标、关键定义、必要条件');
    expect(request.system).toContain('每个完整段落只写在所属页 segments 内');
    expect(request.system).toContain('浅色画布、深蓝标题和深灰正文');
    const payload = JSON.parse(request.prompt);
    expect(payload).not.toHaveProperty('guidedTeaching');
    expect(payload.teachingCapabilities).toMatchObject({ mode: generationMode, thinkingQuestionsInLecture: false,
      studentOperationEnabled: generationMode === 'deep-interaction' });
    expect(payload.speechBudget.allocation).toBe('assessment-and-operation-before-narration');
    expect(payload.speechBudget.guidance).not.toContain('思考观察停顿');
  });

  it.each([
    { imageEnabled: true, boardEnabled: true }, { imageEnabled: false, boardEnabled: true },
    { imageEnabled: true, boardEnabled: false }, { imageEnabled: false, boardEnabled: false },
  ])('keeps case text and existing image requests on PPT with image/board controls $imageEnabled/$boardEnabled', async ({ imageEnabled, boardEnabled }) => {
    const fixture = fixtures[0]!;
    const input = { ...sourceInput(fixture), enableInteractiveWhiteboard: boardEnabled,
      resourceCapabilities: { imageGenerationEnabled: imageEnabled, videoGenerationEnabled: false } };
    const author = vi.fn(async (_request: ReturnType<typeof buildSpokenSectionRequest>, index: number) => {
      const raw = sectionResponse(fixture.cases[index]!, index);
      const page = { ...raw.pages[0]!, type: 'slide', caseObservation: imageEnabled
        ? { kind: 'generated-image', imageWouldHelp: true, subjects: ['同一小球、两种摆长与相同起始摆角'],
          observableDifference: '观察两个实验装置的摆长与共同条件', composition: '两种摆长并列，保留小球与悬点，不绘制文字或数字', reason: '建立可比较的实验情境' }
        : { kind: 'none', imageWouldHelp: false, reason: '完整情境文字可独立理解' } };
      for (const key of ['widgetType', 'widgetOutline', 'interactionPlan', 'learningTask'] as const) delete (page as Partial<typeof page>)[key];
      return JSON.stringify({ ...raw, interactionDecision: { selected: false, reason: '连续讲清案例与依据' }, pages: [page] });
    });
    const blueprint = await generateSpokenTeachingBlueprint(input, 'continuous-case-controls', author);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(author).toHaveBeenCalledTimes(fixture.cases.length);
    expect(outlines.filter(page => page.type === 'quiz')).toHaveLength(fixture.cases.length);
    for (const outline of outlines.filter(page => page.type === 'slide')) {
      expect(outline.teachingBrief).not.toHaveProperty('guidedTeachingPolicy');
      expect(outline.mediaGenerations ?? []).toHaveLength(imageEnabled ? 1 : 0);
      expect(outline.keyPoints).toContain(outline.teachingBrief!.teachingPlan!.casePresentation!.parts[0]!.text);
      expect(outline.plannedTiming?.learnerActivitySec).toBe(0);
    }
    expect(validateTeachingBlueprintBudget(blueprint, outlines)).toEqual([]);
  });

  it.each(fixtures)('preserves all $subject speech, case facts and section quizzes without passive waits', async (fixture) => {
    const input = sourceInput(fixture), original = structuredClone(input);
    const author = vi.fn(async (_request: ReturnType<typeof buildSpokenSectionRequest>, index: number) => JSON.stringify(sectionResponse(fixture.cases[index]!, index)));
    const blueprint = await generateSpokenTeachingBlueprint(input, `continuous-${fixture.subject}`, author);
    const manuscripts = teachingManuscripts(blueprint);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(blueprint.budget.totalDurationSec).toBe(input.totalDurationSec);
    expect(blueprint.budget.learnerActivityDurationSec).toBe(0);
    expect(author.mock.calls.every(([request]) => request.authoringPolicy === SPOKEN_SECTION_POLICY)).toBe(true);
    expect(outlines.filter(page => page.type === 'quiz')).toHaveLength(fixture.cases.length);
    outlines.filter(page => page.type === 'slide').forEach((outline, index) => {
      const item = fixture.cases[index]!, page = blueprint.sections[index]!.pages[0]!;
      expect(page).not.toHaveProperty('interactionPlan');
      expect(page.keyPoints).toContain(item.situation);
      expect(page.casePresentation?.parts[0]?.text).toBe(item.situation);
      const narration = bindTeachingManuscript(outline, manuscripts);
      expect(narration.segments.map(segment => segment.text)).toEqual([item.situation, item.question, item.explanation]);
      expect(narration.segments.every(segment => !Object.hasOwn(segment, 'pauseAfter'))).toBe(true);
      expect(outline.teachingBrief).not.toHaveProperty('guidedTeachingPolicy');
      expect(outline.plannedTiming?.learnerActivitySec).toBe(0);
    });
    expect(validateTeachingBlueprintBudget(blueprint, outlines)).toEqual([]);
    expect(input).toEqual(original);
  });

  it.each([
    PREVIOUS_GUIDED_SPOKEN_SECTION_POLICY, PREVIOUS_ILLUSTRATED_SPOKEN_SECTION_POLICY,
    PREVIOUS_CASE_STATE_SPOKEN_SECTION_POLICY, PREVIOUS_VISUAL_SPOKEN_SECTION_POLICY,
    PREVIOUS_BACKGROUND_SPOKEN_SECTION_POLICY,
  ] as const)('reads saved %s identity and material while ignoring its retired pause metadata', (policy) => {
    const input = sourceInput(fixtures[0]!), item = fixtures[0]!.cases[0]!;
    const request = buildSpokenSectionRequest(input, 0, [], policy);
    expect(request.system).toContain('pauseAfter');
    const section = compileSpokenSection(JSON.stringify(sectionResponse(item, 0)), input, 0, request);
    expect(section).not.toHaveProperty('guidedTeachingPolicy');
    expect(section.units[0]!.explanationNodes!.every(node => !Object.hasOwn(node, 'pauseAfter'))).toBe(true);
    expect(section.learnerActivityDurationSec).toBe(0);
    expect(section.pages[0]!.keyPoints).toContain(item.situation);
    expect(section.pages[0]!.casePresentation?.parts[0]?.text).toBe(item.situation);
  });

  it('reclaims saved passive beats for narration without changing the canonical saved draft or real operations', async () => {
    const fixture = fixtures[0]!, input = { ...sourceInput(fixture), generationMode: 'deep-interaction' as const };
    const blueprint = await generateSpokenTeachingBlueprint(input, 'saved-pauses', async (_request, index) => JSON.stringify(sectionResponse(fixture.cases[index]!, index)));
    teachingBlueprintToOutlines(blueprint, '中文');
    for (const section of blueprint.sections) {
      section.guidedTeachingPolicy = 'guided-case-v2';
      section.units[0]!.explanationNodes![0]!.pauseAfter = 'observation';
      section.units[0]!.explanationNodes![1]!.pauseAfter = 'thinking';
      section.teachingDurationSec -= 8;
      section.learnerActivityDurationSec += 8;
    }
    const retiredSeconds = blueprint.sections.length * 8;
    blueprint.budget.teachingDurationSec -= retiredSeconds;
    blueprint.budget.learnerActivityDurationSec += retiredSeconds;
    const before = structuredClone(blueprint);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    const manuscripts = teachingManuscripts(blueprint);
    const savedManuscripts = manuscripts.map(manuscript => ({ ...manuscript,
      segments: manuscript.segments.map(segment => ({ ...segment, pauseAfter: 'thinking' as const })) }));
    for (const outline of outlines.filter(page => page.type === 'interactive')) {
      expect(outline.plannedTiming?.learnerActivitySec).toBe(60);
      expect(outline.teachingBrief).not.toHaveProperty('guidedTeachingPolicy');
      expect(bindTeachingManuscript(outline, savedManuscripts).segments.every(segment => !Object.hasOwn(segment, 'pauseAfter'))).toBe(true);
    }
    expect(manuscripts.flatMap(manuscript => manuscript.segments).every(segment => !Object.hasOwn(segment, 'pauseAfter'))).toBe(true);
    expect(validateTeachingBlueprintBudget(blueprint, outlines)).toEqual([]);
    expect(blueprint).toEqual(before);
  });

  it('keeps real deep-mode operation time while dropping only the retired observation and thinking fields', async () => {
    const fixture = fixtures[0]!, input = { ...sourceInput(fixture), generationMode: 'deep-interaction' as const };
    const blueprint = await generateSpokenTeachingBlueprint(input, 'deep-operation', async (_request, index) => JSON.stringify(sectionResponse(fixture.cases[index]!, index)));
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(blueprint.budget.learnerActivityDurationSec).toBe(fixture.cases.length * 60);
    for (const page of outlines.filter(page => page.type === 'interactive')) {
      expect(page.plannedTiming?.learnerActivitySec).toBe(60);
      expect(page.interactionPlan?.estimatedOperationSec).toBe(60);
      expect(page.teachingBrief).not.toHaveProperty('guidedTeachingPolicy');
    }
    expect(validateTeachingBlueprintBudget(blueprint, outlines)).toEqual([]);
  });

  it('keeps an independently selected teaching animation when reading optional case material', () => {
    const source = { ...sourceInput(fixtures[0]!), teachingAnimationPolicy: 'teaching-animation-v5' as const };
    const raw = sectionResponse(fixtures[0]!.cases[0]!, 0);
    const page = { ...raw.pages[0]!, type: 'slide', teachingSurface: 'mixed' };
    const section = compileSpokenSection(JSON.stringify({ ...raw, pages: [page] }), source, 0, buildSpokenSectionRequest(source, 0));
    expect(section.pages[0]!.teachingSurface).toBe('mixed');
    expect(section.pages[0]!.casePresentation?.parts[0]?.text).toBe(fixtures[0]!.cases[0]!.situation);
  });

  it('reads v23 without adopting later case metadata or changing its interactive task', () => {
    const input = sourceInput(fixtures[0]!);
    const request = buildSpokenSectionRequest(input, 0, [], PREVIOUS_MANUSCRIPT_FIRST_SPOKEN_SECTION_POLICY);
    const section = compileSpokenSection(JSON.stringify(sectionResponse(fixtures[0]!.cases[0]!, 0)), input, 0, request);
    expect(section.pages[0]?.type).toBe('interactive');
    expect(section.pages[0]?.interactionPlan?.estimatedOperationSec).toBe(60);
    expect(section.pages[0]).not.toHaveProperty('casePresentation');
    expect(section).not.toHaveProperty('guidedTeachingPolicy');
    expect(section.units[0]?.explanationNodes?.every(node => !node.pauseAfter && !node.caseOrigin)).toBe(true);
  });

  it.each([
    PREVIOUS_GUIDED_SPOKEN_SECTION_POLICY, PREVIOUS_ILLUSTRATED_SPOKEN_SECTION_POLICY,
    PREVIOUS_CASE_STATE_SPOKEN_SECTION_POLICY, PREVIOUS_VISUAL_SPOKEN_SECTION_POLICY,
  ] as const)('replays paid %s content without synthesizing the retired closing announcement', async (policy) => {
    const fixture = fixtures[0]!, input = sourceInput(fixture);
    const blueprint = await generateSpokenTeachingBlueprint(input, 'saved-provenance', async (_request, index) => JSON.stringify(sectionResponse(fixture.cases[index]!, index)), undefined, policy);
    const speech = teachingManuscripts(blueprint).flatMap(manuscript => manuscript.segments.map(segment => segment.text));
    expect(speech).toEqual(fixture.cases.flatMap(item => [item.situation, item.question, item.explanation]));
    expect(blueprint.sections.every(section => !Object.hasOwn(section, 'guidedTeachingPolicy'))).toBe(true);
    expect(blueprint.sections.flatMap(section => section.units).flatMap(unit => unit.explanationNodes ?? [])
      .every(node => !node.id.endsWith(':teaching-case-notice'))).toBe(true);
  });

  it('preserves explicit saved speech instead of removing words that resemble the former generated announcement', () => {
    const fixture = fixtures[0]!, input = sourceInput(fixture);
    const raw = sectionResponse(fixture.cases[1]!, 1);
    raw.segments.push({ id: 'authored-statement', kind: 'condition',
      text: '本课创设或改编的案例及其中的数据、效果用于教学说明，并非真实案例记录。',
      knowledgePointIds: ['k1'], sourceRefs: [] });
    raw.pages[0]!.segmentIds.push('authored-statement');
    for (const policy of [PREVIOUS_GUIDED_SPOKEN_SECTION_POLICY, PREVIOUS_VISUAL_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY] as const) {
      const section = compileSpokenSection(JSON.stringify(raw), input, 1, buildSpokenSectionRequest(input, 1, [], policy));
      expect(section.units[0]!.explanationNodes!.map(node => node.content)).toEqual(raw.segments.map(segment => segment.text));
      expect(section).not.toHaveProperty('guidedTeachingPolicy');
    }
  });
});
