import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildSpokenSectionRequest, compileSpokenSection, generateSpokenTeachingBlueprint, spokenBlueprintIssues,
  LEGACY_SPOKEN_SECTION_POLICY, PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY, PREVIOUS_SOURCE_SPOKEN_SECTION_POLICY, PREVIOUS_COMPLETE_LECTURE_SPOKEN_SECTION_POLICY,
  PREVIOUS_ORAL_SPOKEN_SECTION_POLICY, PREVIOUS_REQUIREMENT_SPOKEN_SECTION_POLICY, PREVIOUS_REFERENCE_SPOKEN_SECTION_POLICY, PREVIOUS_SCOPED_SPOKEN_SECTION_POLICY, PREVIOUS_TEACHING_SURFACE_SPOKEN_SECTION_POLICY, PREVIOUS_GENERATION_MODE_SPOKEN_SECTION_POLICY, PREVIOUS_OPERATION_SPOKEN_SECTION_POLICY, PREVIOUS_RESPONSE_EVIDENCE_SPOKEN_SECTION_POLICY, PREVIOUS_PAGE_REFERENCE_POLICY, PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY, PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY, PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY, PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY, PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY, PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY, PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY, PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY, PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY, savedSpokenSectionPolicy } from './teaching-section-authoring';
import { adaptTeachingBlueprintResourceCapabilities, applyReviewedOutlinesToTeachingBlueprint, generateTeachingBlueprint, revalidateStoredTeachingBlueprint, teachingBlueprintToOutlines,
  validateTeachingBlueprintBudget, teachingBlueprintInputFingerprint, teachingBlueprintContentFingerprint, type TeachingBlueprintInput } from './teaching-blueprint';
import { PPT_PAGE_PLANNING_CONTRACT, PPT_PAGE_PLANNING_VERSION } from './ppt-page-planning-contract';
import { mergeSourceSequenceUses, scopeSourceSequenceContracts } from '@/lib/textbook/source-sequence-use';
import { knowledgeLectureContentBudget } from '@/lib/classroom/knowledge-lecture-budget';
import { indexGenerationReferenceDocument } from './reference-source-context';

function semanticRequest(request: ReturnType<typeof buildSpokenSectionRequest>) {
  const sent = JSON.parse(request.prompt);
  return { scope: sent.scope, learningBoundary: sent.learningBoundary, learningObjectives: sent.learningObjectives,
    teachingRequirements: sent.teachingRequirements,
    speechBudget: { targetDurationSec: sent.speechBudget.targetDurationSec, profile: sent.speechBudget.profile,
      naturalSpeed: sent.speechBudget.naturalSpeed, enforcement: sent.speechBudget.enforcement },
    classroomTimeBudget: sent.classroomTimeBudget,
    // Source21 changes the time allocation; compare source ownership and page
    // context separately from the workload-first budget tested below.
    pagePlanningContext: sent.pagePlanningContext && { teachingOrder: sent.pagePlanningContext.teachingOrder,
      projectContext: sent.pagePlanningContext.projectContext?.text ?? sent.pagePlanningContext.projectContext, courseSections: sent.pagePlanningContext.courseSections,
      previousPages: sent.pagePlanningContext.previousPages, suggestedPageRange: sent.pagePlanningContext.suggestedPageRange },
    sourceBlocks: sent.sourceBlocks, additionalSourceContext: sent.additionalSourceContext,
    additionalSources: sent.additionalSources,
    // Source adoption and page planning version remain unchanged; v12 owns
    // displayGroups/interactionPlan rather than legacy display strings.
    pagePlanningContract: { planningVersion: sent.pagePlanningContract.planningVersion } };
}

function input(): TeachingBlueprintInput {
  return { courseTitle: '分类', subject: '信息科技', grade: '高中', learningObjectives: ['理解训练与检验'],
    projectContext: '', assessmentMode: 'adaptive', generationMode: 'standard', totalDurationSec: 600,
    knowledgePoints: [{ id: 'k1', name: '训练', description: '这份上游生成解释不应成为口播依据', level: 'core', evidenceItemIds: ['e1'] },
      { id: 'k2', name: '检验', description: '', level: 'core' }],
    sectionPlans: [{ title: '训练', knowledgePointIds: ['k1'], teachingBudgetSec: 264 },
      { title: '检验', knowledgePointIds: ['k2'], teachingBudgetSec: 264 }],
    sourceEvidence: { schemaVersion: 2, version: 1, fingerprint: 'source-v1', createdAt: '', retrievalMode: 'hybrid', selections: [], mappings: [], warnings: [],
      items: [{ id: 'e1', kind: 'source-block', title: '训练', content: '摘要不能覆盖完整原文',
        source: { textbookId: 'book', textbookTitle: '教材', revisionId: 'r1', revisionVersion: 1, sectionPath: ['训练'], sourceBlockId: 'b1' },
        completeSourceBlocks: [{ sourceBlockId: 'b1', content: '训练集用于学习模型参数。' }, { sourceBlockId: 'b2', content: '教材中完整的对应案例。' }] }] } };
}

function response(index: number) {
  return JSON.stringify({ learningObjective: index === 0 ? '解释训练用途' : '解释检验用途',
    assessmentPlan: { questionTypes: ['single', 'multiple'] },
    interactionDecision: { selected: false, reason: '本节完整讲解用途与案例，独立理解检测安排在节末。' },
    segments: [{ id: 's1', kind: 'concept', text: `这是小节${index + 1}的真实完整口播。`, knowledgePointIds: [`k${index + 1}`], sourceRefs: index === 0 ? ['e1:b1'] : [] },
      { id: 's2', kind: 'example', text: '接着用完整案例继续解释。', knowledgePointIds: [`k${index + 1}`], sourceRefs: [] }],
    pages: [{ title: '用途与例子', type: 'slide', segmentIds: ['s1', 's2'],
      description: '通过用途与完整案例建立本节认识，再进入对应检验。', keyPoints: ['显示要点'],
      teachingObjective: '理解用途与案例之间的关系', estimatedTeachingWeight: 2,
      entryPoint: { kind: 'direct-explanation', object: '本节的实际用途', bridge: '通过案例建立用途' },
      resourceNeeds: [] }] });
}

function legacyResponse(index: number) {
  const raw = JSON.parse(response(index));
  raw.pages = [{ title: '用途与例子', type: 'slide', segmentIds: ['s1', 's2'],
    presentationItems: [{ text: '旧显示要点', nodeIds: ['s1'], role: 'key-point' }], resourceNeeds: [] }];
  return JSON.stringify(raw);
}

// Adopted passage from the real course where the image-enabled first draft
// retained the fish/cow story but omitted every generated-media request.
const fishCaseSource = '青蛙向池塘中的小鱼描绘它所见的“牛”这种生物，描述道：“它头上有两只角”，“有四条腿”，“在草地上吃草”，并且“身上有花斑”。然而，根据青蛙的描述，小鱼在脑海中构建的形象是一个奇特的生物，它虽然满足了这些特征，但仍然基于鱼的形态进行想象。';
function fishCaseInput(): TeachingBlueprintInput {
  const source = input();
  source.knowledgePoints = [source.knowledgePoints[0]!];
  source.sectionPlans = [{ title: '已有经验参与新信息的理解', knowledgePointIds: ['k1'], teachingBudgetSec: 528 }];
  source.sourceEvidence!.items[0]!.completeSourceBlocks = [{ sourceBlockId: 'b1', content: fishCaseSource }];
  return source;
}

describe('source-first spoken sections', () => {
  it.each([
    ['neutral', '7fbfd298d96c9e12b25a52b820bb59d8ea5ba682079746fa25185d0cfc8c8581', '2b592f8446bdb5ed8422e0f52031fd35f064765d5c4f64444b83dfd2f448beca', '19f6c5b5ef9ea95e1062cd79cab7b02edb8da0966d50d5c6ea8787ebd403f0b2', 'e1301521f0f72a5d58c3a7ddf47c1c9c40f2d39291aef7095e913d4b50f0ec70'],
    ['confirmed', 'dcf530ee3c1618534327db826f0cc08a0b0b545d49ce0171f836afbadc1d317a', '9b8a767eebcdd3182a54f5dde9d404559017814474c4b9f92b9339122859b595', '6ec929266125242003782f3fc11526ff6c4298564d60ae6f6b612fa75abedc9d', 'e1301521f0f72a5d58c3a7ddf47c1c9c40f2d39291aef7095e913d4b50f0ec70'],
    ['production-wrapper', 'feb2a8d82320c562204335ea33741469adf37c55e6e2a1906fe0ccf79e1d7e06', '52e2732ba3c6af71f64b8132b0360f70a07f922fe89d29c8921e44b3449a153a', 'be4e45574e52c211a2e1d69e1efb711b9b8bcb0f0825e07252d20b8d67f98e80', 'e1301521f0f72a5d58c3a7ddf47c1c9c40f2d39291aef7095e913d4b50f0ec70'],
    ['prior-reference', 'c3355afe60922257297782d6829c0a8eeb341c8808122c6bc5522f81e1bb230e', 'e7364683e0f53da10e733df0223c6223a694bc5398ab1bee13f1aaeda03a9b2c', 'ec127a2d6517f2e99a19b9b973c23c0469341c1340f0e3de750420ee1031f953', '1e8dceed8789a546735f2fa5e607a7dcfe6808b96378a203af06ef3d162d6920'],
  ] as const)('preserves complete source22 request and compiler receipts for %s', (kind, promptHash, fingerprint, requestHash, compiledHash) => {
    const source = input(), context = '完整教师范围与问题情境。'.repeat(24);
    if (kind === 'confirmed') {
      source.nonTextbookSourceContext = context; source.confirmedTeachingContext = context; source.teacherBrief = `${context}\n能力约束。`;
    }
    if (kind === 'production-wrapper') {
      source.nonTextbookSourceContext = `教师补充要求：${context}`; source.teacherBrief = `${context}\n能力约束。`;
    }
    const index = kind === 'prior-reference' ? 1 : 0;
    const previous = index ? [compileSpokenSection(response(0), source, 0,
      buildSpokenSectionRequest(source, 0, [], PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY))] : [];
    const archived = buildSpokenSectionRequest(source, index, previous, PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY);
    const current = buildSpokenSectionRequest(source, index, previous), raw = JSON.parse(response(index));
    if (index) raw.segments[0].knowledgePointIds = ['k2', 'k1'];
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(hash(archived.system)).toBe('ccb8659eb73d69b7eaa8dac5f046dfa9449c45b42e56665f21556856c00778f8');
    expect(hash(archived.prompt)).toBe(promptHash); expect(archived.fingerprint).toBe(fingerprint);
    expect(hash(JSON.stringify(archived))).toBe(requestHash);
    expect(hash(JSON.stringify(compileSpokenSection(JSON.stringify(raw), source, index, archived)))).toBe(compiledHash);
    expect(current.prompt).toBe(archived.prompt);
    expect(current.budgetReference).toEqual(archived.budgetReference);
    expect(compileSpokenSection(JSON.stringify(raw), source, index, current))
      .toEqual(compileSpokenSection(JSON.stringify(raw), source, index, archived));
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: archived.authoringPolicy, rawResponse: JSON.stringify(raw) } }]))
      .toBe(PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY);
  });

  it('authors the complete manuscript before its page projection in the actual source23 request without a second call', async () => {
    const source = input(), original = structuredClone(source), author = vi.fn(async (_request, index: number) => {
      const raw = JSON.parse(response(index));
      return JSON.stringify({ assessmentPlan: raw.assessmentPlan, sharedContext: {}, segments: raw.segments, pages: raw.pages });
    });
    const blueprint = await generateSpokenTeachingBlueprint(source, 'manuscript-before-page-projection', author);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    const old = buildSpokenSectionRequest(source, 0, [], PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY);
    expect(request.authoringPolicy).toBe('source-spoken-section-v23-manuscript-before-page-projection');
    expect(request.system).toContain('直接依据实际原文一次写出完整连续 segments，再按讲稿实际讲解的对象与顺序组织 pages');
    expect(request.system).toContain('讲稿实际指称或演示的每个对象都由它所属页面实现');
    expect(request.system).toContain('依次输出 assessmentPlan 与 sharedContext、完整连续 segments、最后 pages');
    expect(request.system).toContain('Page text independently and accurately distills the original material');
    expect(request.system).not.toContain('最后写连续 segments');
    expect(request.system).not.toContain('再 pages，最后连续 segments');
    expect(request.system).not.toContain('before writing the continuous manuscript');
    expect(request.system).not.toContain('先选择必要的表达与完整页面归属，再与连续讲稿同步');
    expect(request.prompt).toBe(old.prompt);
    expect(request.sourceBlocks).toEqual(old.sourceBlocks);
    expect(request.budgetReference).toEqual(old.budgetReference);
    const { createCourseOutputBudget } = await import('@/lib/openmaic/generation/course-output-budget');
    for (const options of [{}, { modelOutputWindow: 131072, thinking: { budgetTokens: 8192 } }]) {
      const budget = (value: typeof request) => createCourseOutputBudget({ resource: 'narration', ...options,
        minimumInput: value.budgetReference })(value.system, value.prompt);
      expect(budget(request)).toBeGreaterThanOrEqual(budget(old));
    }
    expect(author).toHaveBeenCalledTimes(2);
    expect(blueprint.sections.flatMap(section => section.units.flatMap(unit => unit.explanationNodes!.map(node => node.content))))
      .toEqual([0, 1].flatMap(index => JSON.parse(response(index)).segments.map((node: { text: string }) => node.text)));
    expect(blueprint.budget.totalDurationSec).toBe(600);
    expect(source).toEqual(original);
  });

  it.each([
    [PREVIOUS_GENERATION_MODE_SPOKEN_SECTION_POLICY,
      '008c47d6760acfe546e7d11de7f5a3fc2154f8fd182e1135ddb95cfe8cb98f93',
      '45108709be5a3d5fe0abb8e1a59d963d7bdb36158c167f4ac26b8c1415acadda',
      'bb23262790cb8cffac2bad1dae526c5f74767e265ad8705ca8aa883eb209a829',
      'e91bfcca2927cc486e2d1b42cadb9c13972b78899df820b4838e36b0eca6a246'],
    [PREVIOUS_OPERATION_SPOKEN_SECTION_POLICY,
      '42657d0f17b3a7763584a61b01c81ef758154c3b361c78562d2513d58d46aca7',
      '9b08228a841e33a23627ee97c458826673d493f2902fb25d3c2ae8c0be07dba9',
      '96d3e8452a5b0e58c208753ca8c4be686f71b7e9c4aa62c766bab3e3ce0f599a',
      '75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300'],
    [PREVIOUS_RESPONSE_EVIDENCE_SPOKEN_SECTION_POLICY,
      '5db721f7ee9aab5875f78e281beb255d7ad8d1a408341ddbcaf712b9504e94c4',
      '9b08228a841e33a23627ee97c458826673d493f2902fb25d3c2ae8c0be07dba9',
      'b3c66f7523d39b7b9de037d9f3d0c30aa5a5473b588cc93432cb66f3822b4f2e',
      '75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300'],
    [PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY,
      '39e6a09ba2a3bf78a7239f7ac744f697da69a7fb79f50c3986de188f244954a1',
      'a422a075b3c7a91565bc852000c89ab07ac107a2a158d7ff30d4f8c8183be0f2',
      'daa9a8d09728f70c73fd9fb3fe37c3618a85873d9d6ca60b05ce2da6c991b308',
      '75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300'],
    [PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY,
      '317a6158b55927e2bc2ccd53dde250e4a5aa9e6cfff1eaeedee367a3b2b133ad',
      '9b08228a841e33a23627ee97c458826673d493f2902fb25d3c2ae8c0be07dba9',
      'fec000f65fffba58f19d83d99d1314286af4944e5f67f87cc12cfff4935917b2',
      '75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300'],
    [PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY,
      'b8c2d93339703ec6e4d11daa4f4cac9533925c170b23bca325d7ea224cb39f01',
      '9b08228a841e33a23627ee97c458826673d493f2902fb25d3c2ae8c0be07dba9',
      '41b1ce7b8e392f4b449928aa4de1189d17a6911ceca1516e366d962a087a1823',
      '75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300'],
    [PREVIOUS_PAGE_REFERENCE_POLICY,
      '9c7443851a3f069f7fd8b5c7a07d7a080d32b4cb88e6897e36c3c801480c76fa',
      '9b08228a841e33a23627ee97c458826673d493f2902fb25d3c2ae8c0be07dba9',
      'f549411eada0014e7bd0eaf7c902a3ad884ae17616cfa8c06543374f676abf07',
      '75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300'],
  ] as const)('preserves archived request and compiler receipts for %s', (policy, systemHash, promptHash, fingerprint, compiledHash) => {
    const request = buildSpokenSectionRequest(input(), 0, [], policy);
    const compiled = compileSpokenSection(response(0), input(), 0, request);
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(hash(request.system)).toBe(systemHash);
    expect(hash(request.prompt)).toBe(promptHash);
    expect(request.fingerprint).toBe(fingerprint);
    expect(hash(JSON.stringify(compiled))).toBe(compiledHash);
    if (policy === PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY) {
      expect(hash(JSON.stringify(request))).toBe('36f3bde1b4f4742cd6e8b3e8583c0482ab3487f2e844f17d2ffc467a447f92e9');
    }
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: policy, rawResponse: response(0) } }])).toBe(policy);
    if (policy !== PREVIOUS_RESPONSE_EVIDENCE_SPOKEN_SECTION_POLICY && policy !== PREVIOUS_PAGE_REFERENCE_POLICY && policy !== PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY && policy !== PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY && policy !== PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY) expect(request.system).not.toContain('responseInputs');
    if (policy === PREVIOUS_RESPONSE_EVIDENCE_SPOKEN_SECTION_POLICY) expect(request.system).not.toContain('逐页相同的可见对象与讲解归属');
  });

  it('keeps source-required student reasoning in the first request, real targets, confirmation and saved replay', async () => {
    const source = input();
    const adoptedTask = '根据是否存在其他有目的主体、行动是否影响后续状态判断主导类别。类别可能嵌套，不要求唯一标签；请写清判断依据和推理链。';
    source.sourceEvidence!.items[0]!.completeSourceBlocks![0]!.content = adoptedTask;
    const raw = JSON.parse(response(0));
    raw.interactionDecision = { selected: true, reason: '让学生依据两个结构属性给出判断与理由' };
    const responseInputs = [{ id: 'reason-1', targetId: 'reason-input-1', answerForm: '主导类别加开放文字依据，也可说明嵌套关系',
      prompt: '说明是否存在其他主体、是否影响后续状态，以及你的判断依据' }];
    raw.pages[0] = { ...raw.pages[0], type: 'interactive',
      learningTask: { learnerAction: adoptedTask, newContribution: '提交自己的结构依据', reasoningFocus: '依据结构判断而非背诵标签',
        caseUse: 'independent', changedConditions: [], preservedConditions: ['多类可以嵌套'] },
      widgetType: 'game', widgetOutline: { gameType: 'quiz', task: adoptedTask,
        steps: ['观察任务结构', '写出主导类别和自己的依据', '提交并查看针对依据的反馈'], responseInputs,
        successCriteria: ['提交主导类别与学生自己的推理依据并显示反馈，不要求唯一标签或全部答对'] },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['case-1'],
        stages: [{ id: 'explain', targetIds: ['case-1'], segmentIds: ['s2'], operation: '写出主导类别与判断依据后提交',
          responseEvidenceIds: ['reason-1'], feedback: '依据两个结构属性解释不同合理层级的判断，保留学生原作答',
          completion: '提交并保存 reason-1 对应的学生真实输入，显示反馈；不要求唯一标签答对' }], estimatedOperationSec: 80 } };
    const originalRaw = JSON.stringify(raw);
    const author = vi.fn(async (_request, index: number) => index === 0 ? originalRaw : response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'source-task-v13', author);
    const firstRequest = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    expect(firstRequest.authoringPolicy).toBe(SPOKEN_SECTION_POLICY);
    expect(JSON.parse(firstRequest.prompt).sourceBlocks[0].text).toBe(adoptedTask);
    expect(firstRequest.system).toContain('learningTask、steps、widgetOutline 和 interactionPlan 保留实际采用任务的全部情境、数量、允许回答形式和完成条件');
    expect(firstRequest.system).toContain('需要写出或提交的推理在 widgetOutline.responseInputs 中声明实际输入，不用选择标签后阅读系统解析代替');
    expect(firstRequest.system).toContain('输入注册表只放在本页 widgetOutline.responseInputs 内');
    expect(firstRequest.system).toContain('interactionPlan.stages.responseEvidenceIds 只引用本页 responseInputs.id');
    expect(firstRequest.system).toContain('完成事件 payload.responses 中保存当前真实输入');
    expect(firstRequest.system).toContain('不能改成唯一标签答对或全部答对才完成');
    expect(firstRequest.system).toContain('原任务与本节确认能力均没有这种要求时，不额外增加文字作答');
    expect(firstRequest.system).toContain('不用固定措辞、关键词命中或字数阈值');
    const page = blueprint.sections[0]!.pages[0]!;
    expect(page.widgetOutline!.responseInputs).toEqual(responseInputs);
    expect(page.interactionPlan!.stages[0]).toMatchObject({ responseEvidenceIds: ['reason-1'],
      targetIds: ['case-1', 'reason-input-1'], segmentIds: ['teaching-section-1:s2'] });
    expect(page.interactionPlan!.initialVisibleTargetIds).toEqual(['case-1']);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.widgetOutline!.responseInputs).toEqual(responseInputs);
    expect(outlines[0]!.interactionPlan).toEqual(page.interactionPlan);
    expect(outlines[0]!.teachingBrief!.interactionPlan).toEqual(page.interactionPlan);
    const { generateOpenMaicBaselineContent } = await import('@/lib/openmaic/generation/openmaic-baseline');
    const contentAuthor = vi.fn(async () => '<!doctype html><html><body><textarea id="reason-input-1"></textarea></body></html>');
    await generateOpenMaicBaselineContent(outlines[0]!, contentAuthor);
    expect(contentAuthor).toHaveBeenCalledOnce();
    const [, contentPrompt] = contentAuthor.mock.calls[0] as unknown as [string, string];
    const adoptedWidget = contentPrompt.split('## Adopted task (authoritative)')[1]!.split('## Teaching and operation plan')[0]!.trim();
    const adoptedPlan = contentPrompt.split('## Teaching and operation plan')[1]!.split('## Description and source-grounded key points')[0]!.trim();
    expect(JSON.parse(adoptedWidget)).toEqual(raw.pages[0].widgetOutline);
    expect(JSON.parse(adoptedPlan)).toEqual(page.interactionPlan);
    const reviewed = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    const replay = revalidateStoredTeachingBlueprint(JSON.parse(JSON.stringify(reviewed)), source);
    expect(replay.issues).toEqual([]);
    expect(teachingBlueprintToOutlines(replay.blueprint!, '中文')[0]!.interactionPlan).toEqual(page.interactionPlan);
    expect(replay.blueprint!.sections[0]!.pages[0]!.widgetOutline).toEqual(raw.pages[0].widgetOutline);
    expect(replay.blueprint!.sections[1]!.pages[0]).not.toHaveProperty('interactionPlan');
    expect(replay.blueprint!.sections[1]!.pages[0]).not.toHaveProperty('widgetOutline');
    expect(blueprint.sections[0]!.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    expect(JSON.stringify(raw)).toBe(originalRaw);
    expect(author).toHaveBeenCalledTimes(2);
    const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_OPERATION_SPOKEN_SECTION_POLICY);
    expect(firstRequest.fingerprint).not.toBe(archived.fingerprint);
    expect(archived.system).not.toContain('responseInputs');
    const old = compileSpokenSection(originalRaw, source, 0, archived);
    expect(old.pages[0]!.interactionPlan!.stages[0]).not.toHaveProperty('responseEvidenceIds');
    expect(old.pages[0]!.interactionPlan!.stages[0]!.targetIds).toEqual(['case-1']);
    expect(old.pages[0]!.interactionPlan!.initialVisibleTargetIds).toEqual(['case-1']);
    const savedV13 = buildSpokenSectionRequest(source, 0, [], PREVIOUS_RESPONSE_EVIDENCE_SPOKEN_SECTION_POLICY);
    expect(compileSpokenSection(originalRaw, source, 0, savedV13)).toEqual(
      compileSpokenSection(originalRaw, source, 0, buildSpokenSectionRequest(source, 0, [], PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY)));
    expect(savedV13.system).not.toContain('逐页相同的可见对象与讲解归属');
  });

  it('jointly plans page-owned visible references and preserves each independent question through confirmation', async () => {
    const source = input(), raw = JSON.parse(response(0));
    const rows = [{ label: '其他主体', content: '结果是否还取决于另一个有目的主体的选择？' },
      { label: '后续状态', content: '本次行动会不会改写下一轮状态？' },
      { label: '评价时点', content: '最终评价在单次输出后得到，还是在一串动作后得到？' }];
    const displayGroups = [{ kind: 'labeled-rows', rows }];
    raw.pages[0].displayGroups = displayGroups;
    raw.pages[0].visualRelationship = { kind: 'process', description: '两问判断树只表达主体和后续状态',
      diagram: { topology: 'graph', nodes: [{ id: 'agent', label: rows[0]!.content }, { id: 'state', label: rows[1]!.content }],
        edges: [{ from: 'agent', to: 'state', label: '没有其他主体时再问' }] } };
    raw.segments[0].text = '看本页三个独立自问，依次看其他主体、后续状态和评价时点。两问判断树只表达前两项，第三个问题仍在同页条目中。';
    const author = vi.fn(async (_request, index: number) => index === 0 ? JSON.stringify(raw) : response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'page-owned-v14', author);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    expect(request.authoringPolicy).toBe(SPOKEN_SECTION_POLICY);
    expect(request.system).toContain('逐页相同的可见对象与讲解归属');
    expect(request.system).toContain('多个独立自问、条件或判据各写为独立条目');
    expect(request.system).toContain('不能替代未表示的额外判别维度或第三个问题');
    expect(request.system).toContain('本页须实际拥有内容对应的 displayGroups comparison');
    expect(request.system).toContain('其他页的表或关系不能代替本页必需观察材料');
    expect(request.system).toContain('不能默许内容生成时因已有关系图而省略其余条目');
    expect(request.system).toContain('指称条目或步骤时，保留相同对象、数量与顺序');
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.displayGroups).toEqual(displayGroups);
    expect(outlines[0]!.keyPoints).toEqual(rows.map(row => `${row.label}：${row.content}`));
    expect(outlines[0]!.teachingBrief!.teachingPlan!.displayGroups).toEqual(displayGroups);
    const reviewed = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    expect(reviewed.sections[0]!.pages[0]!.displayGroups).toEqual(displayGroups);
    expect(reviewed.sections[0]!.units[0]!.explanationNodes![0]!.content).toBe(raw.segments[0].text);
    expect(author).toHaveBeenCalledTimes(2);
  });

  it.each([PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY] as const)('uses page responsibility and task handoff in the actual %s call while v14 keeps its original ending contract', async (policy) => {
    const source = input(), originalResponses = [response(0), response(1)];
    const author = vi.fn(async (_request, index: number) => originalResponses[index]!);
    const blueprint = await generateSpokenTeachingBlueprint(source, 'page-roles', author, undefined, policy);
    const request = author.mock.calls[1]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    expect(JSON.parse(request.prompt).position).toEqual({ index: 1, count: 2 });
    expect(request.authoringPolicy).toBe(policy);
    expect(request.system).toContain(policy === SPOKEN_SECTION_POLICY
      ? '先共同统一本节概念边界、解释主线、讲授与操作职责和时间'
      : '先按实际内容确定讲授页、综合比较页与学生操作页各自的可见对象和讲解职责');
    expect(request.system).toContain('结尾由当前页面职责决定，最后一页是学生操作页就交接操作');
    expect(request.system).toContain('小节处于全课最后的位置，不触发额外全课复盘');
    expect(request.system).toContain('interactive 页的全部讲稿段落只解释当前可见任务所必需的前提、情境与第一步操作');
    expect(request.system).toContain('不承载与当前任务无关的全节知识回述');
    expect(request.system).toContain('需要完整综合讲解的内容由已安排的可见讲授或比较 slide 承担');
    expect(request.system).not.toContain('最后小节才可收束全课');
    expect(request.system).toContain('End according to the current page responsibility');
    expect(request.system).toContain(policy === SPOKEN_SECTION_POLICY
      ? 'Preserve complete required reasoning and cases on their actual teaching pages'
      : 'do not delete required reasoning or cases');
    expect(request.system).not.toContain('Close with the understanding actually visible on the current page');
    const v14 = buildSpokenSectionRequest(source, 1, [blueprint.sections[0]!], PREVIOUS_PAGE_REFERENCE_POLICY);
    expect(v14.system).toContain('最后小节才可收束全课');
    expect(v14.system).toContain('Close with the understanding actually visible on the current page');
    expect(v14.system).not.toContain('先按实际内容确定讲授页、综合比较页与学生操作页各自的可见对象和讲解职责');
    expect(request.fingerprint).not.toBe(v14.fingerprint);
    expect(buildSpokenSectionRequest(source, 1, [blueprint.sections[0]!], PREVIOUS_PAGE_REFERENCE_POLICY)).toEqual(v14);
    expect(blueprint.sections.flatMap(section => section.units.flatMap(unit => unit.explanationNodes!.map(node => node.content))))
      .toEqual(originalResponses.flatMap(raw => JSON.parse(raw).segments.map((segment: { text: string }) => segment.text)));
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('sends scoped propositions, actual native space and a nested response registry in the first source16 production request', async () => {
    const author = vi.fn(async (_request, index: number) => response(index));
    await generateSpokenTeachingBlueprint(input(), 'source16-first-call', author, undefined, PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    expect(request.authoringPolicy).toBe('source-spoken-section-v16-scoped-display-and-input-schema');
    expect(request.system).toContain('完整命题的主语、判断对象与任务范围、作用方向、量词、否定和必要条件');
    expect(request.system).toContain('跨页 displayGroups 与 segments 沿用同一对象边界');
    expect(request.system).toContain('不能把针对整体任务的结论套到某个局部判断');
    expect(request.system).toContain('完整 graph 需要同页时必须一起计量');
    expect(request.system).toContain('正文采用可读的 16–18px 字号');
    expect(request.system).toContain('正文在标题实际高度之后再留 8');
    expect(request.system).toContain('将实际上屏的完整正文');
    expect(request.system).toContain('不自行增加全对、重试次数或其他门槛');
    const sample = JSON.parse(request.system.split('嵌套 JSON 结构示例为 ')[1]!.split('。示例仅说明字段归属')[0]!);
    expect(sample.widgetOutline.responseInputs).toEqual([{ id: 'reason-1', targetId: 'reason-input-1',
      answerForm: '开放文字或原任务允许的结构化依据', prompt: '说明当前判断的依据' }]);
    expect(sample.interactionPlan.stages[0].responseEvidenceIds).toEqual(sample.widgetOutline.responseInputs.map((entry: { id: string }) => entry.id));
    expect(sample.interactionPlan.stages[0].targetIds).toContain(sample.widgetOutline.responseInputs[0].targetId);
    expect(sample).not.toHaveProperty('responseInputs');
    expect(sample).not.toHaveProperty('widgetOutlineResponseInputs');
    const archived = buildSpokenSectionRequest(input(), 0, [], PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY);
    expect(request.prompt).toBe(archived.prompt);
    expect(request.fingerprint).not.toBe(archived.fingerprint);
    expect(archived.system).not.toContain('嵌套 JSON 结构示例');
    expect(archived.system).not.toContain('完整命题的主语、判断对象与任务范围');
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('uses one authoritative visible plan and complete typed display examples in the actual source17 request', async () => {
    const source = input();
    const mixedContext = '教师确认的顺序；原文引用 e1:b1：训练集用于学习模型参数。';
    source.confirmedTeachingContext = mixedContext;
    source.nonTextbookSourceContext = mixedContext;
    const original = structuredClone(source);
    const author = vi.fn(async (_request, index: number) => response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'authoritative-visible-plan-v17', author, undefined, PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    const sent = JSON.parse(request.prompt);
    expect(request.authoringPolicy).toBe('source-spoken-section-v17-authoritative-visible-plan');
    expect(sent.additionalSourceContext).toBe(mixedContext);
    expect(sent.confirmedTeachingContext).toBe(mixedContext);
    expect(sent.sourceContextContract.identicalContext).toMatchObject({ field: 'additionalSourceContext',
      sameContentAs: 'confirmedTeachingContext' });
    expect(sent.pagePlanningContract).toMatchObject({ authority: 'pages.displayGroups/visualRelationship/interactionPlan',
      renderedAuthority: ['displayGroups', 'visualRelationship', 'interactionPlan'], planningMetadata: expect.arrayContaining(['description']) });
    expect(request.system).toContain('先把跨页共同的对象边界和条件写入已有 sharedContext.conceptBoundaries');
    expect(request.system).toContain('不能只把限定写在 description');
    expect(request.system).toContain('只有“表中可见”等标签、description 或教师要求“应有表”不构成这张表');
    expect(request.system).toContain('可依据准确知识规划定性比较并明确这是定性说明，不捏造数值');
    expect(request.system).toContain('混合上下文中身份明确的真实原文引用，负责事实');
    expect(request.system).not.toContain('additionalSourceContext 保存本次采用的非教材参考资料与确认要求');
    expect(request.system).not.toContain('原文供给合同：');
    const examples = JSON.parse(request.system.split('三种 displayGroups 的完整中性 JSON 示例为 ')[1]!.split('。示例只说明字段结构')[0]!);
    expect(examples.map((group: { kind: string }) => group.kind)).toEqual(['statement', 'labeled-rows', 'comparison']);
    expect(examples[1].rows).toHaveLength(2);
    expect(examples[2].rows.every((row: { values: string[] }) => row.values.length === examples[2].subjects.length)).toBe(true);
    const prior = buildSpokenSectionRequest(source, 0, [], PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY);
    expect(request.budgetReference).toEqual({ system: prior.system, prompt: prior.prompt });
    expect(prior).not.toHaveProperty('budgetReference');
    expect(request.prompt).not.toContain('budgetReference');
    expect(sent.sourceBlocks).toEqual(JSON.parse(prior.prompt).sourceBlocks);
    expect(sent.additionalSources).toEqual(JSON.parse(prior.prompt).additionalSources);
    expect(source).toEqual(original);
    expect(blueprint.sections.flatMap(section => section.units.flatMap(unit => unit.explanationNodes!.map(node => node.content))))
      .toEqual([response(0), response(1)].flatMap(raw => JSON.parse(raw).segments.map((segment: { text: string }) => segment.text)));
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('restores confirmed mastery and objective associations only in the actual source18 scope without promoting generated facts', async () => {
    const source = input();
    source.learningObjectives = ['解释训练用途', '初步区分观察依据与解释推论', '解释检验用途'];
    source.knowledgePoints = [
      { ...source.knowledgePoints[0]!,
        masteryBoundary: '能解释训练用途，并指出给定观察支持的结论与需要进一步推论的部分。',
        objectiveIndexes: [0, 1], keyInfo: '生成的描述不能充当事实', description: '生成的解释不应作为原文' },
      { ...source.knowledgePoints[1]!, objectiveIndexes: [2], masteryBoundary: '解释检验用途' },
    ];
    const original = structuredClone(source), author = vi.fn(async (_request, index: number) => response(index));
    await generateSpokenTeachingBlueprint(source, 'confirmed-learning-boundaries-v18', author, undefined, PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    const sent = JSON.parse(request.prompt), previous = buildSpokenSectionRequest(source, 0, [], PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY);
    expect(request.authoringPolicy).toBe('source-spoken-section-v18-confirmed-learning-boundaries');
    expect(sent.scope.role).toBe('确认的讲授范围与预期能力，不是事实依据或现成讲稿');
    expect(sent.scope.knowledgePoints).toEqual([{ id: 'k1', name: '训练',
      masteryBoundary: source.knowledgePoints[0].masteryBoundary, objectiveIndexes: [0, 1],
      learningObjectiveTargets: [{ index: 0, text: source.learningObjectives[0] }, { index: 1, text: source.learningObjectives[1] }] }]);
    expect(sent.learningObjectives).toEqual(source.learningObjectives);
    expect(request.prompt).not.toContain('生成的描述不能充当事实');
    expect(request.prompt).not.toContain('生成的解释不应作为原文');
    expect(JSON.parse(previous.prompt).scope.knowledgePoints).toEqual([{ id: 'k1', name: '训练' }]);
    expect(request.system).toBe(previous.system);
    expect(request.fingerprint).not.toBe(previous.fingerprint);
    expect(request.budgetReference).toEqual(previous.budgetReference);
    expect(request.budgetReference).toEqual((({ system, prompt }) => ({ system, prompt }))(
      buildSpokenSectionRequest(source, 0, [], PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY)));
    expect(sent.sourceBlocks).toEqual(JSON.parse(previous.prompt).sourceBlocks);
    expect(compileSpokenSection(response(0), source, 0, request)).toEqual(compileSpokenSection(response(0), source, 0, previous));
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: previous.authoringPolicy, rawResponse: response(0) } }], SPOKEN_SECTION_POLICY))
      .toBe(PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY);
    expect(source).toEqual(original);
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('keeps only valid zero-based objective associations without inventing missing mastery targets or mutating input', () => {
    const source = input();
    source.knowledgePoints = source.knowledgePoints.map((point, index) => index === 0
      ? { ...point, objectiveIndexes: [9, -1, 0.5, 0], masteryBoundary: '' } : point);
    const original = structuredClone(source), sent = JSON.parse(buildSpokenSectionRequest(source, 0).prompt);
    expect(sent.scope.knowledgePoints[0]).toMatchObject({ masteryBoundary: '', objectiveIndexes: [0],
      learningObjectiveTargets: [{ index: 0, text: source.learningObjectives[0] }] });
    const missing = JSON.parse(buildSpokenSectionRequest(source, 1).prompt).scope.knowledgePoints[0];
    expect(missing).not.toHaveProperty('masteryBoundary');
    expect(missing).not.toHaveProperty('objectiveIndexes');
    expect(missing).not.toHaveProperty('learningObjectiveTargets');
    expect(source).toEqual(original);
  });

  it.each(['oral', 'captured'] as const)('keeps the adopted %s explanation mode in the task and canonical speech without inventing inputs', (mode) => {
    const source = input(), raw = JSON.parse(response(0));
    const oral = mode === 'oral';
    const task = oral ? '选择后在课堂口头说明你依据的标准，系统只记录选择，不采集口头解释。'
      : '选择后在依据框输入判断标准，提交并保存自己的开放依据。';
    raw.segments[1].text = task;
    const responseInputs = [{ id: 'reason', targetId: 'reason-input', answerForm: '开放文字依据', prompt: '说明判断标准' }];
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: task },
      widgetType: 'game', widgetOutline: { gameType: 'quiz', task, steps: [task], ...(oral ? {} : { responseInputs }) },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['case'], estimatedOperationSec: 60,
        stages: [{ id: 'explain', segmentIds: ['s2'], targetIds: ['case'], operation: task, feedback: '显示选择反馈',
          completion: oral ? '提交选择并阅读反馈，口头解释由课堂交流承担' : '提交并保留学生依据后显示反馈',
          ...(oral ? {} : { responseEvidenceIds: ['reason'] }) }] } };
    const request = buildSpokenSectionRequest(source, 0);
    expect(request.system).toContain('在已有 learningTask、steps 与讲稿中一致说明，这是课堂口头自述还是需要系统采集的回答');
    expect(request.system).toContain('不宣称系统已记录或已检验其解释');
    expect(request.system).toContain('实际要记录、提交或保留开放依据的任务必须提供真实输入');
    const page = compileSpokenSection(JSON.stringify(raw), source, 0, request).pages[0]!;
    expect(page.learningTask!.learnerAction).toBe(task);
    expect(page.widgetOutline!.task).toBe(task);
    expect(page.widgetOutline!.responseInputs).toEqual(oral ? undefined : responseInputs);
    expect(page.interactionPlan!.stages[0]!.responseEvidenceIds).toEqual(oral ? undefined : ['reason']);
  });

  it('rejects cross-page evidence references while preserving saved v12 task compilation', () => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: '写出自己的依据' },
      widgetType: 'game', widgetOutline: { gameType: 'quiz', responseInputs: [{ id: 'owned', targetId: 'own-input', answerForm: '开放文字', prompt: '说明依据' }] },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['case'],
        stages: [{ id: 'explain', segmentIds: ['s1'], targetIds: ['case'], responseEvidenceIds: ['another-page-input'],
          operation: '写出依据', feedback: '显示依据反馈', completion: '提交学生依据并显示反馈' }], estimatedOperationSec: 60 } };
    const originalRaw = JSON.stringify(raw);
    expect(() => compileSpokenSection(originalRaw, source, 0, buildSpokenSectionRequest(source, 0))).toThrow('学生证据引用超出本页实际输入');
    const oldRequest = buildSpokenSectionRequest(source, 0, [], PREVIOUS_OPERATION_SPOKEN_SECTION_POLICY);
    expect(compileSpokenSection(originalRaw, source, 0, oldRequest).pages[0]!.interactionPlan!.stages[0]).not.toHaveProperty('responseEvidenceIds');
    expect(JSON.stringify(raw)).toBe(originalRaw);
  });

  it.each(([PREVIOUS_PAGE_REFERENCE_POLICY, PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY, PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY, PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY, PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY] as const).flatMap(policy => [false, true].flatMap(dual => ['responseInputs', 'widgetOutlineResponseInputs', 'both'].map(alias => ({policy, dual, alias})))))('normalizes complete page-level response aliases into the sole widget authority ($policy, dual=$dual, alias=$alias)', ({policy, dual, alias}) => {
    const source = input(), raw = JSON.parse(response(0));
    const responseInputs = [{ id: 'reason-1', targetId: 'reason-1-input', answerForm: '开放文字', prompt: '说明第一题依据' },
      { id: 'reason-2', targetId: 'reason-2-input', answerForm: '文本或结构化推理', prompt: '说明第二题依据' }];
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: '提交两题的真实判断依据' },
      ...(alias !== 'widgetOutlineResponseInputs' ? { responseInputs } : {}),
      ...(alias !== 'responseInputs' ? { widgetOutlineResponseInputs: responseInputs } : {}),
      widgetType: 'game', widgetOutline: { gameType: 'quiz', task: '提交两题的真实判断依据',
        ...(dual ? { responseInputs: responseInputs.map(({ id, targetId, answerForm, prompt }) => ({ prompt, answerForm, targetId, id })) } : {}) },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['cases'], estimatedOperationSec: 80,
        stages: [{ id: 'explain', segmentIds: ['s2'], targetIds: ['cases'], responseEvidenceIds: ['reason-1', 'reason-2'],
          operation: '输入两题依据', feedback: '显示标准与学生原输入', completion: '提交并保留两题依据后显示反馈' }] } };
    const originalRaw = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 0, [], policy);
    const section = compileSpokenSection(originalRaw, source, 0, request), page = section.pages[0]!;
    expect(page).not.toHaveProperty('responseInputs');
    expect(page).not.toHaveProperty('widgetOutlineResponseInputs');
    expect(page.widgetOutline!.responseInputs).toEqual(responseInputs);
    expect(page.interactionPlan!.stages[0]).toMatchObject({ responseEvidenceIds: ['reason-1', 'reason-2'],
      targetIds: ['cases', 'reason-1-input', 'reason-2-input'] });
    const canonical = JSON.parse(originalRaw);
    delete canonical.pages[0].responseInputs;
    delete canonical.pages[0].widgetOutlineResponseInputs;
    canonical.pages[0].widgetOutline.responseInputs = responseInputs;
    expect(page).toEqual(compileSpokenSection(JSON.stringify(canonical), source, 0, request).pages[0]);
    expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('页级 responseInputs 已归一到唯一'));
    const oldRequest = buildSpokenSectionRequest(source, 0, [], PREVIOUS_RESPONSE_EVIDENCE_SPOKEN_SECTION_POLICY);
    if (dual) {
      const legacyPage = compileSpokenSection(originalRaw, source, 0, oldRequest).pages[0]!;
      expect(legacyPage).toEqual(compileSpokenSection(JSON.stringify(canonical), source, 0, oldRequest).pages[0]);
      expect(legacyPage.interactionPlan!.stages).toEqual(page.interactionPlan!.stages);
      if (policy === SPOKEN_SECTION_POLICY) {
        expect(legacyPage.interactionPlan!.initialVisibleTargetIds).toEqual(['cases', 'reason-1-input', 'reason-2-input']);
        expect(page.interactionPlan!.initialVisibleTargetIds).toEqual(['cases']);
      } else expect(legacyPage).toEqual(page);
    }
    else expect(() => compileSpokenSection(originalRaw, source, 0, oldRequest)).toThrow('学生证据引用超出本页实际输入');
    expect(JSON.stringify(raw)).toBe(originalRaw);
  });

  it.each(['conflict', 'unknown-reference', 'incomplete-alias', 'named-alias-conflict', 'named-alias-incomplete'] as const)('rejects conflicting or unexecutable v14 input aliases (%s)', (failure) => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: '提交真实依据' },
      responseInputs: [{ id: 'reason', targetId: 'reason-input', answerForm: '开放文字', prompt: '说明依据' }],
      widgetType: 'game', widgetOutline: { gameType: 'quiz', task: '提交真实依据' },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['case'], estimatedOperationSec: 60,
        stages: [{ id: 'explain', segmentIds: ['s1'], targetIds: ['case'], responseEvidenceIds: ['reason'],
          operation: '输入依据', feedback: '显示反馈', completion: '提交并保存依据后反馈' }] } };
    if (failure === 'conflict') raw.pages[0].widgetOutline.responseInputs = [{ ...raw.pages[0].responseInputs[0], targetId: 'other-input' }];
    if (failure === 'named-alias-conflict') {
      raw.pages[0].widgetOutline.responseInputs = raw.pages[0].responseInputs;
      raw.pages[0].widgetOutlineResponseInputs = [{ ...raw.pages[0].responseInputs[0], prompt: '另一个任务要求' }];
    }
    if (failure === 'named-alias-incomplete') raw.pages[0].widgetOutlineResponseInputs = [{ id: 'reason' }];
    if (failure === 'unknown-reference') raw.pages[0].interactionPlan.stages[0].responseEvidenceIds.push('real-unknown-input');
    if (failure === 'incomplete-alias') delete raw.pages[0].responseInputs[0].answerForm;
    const originalRaw = JSON.stringify(raw);
    const expected = failure === 'conflict' || failure === 'named-alias-conflict' ? '学生证据输入声明冲突' : failure === 'unknown-reference'
      ? '学生证据引用超出本页实际输入' : '页级学生证据输入别名必须是完整输入声明';
    expect(() => compileSpokenSection(originalRaw, source, 0, buildSpokenSectionRequest(source, 0))).toThrow(expected);
    expect(JSON.stringify(raw)).toBe(originalRaw);
  });

  it('keeps later operation evidence in real DOM targets without forcing it into the initial teaching view', async () => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: '先观察情境，再写出自己的判断依据' },
      widgetType: 'game', widgetOutline: { gameType: 'quiz', responseInputs: [
        { id: 'reason', targetId: 'reason-input', answerForm: '开放文字依据', prompt: '说明你的判断依据' },
      ] },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['case'],
        stages: [{ id: 'observe', segmentIds: ['s1', 's2'], targetIds: ['case'],
          operation: '观察情境', feedback: '呈现情境内容', completion: '进入依据作答' },
        { id: 'explain', segmentIds: [], targetIds: ['response-panel'], responseEvidenceIds: ['reason'],
          operation: '打开作答区并提交自己的依据', feedback: '显示针对依据的反馈', completion: '保存学生依据并显示反馈' }],
        estimatedOperationSec: 60 } };
    const page = compileSpokenSection(JSON.stringify(raw), source, 0, buildSpokenSectionRequest(source, 0)).pages[0]!;
    expect(page.interactionPlan!.initialVisibleTargetIds).toEqual(['case']);
    expect(page.interactionPlan!.stages[1]).toMatchObject({ segmentIds: [], responseEvidenceIds: ['reason'],
      targetIds: ['response-panel', 'reason-input'] });
    const html = `<!doctype html><html><body><section id="case">先观察情境</section>
      <section id="response-panel" hidden><textarea id="reason-input"></textarea></section>
      <button id="open">写出依据</button><button id="submit">提交</button><button id="reset">重置</button>
      <script>document.addEventListener('DOMContentLoaded', () => {
        const panel = document.getElementById('response-panel');
        const input = document.getElementById('reason-input');
        document.getElementById('open').addEventListener('click', () => { panel.hidden = false; });
        document.getElementById('submit').addEventListener('click', () => {
          if (input.value.trim()) window.__maicActivity.complete({responses: {reason: input.value}});
        });
        document.getElementById('reset').addEventListener('click', () => {
          input.value = ''; panel.hidden = true; window.__maicActivity.reset();
        });
        window.__maicActivity.ready();
      });</script></body></html>`;
    const { findInteractiveRuntimeContractIssues } = await import('@/lib/openmaic/generation/interactive-quality');
    expect(findInteractiveRuntimeContractIssues(html, { requireReady: true, requiredTargetIds: [
      ...page.interactionPlan!.initialVisibleTargetIds, ...page.interactionPlan!.stages.flatMap(stage => stage.targetIds),
    ] })).toEqual([]);
  });

  it('keeps source18 request bytes and compiler behavior while source19 preserves explicit initial visibility', async () => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], type: 'interactive',
      learningTask: { learnerAction: '选择当前情境，提交后查看反馈' }, widgetType: 'game',
      widgetOutline: { gameType: 'quiz', responseInputs: [
        { id: 'answer', targetId: 'choice-input', answerForm: '单选', prompt: '选择判断' },
      ] },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['question', 'choice-input'],
        stages: [{ id: 'operate', segmentIds: ['s1', 's2'], targetIds: ['question', 'choice-input', 'feedback'],
          responseEvidenceIds: ['answer'], operation: '选择并提交', feedback: '提交后显示反馈',
          completion: '提交选择并查看反馈' }], estimatedOperationSec: 30 } };
    const oldRequest = buildSpokenSectionRequest(source, 0, [], PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY);
    const current = buildSpokenSectionRequest(source, 0, [], PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY);
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(hash(oldRequest.system)).toBe('39e6a09ba2a3bf78a7239f7ac744f697da69a7fb79f50c3986de188f244954a1');
    expect(hash(oldRequest.prompt)).toBe('a422a075b3c7a91565bc852000c89ab07ac107a2a158d7ff30d4f8c8183be0f2');
    expect(hash(JSON.stringify(compileSpokenSection(response(0), source, 0, oldRequest))))
      .toBe('75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300');
    expect(current.system).toBe(oldRequest.system);
    expect(current.prompt).toBe(oldRequest.prompt);
    expect(current.budgetReference).toEqual(oldRequest.budgetReference);
    expect(current.fingerprint).not.toBe(oldRequest.fingerprint);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: oldRequest.authoringPolicy, rawResponse: JSON.stringify(raw) } }]))
      .toBe(PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY);
    const oldPage = compileSpokenSection(JSON.stringify(raw), source, 0, oldRequest).pages[0]!;
    const page = compileSpokenSection(JSON.stringify(raw), source, 0, current).pages[0]!;
    expect(oldPage.interactionPlan!.initialVisibleTargetIds).toEqual(['question', 'choice-input', 'feedback']);
    expect(page.interactionPlan!.initialVisibleTargetIds).toEqual(['question', 'choice-input']);
    expect(page.interactionPlan!.stages).toEqual(oldPage.interactionPlan!.stages);
    expect(page.interactionPlan!.stages[0]!.targetIds).toEqual(['question', 'choice-input', 'feedback']);
    const html = `<!doctype html><html><body><p id="question">当前情境</p>
      <select id="choice-input"><option>甲</option><option>乙</option></select>
      <div id="feedback" hidden></div><button id="submit">提交</button><button id="reset">重置</button>
      <script>document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('submit').addEventListener('click', () => {
          document.getElementById('feedback').hidden = false;
          window.__maicActivity.complete({ responses: { answer: document.getElementById('choice-input').value } });
        });
        document.getElementById('reset').addEventListener('click', () => {
          document.getElementById('feedback').hidden = true; window.__maicActivity.reset();
        }); window.__maicActivity.ready();
      });</script></body></html>`;
    const { findInteractiveRuntimeContractIssues } = await import('@/lib/openmaic/generation/interactive-quality');
    const requiredTargetIds = page.interactionPlan!.stages.flatMap(stage => stage.targetIds);
    expect(findInteractiveRuntimeContractIssues(html, { requireReady: true, requiredTargetIds })).toEqual([]);
    expect(findInteractiveRuntimeContractIssues(html.replace('id="feedback"', 'id="wrong"'),
      { requireReady: true, requiredTargetIds })).toContainEqual(expect.stringContaining('feedback'));
  });

  it('keeps source19 request bytes, budget reference, allocation and valid compilation exact under source20', async () => {
    const source = input();
    const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY);
    const current = buildSpokenSectionRequest(source, 0, [], PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    expect(current.system).toBe(archived.system);
    expect(current.prompt).toBe(archived.prompt);
    expect(current.budgetReference).toEqual(archived.budgetReference);
    const { createCourseOutputBudget } = await import('@/lib/openmaic/generation/course-output-budget');
    const budgetOptions = { resource: 'narration' as const, modelOutputWindow: 131072,
      thinking: { budgetTokens: 8192 } };
    const oldBudget = createCourseOutputBudget({ ...budgetOptions, minimumInput: archived.budgetReference });
    const currentBudget = createCourseOutputBudget({ ...budgetOptions, minimumInput: current.budgetReference });
    expect(currentBudget(current.system, current.prompt)).toBe(oldBudget(archived.system, archived.prompt));
    expect(currentBudget.policyVersion).toBe(oldBudget.policyVersion);
    expect(current.fingerprint).not.toBe(archived.fingerprint);
    expect(compileSpokenSection(response(0), source, 0, current))
      .toEqual(compileSpokenSection(response(0), source, 0, archived));
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: archived.authoringPolicy, rawResponse: response(0) } }]))
      .toBe(PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY);
  });

  it.each([{ fields: ['description'] }, { fields: ['teachingObjective'] }, { fields: ['description', 'teachingObjective'] }])(
    'retains executable source20 content with a diagnostic when planning metadata $fields is absent', async ({ fields }) => {
      const source = input(), raw = JSON.parse(response(0));
      raw.pages[0].displayGroups = [{ kind: 'statement', text: '训练集用于学习模型参数。' }];
      for (const field of fields) delete raw.pages[0][field];
      const originalRaw = JSON.stringify(raw), originalInput = structuredClone(source);
      const author = vi.fn(async (_request, index: number) => index === 0 ? originalRaw : response(index));
      const blueprint = await generateSpokenTeachingBlueprint(source, 'diagnostic-planning-metadata', author, undefined, PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
      const page = blueprint.sections[0]!.pages[0]!;
      for (const field of fields) expect(page[field as 'description' | 'teachingObjective']).toBe('');
      expect(page.displayGroups).toEqual(raw.pages[0].displayGroups);
      expect(page.keyPoints).toEqual(['训练集用于学习模型参数。']);
      expect(blueprint.sections[0]!.units[0]!.explanationNodes!.map(node => node.content))
        .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
      expect(blueprint.qualityDiagnostics).toContainEqual(expect.stringContaining('页面规划元数据缺失'));
      for (const field of fields) expect(blueprint.qualityDiagnostics!.join('；')).toContain(field);
      expect(spokenBlueprintIssues(blueprint)).toEqual([]);
      const outlines = teachingBlueprintToOutlines(blueprint, '中文');
      expect(outlines[0]!.keyPoints).toEqual(page.keyPoints);
      const reviewed = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
      const restored = revalidateStoredTeachingBlueprint(reviewed, source, { qualityMode: 'diagnostic' });
      expect(restored.blueprint?.qualityDiagnostics).toContainEqual(expect.stringContaining('页面规划元数据缺失'));
      expect(restored.blueprint?.sections[0]!.units[0]!.explanationNodes!.map(node => node.content))
        .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
      expect(blueprint.budget.totalDurationSec).toBe(600);
      expect(author).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(raw)).toBe(originalRaw);
      expect(source).toEqual(originalInput);
      const old = buildSpokenSectionRequest(source, 0, [], PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY);
      expect(() => compileSpokenSection(originalRaw, source, 0, old)).toThrow('页面缺少实际标题、页面职责或显示内容');
    },
  );

  it('preserves the complete source21 request and compiler receipts while source22 deduplicates planning context', () => {
    const source = input(), request = buildSpokenSectionRequest(source, 0, [], PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(hash(request.system)).toBe('bc393f0994fe2e7927b5d36eee7fa245672ae02a756d72fd5fd5567b2bf4ffd5');
    expect(hash(request.prompt)).toBe('423dc05fb44d2dd4a850f22b47b4fe0ed08f9ada4f68faf54b2d64d1133130cc');
    expect(request.fingerprint).toBe('558efda1ef931af7f73eb973b747e6e7a8296028b09831c8e2d58d29d3ad4fd9');
    expect(hash(JSON.stringify(request))).toBe('8396dbfa3f7e588ac17eba6bb06e33140366370bf952daeda4419253afddba33');
    expect(hash(JSON.stringify(compileSpokenSection(response(0), source, 0, request))))
      .toBe('e1301521f0f72a5d58c3a7ddf47c1c9c40f2d39291aef7095e913d4b50f0ec70');
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: request.authoringPolicy, rawResponse: response(0) } }]))
      .toBe(PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
  });

  it.each([true, false])('sends a repeated planning block once with reversible identity references (confirmed=%s)', async (confirmed) => {
    const source = input(), context = '教师确认的范围、阶段任务与待验证驱动问题。'.repeat(24);
    source.nonTextbookSourceContext = context;
    source.confirmedTeachingContext = confirmed ? context : undefined;
    source.teacherBrief = `${context}\n系统能力约束完整保留。`;
    source.projectContext = '一个仍需核验前提的问题；学生需要完成的原任务。';
    source.knowledgePoints = source.knowledgePoints.map(point => ({ ...point, masteryBoundary: '对给定场景写出判别推理链。' }));
    const original = structuredClone(source), author = vi.fn(async (_request, index: number) => response(index));
    await generateSpokenTeachingBlueprint(source, 'scoped-context-reference', author);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    const before = buildSpokenSectionRequest(source, 0, [], PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    const payload = JSON.parse(request.prompt), oldPayload = JSON.parse(before.prompt);
    const canonicalField = confirmed ? 'confirmedTeachingContext' : 'additionalSourceContext';
    expect(payload[canonicalField]).toBe(context);
    expect(payload.teacherBrief).toEqual({ contextRef: canonicalField, suffix: '\n系统能力约束完整保留。' });
    if (confirmed) expect(payload.additionalSourceContext).toEqual({ contextRef: canonicalField });
    else expect(payload).not.toHaveProperty('confirmedTeachingContext');
    for (const field of ['teacherBrief', 'additionalSourceContext', ...(confirmed ? ['confirmedTeachingContext'] : [])]) {
      const value = payload[field];
      const reconstructed = typeof value === 'string' ? value : (value.prefix ?? '') + payload[value.contextRef] + (value.suffix ?? '');
      expect(reconstructed).toBe(oldPayload[field]);
    }
    expect(payload.pagePlanningContext.projectContext).toEqual({ role: 'driving-question-and-task-background-not-verified-facts', text: source.projectContext });
    expect(payload.sourceBlocks).toEqual(oldPayload.sourceBlocks);
    expect(request.sourceBlocks).toEqual(before.sourceBlocks);
    expect(payload.scope.knowledgePoints[0].masteryBoundary).toBe(source.knowledgePoints[0]!.masteryBoundary);
    expect(request.system).toContain('drivingQuestion 与 projectContext 是引发探究的问题情境和任务背景');
    expect(request.system).toContain('contextRef 按准确字段名引用本次完整发送的同一上下文');
    expect(request.system.indexOf('drivingQuestion 与 projectContext')).toBeLessThan(request.system.indexOf('页面的实际展示合同'));
    expect(request.system).toContain('assessmentPlan 只规划节末检测');
    expect(request.system).toContain('gameType=quiz 只是自由 HTML 的作答执行器');
    expect(request.system).toContain('不把节末 2–4 题、题型或选择题不写解释的规则移植到活动任务');
    expect(request.system).toContain('masteryBoundary 或原任务要求学生写出推理、说明依据时');
    expect(request.system).toContain('需要写出或提交的推理在 widgetOutline.responseInputs 中声明实际输入');
    expect(Buffer.byteLength(request.prompt)).toBeLessThan(Buffer.byteLength(before.prompt));
    const { createCourseOutputBudget } = await import('@/lib/openmaic/generation/course-output-budget');
    const budget = (value: typeof request) => createCourseOutputBudget({ resource: 'narration', minimumInput: value.budgetReference })(value.system, value.prompt);
    expect(budget(request)).toBeGreaterThanOrEqual(budget(before));
    expect(author).toHaveBeenCalledTimes(2);
    expect(source).toEqual(original);
  });

  it('keeps confirmed prerequisite references distinct from current teaching through compiler, confirmation and saved replay', async () => {
    const source = input(), raws = [JSON.parse(response(0)), JSON.parse(response(1))];
    raws[1].segments[0].knowledgePointIds = ['k2', 'k1'];
    raws[1].segments[1].referencedKnowledgePointIds = ['k1'];
    const capturedRaw = raws.map(raw => JSON.stringify(raw)), original = structuredClone(source);
    const author = vi.fn(async (_request, index: number) => capturedRaw[index]!);
    const blueprint = await generateSpokenTeachingBlueprint(source, 'confirmed-prior-references', author);
    const nodes = blueprint.sections[1]!.units[0]!.explanationNodes!;
    expect(nodes.map(node => node.knowledgePointIds)).toEqual([['k2'], ['k2']]);
    expect(nodes.map(node => node.referencedKnowledgePointIds)).toEqual([['k1'], ['k1']]);
    expect(nodes.map(node => node.content)).toEqual(raws[1].segments.map((node: { text: string }) => node.text));
    expect(blueprint.sections[1]!.knowledgePointIds).toEqual(['k2']);
    expect(blueprint.qualityDiagnostics).toContainEqual(expect.stringContaining('不计为本节新教归属'));
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    const reviewed = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    const restored = revalidateStoredTeachingBlueprint(reviewed, source, { qualityMode: 'diagnostic' });
    expect(restored.blueprint!.sections[1]!.units[0]!.explanationNodes).toEqual(nodes);
    expect(blueprint.budget.totalDurationSec).toBe(600);
    expect(author).toHaveBeenCalledTimes(2);
    expect(source).toEqual(original);
    expect(raws.map(raw => JSON.stringify(raw))).toEqual(capturedRaw);
    const savedRequest = author.mock.calls[1]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    expect(JSON.parse(savedRequest.prompt).priorKnowledge[0].knowledgePointIds).toEqual(['k1']);
    const legacyRequest = buildSpokenSectionRequest(source, 1, blueprint.sections.slice(0, 1), PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    expect(() => compileSpokenSection(capturedRaw[1]!, source, 1, legacyRequest)).toThrow('知识归属超出已确认范围');
  });

  it('reuses the complete production-labeled teacher context without dropping its channel, text or capability suffix', () => {
    const source = input(), context = '完整教师要求与尚待解释的问题前提。'.repeat(40);
    source.nonTextbookSourceContext = `教师补充要求：${context}`;
    source.teacherBrief = `${context}\n系统能力约束完整保留。`;
    const original = structuredClone(source);
    const old = buildSpokenSectionRequest(source, 0, [], PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    const current = buildSpokenSectionRequest(source, 0), payload = JSON.parse(current.prompt);
    expect(payload.additionalSourceContext).toBe(source.nonTextbookSourceContext);
    expect(payload.teacherBrief).toEqual({ contextRef: 'additionalSourceContext', start: '教师补充要求：'.length,
      suffix: '\n系统能力约束完整保留。' });
    expect(payload.additionalSourceContext.slice(payload.teacherBrief.start) + payload.teacherBrief.suffix).toBe(source.teacherBrief);
    expect(payload.sourceBlocks).toEqual(JSON.parse(old.prompt).sourceBlocks);
    expect(Buffer.byteLength(current.system + current.prompt)).toBeLessThan(Buffer.byteLength(old.system + old.prompt));
    expect(source).toEqual(original);
  });

  it.each([{ ids: ['k2', 'future'], refs: [] }, { ids: ['k2'], refs: ['unknown'] }])(
    'keeps unknown and future references technical errors: $ids $refs', ({ ids, refs }) => {
      const source = input();
      source.knowledgePoints = [...source.knowledgePoints, { ...source.knowledgePoints[1]!, id: 'future', name: '后续知识' }];
      source.sectionPlans = [...source.sectionPlans!, { title: '未来小节', knowledgePointIds: ['future'], teachingBudgetSec: 264 }];
      const previous = compileSpokenSection(response(0), source, 0, buildSpokenSectionRequest(source, 0));
      const request = buildSpokenSectionRequest(source, 1, [previous]), raw = JSON.parse(response(1));
      raw.segments[0].knowledgePointIds = ids; raw.segments[0].referencedKnowledgePointIds = refs;
      expect(() => compileSpokenSection(JSON.stringify(raw), source, 1, request)).toThrow('知识归属超出已确认范围');
    },
  );

  it('preserves the complete source20 request and compiler receipts before source21', () => {
    const source = input(), request = buildSpokenSectionRequest(source, 0, [], PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(hash(request.system)).toBe('39e6a09ba2a3bf78a7239f7ac744f697da69a7fb79f50c3986de188f244954a1');
    expect(hash(request.prompt)).toBe('a422a075b3c7a91565bc852000c89ab07ac107a2a158d7ff30d4f8c8183be0f2');
    expect(request.fingerprint).toBe('53d750c4abf08fc7721a2f4ff8e2ac61d81ce2f2f5efadd825352969ded3d4fb');
    expect(hash(JSON.stringify(request))).toBe('c18c62d5f678bff908b50cd7593100b9299412e3dfd60595603f83ff79776d12');
    expect(hash(JSON.stringify(compileSpokenSection(response(0), source, 0, request))))
      .toBe('75706246998559d430af4c2434439145f243be24b5a84174b2ef42cf945c3300');
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: request.authoringPolicy, rawResponse: response(0) } }]))
      .toBe(PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
  });

  it('integrates explicit comparison subjects, scientific scope and real demonstrations in the first source21 production request', async () => {
    const source = input(), original = structuredClone(source), author = vi.fn(async (_request, index: number) => response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'explicit-comparison-and-demonstration', author, undefined, PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    const old = buildSpokenSectionRequest(source, 0, [], PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    expect(request.authoringPolicy).toBe('source-spoken-section-v21-explicit-comparison-and-demonstration');
    expect(JSON.parse(request.prompt).sourceBlocks).toEqual(JSON.parse(old.prompt).sourceBlocks);
    expect(request.sourceBlocks).toEqual(old.sourceBlocks);
    expect(request.fingerprint).not.toBe(old.fingerprint);
    expect(request.system).toContain('比较或转折切换对象时，直接具名说明各对象在同一维度的性质');
    expect(request.system).toContain('数量、量词与否定分别落在实际对象上');
    expect(request.system).toContain('科学讲解区分实际观察、由观察支持的解释与用于表达的简化模型');
    expect(request.system).toContain('给定条件下未直接看见某个过程，不等于该对象不存在或普遍不可观察');
    expect(request.system).toContain('当前认识成立所需的限定、可替代的必要条件与区别性否定');
    expect(request.system).toContain('在这张讲授页直接安排能实际表达这些对象与关系的正式原生图示');
    expect(request.system).toContain('用静态原生图足以看清完整模型时不额外增加互动或动画');
    expect(request.system).toContain('实际未提供的教师实物操作不能声称已在系统画面演示');
    expect(request.system).toContain('用于指引卡片阅读顺序的连接不冒充实际传播、作用方向或空间示范');
    expect(old.system).not.toContain('比较或转折切换对象时');
    expect(old.system).not.toContain('在这张讲授页直接安排');
    expect(request.system).toContain('interactive 页的全部讲稿段落只解释当前可见任务所必需的前提');
    expect(JSON.parse(request.prompt).pagePlanningContract.renderedAuthority).toEqual(['displayGroups', 'visualRelationship', 'interactionPlan']);
    expect(blueprint.sections.flatMap(section => section.units.flatMap(unit => unit.explanationNodes!.map(node => node.content))))
      .toEqual([response(0), response(1)].flatMap(raw => JSON.parse(raw).segments.map((segment: { text: string }) => segment.text)));
    expect(blueprint.budget.totalDurationSec).toBe(600);
    expect(author).toHaveBeenCalledTimes(2);
    expect(source).toEqual(original);
    const { createCourseOutputBudget } = await import('@/lib/openmaic/generation/course-output-budget');
    for (const options of [{ thinking: { effort: 'high' as const } }, { modelOutputWindow: 131072, thinking: { budgetTokens: 8192 } }]) {
      const oldBudget = createCourseOutputBudget({ resource: 'narration', ...options, minimumInput: old.budgetReference });
      const newBudget = createCourseOutputBudget({ resource: 'narration', ...options, minimumInput: request.budgetReference });
      expect(newBudget(request.system, request.prompt)).toBeGreaterThanOrEqual(oldBudget(old.system, old.prompt));
    }
    const partial = JSON.parse(response(0)); delete partial.pages[0].description;
    const currentPartial = compileSpokenSection(JSON.stringify(partial), source, 0, request);
    const oldPartial = compileSpokenSection(JSON.stringify(partial), source, 0, old);
    expect(currentPartial.pages).toEqual(oldPartial.pages);
    expect(currentPartial.units).toEqual(oldPartial.units);
    expect(currentPartial.qualityDiagnostics).toEqual(oldPartial.qualityDiagnostics);
  });

  it('carries a declared domain-direction demonstration and every adopted condition onto its actual teaching page', async () => {
    const source = input(), raw = JSON.parse(response(0));
    const graph = { topology: 'graph', rendering: 'directed-segment',
      nodes: [{ id: 'origin', label: '起始对象', mark: 'point' }, { id: 'receiver', label: '接收表面', mark: 'surface' }],
      edges: [{ from: 'origin', to: 'receiver', label: '实际作用方向' }] };
    raw.pages[0].visualRelationship = { kind: 'process', preferredForm: 'diagram',
      description: '观察实际对象之间的单一方向关系', diagram: graph };
    raw.pages[0].displayGroups = [{ kind: 'statement', text: '此图是方向关系的示意模型，不是过程本身的测量记录。' },
      { kind: 'labeled-rows', rows: [{ label: '适用条件', content: '在本情境给定条件下解释这条方向。' },
        { label: '必要边界', content: '另一种不能产生该结果的情况保留为独立条件。' }] }];
    raw.segments[0].text = '看本页起始对象和接收表面，箭头表示已说明条件下的实际作用方向；图是示意模型。';
    const originalRaw = JSON.stringify(raw), originalInput = structuredClone(source);
    const author = vi.fn(async (_request, index: number) => index === 0 ? originalRaw : response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'domain-demonstration', author);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>;
    const example = JSON.parse(request.system.split('完整中性结构例为 ')[1]!.split('。示例只说明原生表达能力')[0]!);
    expect(example).toMatchObject({ rendering: 'directed-segment', nodes: [{ mark: 'point' }, { mark: 'surface' }] });
    const page = blueprint.sections[0]!.pages[0]!;
    expect(page.visualRelationship!.diagram).toEqual(graph);
    expect(page.displayGroups).toEqual(raw.pages[0].displayGroups);
    expect(page.keyPoints).toEqual(['此图是方向关系的示意模型，不是过程本身的测量记录。',
      '适用条件：在本情境给定条件下解释这条方向。', '必要边界：另一种不能产生该结果的情况保留为独立条件。']);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.visualIntent!.diagram).toEqual(graph);
    expect(outlines[0]!.displayGroups).toEqual(page.displayGroups);
    expect(blueprint.sections[0]!.units[0]!.explanationNodes!.map(node => node.content))
      .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    const oldRequest = buildSpokenSectionRequest(source, 0, [], PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    const oldGraph = compileSpokenSection(originalRaw, source, 0, oldRequest).pages[0]!.visualRelationship!.diagram!;
    expect(oldGraph).not.toHaveProperty('rendering');
    expect(oldGraph.nodes).toEqual(graph.nodes);
    expect(oldGraph.edges).toEqual(graph.edges);
    expect(author).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(raw)).toBe(originalRaw);
    expect(source).toEqual(originalInput);
  });

  it.each([
    { mode: 'adaptive', questionTypes: ['single_choice', 'multiple_choice', 'true_false'],
      expectedTypes: ['single', 'multiple', 'true_false'], studentActivitySec: 160, narrationSec: 20, totalDurationSec: 184 },
    { mode: 'constructed-response', questionTypes: ['short_answer'], expectedTypes: ['short_answer'],
      studentActivitySec: 135, narrationSec: 16, totalDurationSec: 155 },
  ] as const)('plans $mode assessment work before narration and preserves the exact task through confirmation', async ({ mode,
    questionTypes, expectedTypes, studentActivitySec, narrationSec, totalDurationSec }) => {
    const source = input(); source.assessmentMode = mode;
    const raws = [0, 1].map(index => { const raw = JSON.parse(response(index));
      raw.assessmentPlan = { questionTypes: [...questionTypes] }; return JSON.stringify(raw); });
    const original = structuredClone(source), author = vi.fn(async (_request, index: number) => raws[index]!);
    const blueprint = await generateSpokenTeachingBlueprint(source, 'workload-first-assessment', author);
    const request = author.mock.calls[0]![0] as ReturnType<typeof buildSpokenSectionRequest>, payload = JSON.parse(request.prompt);
    const { PBL_ASSESSMENT_WORKLOAD } = await import('@/lib/pbl-time-estimation');
    expect(payload.speechBudget).toMatchObject({ sectionTotalDurationSec: 300, assessmentMode: mode,
      allocation: 'assessment-and-operation-before-narration', assessmentWorkload: PBL_ASSESSMENT_WORKLOAD });
    expect(payload.speechBudget).not.toHaveProperty('assessmentReserveSec');
    expect(payload.speechBudget).not.toHaveProperty('teachingAndOperationBudgetSec');
    expect(request.system).toContain('先依据本节完整教学目标和已采用任务，返回 assessmentPlan');
    expect(request.system).toContain('逐题解析由实际界面承担，不再用长篇口播重复');
    expect(request.system).not.toContain(PPT_PAGE_PLANNING_CONTRACT.timingRule);
    const section = blueprint.sections[0]!;
    expect(section.assessmentPlan).toEqual({ policy: 'workload-first-v1', questionTypes: [...expectedTypes],
      studentActivitySec, narrationSec, transitionSec: 4, totalDurationSec });
    expect(section.assessmentDurationSec).toBe(totalDurationSec);
    expect(section.teachingDurationSec + section.learnerActivityDurationSec + section.transitionDurationSec! + section.assessmentDurationSec).toBe(300);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文'), quiz = outlines.find(outline => outline.type === 'quiz')!;
    expect(quiz.assessmentPlan).toEqual(section.assessmentPlan);
    expect(quiz.quizConfig!.questionTypePlan).toEqual([...expectedTypes]);
    expect(quiz.quizConfig!.questionCount).toBe(expectedTypes.length);
    expect(quiz.targetDurationSec).toBe(totalDurationSec);
    expect(quiz.plannedTiming).toMatchObject({ learnerActivitySec: studentActivitySec, narrationSec, transitionSec: 4 });
    const reviewed = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    expect(reviewed.sections[0]!.assessmentPlan).toEqual(section.assessmentPlan);
    const restored = revalidateStoredTeachingBlueprint(reviewed, source, { qualityMode: 'diagnostic' });
    expect(restored.blueprint!.sections[0]!.assessmentPlan).toEqual(section.assessmentPlan);
    expect(restored.blueprint!.sections[0]!.units[0]!.explanationNodes!.map(node => node.content))
      .toEqual(JSON.parse(raws[0]!).segments.map((segment: { text: string }) => segment.text));
    expect(blueprint.budget.totalDurationSec).toBe(600);
    expect(author).toHaveBeenCalledTimes(2);
    expect(source).toEqual(original);
    const old = buildSpokenSectionRequest(source, 0, [], PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    const legacy = compileSpokenSection(raws[0]!, source, 0, old);
    expect(legacy).not.toHaveProperty('assessmentPlan');
    expect(legacy.assessmentDurationSec).toBe(36);
  });

  it('recalculates teacher-edited assessment workload without expanding the approved section or rewriting teaching', async () => {
    const source = input(), blueprint = await generateSpokenTeachingBlueprint(source, 'teacher-edited-assessment',
      async (_request, index) => response(index));
    const originals = structuredClone(blueprint.sections.map(section => section.units));
    const outlines = teachingBlueprintToOutlines(blueprint, '中文'), quiz = outlines.find(outline => outline.type === 'quiz')!;
    const approvedDuration = quiz.targetDurationSec;
    quiz.quizConfig = { ...quiz.quizConfig!, questionCount: 3, questionCountRange: { min: 3, max: 3 },
      questionTypes: ['multiple'], difficulty: 'hard' };
    const reviewed = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    const rebuilt = teachingBlueprintToOutlines(reviewed, '中文'), edited = rebuilt.find(outline => outline.id === quiz.id)!;
    const { buildPblAssessmentPlan } = await import('@/lib/pbl-time-estimation');
    const demand = buildPblAssessmentPlan(['multiple', 'multiple', 'multiple'], 'advanced');
    expect(edited.assessmentPlan).toEqual(demand);
    expect(edited.quizConfig).toMatchObject({ questionCount: 3, difficulty: 'hard', questionTypes: ['multiple'],
      questionTypePlan: ['multiple', 'multiple', 'multiple'], questionCountRange: { min: 3, max: 3 } });
    expect(edited.targetDurationSec).toBe(approvedDuration);
    expect(edited.plannedTiming!.learnerActivitySec).toBeLessThan(demand.studentActivitySec);
    expect(rebuilt.reduce((sum, outline) => sum + outline.targetDurationSec!, 0)).toBe(source.totalDurationSec);
    expect(validateTeachingBlueprintBudget(reviewed, rebuilt)).toContainEqual(expect.stringContaining('测验作答预算不足'));
    const saved = revalidateStoredTeachingBlueprint(reviewed, source, { qualityMode: 'diagnostic' });
    expect(saved.blueprint).toBeDefined();
    expect(saved.blueprint!.qualityDiagnostics).toContainEqual(expect.stringContaining('测验作答预算不足'));
    expect(saved.blueprint!.sections.map(section => section.units)).toEqual(originals);
  });

  it.each([{ plan: undefined }, { plan: { questionTypes: ['unknown'] } }, { plan: { questionTypes: ['single'] } }])(
    'keeps a usable first draft with honest diagnostics when assessment metadata is $plan', async ({ plan }) => {
      const source = input(), raw = JSON.parse(response(0)); raw.assessmentPlan = plan;
      const originalRaw = JSON.stringify(raw), author = vi.fn(async (_request, index: number) => index === 0 ? originalRaw : response(index));
      const blueprint = await generateSpokenTeachingBlueprint(source, 'diagnostic-assessment-plan', author);
      const section = blueprint.sections[0]!;
      expect(section.assessmentPlan).toMatchObject({ questionTypes: ['single', 'multiple'], studentActivitySec: 125,
        narrationSec: 18, transitionSec: 4, totalDurationSec: 147 });
      expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('缺少有效的首轮题型时间计划'));
      expect(blueprint.qualityDiagnostics).toContainEqual(expect.stringContaining('未声明时间全部适配'));
      expect(section.units[0]!.explanationNodes!.map(node => node.content))
        .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
      expect(blueprint.budget.totalDurationSec).toBe(600);
      expect(author).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(raw)).toBe(originalRaw);
    },
  );

  it('retains full assessment demand and canonical teaching with a diagnostic instead of overspending a tiny section', () => {
    const source = input(); source.totalDurationSec = 20;
    source.knowledgePoints = [source.knowledgePoints[0]!];
    source.sectionPlans = [{ ...source.sectionPlans![0]!, teachingBudgetSec: 20 }];
    const raw = response(0), original = structuredClone(source);
    const section = compileSpokenSection(raw, source, 0, buildSpokenSectionRequest(source, 0));
    expect(section.assessmentPlan!.totalDurationSec).toBe(147);
    expect(section.assessmentDurationSec).toBe(19);
    expect(section.teachingDurationSec).toBe(1);
    expect(section.teachingDurationSec + section.learnerActivityDurationSec + section.transitionDurationSec! + section.assessmentDurationSec).toBe(20);
    expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('当前仅分配 19 秒'));
    expect(section.units[0]!.explanationNodes!.map(node => node.content))
      .toEqual(JSON.parse(raw).segments.map((segment: { text: string }) => segment.text));
    expect(source).toEqual(original);
  });

  it('accepts archived diagram and interactive kind hints without replacing the real graph or adopted task', () => {
    const source = input(), raw = JSON.parse(response(0));
    const graph = { kind: 'diagram', description: '两个主体通过共同环境相互耦合', preferredForm: 'diagram', topology: 'graph',
      nodes: [{ id: 'a', label: '主体甲' }, { id: 'env', label: '共同环境' }, { id: 'b', label: '主体乙' }],
      edges: [{ from: 'a', to: 'env', label: '甲的行动' }, { from: 'env', to: 'a', label: '甲的新状态' },
        { from: 'b', to: 'env', label: '乙的行动' }, { from: 'env', to: 'b', label: '乙的新状态' }] };
    raw.pages[0] = { ...raw.pages[0], segmentIds: ['s1'], visualRelationship: graph, resourceNeeds: ['diagram'] };
    const widgetOutline = { gameType: 'quiz', task: '判断原情境并说明自己的依据',
      responseInputs: [{ id: 'reason', targetId: 'reason-input', answerForm: '开放依据', prompt: '说明依据' }] };
    raw.pages.push({ ...raw.pages[0], title: '提交判断依据', type: 'interactive', segmentIds: ['s2'],
      visualRelationship: undefined, resourceNeeds: ['interactive'], learningTask: { learnerAction: widgetOutline.task },
      widgetType: 'game', widgetOutline, interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['case'],
        stages: [{ id: 'explain', segmentIds: ['s2'], targetIds: ['case'], responseEvidenceIds: ['reason'],
          operation: '提交自己的依据', feedback: '显示依据反馈', completion: '保存学生依据并反馈' }], estimatedOperationSec: 60 } });
    const originalRaw = JSON.stringify(raw);
    const request = buildSpokenSectionRequest(source, 0);
    expect(request.system).toContain('resourceNeeds 是对象数组');
    expect(request.system).toContain('purpose:"该资源的实际教学用途",required:是否必需');
    for (const policy of [SPOKEN_SECTION_POLICY, PREVIOUS_OPERATION_SPOKEN_SECTION_POLICY, PREVIOUS_GENERATION_MODE_SPOKEN_SECTION_POLICY] as const) {
      const section = compileSpokenSection(originalRaw, source, 0, buildSpokenSectionRequest(source, 0, [], policy));
      expect(section.pages[0]!.visualRelationship!.diagram).toMatchObject({ nodes: graph.nodes, edges: graph.edges });
      expect(section.pages[1]!.widgetOutline).toEqual(widgetOutline);
      expect(section.pages[0]!.resourceNeeds).toEqual([]);
      expect(section.pages[1]!.resourceNeeds).toEqual([]);
      expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('diagram 字符串仅作资源提示'));
      expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('interactive 字符串仅作资源提示'));
      expect(section.units[0]!.explanationNodes!.map(node => node.content)).toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    }
    expect(JSON.stringify(raw)).toBe(originalRaw);
  });

  it.each([
    ['video'], ['image'], ['source-image'], ['unknown'],
    [{ kind: 'video', purpose: '观察实际变化', required: true }],
    [{ kind: 'image', purpose: '观察对象', required: true }],
    [{ kind: 'source-image', purpose: '观察原图', required: true, assetId: 'not-supplied' }],
  ])('keeps unexecutable media and unknown resource declarations as technical failures (%j)', (...needs) => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0].resourceNeeds = needs;
    const originalRaw = JSON.stringify(raw);
    expect(() => compileSpokenSection(originalRaw, source, 0, buildSpokenSectionRequest(source, 0))).toThrow();
    expect(JSON.stringify(raw)).toBe(originalRaw);
  });

  it('keeps semantic rows and comparison dimensions authoritative through confirmation and saved replay', async () => {
    const source = input(), raw = JSON.parse(response(0));
    const displayGroups = [
      { kind: 'statement', text: '绝对值写作 |x|，代码中的 a | b 保持原义。' },
      { kind: 'labeled-rows', rows: [{ label: '难点', content: '区分拟合与独立检验' },
        { label: '适用', content: '评估新数据上的表现' }, { label: '边界', content: '检验数据不参与学习' }] },
      { kind: 'comparison', subjects: ['训练集', '测试集'], rows: [{ dimension: '用途', values: ['学习参数', '独立检验'] }] },
    ];
    raw.pages[0].displayGroups = displayGroups;
    raw.pages[0].keyPoints = ['这份过时副本不能覆盖语义正文'];
    const blueprint = await generateSpokenTeachingBlueprint(source, 'grouped', async (_request, index) => index === 0 ? JSON.stringify(raw) : response(index));
    const page = blueprint.sections[0]!.pages[0]!;
    expect(page.displayGroups).toEqual(displayGroups);
    expect(page.keyPoints).toEqual(['绝对值写作 |x|，代码中的 a | b 保持原义。', '难点：区分拟合与独立检验',
      '适用：评估新数据上的表现', '边界：检验数据不参与学习', '用途：训练集，学习参数；测试集，独立检验']);
    const units = structuredClone(blueprint.sections[0]!.units);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.displayGroups).toEqual(displayGroups);
    expect(outlines[0]!.teachingBrief!.teachingPlan!.displayGroups).toEqual(displayGroups);
    const approved = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    approved.sections[0]!.pages[0]!.keyPoints = ['保存投影过时，但分组仍是权威正文'];
    const replay = revalidateStoredTeachingBlueprint(JSON.parse(JSON.stringify(approved)), source);
    expect(replay.issues).toEqual([]);
    expect(replay.blueprint!.sections[0]!.pages[0]!.displayGroups).toEqual(displayGroups);
    expect(replay.blueprint!.sections[0]!.units).toEqual(units);
    expect(teachingBlueprintToOutlines(replay.blueprint!, '中文')[0]!.keyPoints).toEqual(page.keyPoints);
  });

  it('binds actual interactive paragraphs and reserves operation separately from page transitions', async () => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], segmentIds: ['s1'], title: '先观察数据用途' };
    raw.pages.push({ ...raw.pages[0], title: '比较独立检验的反馈', segmentIds: ['s2'], type: 'interactive',
      learningTask: { learnerAction: '切换是否混入测试数据，比较两次结果' },
      widgetType: 'simulation', widgetOutline: { concept: '独立检验', keyVariables: ['测试数据是否混入'] },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['experiment', 'observation'],
        stages: [{ id: 'compare', targetIds: ['experiment'], segmentIds: ['s2'],
          operation: '各运行一次并比较结果', feedback: '展示两次运行的真实结果', completion: '记录两次结果并给出差异解释' }],
        estimatedOperationSec: 80 } });
    raw.interactionDecision = { selected: true, reason: '直接比较变量的影响' };
    const author = vi.fn(async (_request, index: number) => index === 0 ? JSON.stringify(raw) : response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'operation', author);
    const section = blueprint.sections[0]!;
    expect(section).toMatchObject({ timingPolicy: 'separate-operation-v1', transitionDurationSec: 10, learnerActivityDurationSec: 80 });
    expect(section.pages[1]!.interactionPlan!.stages[0]!.segmentIds).toEqual([`${section.id}:s2`]);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.plannedTiming!.learnerActivitySec).toBe(0);
    expect(outlines[1]!.plannedTiming).toMatchObject({ learnerActivitySec: 80, transitionSec: 5,
      completionPolicy: 'explicit-completion' });
    expect(outlines[1]!.interactionPlan).toEqual(section.pages[1]!.interactionPlan);
    expect(outlines[1]!.teachingBrief!.interactionPlan).toEqual(section.pages[1]!.interactionPlan);
    expect(outlines.reduce((sum, page) => sum + page.targetDurationSec!, 0)).toBe(source.totalDurationSec);
    expect(validateTeachingBlueprintBudget(blueprint, outlines)).toEqual([]);
    const reviewed = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    expect(reviewed.sections[0]!.pages[1]!.interactionPlan).toEqual(section.pages[1]!.interactionPlan);
    expect(section.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('keeps saved v11 prompts and timing on their archived contract', () => {
    const source = { ...input(), generationMode: 'deep-interaction' as const };
    const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_GENERATION_MODE_SPOKEN_SECTION_POLICY);
    const fresh = buildSpokenSectionRequest(source, 0);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: archived.authoringPolicy, rawResponse: response(0) } }]))
      .toBe(PREVIOUS_GENERATION_MODE_SPOKEN_SECTION_POLICY);
    expect(archived.system).not.toContain('guided-operation-v1');
    expect(archived.system).not.toContain('displayGroups');
    expect(archived.system).toContain('the final page should consolidate usable understanding');
    expect(archived.system).toContain('深度交互已开启');
    expect(fresh.system).toContain('guided-operation-v1');
    expect(fresh.system).toContain('displayGroups');
    expect(fresh.system).toContain('End according to the current page responsibility without another whole-lesson recap');
    expect(fresh.system).not.toContain('the final page should consolidate usable understanding');
    expect(JSON.parse(fresh.prompt).speechBudget).toMatchObject({ sectionTotalDurationSec: 300,
      assessmentMode: 'adaptive', allocation: 'assessment-and-operation-before-narration' });
    expect(JSON.parse(fresh.prompt).speechBudget).not.toHaveProperty('assessmentReserveSec');
    expect(JSON.parse(fresh.prompt).speechBudget).not.toHaveProperty('targetUnits');
    expect(JSON.parse(archived.prompt).speechBudget).toHaveProperty('targetUnits');
    const restored = compileSpokenSection(response(0), source, 0, archived);
    expect(restored).not.toHaveProperty('timingPolicy');
    expect(restored).not.toHaveProperty('transitionDurationSec');
    expect(restored.learnerActivityDurationSec).toBe(5);
    expect(fresh.fingerprint).not.toBe(archived.fingerprint);
    expect(buildSpokenSectionRequest(source, 0, [], PREVIOUS_GENERATION_MODE_SPOKEN_SECTION_POLICY)).toEqual(archived);
  });

  it('retains the required operation estimate and complete speech when a task exceeds the nominal section budget', () => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: '执行并解释两个完整实验' },
      widgetType: 'simulation', widgetOutline: { concept: '比较实验结果' },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: [],
        stages: [{ id: 'compare', targetIds: ['experiment'], segmentIds: ['s1', 's2'],
          operation: '运行两个实验', feedback: '显示两次结果', completion: '提交观察记录和解释' }], estimatedOperationSec: 400 } };
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, buildSpokenSectionRequest(source, 0));
    expect(section.pages[0]!.interactionPlan).toMatchObject({ estimatedOperationSec: 400, initialVisibleTargetIds: [] });
    expect(section.learnerActivityDurationSec).toBeLessThan(400);
    expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('不声明时间适配'));
    expect(section.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    expect(section.teachingDurationSec + section.learnerActivityDurationSec + section.assessmentDurationSec + section.transitionDurationSec!).toBe(300);
  });

  it.each([undefined, null, [], { version: 'guided-operation-v1', stages: [{ id: 'operate', segmentIds: ['s1'], operation: '运行实验' }] }])(
    'retains executable first drafts when optional interaction planning is missing or incomplete (%j)', (interactionPlan) => {
      const source = input(), raw = JSON.parse(response(0));
      raw.pages[0] = { ...raw.pages[0], type: 'interactive', interactionPlan,
        learningTask: { learnerAction: '改变样本量并记录实验结果' }, widgetType: 'simulation',
        widgetOutline: { concept: '样本与结果', keyVariables: ['样本量'] } };
      const before = JSON.stringify(raw);
      const section = compileSpokenSection(before, source, 0, buildSpokenSectionRequest(source, 0));
      expect(section.pages[0]!.keyPoints).toEqual(raw.pages[0].keyPoints);
      expect(section.pages[0]!.displayGroups).toBeUndefined();
      expect(section.pages[0]!.interactionPlan!.stages[0]).toMatchObject({ operation: raw.pages[0].learningTask.learnerAction,
        segmentIds: ['teaching-section-1:s1', 'teaching-section-1:s2'] });
      expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('未给出完整互动讲解绑定'));
      expect(section.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(raw.segments.map((segment: { text: string }) => segment.text));
      expect(JSON.stringify(raw)).toBe(before);
    });

  it('retains the source identity boundary for unknown versions and cross-page interactive paragraph references', () => {
    const source = input(), raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: '运行实验' },
      widgetType: 'simulation', widgetOutline: { concept: '实验结果' },
      interactionPlan: { version: 'future-contract', stages: [] } };
    const request = buildSpokenSectionRequest(source, 0);
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('合同版本未知');
    raw.pages[0].interactionPlan = { version: 'guided-operation-v1', stages: [{ id: 'operate', segmentIds: ['unowned'] }] };
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('讲稿引用超出本页实际段落');
  });
  it('applies the selected generation mode to fresh authoring and preserves saved v10 requests', () => {
    const standard = buildSpokenSectionRequest(input(), 0);
    const source = { ...input(), generationMode: 'deep-interaction' as const };
    const deep = buildSpokenSectionRequest(source, 0);
    expect(JSON.parse(deep.prompt).generationMode).toBe('deep-interaction');
    expect(JSON.parse(standard.prompt).generationMode).toBe('standard');
    expect(deep.system).toContain('深度交互已开启');
    expect(standard.system).toContain('普通模式：以讲解');
    expect(deep.fingerprint).not.toBe(standard.fingerprint);
    expect(deep.system).toContain('明确完成条件');
    const saved = buildSpokenSectionRequest(source, 0, [], PREVIOUS_TEACHING_SURFACE_SPOKEN_SECTION_POLICY);
    expect(JSON.parse(saved.prompt)).not.toHaveProperty('generationMode');
    expect(saved.system).not.toContain('课堂交互选型');
    expect(buildSpokenSectionRequest(input(), 0, [], PREVIOUS_TEACHING_SURFACE_SPOKEN_SECTION_POLICY)).toEqual(saved);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: saved.authoringPolicy, rawResponse: response(0) } }]))
      .toBe(PREVIOUS_TEACHING_SURFACE_SPOKEN_SECTION_POLICY);
    const animated = { ...source, teachingAnimationPolicy: 'teaching-animation-v5' as const };
    const archivedSurface = buildSpokenSectionRequest(animated, 0, [], PREVIOUS_TEACHING_SURFACE_SPOKEN_SECTION_POLICY);
    expect(archivedSurface.system).toContain('整页讲解介质');
    const raw = JSON.parse(response(0));
    raw.pages[0].teachingSurface = 'animation';
    expect(compileSpokenSection(JSON.stringify(raw), animated, 0, archivedSurface).pages[0]?.teachingSurface).toBe('animation');
  });
  it('records an explained decision to omit interaction and diagnoses inconsistent decisions without discarding the draft', () => {
    const source = { ...input(), generationMode: 'deep-interaction' as const };
    const request = buildSpokenSectionRequest(source, 0);
    const section = compileSpokenSection(response(0), source, 0, request);
    expect(section.interactionDecision).toEqual({ mode: 'deep-interaction', selected: false,
      reason: '本节完整讲解用途与案例，独立理解检测安排在节末。' });
    expect(section.qualityDiagnostics?.some((issue) => issue.includes('选型理由'))).toBeFalsy();
    const raw = JSON.parse(response(0));
    raw.interactionDecision = { selected: true, reason: '声称安排互动，但实际只有讲解。' };
    const inconsistent = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(inconsistent.pages).toEqual(section.pages);
    expect(inconsistent.interactionDecision?.selected).toBe(false);
    expect(inconsistent.qualityDiagnostics).toContainEqual(expect.stringContaining('与实际互动页面不一致'));
    delete raw.interactionDecision;
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).qualityDiagnostics)
      .toContainEqual(expect.stringContaining('选型理由缺失'));
    const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_TEACHING_SURFACE_SPOKEN_SECTION_POLICY);
    const restored = compileSpokenSection(JSON.stringify(raw), source, 0, archived);
    expect(restored).not.toHaveProperty('interactionDecision');
    expect(restored.qualityDiagnostics?.some((issue) => issue.includes('选型理由'))).toBeFalsy();
  });
  it('carries the evidence exploration contract from fresh interactive pages to executable outlines only', async () => {
    const source = { ...input(), generationMode: 'deep-interaction' as const };
    const raw = JSON.parse(response(0));
    raw.pages[0] = { ...raw.pages[0], type: 'interactive', learningTask: { learnerAction: '改变样本量，记录并比较变化' },
      widgetType: 'simulation', widgetOutline: { concept: '比较训练样本', keyVariables: ['样本量'] } };
    raw.interactionDecision = { selected: true, reason: '比较实际操作产生的观察记录。' };
    const author = async (_request: unknown, index: number) => index === 0 ? JSON.stringify(raw) : response(index);
    const fresh = await generateSpokenTeachingBlueprint(source, 'input', author);
    const currentOutline = teachingBlueprintToOutlines(fresh, '中文').find((outline) => outline.type === 'interactive');
    expect(currentOutline).toMatchObject({ widgetType: 'simulation', widgetOutline: raw.pages[0].widgetOutline,
      teachingBrief: { interactivePolicy: 'evidence-exploration-v1', pageTask: raw.pages[0].learningTask } });
    const saved = await generateSpokenTeachingBlueprint(source, 'input', author, undefined, PREVIOUS_TEACHING_SURFACE_SPOKEN_SECTION_POLICY);
    expect(teachingBlueprintToOutlines(saved, '中文').find((outline) => outline.type === 'interactive')?.teachingBrief)
      .not.toHaveProperty('interactivePolicy');
  });
  it('chooses the whole-page teaching surface before authoring resources while preserving the saved v9 prompt', () => {
    const source = { ...input(), teachingAnimationPolicy: 'teaching-animation-v5' as const };
    const current = buildSpokenSectionRequest(source, 0);
    const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_COMPLETE_LECTURE_SPOKEN_SECTION_POLICY);
    expect(current.system).toContain('整页讲解介质');
    expect(current.system).toContain('不另外制作普通PPT');
    expect(archived.system).not.toContain('整页讲解介质');
    expect(archived.system).toContain('讲授与检测职责');
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: archived.authoringPolicy } }])).toBe(PREVIOUS_COMPLETE_LECTURE_SPOKEN_SECTION_POLICY);
    expect(buildSpokenSectionRequest({ ...source, enableInteractiveWhiteboard: false }, 0).system).not.toContain('整页讲解介质');
    const raw = JSON.parse(response(0));
    raw.pages[0].teachingSurface = 'animation';
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, current).pages[0]?.teachingSurface).toBe('animation');
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, archived).pages[0]).not.toHaveProperty('teachingSurface');
  });
  it('keeps disabled whiteboards out of narration guidance and checkpoint identity', () => {
    const source = { ...input(), whiteboardTeachingPolicy: 'reasoning-board-v1' as const,
      teachingAnimationPolicy: 'teaching-animation-v5' as const };
    const enabled = buildSpokenSectionRequest(source, 0);
    const disabled = buildSpokenSectionRequest({ ...source, enableInteractiveWhiteboard: false }, 0);
    expect(disabled.system).toContain('互动白板未启用');
    expect(disabled.system).not.toContain('视觉证据教学编排v4');
    expect(disabled.system).not.toContain('Reasoning whiteboard policy');
    expect(disabled.fingerprint).not.toBe(enabled.fingerprint);
    expect(teachingBlueprintInputFingerprint({ ...source, enableInteractiveWhiteboard: false }))
      .not.toBe(teachingBlueprintInputFingerprint(source));
  });
  it('delivers the exact original accumulator case on a v9 lexical miss without altering saved v7/v8 requests', () => {
    const source = input();
    const original = 'Python代码：total=0；for value in [2,3]: total=total+value。第一轮右边用旧total=0与value=2相加，再将2写回；第二轮用旧total=2与value=3相加，再将5写回。赋值总是先计算右边。若误写total=value，最后得到3，而非总和5。';
    source.sourceEvidence = undefined;
    source.knowledgePoints = [{ id: 'k1', name: '累加必须保留旧值', description: '', level: 'core' }];
    source.sectionPlans = [{ title: '累加必须保留旧值', knowledgePointIds: ['k1'], teachingBudgetSec: 528 }];
    source.sourceContext = source.nonTextbookSourceContext = original;
    source.referenceMaterials = [{ id: 'original-code', fileName: '原始代码.txt', mimeType: 'text/plain', content: original,
      sourceDocument: indexGenerationReferenceDocument('original-code', original) }];
    const historical = ([PREVIOUS_SCOPED_SPOKEN_SECTION_POLICY, PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY] as const)
      .map((policy) => buildSpokenSectionRequest(source, 0, [], policy));
    for (const request of historical) {
      expect(JSON.parse(request.prompt)).toMatchObject({ sourceBlocks: [], additionalSources: [],
        referenceRetrieval: { omittedBlockCount: 1, exceededBudget: false } });
      expect(JSON.parse(request.prompt).additionalSourceContext).toBeUndefined();
    }
    const request = buildSpokenSectionRequest(source, 0), sent = JSON.parse(request.prompt);
    expect(sent.additionalSources).toMatchObject([{ documentId: 'original-code', text: original,
      documentFingerprint: source.referenceMaterials[0]!.sourceDocument!.fingerprint }]);
    expect(sent.referenceRetrieval).toMatchObject({ omittedBlockCount: 0, fallbackReason: 'no-lexical-match' });
    expect(request.prompt.split(original)).toHaveLength(2);
    expect(request.system).toContain('程序、变量、输入、数量、每步状态');
    const raw = JSON.parse(response(0));
    raw.segments.forEach((segment: { sourceRefs: string[] }) => { segment.sourceRefs = []; });
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(section.referenceSourceIds).toEqual(sent.additionalSources.map((block: { id: string }) => block.id));
    expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('未获得词面匹配'));
    for (const archived of historical) {
      expect(buildSpokenSectionRequest(source, 0, [], archived.authoringPolicy)).toEqual(archived);
      expect(compileSpokenSection(JSON.stringify(raw), source, 0, archived).referenceSourceIds).toEqual([]);
      expect(archived.system).not.toContain('原文供给合同：');
    }
  });

  it.each([PREVIOUS_SCOPED_SPOKEN_SECTION_POLICY, PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY] as const)(
    'retains direct non-textbook originals for fresh empty reference arrays while %s stays byte compatible', (policy) => {
      const source = input();
      source.referenceMaterials = [];
      source.nonTextbookSourceContext = '完整原始程序：total=0; for value in [2,3]: total=total+value。';
      const archived = buildSpokenSectionRequest(source, 0, [], policy);
      expect(JSON.parse(archived.prompt).additionalSourceContext).toBeUndefined();
      expect(JSON.parse(buildSpokenSectionRequest(source, 0).prompt).additionalSourceContext).toBe(source.nonTextbookSourceContext);
      expect(buildSpokenSectionRequest(source, 0, [], policy)).toEqual(archived);
    });

  it('shares identical reference text once but preserves every original document ID and section binding', () => {
    const source = input(), original = 'total=0; for value in [2,3]: total=total+value; trace:0->2->5; total=value->3.';
    source.sourceEvidence = undefined;
    source.referenceMaterials = ['one', 'two'].map((id) => ({ id, fileName: `${id}.txt`, mimeType: 'text/plain', content: original,
      sourceDocument: indexGenerationReferenceDocument(id, original) }));
    const request = buildSpokenSectionRequest(source, 0), sent = JSON.parse(request.prompt);
    expect(sent.additionalSources).toHaveLength(2);
    expect(sent.additionalSources[0]).toMatchObject({ documentId: 'one', text: original });
    expect(sent.additionalSources[1]).toMatchObject({ documentId: 'two', textRef: sent.additionalSources[0].id });
    expect(request.prompt.split(original)).toHaveLength(2);
    const raw = JSON.parse(response(0));
    raw.segments.forEach((segment: { sourceRefs: string[] }) => { segment.sourceRefs = []; });
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).referenceSourceIds)
      .toEqual(sent.additionalSources.map((block: { id: string }) => block.id));
    source.referenceMaterials = [{ id: 'scoped', fileName: '分节资料.md', mimeType: 'text/markdown',
      content: '# 训练\n训练使用20个样本。\n# 检验\n检验使用10个样本。' }];
    const training = JSON.parse(buildSpokenSectionRequest(source, 0).prompt).additionalSources;
    const checking = JSON.parse(buildSpokenSectionRequest(source, 1).prompt).additionalSources;
    expect(training.map((block: { text?: string }) => block.text).join('\n')).toBe('# 训练\n训练使用20个样本。');
    expect(checking.map((block: { text?: string }) => block.text).join('\n')).toBe('# 检验\n检验使用10个样本。');
  });

  it('recompiles a complete saved choice widget without changing its raw response or healthy sibling', () => {
    const source = input(), raw = JSON.parse(response(0));
    const request = buildSpokenSectionRequest(source, 0, [], PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY);
    const originalSection = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    raw.pages[1] = { ...raw.pages[0], title: '实际选择任务', type: 'interactive', segmentIds: [],
      learningTask: { task: '依据库存更新判断出口' }, widgetType: 'single-choice',
      widgetOutline: { options: [{ id: 'A', text: '结束' }], correctOptionId: 'A', feedback: '5<5不成立' } };
    const saved = JSON.stringify(raw), section = compileSpokenSection(saved, source, 0, request);
    expect(section.pages[0]).toEqual(originalSection.pages[0]);
    expect(section.pages[1]).toMatchObject({ widgetType: 'game', widgetOutline: { ...raw.pages[1].widgetOutline, gameType: 'quiz' } });
    expect(JSON.stringify(raw)).toBe(saved);
    expect(buildSpokenSectionRequest(source, 0, [], PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY)).toEqual(request);
  });
  it('versions complete lecture guidance without changing saved v8 graph requests', () => {
    const source = input();
    const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY);
    expect(archived.authoringPolicy).toBe('source-spoken-section-v8-explicit-graph');
    expect(archived.system).toContain('topology=graph');
    expect(archived.system).not.toContain('讲授与检测职责：');
    const current = buildSpokenSectionRequest(source, 0);
    expect(current.system).toContain('讲授与检测在本次首稿中共同分配。');
    expect(current.fingerprint).not.toBe(archived.fingerprint);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY, rawResponse: response(0) } }])).toBe(PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY);
    expect(buildSpokenSectionRequest(source, 0, [], PREVIOUS_GRAPH_SPOKEN_SECTION_POLICY)).toEqual(archived);
  });

  it('records a nonblocking diagnostic for a lecture slide delegating an unanswered task to quiz feedback', () => {
    const source = input(), raw = JSON.parse(response(0));
    raw.segments[1].text = '现在用一道小题检查你是否抓住了顺序。接下来应该做什么？请沿着刚才的流程选择，选完以后对照反馈，说明这个出口为何成立。';
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, buildSpokenSectionRequest(source, 0));
    expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('讲授页把独立作答或答案反馈留给学生'));
    expect(section.units[0]!.explanationNodes![1]!.content).toBe(raw.segments[1].text);
    expect(spokenBlueprintIssues({ schemaVersion: 3, inputFingerprint: 'same', createdAt: '', assessmentMode: 'adaptive',
      sections: [section], budget: { totalDurationSec: 1, teachingDurationSec: 1, learnerActivityDurationSec: 0, assessmentDurationSec: 0, teachingRatio: 1, assessmentRatio: 0 } })).toEqual([]);
  });

  it.each(['为什么最后要除以二？因为刚才求的是两份同样的和，所以把两边同除以二。',
    '请看这个完整例子，我们先计算2加3，答案是5，再代回原式检验。'])('preserves rhetorical questions and fully explained worked examples: %s', speech => {
    const source = input(), raw = JSON.parse(response(0)); raw.segments[1].text = speech;
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, buildSpokenSectionRequest(source, 0));
    expect(section.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('讲授页把独立作答或答案反馈留给学生'));
  });

  it('retains a complete sharedContext fact list from a real first draft without changing the request or spoken text', () => {
    const source = input(); const request = buildSpokenSectionRequest(source, 0);
    const raw = JSON.parse(response(0));
    raw.sharedContext = ['两个全等三角形拼成平行四边形。', '底为6厘米，对应垂直高为4厘米，三角形面积为12平方厘米。'];
    const encoded = JSON.stringify(raw);
    const compiled = compileSpokenSection(encoded, source, 0, request);
    expect(compiled.sharedContext.caseFacts).toEqual(raw.sharedContext);
    expect(compiled.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    expect(buildSpokenSectionRequest(source, 0)).toEqual(request);
    expect(JSON.stringify(raw)).toBe(encoded);
  });

  it('keeps parent and unresolved source requirements while excluding another known section', () => {
    const source = input();
    source.knowledgePoints[0]!.parentKnowledgePointIds = ['confirmed-group'];
    source.teachingRequirements = { schemaVersion: 1, conflicts: [], items: [
      { id: 'parent', kind: 'teacher-directive', source: 'teacher', text: '保留组内必要条件', sourceKnowledgePointIds: ['confirmed-group'] },
      { id: 'unknown', kind: 'teacher-directive', source: 'teacher', text: '未归属的确认要求不能消失', sourceKnowledgePointIds: ['old-upstream'] },
      { id: 'other', kind: 'teacher-directive', source: 'teacher', text: '下一节专属要求', sourceKnowledgePointIds: ['k2'] },
    ] };
    expect(JSON.parse(buildSpokenSectionRequest(source, 0).prompt).teachingRequirements.items.map((item: { id: string }) => item.id))
      .toEqual(['parent', 'unknown']);
  });

  it('retains earlier stable case facts while limiting detailed page history to the preceding section', () => {
    const source = input();
    source.knowledgePoints = [...source.knowledgePoints, { id: 'k3', name: '应用', description: '', level: 'core' }];
    source.sectionPlans = [...source.sectionPlans!, { title: '应用', knowledgePointIds: ['k3'], teachingBudgetSec: 120 }];
    const first = compileSpokenSection(response(0), source, 0, buildSpokenSectionRequest(source, 0));
    first.sharedContext.caseFacts = ['蓝盒20张，红盒10张，两个盒子用途固定'];
    const second = compileSpokenSection(response(1), source, 1, buildSpokenSectionRequest(source, 1, [first]));
    const request = JSON.parse(buildSpokenSectionRequest(source, 2, [first, second]).prompt);
    expect(request.priorSharedContext[0].caseFacts).toEqual(first.sharedContext.caseFacts);
    expect(request.pagePlanningContext.previousPages).toHaveLength(second.pages.length);
    expect(request.priorKnowledge).toHaveLength(2);
  });

  it('replays v6 verbatim when v7 indexed references become available', () => {
    const source = input();
    source.nonTextbookSourceContext = '教师上传记录：保留原有完整独立资料。';
    const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_REFERENCE_SPOKEN_SECTION_POLICY);
    const content = '# 训练\n训练阶段使用20个样本，检验阶段使用10个样本。';
    source.referenceMaterials = [{ id: 'teacher-notes', fileName: '记录.md', mimeType: 'text/markdown', content,
      sourceDocument: indexGenerationReferenceDocument('teacher-notes', content) }];
    expect(buildSpokenSectionRequest(source, 0, [], PREVIOUS_REFERENCE_SPOKEN_SECTION_POLICY)).toEqual(archived);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_REFERENCE_SPOKEN_SECTION_POLICY,
      rawResponse: response(0), inputFingerprint: archived.fingerprint } }])).toBe(PREVIOUS_REFERENCE_SPOKEN_SECTION_POLICY);
    expect(JSON.parse(archived.prompt).pagePlanningContract).toEqual(PPT_PAGE_PLANNING_CONTRACT);
    expect(JSON.parse(archived.prompt).additionalSourceContext).toBe(source.nonTextbookSourceContext);
    expect(compileSpokenSection(response(0), source, 0, archived)).not.toHaveProperty('referenceSourceIds');
    const current = buildSpokenSectionRequest(source, 0);
    expect(current.fingerprint).not.toBe(archived.fingerprint);
    expect(JSON.parse(current.prompt).additionalSources.map((block: { text: string }) => block.text)).toContain(content.split('\n')[1]);
  });

  it.each([2, 3])('sends repeated original text once for %i books while compiling every real source identity', (count) => {
    const source = input();
    const passage = '训练集用于学习模型参数，检验集用于评估对未见样本的泛化表现；检验数据不得反向参与参数拟合，且比较结果必须基于相同的数据划分条件。';
    const base = source.sourceEvidence!.items[0]!;
    source.sourceEvidence!.items = Array.from({ length: count }, (_, index) => ({ ...structuredClone(base),
      id: `e${index + 1}`, source: { ...base.source, textbookId: `book${index + 1}`, revisionId: `r${index + 1}` },
      completeSourceBlocks: [{ sourceBlockId: 'b1', content: passage }],
    }));
    source.knowledgePoints[0]!.evidenceItemIds = source.sourceEvidence!.items.map((item) => item.id);
    const before = structuredClone(source);
    const request = buildSpokenSectionRequest(source, 0);
    const sent = JSON.parse(request.prompt).sourceBlocks;
    expect(request.prompt.split(passage)).toHaveLength(2);
    expect(sent).toHaveLength(count);
    expect(sent[0]).toMatchObject({ id: 'e1:b1', text: passage });
    for (let index = 1; index < count; index++) {
      expect(sent[index]).toMatchObject({ id: `e${index + 1}:b1`, textRef: 'e1:b1',
        source: { evidenceItemId: `e${index + 1}`, textbookId: `book${index + 1}`, revisionId: `r${index + 1}` } });
      expect(sent[index]).not.toHaveProperty('text');
    }
    expect(request.sourceBlocks.every((block) => block.text === passage)).toBe(true);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = request.sourceBlocks.map((block) => block.id);
    const compiled = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(compiled.units[0]!.explanationNodes![0]!.sourceBindings).toEqual(Array.from({ length: count }, (_, index) => ({
      evidenceItemId: `e${index + 1}`, sourceBlockIds: ['b1'], textbookId: `book${index + 1}`, revisionId: `r${index + 1}`,
    })));
    expect(buildSpokenSectionRequest(source, 0, [], PREVIOUS_REFERENCE_SPOKEN_SECTION_POLICY).prompt.split(passage)).toHaveLength(count + 1);
    expect(source).toEqual(before);
  });
  it('keeps independent adopted teacher material beside textbook passages only in new requests', () => {
    const source = input();
    source.sourceContext = '混合上下文包含不应重新引入的教材检索内容';
    const saved = buildSpokenSectionRequest(source, 0, [], PREVIOUS_REQUIREMENT_SPOKEN_SECTION_POLICY);
    source.nonTextbookSourceContext = '教师上传实验记录：本次实验采用蓝色样本。';
    const current = buildSpokenSectionRequest(source, 0);
    expect(JSON.parse(current.prompt).additionalSourceContext).toBe(source.nonTextbookSourceContext);
    expect(current.sourceBlocks).toHaveLength(2);
    expect(current.prompt).not.toContain('不应重新引入的教材检索内容');
    expect(buildSpokenSectionRequest(source, 0, [], PREVIOUS_REQUIREMENT_SPOKEN_SECTION_POLICY)).toEqual(saved);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_REQUIREMENT_SPOKEN_SECTION_POLICY,
      rawResponse: response(0), inputFingerprint: saved.fingerprint } }])).toBe(PREVIOUS_REQUIREMENT_SPOKEN_SECTION_POLICY);
    source.knowledgePoints[0]!.evidenceItemIds = [];
    const emptyTextbook = buildSpokenSectionRequest(source, 0);
    expect(emptyTextbook.sourceBlocks).toEqual([]);
    expect(JSON.parse(emptyTextbook.prompt).additionalSourceContext).toBe(source.nonTextbookSourceContext);
    source.sourceEvidence = undefined;
    expect(JSON.parse(buildSpokenSectionRequest(source, 0).prompt).additionalSourceContext).toBe(source.nonTextbookSourceContext);
    source.nonTextbookSourceContext = undefined;
    expect(JSON.parse(buildSpokenSectionRequest(source, 0).prompt).additionalSourceContext).toBe(source.sourceContext);
  });

  it('retains an ungrounded first draft and reports missing traceability without another model call', async () => {
    const source = input();
    source.teachingRequirements = { schemaVersion: 1, conflicts: [], items: [{ id: 'req', kind: 'teacher-directive',
      source: 'teacher', text: '解释训练与检验的区别', sourceKnowledgePointIds: ['k1'] }] };
    const author = vi.fn(async (_request, index: number) => {
      const raw = JSON.parse(response(index));
      raw.segments.forEach((segment: { sourceRefs: string[]; text: string }) => {
        segment.sourceRefs = []; segment.text = '今天我们学习这个词。';
      });
      return JSON.stringify(raw);
    });
    const blueprint = await generateSpokenTeachingBlueprint(source, 'traceability', author);
    expect(author).toHaveBeenCalledTimes(2);
    expect(blueprint.qualityDiagnostics).toEqual(expect.arrayContaining([
      expect.stringContaining('教学要求关联待核对 [req/k1]'), expect.stringContaining('教材来源关联待核对 [k1]'),
    ]));
    expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.content).toBe('今天我们学习这个词。');
    const archived = { ...blueprint, qualityDiagnostics: [] };
    const replayed = revalidateStoredTeachingBlueprint(archived, source);
    expect(replayed.issues).toEqual([]);
    expect(replayed.blueprint?.qualityDiagnostics).toEqual(blueprint.qualityDiagnostics?.filter((issue) => issue.includes('关联待核对')));
    expect(replayed.blueprint?.sections).toBe(archived.sections);
    expect(archived.qualityDiagnostics).toEqual([]);
    const corrected = structuredClone(replayed.blueprint!);
    corrected.qualityDiagnostics!.push('保留其他真实诊断');
    corrected.sections[0]!.units[0]!.requirementIds = ['req'];
    corrected.sections[0]!.units[0]!.explanationNodes![0]!.sourceBindings = [
      { evidenceItemId: 'e1', sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' },
    ];
    expect(revalidateStoredTeachingBlueprint(corrected, source).blueprint?.qualityDiagnostics).toEqual(['保留其他真实诊断']);
  });

  it('accepts paraphrases and diagnoses requirement association per source theme without demanding every paragraph cite', async () => {
    const source = input();
    source.teachingRequirements = { schemaVersion: 1, conflicts: [], items: [
      { id: 'shared', kind: 'highlight', source: 'teacher', text: '分别说明用途', sourceKnowledgePointIds: ['k1', 'k2'] },
      { id: 'other', kind: 'teacher-directive', source: 'teacher', text: '作品提交', sourceKnowledgePointIds: [], appliesTo: 'other-stage' },
      { id: 'activity', kind: 'stage-requirement', source: 'teacher', text: '学生操作', sourceKnowledgePointIds: [], responsibility: 'learner-activity' },
    ] };
    const blueprint = await generateSpokenTeachingBlueprint(source, 'paraphrase', async (_request, index) => {
      const raw = JSON.parse(response(index));
      if (index === 0) { raw.segments[0].text = '模型通过训练数据调整自己的参数。'; raw.segments[0].requirementIds = ['shared']; }
      return JSON.stringify(raw);
    });
    expect(blueprint.qualityDiagnostics?.filter((issue) => issue.includes('关联待核对'))).toEqual([
      expect.stringContaining('教学要求关联待核对 [shared/k2]'),
    ]);
  });

  it('authors paced reasoning only for pinned new tasks and fingerprints the distinct speech contract', () => {
    const legacyInput = input();
    const legacy = buildSpokenSectionRequest(legacyInput, 0);
    const pinnedInput = { ...legacyInput, whiteboardTeachingPolicy: 'reasoning-board-v1' as const };
    const pinned = buildSpokenSectionRequest(pinnedInput, 0);
    const animated = buildSpokenSectionRequest({ ...pinnedInput, whiteboardDemonstrationPolicy: 'demonstration-board-v1' }, 0);
    const resource = buildSpokenSectionRequest({ ...pinnedInput, teachingAnimationPolicy: 'teaching-animation-v1' }, 0);
    const html = buildSpokenSectionRequest({ ...pinnedInput, teachingAnimationPolicy: 'teaching-animation-v2' }, 0);
    const authored = buildSpokenSectionRequest({ ...pinnedInput, teachingAnimationPolicy: 'teaching-animation-v3' }, 0);
    expect(authored.system).toContain('教学动作编排v3');
    expect(authored.system).toContain('没有动画是合法默认');
    expect(authored.fingerprint).not.toBe(html.fingerprint);
    expect(authored.prompt).toBe(html.prompt);
    expect(html.system).toContain('HTML教学动画v2');
    expect(html.system).toContain('索引递增');
    expect(html.system).not.toContain('Reasoning whiteboard policy (reasoning-board-v1)');
    expect(html.fingerprint).not.toBe(resource.fingerprint);
    expect(html.prompt).toBe(resource.prompt);
    expect(resource.system).toContain('独立教学动画资源');
    expect(resource.system).not.toContain('Reasoning whiteboard policy (reasoning-board-v1)');
    expect(resource.system).not.toContain('Teaching demonstration policy (demonstration-board-v1)');
    expect(resource.fingerprint).not.toBe(animated.fingerprint);
    expect(resource.prompt).toBe(legacy.prompt);
    expect(animated.system).toContain('Teaching demonstration policy (demonstration-board-v1)');
    expect(pinned.system).not.toContain('Teaching demonstration policy (demonstration-board-v1)');
    expect(animated.fingerprint).not.toBe(pinned.fingerprint);
    expect(animated.prompt).toBe(pinned.prompt);
    expect(legacy.system).not.toContain('Reasoning whiteboard policy (reasoning-board-v1)');
    expect(pinned.system).toContain('Reasoning whiteboard policy (reasoning-board-v1)');
    expect(pinned.system).toContain('Speech length and missing PPT detail alone never justify opening it');
    expect(pinned.system).toContain('make one justified change at each step');
    expect(pinned.system).toContain('must not rewrite it or create a second explanation');
    expect(pinned.system).toContain('aligned formula derivation');
    expect(pinned.prompt).toBe(legacy.prompt);
    expect(pinned.fingerprint).not.toBe(legacy.fingerprint);
    expect(teachingBlueprintInputFingerprint(pinnedInput)).not.toBe(teachingBlueprintInputFingerprint(legacyInput));
    expect(teachingBlueprintContentFingerprint(pinnedInput)).not.toBe(teachingBlueprintContentFingerprint(legacyInput));
    expect(buildSpokenSectionRequest({ ...legacyInput }, 0)).toEqual(legacy);
  });

  it('keeps compiled content at 45 minutes without spending the 15 minute student reserve', async () => {
    const source = input();
    source.classroomTimeBudget = knowledgeLectureContentBudget(3600);
    source.totalDurationSec = source.classroomTimeBudget.contentDurationSec;
    source.sectionPlans = source.sectionPlans!.map((plan) => ({ ...plan, teachingBudgetSec: 1188 }));
    const request = buildSpokenSectionRequest(source, 0);
    const payload = JSON.parse(request.prompt);
    expect(payload.classroomTimeBudget).toMatchObject({ totalDurationSec: 3600, contentDurationSec: 2700, studentReserveDurationSec: 900 });
    expect(payload.speechBudget.targetDurationSec).toBe(1350);
    expect(payload.speechBudget.sectionTotalDurationSec).toBe(1350);
    expect(payload.speechBudget).not.toHaveProperty('teachingAndOperationBudgetSec');
    expect(payload.speechBudget.guidance).toContain('全部预计操作秒数');
    expect(payload.classroomTimeBudget.guidance).toContain('不再次打折');
    const blueprint = await generateSpokenTeachingBlueprint(source, 'student-reserve', async (_request, index) => response(index));
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(blueprint.budget.totalDurationSec).toBe(2700);
    expect(outlines.reduce((sum, page) => sum + (page.targetDurationSec ?? 0), 0)).toBe(2700);
    expect(validateTeachingBlueprintBudget(blueprint, outlines, { reviewContent: false })).toEqual([]);
  });

  it('keeps requirement references distinct from original evidence and preserves an existing oral request', () => {
    const source = input();
    source.sourceEvidence = undefined;
    source.knowledgePoints[0]!.evidenceItemIds = [];
    source.teachingRequirements = { schemaVersion: 1, conflicts: [], items: [{ id: 'requirement-teacher-directive-known',
      kind: 'teacher-directive', source: 'teacher', text: '用可观察的现象解释，不引入微观推导', sourceKnowledgePointIds: [] }] };
    const request = buildSpokenSectionRequest(source, 0, [], PREVIOUS_ORAL_SPOKEN_SECTION_POLICY);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['requirement-teacher-directive-known'];
    raw.segments[1].requirementIds = ['requirement-teacher-directive-known'];
    const original = JSON.stringify(raw);
    const section = compileSpokenSection(original, source, 0, request);
    expect(section.units[0]!.requirementIds).toEqual(['requirement-teacher-directive-known']);
    expect(section.units[0]!.sourceKind).toBe('general-knowledge');
    expect(section.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    expect(section.units[0]!.explanationNodes!.every((node) => node.sourceBindings?.length === 0 && node.provenance === 'general-knowledge')).toBe(true);
    expect(section.pages[0]!.introducesNodeIds).toEqual(['teaching-section-1:s1', 'teaching-section-1:s2']);
    expect(section.qualityDiagnostics).toEqual(expect.arrayContaining([expect.stringContaining('不作为教材原文证据')]));
    expect(JSON.stringify(raw)).toBe(original);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_ORAL_SPOKEN_SECTION_POLICY } }])).toBe(PREVIOUS_ORAL_SPOKEN_SECTION_POLICY);
    const next = buildSpokenSectionRequest(source, 0);
    expect(semanticRequest(next)).toEqual(semanticRequest(request));
    expect(next.system).toContain('sourceBlocks 为空时 sourceRefs 必须为 []');
    expect(next.system).toContain('segment.requirementIds');
    expect(request.system).not.toContain('引用身份：segments.sourceRefs');
  });

  it('resolves real sources alongside requirement tracking and rejects unsent or fabricated references', () => {
    const source = input();
    source.teachingRequirements = { schemaVersion: 1, conflicts: [], items: [{ id: 'requirement-known',
      kind: 'teacher-directive', source: 'teacher', text: '解释训练的用途', sourceKnowledgePointIds: [] }] };
    const request = buildSpokenSectionRequest(source, 0);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs.push('requirement-known');
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(section.units[0]!.explanationNodes![0]!.sourceBindings).toEqual([
      { evidenceItemId: 'e1', sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' },
    ]);
    expect(section.units[0]!.requirementIds).toEqual(['requirement-known']);
    source.teachingRequirements.items.push({ id: 'later-requirement', kind: 'teacher-directive', source: 'teacher', text: '未曾发送', sourceKnowledgePointIds: [] });
    for (const ref of ['later-requirement', 'requirement-invented', 'missing-source']) {
      raw.segments[0].sourceRefs = [ref];
      expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow(`口播段落引用未知原文：${ref}`);
    }
    raw.segments[0].sourceRefs = [];
    raw.segments[0].requirementIds = ['later-requirement'];
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('口播段落引用未知教学要求');
  });

  it('sends the shared natural oral instructions in the first author request without changing the adopted page and source inputs', () => {
    const source = input();
    const savedRequest = buildSpokenSectionRequest(source, 0, [], PREVIOUS_SOURCE_SPOKEN_SECTION_POLICY);
    const firstRequest = buildSpokenSectionRequest(source, 0);
    expect(firstRequest.authoringPolicy).toBe(SPOKEN_SECTION_POLICY);
    expect(firstRequest.system).toContain("write the teacher's complete utterance to be read verbatim by TTS");
    expect(firstRequest.system).toContain('Write for hearing once');
    expect(firstRequest.system).toContain('Do not replace the colon with a comma or a semicolon-separated mini-outline');
    expect(firstRequest.system).toContain('“最后收束：”“原文举例：”');
    expect(firstRequest.system).toContain('Before returning the first draft in this same authoring response');
    expect(firstRequest.system).toContain('Do not output this self-check, commission another review call');
    expect(semanticRequest(firstRequest)).toEqual(semanticRequest(savedRequest));
    expect(firstRequest.sourceBlocks).toEqual(savedRequest.sourceBlocks);
    expect(firstRequest.fingerprint).not.toBe(savedRequest.fingerprint);
    expect(savedRequest.system).not.toContain('Adaptive teaching and narration');
  });

  // Fixed receipts captured from the archived implementation guard restoration
  // against an accidental prompt, source selection or contract upgrade.
  it.each([
    [LEGACY_SPOKEN_SECTION_POLICY, 'afb20915533c99d118e54abbae73972f1603fdcbc6cdb517250ccbd34a691413'],
    [PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY, '125bcec3ac68f312049eb21f9b04d2cd707c800682ba80953ead953e8383501d'],
    [PREVIOUS_SOURCE_SPOKEN_SECTION_POLICY, '405d55a8b597e288bf4d7f9ff90f63d16f1b439eea695731710c36b394fbfc46'],
  ] as const)('preserves the original request receipt when replaying %s', (policy, fingerprint) => {
    const saved = { authoringPolicy: policy, rawResponse: policy === LEGACY_SPOKEN_SECTION_POLICY ? legacyResponse(0) : response(0),
      inputFingerprint: fingerprint, attemptsStarted: 1 };
    const before = structuredClone(saved);
    const restoredPolicy = savedSpokenSectionPolicy([{ state: saved }]);
    const request = buildSpokenSectionRequest(input(), 0, [], restoredPolicy);
    expect(restoredPolicy).toBe(policy);
    expect(request.fingerprint).toBe(saved.inputFingerprint);
    expect(request.system).not.toContain('Adaptive teaching and narration');
    const compiled = compileSpokenSection(saved.rawResponse, input(), 0, request);
    expect(compiled.units[0]!.explanationNodes!.map((node) => node.content))
      .toEqual(JSON.parse(saved.rawResponse).segments.map((segment: { text: string }) => segment.text));
    expect(saved).toEqual(before);
  });

  it('persists each first response exactly as compiled with one author call per section and no style repair or diagnostic layer', async () => {
    const source = input();
    const rawResponses = [0, 1].map((index) => {
      const raw = JSON.parse(response(index));
      // Restoring a purchased response must not silently replace its text,
      // even if it predates the improved first-draft wording instructions.
      raw.segments[0].text = index === 0 ? '训练集：用于学习模型参数。原文举例：一个分类任务。' : '最后收束：检验数据不参与参数学习。';
      return JSON.stringify(raw);
    });
    const author = vi.fn(async (_request, index: number) => rawResponses[index]!);
    const persist = vi.fn(async () => undefined);
    const blueprint = await generateSpokenTeachingBlueprint(source, 'oral-first-draft', author, persist);
    expect(author).toHaveBeenCalledTimes(2);
    expect(persist).toHaveBeenCalledTimes(2);
    for (const [index, section] of blueprint.sections.entries()) {
      const request = author.mock.calls[index]![0];
      const compiled = compileSpokenSection(rawResponses[index]!, source, index, request);
      expect(section).toEqual(compiled);
      expect(persist.mock.calls[index]).toEqual([compiled, request, index, rawResponses[index]]);
      expect(section.units[0]!.explanationNodes!.map((node) => node.content))
        .toEqual(JSON.parse(rawResponses[index]!).segments.map((segment: { text: string }) => segment.text));
    }
    expect(JSON.parse(author.mock.calls[1]![0].prompt).previousSpokenEnding)
      .toEqual(JSON.parse(rawResponses[0]!).segments.map((segment: { text: string }) => segment.text));
  });

  it('retains the authored page meaning and weights through compilation and teacher confirmation without a display projection', async () => {
    const source = input();
    source.teachingAnimationPolicy = 'teaching-animation-v5';
    const authored = JSON.parse(response(0));
    authored.pages[0].teachingSurface = 'animation';
    authored.sharedContext = { learningPurpose: '解释不同数据的职责', caseId: '', caseFacts: ['同一分类任务'],
      fixedWording: [], stableTerms: ['模型参数'], conceptBoundaries: ['检验数据不参与参数学习'] };
    authored.pages[0].taskConnection = { mode: 'none', rationale: '直接理解数据职责' };
    authored.pages[0].presentationItems = [{ text: '多余旧投影不能覆盖页要点', nodeIds: ['不存在的段落'], role: 'key-point' }];
    const author = vi.fn(async (_request, index: number) => index === 0 ? JSON.stringify(authored) : response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'joint-pages', author);
    const page = blueprint.sections[0]!.pages[0]!;
    expect(page.teachingSurface).toBe('animation');
    expect(page).toMatchObject({ description: authored.pages[0].description, keyPoints: authored.pages[0].keyPoints,
      teachingObjective: authored.pages[0].teachingObjective, estimatedTeachingWeight: 2,
      entryPoint: authored.pages[0].entryPoint, taskConnection: authored.pages[0].taskConnection });
    expect(page).not.toHaveProperty('presentationItems');
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]).toMatchObject({ description: page.description, keyPoints: page.keyPoints,
      teachingBrief: { pptPlanningVersion: PPT_PAGE_PLANNING_VERSION, sharedContext: authored.sharedContext,
        teachingPlan: { entryPoint: page.entryPoint, taskConnection: page.taskConnection } } });
    expect(outlines[0]!.teachingBrief!.teachingPlan).not.toHaveProperty('presentationItems');
    expect(outlines[0]!.teachingBrief!.teachingPlan!.teachingSurface).toBe('animation');
    expect(outlines[0]!.teachingBrief!.teachingPlan!.presentationContent).toEqual(page.keyPoints);
    const approved = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    expect(approved.sections[0]!.pages[0]).toEqual(page);
    expect(approved.sections[0]!.units).toEqual(blueprint.sections[0]!.units);
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('keeps page-count guidance diagnostic even when a complete first draft falls outside its range', () => {
    const source = input();
    const request = buildSpokenSectionRequest(source, 0);
    const context = JSON.parse(request.prompt).pagePlanningContext;
    expect(context).toMatchObject({ sectionTotalDurationSec: 300, allocation: 'use-workload-first-speechBudget', suggestedPageRange: [2, 3],
      courseSections: [{ title: '训练', knowledgePointIds: ['k1'] }, { title: '检验', knowledgePointIds: ['k2'] }] });
    const raw = JSON.parse(response(0));
    raw.segments = Array.from({ length: 4 }, (_, index) => ({ ...raw.segments[0], id: `s${index + 1}`,
      text: `第${index + 1}项独立分析的完整解释。` }));
    raw.pages = raw.segments.map((segment: { id: string }, index: number) => ({ ...raw.pages[0],
      title: `独立分析${index + 1}`, segmentIds: [segment.id] }));
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(section.pages).toHaveLength(4);
    expect(section.units[0]!.explanationNodes).toHaveLength(4);
    expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('首稿 4 页'));
    expect(section.teachingDurationSec + section.learnerActivityDurationSec + section.assessmentDurationSec + (section.transitionDurationSec ?? 0)).toBe(300);
  });

  it.each(['source-spoken-section-v99', '', 99])('rejects an explicit unknown saved contract (%s) without falling back to the legacy planner', (authoringPolicy) => {
    const state = { authoringPolicy, attemptsStarted: 1, rawResponse: response(0) };
    const original = structuredClone(state);
    expect(() => savedSpokenSectionPolicy([{ state }])).toThrow('未知的联合创作合同');
    expect(state).toEqual(original);
  });

  it('restores each saved authoring policy with its original compiler rather than silently upgrading it', async () => {
    expect(savedSpokenSectionPolicy([])).toBe(SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([], PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY)).toBe(PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { attemptsStarted: 1 } }], PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY)).toBe(LEGACY_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_PAGE_REFERENCE_POLICY, rawResponse: response(0) } }], PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY)).toBe(PREVIOUS_PAGE_REFERENCE_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { rawResponse: legacyResponse(0) } }])).toBe(LEGACY_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { attemptsStarted: 1 } }])).toBe(LEGACY_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: SPOKEN_SECTION_POLICY, rawResponse: response(0) } }])).toBe(SPOKEN_SECTION_POLICY);
    expect(() => savedSpokenSectionPolicy([{ state: { rawResponse: legacyResponse(0) } },
      { state: { authoringPolicy: SPOKEN_SECTION_POLICY } }])).toThrow('合同冲突');
    const oldRequest = buildSpokenSectionRequest(input(), 0, [], LEGACY_SPOKEN_SECTION_POLICY);
    const newRequest = buildSpokenSectionRequest(input(), 0);
    expect(oldRequest.fingerprint).not.toBe(newRequest.fingerprint);
    const legacy = await generateSpokenTeachingBlueprint(input(), 'legacy', async (_request, index) => legacyResponse(index),
      undefined, LEGACY_SPOKEN_SECTION_POLICY);
    const modern = await generateSpokenTeachingBlueprint(input(), 'modern', async (_request, index) => response(index));
    expect(legacy.sections[0]).not.toHaveProperty('pptPlanningVersion');
    expect(legacy.sections[0]!.pages[0]!.presentationItems![0]!.text).toBe('旧显示要点');
    expect(modern.sections[0]!.pptPlanningVersion).toBe(PPT_PAGE_PLANNING_VERSION);
    expect(modern.sections[0]!.pages[0]).not.toHaveProperty('presentationItems');
    const archivedNative = await Promise.all(([PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY, PREVIOUS_SOURCE_SPOKEN_SECTION_POLICY] as const)
      .map((policy) => generateSpokenTeachingBlueprint(input(), policy, async (_request, index) => response(index), undefined, policy)));
    for (const blueprint of [legacy, ...archivedNative, modern]) {
      const before = structuredClone(blueprint);
      const aiCall = vi.fn();
      const restored = await generateTeachingBlueprint(input(), aiCall, { repairFrom: {
        candidate: blueprint, issues: ['saved diagnostic'], preserveAcceptedPagePlans: true,
      } });
      expect(aiCall).not.toHaveBeenCalled();
      expect(restored.sections).toEqual(before.sections);
      expect(blueprint).toEqual(before);
    }
  });

  it('groups long continuous paragraphs by their adopted visual task and preserves speech and source bindings when split', () => {
    const source = input(), request = buildSpokenSectionRequest(source, 0), raw = JSON.parse(response(0));
    raw.segments[0].text = '训练集用于学习模型参数，接着观察同一个学习任务中的实际记录。'.repeat(100);
    raw.segments[1].text = '在这个任务中，用具体案例继续解释记录和参数的关系。'.repeat(100);
    raw.pages[0].keyPoints = ['训练集用于学习模型参数。'];
    const combined = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    const first = structuredClone(raw.pages[0]);
    raw.pages = [{ ...first, segmentIds: ['s1'] }, { ...first, title: '对应观察', segmentIds: ['s2'],
      keyPoints: ['观察记录与参数的关系。'] }];
    const split = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(combined.pages).toHaveLength(1);
    expect(split.pages).toHaveLength(2);
    expect(split.units.flatMap((unit) => unit.explanationNodes ?? []))
      .toEqual(combined.units.flatMap((unit) => unit.explanationNodes ?? []));
    expect(split.pages.flatMap((page) => page.introducesNodeIds ?? []))
      .toEqual(combined.pages.flatMap((page) => page.introducesNodeIds ?? []));
    expect(split.units.flatMap((unit) => unit.knowledgePointIds)).toEqual(combined.units.flatMap((unit) => unit.knowledgePointIds));
    expect(combined.units.flatMap((unit) => unit.explanationNodes!.map((node) => node.content)))
      .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    expect(JSON.parse(request.prompt).pagePlanningContract).toEqual({
      planningVersion: PPT_PAGE_PLANNING_CONTRACT.planningVersion, authority: 'pages.displayGroups/visualRelationship/interactionPlan',
      renderedAuthority: ['displayGroups', 'visualRelationship', 'interactionPlan'],
      planningMetadata: ['description', 'teachingObjective', 'entryPoint', 'readingOrder', 'taskConnection'],
    });
    expect(request.system).toContain('displayGroups 存在时是唯一展示正文');
    expect(request.authoringPolicy).toBe(SPOKEN_SECTION_POLICY);
    expect(combined.pages[0]!.keyPoints).toEqual(['训练集用于学习模型参数。']);
    expect(combined.pages[0]).not.toHaveProperty('presentationItems');
    expect(combined.qualityDiagnostics).toContainEqual(expect.stringContaining('保留实际内容与分页'));
  });

  it.each([
    ['direct knowledge', '训练集用于学习模型参数。'],
    ['precise conditions and quantities', '训练集用于学习模型参数。在本例的100个样本中，80个用于训练，20个留作检验。检验样本不参与参数学习。'],
    ['author comparison', '甲作者强调训练集用于学习模型参数。乙作者强调训练集与检验集的用途不同。'],
    ['scoped standard', '标准甲规定的训练数据划分适用于它覆盖的任务，不代表所有任务都必须按同一比例划分。'],
  ])('prompts direct teaching while preserving sourced %s speech and bindings', (_scenario, speech) => {
    const source = input();
    source.sourceEvidence!.items[0]!.completeSourceBlocks![0]!.content = speech;
    const request = buildSpokenSectionRequest(source, 0);
    expect(request.system).toContain('不加“教材指出”“教材中提到”“书中说”“根据提供的资料”等无教学作用的来源前缀');
    expect(request.system).toContain('保留权威定义、事实、数量、否定、不确定性和必要条件');
    expect(request.system).toContain('来源编号和证据关系放在 sourceRefs 等后台字段');
    expect(request.system).toContain('比较不同作者观点、分析原文措辞或说明特定标准的适用范围');
    expect(request.system).toContain('不将特定观点或有范围的规定讲成普遍结论');
    const authored = JSON.parse(response(0));
    authored.segments[0].text = speech;
    const section = compileSpokenSection(JSON.stringify(authored), source, 0, request);
    expect(section.units[0]!.explanationNodes![0]).toMatchObject({
      id: 'teaching-section-1:s1', content: speech,
      sourceBindings: [{ evidenceItemId: 'e1', sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' }],
    });
    expect(section.units[0]!.explanationNodes!.map((node) => node.id)).toEqual(['teaching-section-1:s1', 'teaching-section-1:s2']);
    expect(source.sourceEvidence!.items[0]!.completeSourceBlocks![0]!.content).toBe(speech);
  });

  it('writes each confirmed section once from original blocks and conserves the full stage budget', async () => {
    const author = vi.fn(async (_request, index: number) => response(index));
    const blueprint = await generateSpokenTeachingBlueprint(input(), 'input', author);
    expect(author).toHaveBeenCalledTimes(2);
    expect(author.mock.calls[0]![0].prompt).toContain('教材中完整的对应案例');
    expect(author.mock.calls[0]![0].prompt).not.toContain('这份上游生成解释不应成为口播依据');
    expect(JSON.parse(author.mock.calls[0]![0].prompt).learningObjectives).toEqual(['理解训练与检验']);
    expect(JSON.parse(author.mock.calls[0]![0].prompt).scope.knowledgePoints[0]).not.toHaveProperty('masteryBoundary');
    expect(JSON.parse(author.mock.calls[0]![0].prompt).scope.role).toContain('不是事实依据');
    expect(JSON.parse(author.mock.calls[0]![0].prompt)).not.toHaveProperty('additionalSourceContext');
    expect(author.mock.calls[1]![0].prompt).toContain('接着用完整案例继续解释');
    expect(blueprint.budget.totalDurationSec).toBe(600);
    expect(blueprint.budget.assessmentDurationSec).toBe(294);
    expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.sourceBindings).toEqual([
      { evidenceItemId: 'e1', sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' },
    ]);
    expect(blueprint.sections.every((section) => section.units.every((unit) => unit.explanation === ''))).toBe(true);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines.every((outline) => outline.teachingBrief?.explanation === '')).toBe(true);
    expect(outlines.filter((outline) => outline.type !== 'quiz').every((outline) => outline.teachingBrief?.teachingPlan?.newContent === '')).toBe(true);
    expect(validateTeachingBlueprintBudget(blueprint, outlines)).toEqual([]);
    expect(outlines[0]!.teachingBrief?.manuscript).toEqual({ sectionId: 'teaching-section-1',
      segmentIds: ['teaching-section-1:s1', 'teaching-section-1:s2'] });
    expect(outlines[1]!.teachingBrief?.manuscript).toEqual(outlines[0]!.teachingBrief?.manuscript);
    expect(outlines[0]!.teachingBrief).not.toHaveProperty('authoring');
    expect(blueprint).not.toHaveProperty('knowledgeAuthoring');
    expect(revalidateStoredTeachingBlueprint(blueprint, input()).blueprint).toBe(blueprint);
  });

  it('honors an explicitly cleared evidence selection without restoring sources through context or old mappings', () => {
    const source = input();
    source.knowledgePoints[0]!.evidenceItemIds = [];
    source.sourceContext = '旧检索上下文不应越过教师确认来源';
    source.sourceEvidence!.mappings = [{ sourceKnowledgePointId: 'k1', sourceKnowledgePointName: '训练',
      evidenceItemIds: ['e1'], status: 'direct', rationale: '已保存检索映射' }];
    const request = buildSpokenSectionRequest(source, 0);
    expect(request.sourceBlocks).toEqual([]);
    expect(request.prompt).not.toContain('旧检索上下文');
    expect(request.prompt).not.toContain('训练集用于学习模型参数');
    delete source.knowledgePoints[0]!.evidenceItemIds;
    expect(buildSpokenSectionRequest(source, 0).sourceBlocks).toHaveLength(2);
  });

  it('sends the complete adopted source unit rather than only its retrieval quote, while saved native requests keep their identity', () => {
    const source = input(), item = source.sourceEvidence!.items[0]!;
    item.completeSourceBlocks = undefined;
    item.source.sourceBlockIds = ['b1', 'b2'];
    item.source.quote = '第一项说明身体的基础作用。';
    item.content = `${item.source.quote}\n第二项说明环境也是认知系统的一部分。`;
    const previous = buildSpokenSectionRequest(source, 0, [], PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY);
    expect(previous.prompt).not.toContain('环境也是认知系统的一部分');
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY,
      rawResponse: response(0) } }])).toBe(PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY);
    const current = buildSpokenSectionRequest(source, 0);
    expect(current.prompt).toContain('环境也是认知系统的一部分');
    const previousSource = buildSpokenSectionRequest(source, 0, [], PREVIOUS_SOURCE_SPOKEN_SECTION_POLICY);
    expect(semanticRequest(previousSource)).toEqual(semanticRequest(current));
    expect(previousSource.sourceBlocks).toEqual(current.sourceBlocks);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['e1:adopted-original'];
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, current).units[0]!.explanationNodes![0]!.sourceBindings)
      .toEqual([{ evidenceItemId: 'e1', sourceBlockIds: ['b1', 'b2'], textbookId: 'book', revisionId: 'r1' }]);
    raw.segments[0].sourceRefs = ['b1'];
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, current).units[0]!.explanationNodes![0]!.sourceBindings![0]!.sourceBlockIds)
      .toEqual(['b1']);
    expect(buildSpokenSectionRequest(source, 0, [], PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY)).toEqual(previous);
    item.kind = 'concept';
    expect(buildSpokenSectionRequest(source, 0).prompt).not.toContain('环境也是认知系统的一部分');
  });

  it('binds original block IDs and complete IDs to the same adopted passage without rewriting speech', async () => {
    const author = vi.fn(async (_request, index: number) => {
      const raw = JSON.parse(response(index));
      if (index === 0) raw.segments[0].sourceRefs = ['b1', 'e1:b1', 'b1'];
      return JSON.stringify(raw);
    });
    const blueprint = await generateSpokenTeachingBlueprint(input(), 'input', author);
    const node = blueprint.sections[0]!.units[0]!.explanationNodes![0]!;
    expect(node.content).toBe(JSON.parse(response(0)).segments[0].text);
    expect(node.sourceBindings).toEqual([
      { evidenceItemId: 'e1', sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' },
    ]);
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('retains adopted evidence wrappers for the same immutable block', async () => {
    const source = input();
    source.sourceEvidence!.items.push({ ...structuredClone(source.sourceEvidence!.items[0]!), id: 'e2' });
    source.knowledgePoints[0]!.evidenceItemIds!.push('e2');
    const blueprint = await generateSpokenTeachingBlueprint(source, 'input', async (_request, index) => {
      const raw = JSON.parse(response(index));
      if (index === 0) raw.segments[0].sourceRefs = ['b1'];
      return JSON.stringify(raw);
    });
    expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.sourceBindings!.map((source) => source.evidenceItemId))
      .toEqual(['e1', 'e2']);
  });

  it('compiles an adopted process block under a copied concept wrapper without changing the speech or request identity', async () => {
    const source = input();
    const process = structuredClone(source.sourceEvidence!.items[0]!);
    process.id = 'process';
    process.completeSourceBlocks = [{ sourceBlockId: 'step', content: '第一步明确任务，第二步进入情境。' }];
    source.sourceEvidence!.items.push(process);
    source.knowledgePoints[0]!.evidenceItemIds!.push('process');
    const originalRequest = buildSpokenSectionRequest(source, 0);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['e1:step', 'step', 'process:step'];
    const originalResponse = JSON.stringify(raw);
    const author = vi.fn(async (request, index: number) => {
      if (index === 0) expect(request).toEqual(originalRequest);
      return index === 0 ? originalResponse : response(index);
    });
    const blueprint = await generateSpokenTeachingBlueprint(source, 'input', author);
    const section = blueprint.sections[0]!;
    expect(section.units[0]!.explanationNodes![0]!.content).toBe(raw.segments[0].text);
    expect(section.units[0]!.explanationNodes![0]!.sourceBindings).toEqual([
      { evidenceItemId: 'process', sourceBlockIds: ['step'], textbookId: 'book', revisionId: 'r1' },
    ]);
    expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('e1:step → process:step'));
    expect(blueprint.qualityDiagnostics).toEqual(expect.arrayContaining(section.qualityDiagnostics!));
    expect(JSON.stringify(raw)).toBe(originalResponse);
    expect(buildSpokenSectionRequest(source, 0)).toEqual(originalRequest);
    expect(author).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('keeps a playable unverified draft for a nonexistent block in an adopted source (only missing: %s)', async (onlyMissing) => {
    const source = input();
    const request = buildSpokenSectionRequest(source, 0);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = onlyMissing ? ['e1:nonexistent-block'] : ['e1:b1', 'e1:nonexistent-block', 'e1:b2'];
    const savedResponse = JSON.stringify(raw);
    const author = vi.fn(async (_request, index: number) => index === 0 ? savedResponse : response(index));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'input', author);
    const section = blueprint.sections[0]!;
    const nodes = section.units[0]!.explanationNodes!;
    expect(nodes[0]).toMatchObject({ id: 'teaching-section-1:s1', content: raw.segments[0].text, provenance: 'unverified',
      sourceBindings: onlyMissing ? [] : request.sourceBlocks.map((block) => block.source) });
    expect(nodes[1]).toMatchObject({ content: raw.segments[1].text, provenance: 'general-knowledge', sourceBindings: [] });
    expect(section.qualityDiagnostics).toContainEqual(expect.stringMatching(/原文引用待核实 \[teaching-section-1:s1\].*e1:nonexistent-block/u));
    expect(blueprint.qualityDiagnostics).toEqual(expect.arrayContaining(section.qualityDiagnostics!));
    const replay = revalidateStoredTeachingBlueprint(blueprint, source);
    expect(replay.issues).toEqual([]);
    expect(replay.blueprint?.sections).toBe(blueprint.sections);
    expect(replay.blueprint?.qualityDiagnostics).toContainEqual(expect.stringContaining('e1:nonexistent-block'));
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.teachingBrief?.manuscript).toEqual({ sectionId: section.id, segmentIds: nodes.map((node) => node.id) });
    expect(outlines[0]!.teachingBrief?.sourceBindings).toEqual(nodes[0]!.sourceBindings);
    expect(JSON.stringify(raw)).toBe(savedResponse);
    expect(buildSpokenSectionRequest(source, 0)).toEqual(request);
    expect(blueprint.sections).toHaveLength(2);
    expect(author).toHaveBeenCalledTimes(2);
  });

  it('does not treat a known unsent block or an unadopted wrapper as a nonexistent model reference', () => {
    const source = input();
    const unadopted = structuredClone(source.sourceEvidence!.items[0]!);
    unadopted.id = 'unadopted';
    unadopted.completeSourceBlocks = [{ sourceBlockId: 'unsent-block', content: '未采用的真实原文。' }];
    source.sourceEvidence!.items.push(unadopted);
    const request = buildSpokenSectionRequest(source, 0);
    const raw = JSON.parse(response(0));
    for (const ref of ['e1:unsent-block', 'unadopted:b1', 'e1:', 'invented']) {
      raw.segments[0].sourceRefs = ['e1:nonexistent-block', ref];
      expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('未知原文');
    }
  });

  it.each(['textbookId', 'revisionId'] as const)('still rejects a %s conflict after diagnosing a missing block', (key) => {
    const source = input();
    const other = structuredClone(source.sourceEvidence!.items[0]!);
    other.id = 'other';
    other.source[key] = 'another';
    other.completeSourceBlocks = [{ sourceBlockId: 'other-block', content: '另一来源的原文。' }];
    source.sourceEvidence!.items.push(other);
    source.knowledgePoints[0]!.evidenceItemIds!.push('other');
    const request = buildSpokenSectionRequest(source, 0);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['e1:nonexistent-block', 'e1:other-block'];
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('教材或版本不一致');
  });

  it.each(['book', 'revision'] as const)('rejects a complete source block from another %s before authoring', async (change) => {
    const source = input();
    const item = source.sourceEvidence!.items[0]!;
    item.completeSourceBlocks![0]!.source = { ...item.source,
      ...(change === 'book' ? { textbookId: 'other-book' } : { revisionId: 'r2' }) };
    const author = vi.fn(async (_request, index: number) => response(index));
    await expect(generateSpokenTeachingBlueprint(source, 'input', author)).rejects.toThrow('教材或版本身份');
    expect(author).not.toHaveBeenCalled();
  });

  it('rejects conflicting contents under one adopted source address instead of overwriting its passage', async () => {
    const source = input();
    source.sourceEvidence!.items[0]!.completeSourceBlocks!.push({ sourceBlockId: 'b1', content: '同一编号下另一段不一致的原文。' });
    const author = vi.fn(async (_request, index: number) => response(index));
    await expect(generateSpokenTeachingBlueprint(source, 'input', author)).rejects.toThrow('不同的原文内容');
    expect(author).not.toHaveBeenCalled();
  });

  it.each(['book', 'revision', 'text'] as const)('rejects a bare block ID with conflicting %s identity and accepts an exact ID', async (change) => {
    const source = input();
    const other = { ...structuredClone(source.sourceEvidence!.items[0]!), id: 'e2' };
    if (change === 'book') other.source.textbookId = 'another-book';
    if (change === 'revision') other.source.revisionId = 'r2';
    if (change === 'text') other.completeSourceBlocks![0]!.content = '另一个原文段落。';
    source.sourceEvidence!.items.push(other);
    source.knowledgePoints[0]!.evidenceItemIds!.push('e2');
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['b1'];
    const author = vi.fn(async (_request, index: number) => index === 0 ? JSON.stringify(raw) : response(index));
    await expect(generateSpokenTeachingBlueprint(source, 'input', author)).rejects.toThrow('存在歧义');
    expect(author).toHaveBeenCalledTimes(1);
    raw.segments[0].sourceRefs = ['e1:b1'];
    await expect(generateSpokenTeachingBlueprint(source, 'input', author)).resolves.toBeDefined();
  });

  it('does not resolve an original block outside the confirmed adoption', async () => {
    const source = input();
    source.knowledgePoints[0]!.evidenceItemIds = [];
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['b1'];
    await expect(generateSpokenTeachingBlueprint(source, 'input', async () => JSON.stringify(raw)))
      .rejects.toMatchObject({ generationFailureKind: 'invalid-generated-output', isRetryable: false });
  });

  it.each(['source', 'figure'] as const)('resolves adopted %s list passages already sent outside retrieval anchors while preserving the saved request and speech', (kind) => {
    const source = input();
    const steps = [{ label: '目标分析', sourceBlockId: 'step-title', excerptBlockId: 'step-body',
      excerpt: '先确定目标，再根据目标选择任务。' }];
    if (kind === 'source') {
      source.sourceEvidence!.items[0]!.sourceSequences = [{ kind: 'ordered-steps', anchorSourceBlockId: 'step-title', steps }];
      source.sourceSequences = [{ resourceId: 'source-sequence:step-title', knowledgePointIds: ['k1'],
        required: false, orderedSteps: steps, scope: 'knowledge-point', coveragePolicy: 'authored-scope' }];
    } else {
      source.sourceEvidence!.items[0]!.figureSequences = [{ kind: 'ordered-steps', figureId: 'figure', steps }];
      source.textbookFigures = [{ resourceId: 'figure-resource', figureId: 'figure', knowledgePointIds: ['k1'],
        relation: 'direct', required: false, sourceTitle: '原文图示', orderedSteps: steps }];
    }
    const request = buildSpokenSectionRequest(source, 0);
    const before = structuredClone(request);
    expect(request.sourceBlocks).toHaveLength(2);
    const raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['step-title', 'e1:step-body'];
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(section.units[0]!.explanationNodes![0]).toMatchObject({ content: raw.segments[0].text,
      sourceBindings: [
        { evidenceItemId: 'e1', sourceBlockIds: ['step-title'], textbookId: 'book', revisionId: 'r1' },
        { evidenceItemId: 'e1', sourceBlockIds: ['step-body'], textbookId: 'book', revisionId: 'r1' },
      ] });
    raw.segments[0].sourceRefs = ['step-title:step-body'];
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).units[0]!.explanationNodes![0]!.sourceBindings)
      .toEqual(section.units[0]!.explanationNodes![0]!.sourceBindings);
    raw.segments[0].sourceRefs = ['step-body:step-title'];
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('未知原文');
    raw.segments[0].sourceRefs = ['step-title', 'e1:step-body'];
    expect(request).toEqual(before);
    expect(buildSpokenSectionRequest(source, 0)).toEqual(before);
    const second = structuredClone(source.sourceEvidence!.items[0]!);
    second.id = 'e2';
    second.completeSourceBlocks!.push({ sourceBlockId: 'step-title', content: '1. 目标分析' });
    source.sourceEvidence!.items.push(second);
    source.knowledgePoints[0]!.evidenceItemIds!.push('e2');
    const sharedRequest = buildSpokenSectionRequest(source, 0);
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, sharedRequest).units[0]!.explanationNodes![0]!.sourceBindings)
      .toEqual(expect.arrayContaining([
        { evidenceItemId: 'e1', sourceBlockIds: ['step-title'], textbookId: 'book', revisionId: 'r1' },
        { evidenceItemId: 'e2', sourceBlockIds: ['step-title'], textbookId: 'book', revisionId: 'r1' },
      ]));
    const conflict = structuredClone(source);
    (kind === 'source' ? conflict.sourceEvidence!.items[0]!.sourceSequences! : conflict.sourceEvidence!.items[0]!.figureSequences!)[0]!
      .steps[0]!.excerpt = '不同的原文';
    expect(() => compileSpokenSection(JSON.stringify(raw), conflict, 0, request)).toThrow('原文身份冲突');
    source.knowledgePoints[0]!.evidenceItemIds = [];
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, buildSpokenSectionRequest(source, 0))).toThrow('未知原文');
  });

  it.each(['sequence', 'cycle', 'branch', 'graph'] as const)('preserves a root-level %s graph through compilation and confirmation without changing topology', (topology) => {
    const source = input(), request = buildSpokenSectionRequest(source, 0), raw = JSON.parse(response(0));
    const nodes = [{ id: 'a', label: '目标' }, { id: 'b', label: '实施' }, { id: 'c', label: '评价' }];
    const edges = topology === 'branch' ? [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }]
      : [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, ...(topology === 'cycle' ? [{ from: 'c', to: 'a' }] : [])];
    raw.pages[0].visualRelationship = { kind: 'diagram', description: '观察实际关系', readingOrder: nodes.map((node) => node.label),
      preferredForm: 'diagram', topology, nodes, edges, annotation: '真实教学关系' };
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    const diagram = { topology, nodes, edges, annotation: '真实教学关系' };
    expect(section.pages[0]!.visualRelationship!.diagram).toEqual(diagram);
    const blueprint = { schemaVersion: 3 as const, inputFingerprint: 'source', createdAt: '', assessmentMode: source.assessmentMode,
      sections: [section], budget: { totalDurationSec: 300, teachingDurationSec: section.teachingDurationSec,
        learnerActivityDurationSec: section.learnerActivityDurationSec, assessmentDurationSec: section.assessmentDurationSec,
        teachingRatio: 0.8, assessmentRatio: 0.2 } };
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.visualIntent!.diagram).toEqual(diagram);
    expect(applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines).sections[0]!.pages[0]!.visualRelationship!.diagram).toEqual(diagram);
    expect(section.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(raw.segments.map((node: { text: string }) => node.text));
  });

  it.each(['usage-object', 'reference'] as const)('recovers %s list scope from real taught bindings and merges page subsets without claiming empty or full coverage', (envelope) => {
    const source = input(), item = source.sourceEvidence!.items[0]!;
    const steps = [{ label: '目标分析', sourceBlockId: 'step1', excerptBlockId: 'body1', excerpt: '明确目标' },
      { label: '情境创设', sourceBlockId: 'step2', excerptBlockId: 'body2', excerpt: '设计真实情境' }];
    item.sourceSequences = [{ kind: 'ordered-steps', anchorSourceBlockId: 'step1', steps }];
    source.sourceSequences = [{ resourceId: 'source-sequence:step1', knowledgePointIds: ['k2'], required: false,
      orderedSteps: steps, scope: 'knowledge-point', coveragePolicy: 'authored-scope' }];
    // The adopted original may be a legitimate reference across knowledge
    // responsibilities. Scope must not invent a different page ownership.
    source.sectionPlans![0]!.knowledgePointIds = [...source.sectionPlans![0]!.knowledgePointIds, 'k2'];
    const request = buildSpokenSectionRequest(source, 0), raw = JSON.parse(response(0));
    raw.segments[0].sourceRefs = ['body1']; raw.segments[1].sourceRefs = ['body2'];
    raw.pages = [0, 1].map((index) => ({ ...raw.pages[0], title: `实际条目${index + 1}`, segmentIds: [`s${index + 1}`],
      sourceSequenceUses: [envelope === 'reference' ? 'source-sequence:step1'
        : { resourceId: 'source-sequence:step1', usage: '描述文字不能充作完整覆盖证明' }] }));
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(section.pages.map((page) => page.sourceSequenceUses)).toEqual([
      [{ resourceId: 'source-sequence:step1', coverage: 'selected', sourceStepIds: ['step1'] }],
      [{ resourceId: 'source-sequence:step1', coverage: 'selected', sourceStepIds: ['step2'] }],
    ]);
    expect(section.pages.every((page) => page.knowledgePointIds.join() === 'k1')).toBe(true);
    const blueprint = { schemaVersion: 3 as const, inputFingerprint: 'source', createdAt: '', assessmentMode: source.assessmentMode,
      sections: [section], budget: { totalDurationSec: 300, teachingDurationSec: section.teachingDurationSec,
        learnerActivityDurationSec: section.learnerActivityDurationSec, assessmentDurationSec: section.assessmentDurationSec,
        teachingRatio: 0.8, assessmentRatio: 0.2 } };
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.teachingBrief!.sourceBindings).toHaveLength(1);
    expect(outlines.find((outline) => outline.type === 'quiz')!.teachingBrief!.teachingPlan!.sourceSequenceUses)
      .toEqual([{ resourceId: 'source-sequence:step1', coverage: 'selected', sourceStepIds: ['step1', 'step2'] }]);
    raw.pages[0].sourceSequenceUses[0] = { resourceId: 'source-sequence:step1', coverage: 'complete' };
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).pages[0]!.sourceSequenceUses![0]!.coverage).toBe('complete');
    raw.pages[0].sourceSequenceUses[0] = envelope === 'reference' ? 'source-sequence:step1'
      : { resourceId: 'source-sequence:step1', usage: '不代表授课' };
    raw.segments[0].sourceRefs = ['b1'];
    const unresolved = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(unresolved.pages[0]!.sourceSequenceUses).toEqual([]);
    expect(unresolved.qualityDiagnostics).toContainEqual(expect.stringContaining('采用范围无法'));
    raw.pages[0].sourceSequenceUses.push(raw.pages[0].sourceSequenceUses[0]);
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('未知或重复');
    raw.pages[0].sourceSequenceUses = ['source-sequence:invented'];
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('未知或重复');
    raw.pages[0].sourceSequenceUses[0] = { resourceId: 'source-sequence:step1', coverage: 'selected', sourceStepIds: ['invented'] };
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('真实非空唯一');
  });

  it.each(['sequence-owner', 'same-source-wrapper', 'other-book', 'other-revision', 'conflicting-original'] as const)('tracks summary list owners through %s without confusing source identity or replacing explicit scope', (bindingSource) => {
    const source = input(), item = source.sourceEvidence!.items[0]!;
    const steps = [{ label: '目标分析', sourceBlockId: 'step1', excerptBlockId: 'body1', excerpt: '明确目标' },
      { label: '情境创设', sourceBlockId: 'step2', excerptBlockId: 'body2', excerpt: '设计真实情境' }];
    item.sourceSequences = [{ kind: 'ordered-steps', anchorSourceBlockId: 'step1', steps }];
    item.completeSourceBlocks!.push(...steps.map((step) => ({ sourceBlockId: step.excerptBlockId, content: step.excerpt })));
    source.sourceSequences = [{ resourceId: 'source-sequence:step1', knowledgePointIds: ['k1'], required: false,
      orderedSteps: steps, scope: 'knowledge-point', coveragePolicy: 'authored-scope' }];
    if (bindingSource !== 'sequence-owner') {
      const wrapper = structuredClone(item);
      wrapper.id = 'e2'; delete wrapper.sourceSequences;
      wrapper.completeSourceBlocks = steps.map((step) => ({ sourceBlockId: step.excerptBlockId, content: step.excerpt }));
      if (bindingSource === 'conflicting-original') wrapper.completeSourceBlocks[0]!.content = '不同的已采用原文，不得计作列表第一项。';
      if (bindingSource === 'other-book') wrapper.source.textbookId = 'other-book';
      if (bindingSource === 'other-revision') wrapper.source.revisionId = 'other-revision';
      source.sourceEvidence!.items.push(wrapper);
      source.knowledgePoints[0]!.evidenceItemIds!.push('e2');
    }
    const request = buildSpokenSectionRequest(source, 0), raw = JSON.parse(response(0));
    const prefix = bindingSource === 'sequence-owner' ? '' : 'e2:';
    raw.segments[0].sourceRefs = [`${prefix}body1`]; raw.segments[1].sourceRefs = [`${prefix}body2`];
    raw.segments.push({ ...raw.segments[0], id: 's3', text: '继续原文中的其他认识。', sourceRefs: ['b1'] });
    raw.pages = [0, 1, 2].map((index) => ({ ...raw.pages[0], title: `实际认识${index + 1}`, segmentIds: [`s${index + 1}`],
      ...(index === 2 ? { sourceSequenceUses: ['source-sequence:step1'] } : {}) }));
    const original = structuredClone(raw);
    if (bindingSource === 'conflicting-original') {
      expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('原文身份冲突');
      expect(raw).toEqual(original);
      // Exact original citations remain usable without the cross-wrapper
      // scope inference; this fix does not rewrite the paid response.
      delete raw.pages[2].sourceSequenceUses;
      expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).units[0]!.explanationNodes![0]!.sourceBindings)
        .toEqual([{ evidenceItemId: 'e2', sourceBlockIds: ['body1'], textbookId: 'book', revisionId: 'r1' }]);
      return;
    }
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    if (bindingSource === 'other-book' || bindingSource === 'other-revision') {
      expect(section.pages[0]!.sourceSequenceUses).toBeUndefined();
      expect(section.pages[1]!.sourceSequenceUses).toBeUndefined();
      expect(section.pages[2]!.sourceSequenceUses).toEqual([]);
      expect(scopeSourceSequenceContracts(source.sourceSequences, section.pages)[0]!.required).toBe(false);
      expect(raw).toEqual(original);
      return;
    }
    expect(section.pages.map((page) => page.sourceSequenceUses)).toEqual([
      [{ resourceId: 'source-sequence:step1', coverage: 'selected', sourceStepIds: ['step1'] }],
      [{ resourceId: 'source-sequence:step1', coverage: 'selected', sourceStepIds: ['step2'] }], [],
    ]);
    expect(mergeSourceSequenceUses(section.pages)).toEqual([
      { resourceId: 'source-sequence:step1', coverage: 'selected', sourceStepIds: ['step1', 'step2'] },
    ]);
    expect(scopeSourceSequenceContracts(source.sourceSequences, section.pages)[0]).toMatchObject({ required: true,
      requiredStepLabels: ['目标分析', '情境创设'] });
    expect(section.pages.map((page) => page.introducesNodeIds)).toEqual([['teaching-section-1:s1'], ['teaching-section-1:s2'], ['teaching-section-1:s3']]);
    expect(section.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(original.segments.map((node: { text: string }) => node.text));
    expect(raw).toEqual(original);
    raw.pages[0].sourceSequenceUses = [];
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).pages[0]!.sourceSequenceUses).toEqual([]);
  });

  it.each(['root', 'diagram'] as const)('preserves nested %s sequence groups and their local loop through compilation and confirmation', (envelope) => {
    const source = input(), request = buildSpokenSectionRequest(source, 0), raw = JSON.parse(response(0));
    const groups = [
      { id: 'framework', label: '具身教学设计框架四阶段',
        nodes: ['前期分析', '核心要素设计', '教学过程实施', '教学评价'].map((label, index) => ({ id: `stage${index + 1}`, label })),
        edges: [{ from: 'stage1', to: 'stage2' }, { from: 'stage2', to: 'stage3' }, { from: 'stage3', to: 'stage4' }] },
      { id: 'implementation', label: '教学过程实施五步循环',
        nodes: ['情境/环境创设', '正向引导', '具身体验', '生成内化', '引导修正'].map((label, index) => ({ id: `imp${index + 1}`, label })),
        edges: [{ from: 'imp1', to: 'imp2' }, { from: 'imp2', to: 'imp3' }, { from: 'imp3', to: 'imp4' },
          { from: 'imp4', to: 'imp5' }, { from: 'imp5', to: 'imp1', label: '循环往复、不断深化' }] },
    ];
    const graph = { topology: 'sequence', sequenceGroups: groups };
    raw.pages[0].visualRelationship = { kind: 'process', description: '四阶段中保留实施的五步循环',
      preferredForm: 'diagram', readingOrder: groups.flatMap((group) => group.nodes.map((node) => node.label)),
      ...(envelope === 'root' ? graph : { diagram: graph }) };
    const original = structuredClone(raw), rawResponse = JSON.stringify(raw), requestBefore = structuredClone(request);
    const diagram = { topology: 'sequence', nodes: groups.flatMap((group) => group.nodes),
      edges: groups.flatMap((group) => group.edges),
      sequenceGroups: groups.map((group) => ({ id: group.id, label: group.label, nodeIds: group.nodes.map((node) => node.id) })) };
    const section = compileSpokenSection(rawResponse, source, 0, request);
    expect(section.pages[0]!.visualRelationship!.diagram).toEqual(diagram);
    const blueprint = { schemaVersion: 3 as const, inputFingerprint: 'source', createdAt: '', assessmentMode: source.assessmentMode,
      sections: [section], budget: { totalDurationSec: 300, teachingDurationSec: section.teachingDurationSec,
        learnerActivityDurationSec: section.learnerActivityDurationSec, assessmentDurationSec: section.assessmentDurationSec,
        teachingRatio: 0.8, assessmentRatio: 0.2 } };
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(outlines[0]!.visualIntent!.diagram).toEqual(diagram);
    expect(applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines).sections[0]!.pages[0]!.visualRelationship!.diagram).toEqual(diagram);
    expect(section.pages[0]).toMatchObject({ description: original.pages[0].description, keyPoints: original.pages[0].keyPoints,
      teachingObjective: original.pages[0].teachingObjective });
    expect(section.units[0]!.explanationNodes!.map((node) => node.content)).toEqual(original.segments.map((node: { text: string }) => node.text));
    expect(raw).toEqual(original);
    expect(request).toEqual(requestBefore);
    expect(JSON.parse(rawResponse)).toEqual(original);
    // Repeated definitions must agree; the parser cannot silently pick one.
    const target = envelope === 'root' ? raw.pages[0].visualRelationship : raw.pages[0].visualRelationship.diagram;
    target.nodes = diagram.nodes;
    target.edges = diagram.edges;
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).pages[0]!.visualRelationship!.diagram).toEqual(diagram);
    target.nodes = diagram.nodes.map((node, index) => index === 0 ? { ...node, label: '矛盾标签' } : node);
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('根节点定义冲突');
    target.nodes = diagram.nodes;
    target.edges = [...diagram.edges, { from: 'stage4', to: 'imp1' }];
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('根连接定义冲突');
    delete target.nodes; delete target.edges;
    target.sequenceGroups[1].nodes[0].id = 'stage1';
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('节点身份冲突');
  });

  it.each(['diagram', 'table'] as const)('preserves a %s form alias without inventing nodes or a teaching relationship', (kind) => {
    const source = input(), request = buildSpokenSectionRequest(source, 0), raw = JSON.parse(response(0));
    const relation = { kind, description: '观察已写出的知识结构', readingOrder: ['原文定义', '原文条件'] };
    raw.pages[0].visualRelationship = relation;
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(section.pages[0]!.visualRelationship).toEqual({ ...relation, kind: 'statement', preferredForm: kind });
    expect(section.pages[0]!.visualRelationship).not.toHaveProperty('diagram');
    raw.pages[0].visualRelationship.preferredForm = 'mixed';
    expect(compileSpokenSection(JSON.stringify(raw), source, 0, request).pages[0]!.visualRelationship!.preferredForm).toBe('mixed');
  });

  it('preserves canonical speech when a teacher edits display wording', async () => {
    const blueprint = await generateSpokenTeachingBlueprint(input(), 'input', async (_request, index) => response(index));
    const before = structuredClone(blueprint.sections[0]!.units[0]!.explanationNodes);
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    outlines[0]!.keyPoints = ['教师修订的显示句'];
    const edited = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
    expect(edited.sections[0]!.units[0]!.explanationNodes).toEqual(before);
    expect(edited.sections[0]!.pages[0]!.keyPoints).toEqual(['教师修订的显示句']);
    expect(edited.sections[0]!.pages[0]).not.toHaveProperty('presentationItems');
    expect(teachingBlueprintToOutlines(edited, '中文')[0]!.keyPoints).toEqual(['教师修订的显示句']);
  });

  it('keeps omitted paragraph ownership beside its actual neighbours without rewriting', async () => {
    const raw = JSON.parse(response(0));
    raw.pages[0].segmentIds = ['s2'];
    const blueprint = await generateSpokenTeachingBlueprint({ ...input(), sectionPlans: [input().sectionPlans![0]!] }, 'input', async () => JSON.stringify(raw));
    expect(blueprint.sections[0]!.pages[0]!.introducesNodeIds).toEqual(['teaching-section-1:s1', 'teaching-section-1:s2']);
    expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.content).toBe(raw.segments[0].text);
  });

  it('retains independent earlier section responses when a later response is unusable', async () => {
    const saved = new Map<string, string>();
    const author = vi.fn(async (request: ReturnType<typeof buildSpokenSectionRequest>, index: number) => {
      if (!saved.has(request.fingerprint)) saved.set(request.fingerprint, index === 0 ? response(0) : '{"segments":[]}');
      return saved.get(request.fingerprint)!;
    });
    await expect(generateSpokenTeachingBlueprint(input(), 'input', author)).rejects.toThrow('没有可执行');
    expect(saved.size).toBe(2);
    await expect(generateSpokenTeachingBlueprint(input(), 'input', author)).rejects.toThrow('没有可执行');
    expect(saved.size).toBe(2);
    expect(author).toHaveBeenCalledTimes(4); // read the same saved responses, never a repair request
  });

  it('persists compiled earlier sections before a later section fails', async () => {
    const compiled = vi.fn(async () => {});
    await expect(generateSpokenTeachingBlueprint(input(), 'input', async (_request, index) =>
      index === 0 ? response(0) : '{"segments":[]}', compiled)).rejects.toThrow('没有可执行');
    expect(compiled).toHaveBeenCalledTimes(1);
    expect(compiled.mock.calls[0]).toMatchObject([
      { id: 'teaching-section-1', contentMode: 'spoken' }, { sectionId: 'teaching-section-1' }, 0, response(0),
    ]);
  });

  it('rejects duplicate or unknown ownership and source identity instead of fabricating speech', async () => {
    const raw = JSON.parse(response(0));
    raw.pages[0].segmentIds = ['s1', 's1', 's2'];
    const author = vi.fn(async () => JSON.stringify(raw));
    await expect(generateSpokenTeachingBlueprint(input(), 'input', author)).rejects.toThrow('重复段落');
    expect(author).toHaveBeenCalledTimes(1);
    raw.pages[0].segmentIds = ['s1', 's2'];
    raw.segments[0].sourceRefs = ['invented'];
    await expect(generateSpokenTeachingBlueprint(input(), 'input', author)).rejects.toThrow('未知原文');
  });

  it.each(['case', 'definition', 'implication', 'step', undefined])('defaults optional display role %s without changing the saved speech', async (role) => {
    const blueprint = await generateSpokenTeachingBlueprint(input(), 'input', async (_request, index) => {
      const raw = JSON.parse(legacyResponse(index));
      raw.pages[0].presentationItems[0].role = role;
      return JSON.stringify(raw);
    }, undefined, LEGACY_SPOKEN_SECTION_POLICY);
    expect(blueprint.sections[0]!.pages[0]!.presentationItems![0]!.role).toBe('key-point');
    expect(blueprint.sections[0]!.units[0]!.explanationNodes!.map((node) => node.content))
      .toEqual(JSON.parse(response(0)).segments.map((node: { text: string }) => node.text));
  });

  it('accepts the resource type alias while retaining the adopted textbook image identity', async () => {
    const source = input();
    source.textbookFigures = [{ resourceId: 'saved-image', figureId: 'figure', knowledgePointIds: ['k1'],
      relation: 'direct', required: true, sourceTitle: '教材图示' }];
    const blueprint = await generateSpokenTeachingBlueprint(source, 'input', async (_request, index) => {
      const raw = JSON.parse(response(index));
      if (index === 0) raw.pages[0].resourceNeeds = [{ type: 'source-image', assetId: 'saved-image',
        purpose: '展示教材图示', required: true }];
      return JSON.stringify(raw);
    });
    expect(blueprint.sections[0]!.pages[0]!.resourceNeeds).toEqual([{ kind: 'source-image', assetId: 'saved-image',
      purpose: '展示教材图示', required: true }]);
  });

  it('compiles the same first response into speech, display points and an executable case image request', async () => {
    const source = fishCaseInput();
    source.resourceCapabilities = { imageGenerationEnabled: true, videoGenerationEnabled: false };
    const observation = { kind: 'generated-image', aspectRatio: '4:3',
      subjects: ['小鱼想象的鱼形牛', '真实牛'], composition: '同视角并排对照',
      observableDifference: '想象中的生物保留鱼形身体，同时有两只角、四条腿和花斑；真实牛保持正常身体结构。',
      reason: '直接观察已有鱼形经验怎样影响对新对象的想象' };
    const displayed = ['青蛙描述了牛的角、四条腿、吃草和花斑。', '小鱼用熟悉的鱼形态组织这些新信息。'];
    const author = vi.fn(async (request: ReturnType<typeof buildSpokenSectionRequest>) => {
      expect(JSON.parse(request.prompt).resourceCapabilities).toEqual(source.resourceCapabilities);
      expect(request.sourceBlocks[0]!.text).toBe(fishCaseSource);
      return JSON.stringify({ learningObjective: '解释已有经验怎样参与理解新对象',
        segments: [{ id: 'story', kind: 'example', text: fishCaseSource, knowledgePointIds: ['k1'], sourceRefs: ['e1:b1'] }],
        pages: [{ title: '小鱼想象的牛与真实牛', type: 'slide', segmentIds: ['story'],
          description: '观察想象与真实形态，说明已有经验参与理解。', keyPoints: displayed,
          teachingObjective: '解释已有经验怎样参与理解新对象', caseObservation: observation }] });
    });
    const blueprint = await generateSpokenTeachingBlueprint(source, 'fish-input', author);
    const [outline] = teachingBlueprintToOutlines(blueprint, '中文');
    expect(author).toHaveBeenCalledTimes(1);
    expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.content).toBe(fishCaseSource);
    expect(blueprint.sections[0]!.pages[0]!.caseObservation).toEqual({ ...observation, imageWouldHelp: true });
    expect(outline!.keyPoints).toEqual(displayed);
    expect(outline!.mediaGenerations).toEqual([{ type: 'image', elementId: expect.stringMatching(/^generated_[a-f0-9]{20}$/),
      prompt: expect.stringContaining(observation.observableDifference), aspectRatio: '4:3', observationContext: observation.observableDifference }]);
    expect(outline!.mediaGenerations![0]!.prompt).toContain(observation.composition);
    expect(outline!.mediaGenerations![0]!.prompt).toContain(observation.subjects[0]);
    expect(blueprint.sections[0]!.pages[0]!.resourceNeeds).toHaveLength(1);
    expect(outline!.visualIntent).toMatchObject({ representation: 'generated-image',
      resourceRefs: [{ kind: 'generated-image', resourceId: outline!.mediaGenerations![0]!.elementId,
        required: true, reason: observation.reason, observationGoal: observation.observableDifference }] });
    expect(teachingBlueprintToOutlines(blueprint, '中文')[0]!.mediaGenerations).toEqual(outline!.mediaGenerations);
  });

  it('keeps the textbook observation image when generated images and video are disabled', async () => {
    const source = fishCaseInput();
    source.resourceCapabilities = { imageGenerationEnabled: false, videoGenerationEnabled: false };
    source.textbookFigures = [{ resourceId: 'fish-source', figureId: 'figure', knowledgePointIds: ['k1'],
      relation: 'direct', required: true, sourceTitle: '教材原图' }];
    const author = vi.fn(async (request: ReturnType<typeof buildSpokenSectionRequest>) => {
      const prompt = JSON.parse(request.prompt);
      expect(prompt.resourceCapabilities).toEqual(source.resourceCapabilities);
      expect(prompt.textbookFigures[0].resourceId).toBe('fish-source');
      return JSON.stringify({ learningObjective: '观察已有经验的作用',
        segments: [{ id: 'story', kind: 'example', text: fishCaseSource, knowledgePointIds: ['k1'], sourceRefs: ['b1'] }],
        pages: [{ title: '小鱼对牛的想象', type: 'slide', segmentIds: ['story'],
          description: '从教材图观察鱼形身体怎样与牛的特征结合。', keyPoints: ['小鱼用熟悉的鱼形态组织牛的特征。'],
          teachingObjective: '观察已有经验的作用',
          caseObservation: { kind: 'source-image', resourceIds: ['fish-source'], subjects: ['想象的牛'],
            observableDifference: '鱼形身体与牛的特征', reason: '观察鱼形身体与牛的特征', composition: '' } }] });
    });
    const authored = await generateSpokenTeachingBlueprint(source, 'disabled-fish-input', author);
    const blueprint = adaptTeachingBlueprintResourceCapabilities(authored, source.resourceCapabilities);
    const [outline] = teachingBlueprintToOutlines(blueprint, '中文');
    expect(author).toHaveBeenCalledTimes(1);
    expect(outline!.mediaGenerations).toBeUndefined();
    expect(outline!.suggestedImageIds).toEqual(['fish-source']);
    expect(outline!.visualIntent).toMatchObject({ representation: 'source-image',
      resourceRefs: [{ resourceId: 'fish-source', kind: 'source-image', required: true }] });
    expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.content).toBe(fishCaseSource);
  });

  const wetClothObservation = {
    subjects: '两块同规格湿布，一块完全展开平放，一块团起成团，置于同一桌面背景；两块布看起来都湿润，无风扇、无阳光直射。',
    observableDifference: '展开的湿布与空气接触的表面明显更大，团起的湿布有很多表面被包在里面，不容易直接接触空气。',
    composition: '左右并排的俯视近景，两块湿布占画面相近面积，背景简洁一致；不出现文字、箭头、刻度或标签。',
    reason: '让学生直接看出两种摆放方式暴露在空气中的表面大小不同，为只改变表面积的对比提供观察对象。',
    aspectRatio: '16:9',
  };

  it('compiles a saved observation using type and a list of observable differences without rewriting its content', () => {
    const source = input();
    source.resourceCapabilities = { imageGenerationEnabled: true, videoGenerationEnabled: false };
    const raw = JSON.parse(response(1));
    const differences = ['物体保持正立', '屏上出现上下颠倒的像'];
    raw.pages[0].caseObservation = { ...wetClothObservation, type: 'generated-image', observableDifference: differences };
    const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1);
    const section = compileSpokenSection(saved, source, 1, request);
    expect(section.pages[0]!.caseObservation).toMatchObject({ kind: 'generated-image', observableDifference: differences.join('；') });
    expect(section.pages[0]!.resourceNeeds).toEqual([expect.objectContaining({ kind: 'image', required: true,
      prompt: expect.stringContaining(differences.join('；')) })]);
    expect(section.units.flatMap(unit => unit.explanationNodes!.map(node => node.content)))
      .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
    expect(JSON.stringify(raw)).toBe(saved);
    expect(compileSpokenSection(saved, source, 1, request)).toEqual(section);
  });

  it('does not infer generated imagery from an explicitly unsupported observation type alias', () => {
    const source = input(), raw = JSON.parse(response(1));
    raw.pages[0].caseObservation = { ...wetClothObservation, type: 'native-diagram' };
    const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1);
    expect(() => compileSpokenSection(saved, source, 1, request)).toThrow('案例观察类型不可执行');
  });

  it('keeps an explicit no-image decision authoritative over an observation type alias', () => {
    const source = input(), raw = JSON.parse(response(1));
    raw.pages[0].caseObservation = { ...wetClothObservation, kind: 'none', type: 'generated-image' };
    const section = compileSpokenSection(JSON.stringify(raw), source, 1, buildSpokenSectionRequest(source, 1));
    expect(section.pages[0]!.caseObservation!.kind).toBe('none');
    expect(section.pages[0]!.resourceNeeds).toEqual([]);
  });

  it('still enforces media capabilities for observations using the type alias', () => {
    const source = input(), raw = JSON.parse(response(1));
    source.resourceCapabilities = { imageGenerationEnabled: false, videoGenerationEnabled: false };
    raw.pages[0].caseObservation = { ...wetClothObservation, type: 'generated-image' };
    const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1);
    expect(() => compileSpokenSection(saved, source, 1, request)).toThrow('本次请求未启用图片生成');
  });

  it.each([PREVIOUS_ORAL_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY] as const)(
    'preserves a complete saved generated observation without kind and with scalar subjects (%s)', async (policy) => {
      const source = input();
      source.resourceCapabilities = { imageGenerationEnabled: true, videoGenerationEnabled: false };
      const raw = JSON.parse(response(1));
      raw.pages[0].caseObservation = wetClothObservation;
      const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1, [], policy);
      const before = structuredClone({ source, request });
      const section = compileSpokenSection(saved, source, 1, request);
      expect(section.pages[0]!.caseObservation).toEqual({ ...wetClothObservation,
        subjects: [wetClothObservation.subjects], kind: 'generated-image', imageWouldHelp: true });
      expect(section.pages[0]!.resourceNeeds).toEqual([{ kind: 'image', required: true,
        purpose: wetClothObservation.reason, aspectRatio: '16:9', prompt: expect.stringContaining(wetClothObservation.subjects) }]);
      expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('归一生成案例图'));
      expect(section.units.flatMap((unit) => unit.explanationNodes!.map((node) => node.content)))
        .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
      expect(section.pages[0]!.introducesNodeIds).toEqual(raw.pages[0].segmentIds.map((id: string) => `${request.sectionId}:${id}`));
      expect(section.units.flatMap((unit) => unit.explanationNodes!)).toEqual(expect.arrayContaining([
        expect.objectContaining({ provenance: 'general-knowledge', sourceBindings: [] }),
      ]));
      const blueprint = await generateSpokenTeachingBlueprint(source, 'saved-observation',
        async (_request, index) => index === 1 ? saved : response(index), undefined, policy);
      const imageOutlines = teachingBlueprintToOutlines(blueprint, '中文').filter((outline) => outline.mediaGenerations?.length);
      expect(imageOutlines).toHaveLength(1);
      const outline = imageOutlines[0]!;
      expect(outline.mediaGenerations).toHaveLength(1);
      expect(outline.mediaGenerations![0]).toMatchObject({ type: 'image', aspectRatio: '16:9',
        observationContext: wetClothObservation.observableDifference });
      expect(outline.mediaGenerations![0]!.prompt).toContain(wetClothObservation.subjects);
      expect(outline.mediaGenerations![0]!.prompt).toContain(wetClothObservation.composition);
      expect(outline.visualIntent?.resourceRefs).toEqual([expect.objectContaining({ kind: 'generated-image', required: true })]);
      expect(outline.suggestedImageIds).toBeUndefined();
      expect({ source, request }).toEqual(before);
      expect(JSON.stringify(raw)).toBe(saved);
      expect(compileSpokenSection(saved, source, 1, request)).toEqual(section);
    });

  it.each([
    { kind: 'native-diagram' }, { kind: '' }, { imageWouldHelp: false }, { preserveOriginal: true },
    { resourceIds: [] }, { resourceId: 'unverified-image' }, { assetId: 'unverified-image' },
    { subjects: '' }, { subjects: ['湿布', 7] }, { composition: '' }, { observableDifference: '' }, { reason: '' },
  ])('does not infer a generated observation with conflicting or incomplete fields: %j', (overrides) => {
    const source = input(), raw = JSON.parse(response(1));
    raw.pages[0].caseObservation = { ...wetClothObservation, ...overrides };
    const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1);
    expect(() => compileSpokenSection(saved, source, 1, request)).toThrow('案例观察类型不可执行');
    expect(JSON.stringify(raw)).toBe(saved);
  });

  it('requires enabled image generation for a complete generated observation without kind', () => {
    const source = input(), raw = JSON.parse(response(1));
    source.resourceCapabilities = { imageGenerationEnabled: false, videoGenerationEnabled: false };
    raw.pages[0].caseObservation = { ...wetClothObservation, subjects: [wetClothObservation.subjects] };
    const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1);
    expect(() => compileSpokenSection(saved, source, 1, request)).toThrow('本次请求未启用图片生成');
    expect(JSON.stringify(raw)).toBe(saved);
  });

  it('does not override an explicit textbook image resource with an untyped generated observation', () => {
    const source = input(), raw = JSON.parse(response(1));
    source.textbookFigures = [{ resourceId: 'known-figure', figureId: 'figure', knowledgePointIds: ['k2'],
      relation: 'direct', required: true, sourceTitle: '教材原图' }];
    raw.pages[0].caseObservation = wetClothObservation;
    raw.pages[0].resourceNeeds = [{ kind: 'source-image', assetId: 'known-figure', purpose: '观察教材原图', required: true }];
    const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1);
    expect(() => compileSpokenSection(saved, source, 1, request)).toThrow('案例观察类型不可执行');
  });

  it.each([PREVIOUS_ORAL_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY] as const)(
    'preserves a saved cross-page context paragraph without inventing source evidence (%s)', async (policy) => {
      const source = input(), raw = JSON.parse(response(1));
      raw.sharedContext = '湿布对比的共同条件包括水量、湿布规格或液体种类、环境位置和观察时间。快慢用相同时间内的变干程度或变干所需时间判断。本课只作趋势比较，不涉及沸腾和分子运动。';
      raw.pages[0].caseObservation = wetClothObservation;
      const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 1, [], policy);
      const section = compileSpokenSection(saved, source, 1, request);
      expect(section.sharedContext).toEqual({ learningPurpose: raw.learningObjective, caseId: '',
        caseFacts: [raw.sharedContext], fixedWording: [], stableTerms: [], conceptBoundaries: [] });
      expect(section.qualityDiagnostics).toContainEqual(expect.stringContaining('跨页上下文文本已完整保留'));
      expect(section.pages[0]!.caseObservation?.kind).toBe('generated-image');
      expect(section.units.flatMap((unit) => unit.explanationNodes!.map((node) => node.content)))
        .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
      expect(section.units.every((unit) => unit.sourceKind === 'general-knowledge'
        && unit.explanationNodes!.every((node) => node.sourceBindings?.length === 0))).toBe(true);
      const blueprint = await generateSpokenTeachingBlueprint(source, 'shared-context',
        async (_request, index) => index === 1 ? saved : response(index), undefined, policy);
      const pages = teachingBlueprintToOutlines(blueprint, '中文').filter((outline) => outline.id === section.pages[0]!.id);
      expect(pages).toHaveLength(1);
      expect(pages[0]!.teachingBrief?.sharedContext?.caseFacts).toEqual([raw.sharedContext]);
      expect(pages[0]!.teachingBrief?.sharedContext?.caseFacts[0]).toContain('不涉及沸腾和分子运动');
      expect(JSON.stringify(raw)).toBe(saved);
      expect(buildSpokenSectionRequest(source, 1, [], policy)).toEqual(request);
    });

  it('does not invent shared facts from an empty saved context string', () => {
    const source = input(), raw = JSON.parse(response(1));
    raw.sharedContext = '  ';
    const section = compileSpokenSection(JSON.stringify(raw), source, 1, buildSpokenSectionRequest(source, 1));
    expect(section.sharedContext.caseFacts).toEqual([]);
    expect(section.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('跨页上下文文本'));
  });

  it('retains technical errors for a structured shared context with an unknown shape', () => {
    const source = input(), raw = JSON.parse(response(1));
    raw.sharedContext = [{ unexpected: '不能把未知结构数组当作对象丢弃' }];
    const request = buildSpokenSectionRequest(source, 1);
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 1, request)).toThrow('小节创作需要 JSON 对象');
  });

  it.each([PREVIOUS_NATIVE_SPOKEN_SECTION_POLICY, PREVIOUS_SOURCE_SPOKEN_SECTION_POLICY, SPOKEN_SECTION_POLICY] as const)(
    'replays a complete textbook observation without kind under its saved contract (%s)', async (policy) => {
      const source = input();
      source.resourceCapabilities = { imageGenerationEnabled: false, videoGenerationEnabled: false };
      source.textbookFigures = [{ resourceId: 'textbook_fig_7463e7e21d4c', figureId: 'figure-31',
        knowledgePointIds: ['k1'], relation: 'candidate', required: false, sourceTitle: '图31 具身认知理论的认知过程' }];
      // The actual complete response that failed on 2026-10-04 supplied an
      // offered original figure and its observation purpose, but no kind.
      const observation = { resourceIds: ['textbook_fig_7463e7e21d4c'],
        description: '使用教材原图“图31 具身认知理论的认知过程”，观察认知过程中身体、大脑与环境的关系。',
        observationFocus: '不要把认知只定位在大脑内部，而要看身体与环境如何进入认知过程。', preserveOriginal: true };
      const raw = JSON.parse(response(0));
      raw.pages[0].caseObservation = observation;
      const savedResponse = JSON.stringify(raw);
      const request = buildSpokenSectionRequest(source, 0, [], policy);
      const before = structuredClone({ source, raw, request });
      const author = vi.fn(async (_request, index) => index === 0 ? savedResponse : response(index));
      const blueprint = await generateSpokenTeachingBlueprint(source, 'saved-source-image', author, undefined, policy);
      const page = blueprint.sections[0]!.pages[0]!;
      expect(page.caseObservation).toEqual({ kind: 'source-image', imageWouldHelp: true,
        resourceIds: observation.resourceIds, reason: observation.description,
        observableDifference: observation.observationFocus, subjects: [], composition: '' });
      expect(page.resourceNeeds).toEqual([{ kind: 'source-image', assetId: observation.resourceIds[0],
        required: true, purpose: observation.description }]);
      expect(blueprint.sections[0]!.qualityDiagnostics).toContainEqual(expect.stringContaining('归一案例观察'));
      expect(blueprint.sections[0]!.units[0]!.explanationNodes!.map((node) => node.content))
        .toEqual(raw.segments.map((segment: { text: string }) => segment.text));
      expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.sourceBindings)
        .toEqual([{ evidenceItemId: 'e1', sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' }]);
      const outlines = teachingBlueprintToOutlines(blueprint, '中文');
      expect(outlines[0]!.suggestedImageIds).toEqual(observation.resourceIds);
      expect(outlines[0]!.mediaGenerations).toBeUndefined();
      expect(outlines[0]!.keyPoints).toEqual(raw.pages[0].keyPoints);
      expect(outlines[0]!.visualIntent?.resourceRefs).toEqual([{ resourceId: observation.resourceIds[0],
        kind: 'source-image', required: true, reason: observation.description, observationGoal: observation.observationFocus }]);
      const approved = applyReviewedOutlinesToTeachingBlueprint(blueprint, outlines);
      expect(approved.sections[0]!.pages).toEqual(blueprint.sections[0]!.pages);
      expect(teachingBlueprintToOutlines(approved, '中文')[0]!.suggestedImageIds).toEqual(observation.resourceIds);
      expect(buildSpokenSectionRequest(source, 0, [], policy)).toEqual(request);
      expect({ source, raw, request }).toEqual(before);
      // Recompilation of this already purchased response has no provider step.
      const locallyCompiled = compileSpokenSection(savedResponse, source, 0, request);
      expect(blueprint.sections[0]).toMatchObject(locallyCompiled);
      expect(compileSpokenSection(savedResponse, source, 0, request)).toEqual(locallyCompiled);
      expect(author).toHaveBeenCalledTimes(2);
    });

  it.each([
    { observation: { kind: 'native-diagram', resourceIds: ['known-figure'] }, error: '案例观察类型不可执行' },
    { observation: { resourceIds: ['unknown-figure'], preserveOriginal: true }, error: '观察图引用未知教材图片' },
    { observation: { resourceIds: ['known-figure', 7] }, error: '案例观察类型不可执行' },
    { observation: { resourceIds: ['known-figure'], imageWouldHelp: false }, error: '案例观察类型不可执行' },
    { observation: { resourceIds: ['known-figure'], preserveOriginal: false }, error: '案例观察类型不可执行' },
    { observation: { description: '需要看清案例' }, error: '案例观察类型不可执行' },
  ])('preserves technical errors for ambiguous or unidentified observations ($error)', ({ observation, error }) => {
    const source = input();
    source.textbookFigures = [{ resourceId: 'known-figure', figureId: 'figure', knowledgePointIds: ['k1'],
      relation: 'candidate', required: false, sourceTitle: '原图' }];
    const raw = JSON.parse(response(0));raw.pages[0].caseObservation = observation;
    const saved = JSON.stringify(raw), request = buildSpokenSectionRequest(source, 0);
    expect(() => compileSpokenSection(saved, source, 0, request)).toThrow(error);
    expect(JSON.stringify(raw)).toBe(saved);
  });

  it('does not infer an observation from a course figure absent from the saved section request', () => {
    const source = input();
    source.textbookFigures = [{ resourceId: 'other-section-figure', figureId: 'figure', knowledgePointIds: ['k2'],
      relation: 'candidate', required: false, sourceTitle: '另一小节原图' }];
    const raw = JSON.parse(response(0));
    raw.pages[0].caseObservation = { resourceIds: ['other-section-figure'], preserveOriginal: true };
    const request = buildSpokenSectionRequest(source, 0);
    expect(JSON.parse(request.prompt).textbookFigures).toEqual([]);
    expect(() => compileSpokenSection(JSON.stringify(raw), source, 0, request)).toThrow('未在本次小节请求中提供');
  });

  it('keeps the saved legacy observation and its separately executable resource unchanged', () => {
    const source = input();
    source.textbookFigures = [{ resourceId: 'known-figure', figureId: 'figure', knowledgePointIds: ['k1'],
      relation: 'candidate', required: false, sourceTitle: '教材原图' }];
    const raw = JSON.parse(legacyResponse(0));
    raw.pages[0].caseObservation = { resourceIds: ['known-figure'], description: '保留旧观察描述', preserveOriginal: true };
    raw.pages[0].resourceNeeds = [{ kind: 'source-image', assetId: 'known-figure', required: true, purpose: '旧观察用途' }];
    const request = buildSpokenSectionRequest(source, 0, [], LEGACY_SPOKEN_SECTION_POLICY);
    const section = compileSpokenSection(JSON.stringify(raw), source, 0, request);
    expect(section.pages[0]!.caseObservation).toEqual(raw.pages[0].caseObservation);
    expect(section.pages[0]!.resourceNeeds).toEqual(raw.pages[0].resourceNeeds);
    expect(section.pages[0]!.presentationItems![0]!.text).toBe('旧显示要点');
  });

  it('binds each media capability independently to the original section request identity', () => {
    const source = fishCaseInput();
    const requests = [
      { imageGenerationEnabled: false, videoGenerationEnabled: false },
      { imageGenerationEnabled: true, videoGenerationEnabled: false },
      { imageGenerationEnabled: false, videoGenerationEnabled: true },
    ].map((resourceCapabilities) => {
      const request = buildSpokenSectionRequest({ ...source, resourceCapabilities }, 0);
      expect(JSON.parse(request.prompt).resourceCapabilities).toEqual(resourceCapabilities);
      return request;
    });
    expect(new Set(requests.map((request) => request.fingerprint)).size).toBe(3);
  });

  it('validates saved ownership without relying on old explanation/contribution fields', async () => {
    const blueprint = await generateSpokenTeachingBlueprint(input(), 'input', async (_request, index) => response(index));
    blueprint.sections[0]!.units[0]!.explanation = '';
    expect(spokenBlueprintIssues(blueprint)).toEqual([]);
    blueprint.sections[0]!.pages[0]!.introducesNodeIds!.pop();
    expect(revalidateStoredTeachingBlueprint(blueprint, input()).blueprint).toBeUndefined();
  });

  it('restores a saved spoken capacity candidate without applying the legacy authoring graph', async () => {
    const blueprint = await generateSpokenTeachingBlueprint(input(), 'input', async (_request, index) => response(index));
    const aiCall = vi.fn();
    const restored = await generateTeachingBlueprint(input(), aiCall, { repairFrom: {
      candidate: blueprint, issues: ['prior capacity diagnostic'], preserveAcceptedPagePlans: true,
    } });
    expect(aiCall).not.toHaveBeenCalled();
    expect(restored.sections).toEqual(blueprint.sections);
    expect(restored).not.toHaveProperty('knowledgeAuthoring');
  });

  it('binds replay identity to source revision, teacher scope and the actual model', () => {
    const initial = input();
    const baseline = buildSpokenSectionRequest(initial, 0).fingerprint;
    for (const change of [
      (value: TeachingBlueprintInput) => { value.sourceEvidence!.items[0]!.source.revisionId = 'new-revision'; },
      (value: TeachingBlueprintInput) => { value.learningObjectives = ['新的教师目标']; },
      (value: TeachingBlueprintInput) => { value.generationModelFingerprint = 'new-model-config'; },
    ]) {
      const next = structuredClone(initial);
      change(next);
      expect(buildSpokenSectionRequest(next, 0).fingerprint).not.toBe(baseline);
    }
  });
});


it('keeps the scoped v7 graph prompt and source identity while fresh sections opt into the explicit graph contract', () => {
  const source = input();
  const archived = buildSpokenSectionRequest(source, 0, [], PREVIOUS_SCOPED_SPOKEN_SECTION_POLICY);
  const fresh = buildSpokenSectionRequest(source, 0);
  expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: archived.authoringPolicy, rawResponse: response(0) } }]))
    .toBe(PREVIOUS_SCOPED_SPOKEN_SECTION_POLICY);
  expect(archived.system).not.toContain('Use topology=graph');
  expect(archived.system).toContain('topology=sequence/cycle/branch');
  expect(fresh.system).toContain('Use topology=graph');
  expect(fresh.system).toContain('loop returns and loop exits');
  expect(fresh.sourceBlocks).toEqual(archived.sourceBlocks);
  expect(fresh.fingerprint).not.toBe(archived.fingerprint);
});
