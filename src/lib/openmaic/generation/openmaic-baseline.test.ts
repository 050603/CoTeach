import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildOutlinePrompt as buildUpstreamOutlinePrompt } from '@openmaic/generation';
import type { SceneOutline, UserRequirements } from '@openmaic/lib/types/generation';
import { closeSpatialMeasurementBrowser, measureAuthoredSlideText } from './slide-spatial-measurement';
import {
  adaptOutlineToOpenMaicBaseline,
  adaptOutlineToOpenMaicWorkbenchContent,
  buildOpenMaicBaselineOutlinePrompt,
  generateOpenMaicBaselineContent,
  generateOpenMaicBaselineOutlines,
  OPENMAIC_GENERATION_BASELINE,
} from './openmaic-baseline';

import { COURSE_GENERATION_POLICY_VERSION } from './course-generation-policy';
import { interactionModePrompt } from './interaction-mode-policy';

const PINNED_PROMPT_HASHES = {
  'slide-content/system.md': 'f73e8a6d26908f1ee666833c4425427ab38c0d4a88da09b4b224f6719ec02fe3',
  'slide-content/user.md': '6e4fd25ae1428a8d6f45000caa73f6b661044a5f12a6dbdd55fede10802ff77d',
  'slide-actions/user.md': '71a95329793ba0fae6030b6b9eb562bed62e9460bd26c2fcbd92d7c53f549512',
  'requirements-to-outlines/system.md': 'c04cb04811163328bcf30a03c9225982bae08c0f9d80b8bb2027a535e12a84d9',
  'requirements-to-outlines/user.md': '209a80f3bf46d9463f3b639d227187d02e2d2536ce1b21de1cd202ba744ea156',
} as const;

const outline: SceneOutline = {
  id: 'slide-1',
  type: 'slide',
  title: '随机抽样',
  description: '解释随机抽样的基本目的。',
  keyPoints: ['减少选择偏差'],
  order: 0,
  knowledgePointIds: ['kp-private-id'],
  targetDurationSec: 180,
  timingPlan: {
    providerId: 'test', modelId: 'test', voiceId: 'test', profileId: 'test',
    language: 'zh-CN', speed: 1, targetDurationSec: 180,
    targetUnits: 300, minUnits: 270, maxUnits: 330, unit: 'cjk-char',
    contentType: 'explanation',
  },
  teachingBrief: {
    schemaVersion: 1,
    explanation: '总体中每个个体需要具有明确的被抽取机会。',
    examples: ['使用随机数表选择样本。'],
    conditions: ['抽样框覆盖目标总体。'],
    evidence: [{ sourceId: 'source-1', quote: '样本来自明确界定的目标总体。' }],
    assessmentFocus: '判断抽样过程是否存在选择偏差。',
  },
};

afterAll(async () => { await closeSpatialMeasurementBrowser(); });

describe('pinned OpenMAIC generation baseline', () => {
  it.each([undefined, COURSE_GENERATION_POLICY_VERSION] as const)(
    'uses continuous teaching in both the inspected and actual upfront lecture request (%s)', async (generationPolicyVersion) => {
      const requirements: UserRequirements = { requirement: '讲清条件、案例及真实流程', generationMode: 'standard', generationPolicyVersion };
      const prompts = buildOpenMaicBaselineOutlinePrompt(requirements);
      expect(prompts.system).toContain('Plan complete continuous explanations');
      expect(prompts.system).not.toContain('concrete thinking questions and subsequent reasoning');
      expect(prompts.system).toContain('Do not add independent question segments, thinking or observation waits, or automatic case-board switches');
      expect(prompts.system.endsWith(interactionModePrompt(requirements))).toBe(true);
      const ai = vi.fn(async (_system: string, _user: string) => JSON.stringify({ languageDirective: '中文', outlines: [{ ...outline, teachingBrief: undefined }] }));
      const result = await generateOpenMaicBaselineOutlines(requirements, undefined, undefined, ai);
      expect(result.success).toBe(true);
      expect(ai).toHaveBeenCalledOnce();
      expect({ system: ai.mock.calls[0]?.[0], user: ai.mock.calls[0]?.[1] }).toEqual(prompts);
    },
  );

  it.each([
    'course-first-pass-v52-guided-thinking-and-case-context',
    'course-first-pass-v53-upfront-capabilities-and-illustrated-cases',
    'course-first-pass-v54-case-image-state-consistency',
    'course-first-pass-v55-relation-led-visual-teaching',
    'course-first-pass-v56-background-case-provenance-and-inline-labels',
  ] as const)('preserves the exact saved upstream request for %s', (generationPolicyVersion) => {
    const requirements: UserRequirements = { requirement: '讲清条件、案例及真实流程', generationMode: 'standard', generationPolicyVersion };
    const upstream = buildUpstreamOutlinePrompt({ requirement: requirements.requirement, interactiveMode: false, lectureOnlyMode: true,
      ...(generationPolicyVersion === 'course-first-pass-v52-guided-thinking-and-case-context' ? {} : { interactionPlanningMode: 'lecture' as const }) });
    const expected = generationPolicyVersion === 'course-first-pass-v52-guided-thinking-and-case-context'
      ? { ...upstream, system: `${upstream.system}\n\n${interactionModePrompt(requirements)}` } : upstream;
    expect(buildOpenMaicBaselineOutlinePrompt(requirements)).toEqual(expected);
  });

  it.each(['五个场景均提交并查看反馈', '五个场景均正确判断并查看反馈'])(
    'preserves the adopted game completion condition through the production adapter: %s', async (completion) => {
      const widgetOutline = { gameType: 'quiz' as const, task: '依次判断五个原场景并查看本次反馈',
        questions: Array.from({ length: 5 }, (_, index) => ({ id: `scene-${index + 1}`,
          question: `采用的原题${index + 1}`, correctOptionId: 'a', feedback: `采用的原解释${index + 1}` })),
        completion };
      const interactionPlan: NonNullable<SceneOutline['interactionPlan']> = { version: 'guided-operation-v1',
        initialVisibleTargetIds: ['decision-task'], estimatedOperationSec: 80,
        stages: [{ id: 'classification', segmentIds: ['original-speech'], targetIds: ['decision-task'],
          operation: widgetOutline.task, feedback: '显示本次判断和原解释', completion }] };
      const page: SceneOutline = { id: 'adopted-game-completion', type: 'interactive', title: '原场景分类',
        description: '保留采用的原题、答案和完成条件', keyPoints: ['采用的判断依据'], order: 0,
        widgetType: 'game', widgetOutline, interactionPlan };
      const ai = vi.fn(async () => '<!doctype html><html><body>原分类任务</body></html>');
      await generateOpenMaicBaselineContent(page, ai);
      expect(ai).toHaveBeenCalledOnce();
      const [system, user] = ai.mock.calls[0] as unknown as [string, string];
      const taskJson = user.split('## Adopted task (authoritative)')[1]!.split('## Teaching and operation plan')[0]!.trim();
      const planJson = user.split('## Teaching and operation plan')[1]!.split('## Description and source-grounded key points')[0]!.trim();
      expect(JSON.parse(taskJson)).toEqual(widgetOutline);
      expect(JSON.parse(planJson)).toEqual(interactionPlan);
      expect(system).toContain('An answer key specifies feedback; it does not imply a completion gate.');
      expect(system).toContain('record incorrect attempts as submitted too');
      expect(system).toContain('Only an explicitly adopted correctness or mastery condition');
      expect(user).toContain('Track submission and feedback viewing independently of correctness');
      expect(user).toContain('Preserve a correctness gate only\n  when the adopted completion condition explicitly requires it');
    },
  );

  it.each(['code', 'diagram', 'visualization3d'] as const)('passes the adopted %s task and operation plan unchanged through the production content adapter', async (widgetType) => {
    const widgetOutline = { language: 'python' as const, diagramType: 'flowchart' as const,
      visualizationType: 'geometry' as const, objects: ['原物体'], interactions: ['原操作'],
      task: '完成原题要求的一次操作', questions: ['原题及原答案形式'], feedback: '原任务反馈',
      completionCondition: '原任务完成条件', allowedAnswerForms: ['解释'], scoring: { adoptedPoints: 3 } };
    const interactionPlan: NonNullable<SceneOutline['interactionPlan']> = { version: 'guided-operation-v1',
      initialVisibleTargetIds: ['original-target'], estimatedOperationSec: 40,
      stages: [{ id: 'original-stage', segmentIds: ['original-speech'], targetIds: ['original-target'],
        operation: '原操作', feedback: '原反馈', completion: '原条件' }] };
    const page: SceneOutline = { id: `adopted-${widgetType}`, type: 'interactive', title: '采用的原任务',
      description: '采用的原范围', keyPoints: ['采用的原事实'], order: 0, widgetType, widgetOutline, interactionPlan };
    const ai = vi.fn(async () => '<!doctype html><html><body>原任务</body></html>');
    const result = await generateOpenMaicBaselineContent(page, ai);
    expect(result).toMatchObject({ html: expect.stringContaining('原任务') });
    expect(ai).toHaveBeenCalledOnce();
    const [system, user] = ai.mock.calls[0] as unknown as [string, string];
    const taskJson = user.split('## Adopted task (authoritative)')[1]!.split('## Teaching and operation plan')[0]!.trim();
    const planJson = user.split('## Teaching and operation plan')[1]!.split('## Teaching behavior')[0]!.trim();
    expect(JSON.parse(taskJson)).toEqual(widgetOutline);
    expect(JSON.parse(planJson)).toEqual(interactionPlan);
    expect(system + user).not.toMatch(/at least two meaningful|preserve two runs|This is not a quiz|MUST include zoom buttons/i);
    expect(user).toContain('Only explicit adopted configuration');
    expect(user).toContain('no score, timer, speed reward');
    expect(user).toContain('window.__maicActivity.ready()');
    expect(user).toContain('window.__maicActivity.complete()');
    expect(user).toContain('window.__maicActivity.reset()');
    expect(system + user).toContain('DOMContentLoaded');
    if (widgetType === 'code') {
      expect(system).toContain('/api/openmaic/interactive-runtime/pyodide/pyodide.js');
      expect(system).toContain('sandboxed Blob Worker');
      expect(system).not.toContain('via Babel CDN transpilation');
    } else if (widgetType === 'visualization3d') {
      expect(system).toContain('/api/openmaic/interactive-runtime/three/0.160.0/build/three.module.js');
      expect(system).not.toContain('https://unpkg.com/three');
    } else {
      expect(system).toContain('Complete adopted graph visible');
    }
  });

  it('pins the restored 4615a98d content prompts and records the in-place action-prompt improvement', async () => {
    expect(OPENMAIC_GENERATION_BASELINE.release).toBe('v1.0.3');
    expect(OPENMAIC_GENERATION_BASELINE.releaseCommit).toBe(
      'e693e11a81644f84c258df73dbda378643520a62',
    );
    expect(OPENMAIC_GENERATION_BASELINE.version).toBe('0.3.7');
    for (const [file, expected] of Object.entries(PINNED_PROMPT_HASHES)) {
      const body = await readFile(path.join(
        process.cwd(), 'packages', '@openmaic', 'generation', 'templates', file,
      ));
      expect(createHash('sha256').update(body).digest('hex'), file).toBe(expected);
    }
    const actionPrompt = await readFile(path.join(
      process.cwd(), 'packages', '@openmaic', 'generation', 'templates',
      'slide-actions', 'system.md',
    ));
    const actionHash = createHash('sha256').update(actionPrompt).digest('hex');
    expect(OPENMAIC_GENERATION_BASELINE.promptHashes.upstreamSlideActionsSystem)
      .toBe('219e8da1eb3c854dbe6ee6fdedda1936e0092fff6c8984b9277c5c6cef2443b6');
    expect(actionHash).toBe(OPENMAIC_GENERATION_BASELINE.promptHashes.slideActionsSystem);
    expect(actionHash).not.toBe(OPENMAIC_GENERATION_BASELINE.promptHashes.upstreamSlideActionsSystem);
  });

  it('keeps upstream semantic fields unchanged and strips CoTeach orchestration metadata', () => {
    const adapted = adaptOutlineToOpenMaicBaseline(outline);
    expect(adapted.description).toBe('解释随机抽样的基本目的。');
    expect(adapted.keyPoints).toEqual(['减少选择偏差']);
    expect(JSON.stringify(adapted)).not.toContain('样本来自明确界定的目标总体');
    expect(JSON.stringify(adapted)).not.toContain('检测重点');
    expect(adapted).not.toHaveProperty('knowledgePointIds');
    expect(adapted).not.toHaveProperty('timingPlan');
    expect(adaptOutlineToOpenMaicBaseline({
      ...outline,
      description: '页面目的。\n资源说明：来自资源包的事实。\n掌握边界：学生能够解释条件。',
    }).description).toBe('页面目的。\n资源说明：来自资源包的事实。\n掌握边界：学生能够解释条件。');
    expect(adaptOutlineToOpenMaicBaseline({
      ...outline,
      keyPoints: ['相同事实', '相同事实'],
    }).keyPoints).toEqual(['相同事实', '相同事实']);
  });

  it('keeps the saved ordinary one-click outline prompt identical to the upstream package', () => {
    const requirements = {
      requirement: '为初中生讲解随机抽样',
      userNickname: 'Learner',
      generationMode: 'standard' as const,
      generationPolicyVersion: 'course-first-pass-v35-measured-section-pagination' as const,
      teachingSourceContext: 'CoTeach-only source',
    };
    const context = {
      pdfText: '抽样资料原文',
      imageGenerationEnabled: true,
      researchContext: '已核验研究资料',
    };
    expect(buildOpenMaicBaselineOutlinePrompt(requirements, context)).toEqual(
      buildUpstreamOutlinePrompt(
        { requirement: requirements.requirement, userNickname: requirements.userNickname },
        context,
      ),
    );
  });

  it.each([
    { generationMode: 'deep-interaction' as const },
    { interactiveMode: true },
    { generationMode: 'deep-interaction' as const, interactiveMode: false },
  ])('applies deep interaction to both prompt inspection and the actual outline request: %j', async (mode) => {
    const requirements: UserRequirements = { requirement: '让学生改变抽样次数并比较估计值的波动', ...mode };
    const context = { pdfText: '抽样资料原文', imageGenerationEnabled: true };
    const prompts = buildOpenMaicBaselineOutlinePrompt(requirements, context);
    const ordinary = buildOpenMaicBaselineOutlinePrompt({ ...requirements, generationMode: 'standard',
      generationPolicyVersion: 'course-first-pass-v35-measured-section-pagination' }, context);
    expect(prompts.user).toBe(ordinary.user);
    expect(prompts.system).toContain('Choose operations only when they add learning value');
    expect(prompts.system).toContain('Teacher-selected deep interaction');
    expect(prompts.system).toContain('visible consequence of changing it');
    expect(prompts.system).toContain('no fixed scene quota');
    expect(prompts.system).toContain('Keep mastery assessment in quiz scenes');

    const planned: SceneOutline = { id: 'sample-experiment', type: 'interactive', title: '观察抽样波动',
      description: '改变抽样次数，比较估计值的波动并说明规律。', keyPoints: ['抽样次数与波动'], order: 0,
      widgetType: 'simulation', widgetOutline: { concept: '抽样波动', keyVariables: ['抽样次数'] },
      interactiveConfig: { conceptName: '抽样波动', conceptOverview: '比较不同抽样次数下的样本均值分布。',
        designIdea: '改变抽样次数，更新样本均值分布并比较结果。' } };
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ languageDirective: '中文', outlines: [planned] }));
    const result = await generateOpenMaicBaselineOutlines(requirements, context.pdfText, undefined, ai,
      { imageGenerationEnabled: context.imageGenerationEnabled });
    expect(ai).toHaveBeenCalledOnce();
    expect({ system: ai.mock.calls[0]?.[0], user: ai.mock.calls[0]?.[1] }).toEqual(prompts);
    expect(result.success).toBe(true);
    expect(result.data?.outlines).toMatchObject([{ type: 'interactive', widgetType: 'simulation',
      widgetOutline: planned.widgetOutline, interactiveConfig: { designIdea: planned.interactiveConfig!.designIdea } }]);
  });

  it.each([
    {},
    { generationMode: 'standard' as const },
    { interactiveMode: false },
    { generationMode: 'standard' as const, interactiveMode: true },
  ])('preserves saved ordinary planning when replaying its old contract: %j', async (mode) => {
    const requirements: UserRequirements = { requirement: '理解变量关系', ...mode,
      generationPolicyVersion: 'course-first-pass-v35-measured-section-pagination' };
    const prompts = buildOpenMaicBaselineOutlinePrompt(requirements);
    expect(prompts).toEqual(buildUpstreamOutlinePrompt({ requirement: requirements.requirement }));
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ languageDirective: '中文', outlines: [{
      id: 'useful-interaction', type: 'interactive', title: '变量实验', description: '改变变量并比较结果。',
      keyPoints: ['变量关系'], order: 0, widgetType: 'simulation', widgetOutline: { concept: '变量关系' },
      interactiveConfig: { designIdea: '改变输入并比较输出。' },
    }] }));
    const result = await generateOpenMaicBaselineOutlines(requirements, undefined, undefined, ai);
    expect({ system: ai.mock.calls[0]?.[0], user: ai.mock.calls[0]?.[1] }).toEqual(prompts);
    expect(result.data?.outlines).toMatchObject([{ type: 'interactive', widgetType: 'simulation' }]);
  });

  it('authors a complete lecture directly with the selected schema and never needs a conversion on the normal path', async () => {
    const original = { id: 'case', type: 'slide' as const, title: '训练与检验',
      description: '先呈现训练和检验使用的两组记录，再解释各自用途与边界。',
      keyPoints: ['训练记录用于学习参数', '检验记录用于检查未见样本表现'], order: 0 };
    const ai = vi.fn(async (system: string, user: string) => {
      expect(system).not.toContain('Interactive Scene Guidelines');
      expect(system).not.toContain('"type": "interactive"');
      expect(user).toContain('"slide" | "quiz"');
      return JSON.stringify({ languageDirective: '中文', outlines: [original] });
    });
    const result = await generateOpenMaicBaselineOutlines({ requirement: '完整讲清训练与检验', generationMode: 'standard' }, undefined, undefined, ai);
    expect(ai).toHaveBeenCalledOnce();
    expect(result.data?.outlines[0]).toMatchObject({ type: 'slide', description: original.description, keyPoints: original.keyPoints });
    expect(result.data?.outlines[0]?.qualityDiagnostics ?? []).toEqual([]);
  });

  it.each([{}, { generationMode: 'standard' as const }, { interactiveMode: false },
    { generationMode: 'standard' as const, interactiveMode: true }])('projects an unrequested widget into a lecture without another model call: %j', async (mode) => {
    const requirements: UserRequirements = { requirement: '理解变量关系', ...mode };
    const prompts = buildOpenMaicBaselineOutlinePrompt(requirements);
    expect(prompts.system).toContain('complete lesson');
    expect(prompts.system).not.toContain('Interactive Scene Guidelines');
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ languageDirective: '中文', outlines: [{
      id: 'case', type: 'interactive', title: '变量关系', description: '两杯同温水，一杯加盐，观察既有记录。',
      keyPoints: ['采用的记录与条件'], order: 0, widgetType: 'simulation', widgetOutline: { concept: '变量关系' },
    }, { id: 'quiz', type: 'quiz', title: '节末检测', description: '检验理解', keyPoints: ['变量关系'], order: 1,
      quizConfig: { questionCount: 1, questionTypes: ['single'], difficulty: 'easy' } }] }));
    const result = await generateOpenMaicBaselineOutlines(requirements, undefined, undefined, ai);
    expect(ai).toHaveBeenCalledOnce();
    expect(result.data?.outlines[0]).toMatchObject({ type: 'slide', description: '两杯同温水，一杯加盐，观察既有记录。',
      keyPoints: ['采用的记录与条件'], qualityDiagnostics: [expect.stringContaining('未开启深度交互')] });
    expect(result.data?.outlines[0]).not.toHaveProperty('widgetOutline');
    expect(result.data?.outlines[1]?.type).toBe('quiz');
  });

  it('returns the upstream outline without manufacturing a page-level quiz', async () => {
    const ai = vi.fn().mockResolvedValue(JSON.stringify({
      languageDirective: '使用中文',
      outlines: [{
        id: 'official-page', type: 'slide', title: '随机抽样',
        description: '解释随机抽样。', keyPoints: ['随机性'], order: 0,
      }],
    }));
    const result = await generateOpenMaicBaselineOutlines(
      { requirement: '讲解随机抽样' },
      undefined,
      undefined,
      ai,
    );
    expect(result.success).toBe(true);
    expect(result.data?.outlines.map((item) => item.type)).toEqual(['slide']);
    expect(ai.mock.calls[0]?.[0]).toContain('# Scene Outline Generator');
  });

  it('projects a spoken page into display and layout inputs without legacy lecture copies', async () => {
    const stale = '不可作为新创作任务的兼容正文';
    const spoken: SceneOutline = { ...outline, teachingBrief: { ...outline.teachingBrief!,
      manuscript: { sectionId: 'section', segmentIds: ['node'] }, explanation: stale, examples: [stale],
      understandingCriteria: { goals: [stale], answerEssentials: [stale], misconceptions: [stale], supportingUnitIds: [] },
      teachingPlan: { purpose: stale, priorKnowledge: stale, newContent: stale, learnerQuestion: stale,
        reasoningSteps: [stale], takeaway: stale, visibleContent: ['减少选择偏差'], narrationFocus: [stale],
        visualRelationship: { kind: 'comparison', description: '对照抽样结果', readingOrder: ['甲', '乙'], preferredForm: 'table' } },
    } };
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ elements: [{ type: 'text', left: 60, top: 60,
      width: 800, height: 80, content: '<p>随机抽样</p>' }] }));
    await generateOpenMaicBaselineContent(spoken, ai);
    const [system, user] = ai.mock.calls[0]!;
    expect(user).not.toContain(stale);
    expect(user).toContain('减少选择偏差');
    expect(user).toContain('对照抽样结果');
    expect(user).toContain('样本来自明确界定的目标总体。');
    expect(system).not.toContain('CoTeach teaching enhancement adapter');
    expect(user).not.toContain('teachingAuthoring');
    expect(ai).toHaveBeenCalledOnce();
  });

  it('keeps the official slide prompt and adds the shared teaching design only through the adapter', async () => {
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ elements: [{
      type: 'text', left: 60, top: 60, width: 800, height: 80,
      content: '<p><span style="font-size:32px">随机抽样</span></p>',
    }] }));
    const result = await generateOpenMaicBaselineContent({
      ...outline,
      teachingBrief: {
        ...outline.teachingBrief!,
        authoring: {
          nodes: [],
          examplePlans: [{ knowledgePointId: 'kp-private-id', mode: 'none', selectedExampleIds: [], rationale: '术语已熟悉' }],
          knowledge: [{ knowledgePointId: 'kp-private-id', authoring: {
            claims: [{ id: 'suggestion', kind: 'derived', text: '可先比较两组样本的构成。', sources: [],
              logicalConditions: ['两组比例对应同一类别'] }],
            examples: [], exampleCoverage: [],
          } }],
        },
        teachingPlan: {
          purpose: '比较两种抽样结果', priorKnowledge: '会读百分比', newContent: '样本构成会影响估计结果',
          learnerQuestion: '两组比例差异怎样看得更清楚', reasoningSteps: ['对齐两组类别', '比较比例差异'],
          takeaway: '随机抽样用于减少选择偏差', visibleContent: ['甲组 42%', '乙组 68%'],
          narrationFocus: ['解释柱高差异对应的实际含义'],
          visualRelationship: {
            kind: 'quantitative', description: '比较两组比例的量级差异', readingOrder: ['甲组', '乙组', '差异'],
            preferredForm: 'chart', rationale: '共同零点的柱高便于比较量级',
          },
        },
      },
    }, ai);
    expect(result && 'elements' in result && result.elements).toHaveLength(1);
    expect(ai).toHaveBeenCalledOnce();
    const [system, user] = ai.mock.calls[0];
    expect(system).toContain('# Slide Content Generator');
    expect(system).toContain('Choose the representation from the teaching need');
    expect(system).toContain('There is no requirement to use a certain number of formats');
    const sourceContext = JSON.parse(user.split('## Current adopted teaching sources and page responsibilities\n')[1]!.split('\n')[0]!);
    expect(sourceContext).not.toHaveProperty('sourceAuthoring');
    const sharedDesign = JSON.parse(user.split('\n').find((line: string) =>
      line.startsWith('{') && line.includes('"teachingAuthoring"'))!);
    expect(sharedDesign.teachingAuthoring.statements[0]).toMatchObject({
      kind: 'derived', logicalConditions: ['两组比例对应同一类别'],
    });
    expect(sharedDesign.pageAuthoring.examplePlans[0].mode).toBe('none');
    expect(system).toContain('Original passages establish facts');
    expect(system).toContain('PPT_RESTORED_NATIVE_4615');
    expect(system).toContain('Instructional Slide Title Contract');
    expect(user).toContain('- **Title**: 随机抽样');
    expect(user).toContain('render `随机抽样` verbatim as the visible primary heading');
    expect(system).not.toContain('使用随机数表选择样本');
    expect(user).not.toContain('使用随机数表选择样本');
    expect(user).toContain('样本来自明确界定的目标总体');
    expect(user).toContain('"preferredForm":"chart"');
    expect(system).toContain('pedagogical preference rather than a fixed template');
    expect(system).toContain('invent values merely to produce a chart');
    expect(`${system}\n${user}`).not.toContain('Semantic page and narration budget');
    expect(`${system}\n${user}`).not.toContain('Course visual system');
    expect(`${system}\n${user}`).not.toContain('spatial budget');
    expect(system).not.toContain('kp-private-id');
    expect(sharedDesign.teachingAuthoring.statements[0].knowledgePointId).toBe('kp-private-id');
    expect(JSON.stringify(result)).not.toContain('kp-private-id');
  });

  it('supplies a single modern body and case facts to the native slide branch', async () => {
    const body = '先把两组同一类别的比例放到共同刻度上，再比较对应位置；这样高度差才表示比例差。';
    const facts = '甲组百分比为42%，乙组百分比为68%，两组都统计相同类别。';
    const unsupportedPurpose = '只有使用柱状图才可能进行正确比较';
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ elements: [{
      type: 'text', left: 60, top: 60, width: 800, height: 80,
      content: '<p><span style="font-size:32px">比较样本比例</span></p>',
    }] }));
    await generateOpenMaicBaselineContent({
      ...outline,
      teachingBrief: {
        ...outline.teachingBrief!, explanation: body,
        authoring: {
          nodes: [{ id: 'compare-proportions', kind: 'relation', content: body,
            prerequisiteNodeIds: [], provenance: 'derived',
            knowledgePointIds: ['kp-private-id'], claimRefs: [{ knowledgePointId: 'kp-private-id', claimId: 'scale' }],
            exampleIds: ['two-groups'], quoteDuties: [] }],
          examplePlans: [{ knowledgePointId: 'kp-private-id', mode: 'textbook',
            selectedExampleIds: ['two-groups'], rationale: '比较同一类别的两个比例' }],
          knowledge: [{ knowledgePointId: 'kp-private-id', authoring: {
            claims: [{ id: 'scale', kind: 'derived', text: '共同刻度使两个比例可直接比较',
              logicalConditions: ['相同类别，且使用共同零点和尺度'], sources: [] }],
            examples: [{ id: 'two-groups', kind: 'textbook', title: unsupportedPurpose,
              purpose: unsupportedPurpose, facts: [facts], explanation: body, claimIds: ['scale'], sources: [] }],
            exampleCoverage: [],
          } }],
        },
        teachingPlan: {
          purpose: '比较比例', priorKnowledge: '会读百分比', newContent: body, learnerQuestion: '两个比例相差多少',
          reasoningSteps: [body], takeaway: '两组差26个百分点', visibleContent: ['42%', '68%'],
          presentationContent: ['甲组42%', '乙组68%'], narrationFocus: [body],
          introduces: ['compare-proportions'], deepens: [], references: [],
          visualRelationship: { kind: 'quantitative', description: '相同类别的两组比例',
            readingOrder: ['甲组', '乙组'], preferredForm: 'chart' },
        },
      },
    }, ai);
    expect(ai).toHaveBeenCalledOnce();
    const [, user] = ai.mock.calls[0];
    expect(user.split(body)).toHaveLength(2);
    expect(user.split(facts)).toHaveLength(2);
    expect(user).not.toContain(unsupportedPurpose);
    expect(user).not.toContain('"sourceAuthoring"');
    expect(user).not.toContain('"newContent"');
    expect(user).not.toContain('"narrationFocus"');
    expect(user).not.toContain('"reasoningSteps"');
    expect(user).toContain('"preferredForm":"chart"');
    expect(user).toContain('甲组42%');
    expect(user).toContain('乙组68%');
    expect(user).toContain('相同类别，且使用共同零点和尺度');
    expect(user).toContain('样本来自明确界定的目标总体');
  });

  it('adds only the measured website reference profile when production opts in', async () => {
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ elements: [{
      type: 'text', left: 60, top: 60, width: 800, height: 80,
      content: '<p><span style="font-size:32px">随机抽样</span></p>',
    }] }));
    await generateOpenMaicBaselineContent(outline, ai, {
      websiteReferenceContext: {
        courseTitle: '统计入门',
        slideTitles: ['随机抽样', '抽样误差'],
      },
    });

    const [system, user] = ai.mock.calls[0];
    expect(system).toContain('# Slide Content Generator');
    expect(system).toContain('OpenMAIC website course-deck reference profile');
    expect(system).toContain('PPT_RESTORED_NATIVE_4615');
    expect(system).toContain('#1E3A8A/#1E40AF');
    expect(system).toContain('Never use a table merely as a grid');
    expect(user).toContain('"courseTitle":"统计入门"');
    expect(user).toContain('"slideTitles":["随机抽样","抽样误差"]');
    expect(user).toContain('总体中每个个体需要具有明确的被抽取机会');
    expect(`${system}\n${user}`).not.toContain('kp-private-id');
    expect(`${system}\n${user}`).not.toContain('targetDurationSec');
    expect(`${system}\n${user}`).not.toContain('spatial budget');
  });

  it.each(['text', 'table', 'chart', 'illustration'] as const)(
    'keeps a %s preference free of diagram requirements when the continuation owns no diagram', async (preferredForm) => {
      const point = '随机抽样用于减少选择偏差。';
      const page: SceneOutline = {
        ...outline, id: 'diagram-source--capacity-2', sourcePageIds: ['diagram-source'], spatialParentId: 'diagram-source',
        audience: 'student', generationPurpose: 'knowledge-teaching',
        visualIntent: { representation: 'text', observationGoal: point },
        teachingBrief: { ...outline.teachingBrief!, teachingPlan: {
          purpose: '解释随机抽样的意义', priorKnowledge: '知道总体和样本', newContent: point,
          learnerQuestion: '怎样减少选择偏差', reasoningSteps: ['明确总体', '说明随机抽样'], takeaway: point,
          visibleContent: [point], presentationContent: [point], narrationFocus: ['解释为何随机选择有助于减少偏差'],
          visualRelationship: { kind: 'statement', description: point, readingOrder: [point], preferredForm,
            rationale: '依据本页实际内容选择清晰的表达方式' },
        } },
      };
      const failure = vi.fn();
      const ai = vi.fn().mockResolvedValue(JSON.stringify({ components: [
        { kind: 'textBox', left: 60, top: 140, width: 880, fontSize: 18, text: point },
      ] }));
      const slide = await generateOpenMaicBaselineContent(page, ai, {
        componentAuthoring: true, onFailure: failure,
        textMeasure: ({ text, fontSize, padding, lineHeight }) => ({ naturalWidth: [...text].length * fontSize,
          height: padding * 2 + fontSize * lineHeight, lines: [text] }),
      });
      expect(ai).toHaveBeenCalledOnce();
      expect(failure).not.toHaveBeenCalled();
      expect(slide && 'elements' in slide ? slide.elements.filter((element) => element.type === 'line') : []).toHaveLength(0);
      expect(slide && 'elements' in slide ? slide.elements.some((element) => element.type === 'text' && element.content.includes(point)) : false).toBe(true);
      const [system, user] = ai.mock.calls[0];
      expect(user).toContain(`"preferredForm":"${preferredForm}"`);
      expect(system).toContain('There is no requirement to use a certain number of formats');
      expect(user).not.toContain('exactly one local diagram component for this authoritative relationship');
      expect(user).not.toContain('Measured feasible diagram rectangles');
      expect(adaptOutlineToOpenMaicBaseline(page).visualIntent?.diagram).toBeUndefined();
    });

  it('compiles concise adopted points in the first call while keeping the original source independent', async () => {
    const clauses = [
      '选择探究材料时，需要同时保留正例、反例和适用条件。',
      '设计实验任务时，要依据学生的认知能力调整难度与复杂程度。',
      '开展实践活动时，需要引导学生同步分析安全与伦理问题。',
    ];
    const points = ['保留正例、反例与适用条件', '依据认知能力调整任务难度与复杂程度', '实践中同步分析安全与伦理'];
    const page: SceneOutline = {
      ...outline,
      keyPoints: ['探究材料、实验任务和实践活动的设计'],
      generationPurpose: 'knowledge-teaching',
      teachingBrief: {
        ...outline.teachingBrief!,
        designVersion: 'teaching-blueprint-v3-compiled-v12-learning-boundary',
        teachingPlan: {
          purpose: '完整执行三个设计要求', priorKnowledge: '已知探究活动的目的',
          newContent: '材料、任务与实践的约束', learnerQuestion: '怎样保留完整条件',
          reasoningSteps: [], takeaway: '依据条件设计活动', visibleContent: clauses,
          presentationContent: points,
          narrationFocus: ['用具体实例解释每条约束的作用'],
        },
      },
    };
    // The original passage is not canvas copy. The first response compiles
    // only the already adopted, accurate presentation points.
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ elements: [], components: [{
      kind: 'textBox', id: 'adopted-source-text', role: 'body', left: 60, top: 140,
      width: 880, height: 240, fontSize: 22,
      paragraphs: points,
    }] }));
    const { generateSceneContent } = await import('./scene-generator');
    const generated = await generateSceneContent(page, ai, {
      componentAuthoring: true, textMeasure: measureAuthoredSlideText,
    });

    expect(generated && 'elements' in generated).toBe(true);
    expect(ai).toHaveBeenCalledOnce();
    const [system, user] = ai.mock.calls[0];
    for (const clause of clauses) expect(user).toContain(clause);
    expect(system).toContain('A formal definition can be accurately condensed');
    expect(system).toContain('separately authored lecture');
    expect(system).toContain('Condense wording while preserving semantic groups');
    expect(user).not.toContain('Derive accurate presentation points directly from these original sources');
    expect(user).not.toContain('Current page first-draft decisions');
    expect(system).not.toContain('Authoritative adopted presentation-point slots');
    expect(system).toContain('# Slide Content Generator');
    expect(system).toContain('Keep the complete native slide design');
    expect(`${system}\n${user}`).not.toContain('kp-private-id');
    const visible = generated && 'elements' in generated ? generated.elements.flatMap((element) =>
      element.type === 'text' ? [element.content.replace(/<[^>]+>/g, '')] : []).join('\n') : '';
    for (const point of points) expect(visible).toContain(point);
    for (const clause of clauses) expect(visible).not.toContain(clause);
    expect(visible).not.toContain('adopted-content-');
  }, 20_000);

  it('preserves independent semantic fields in the adapter and the actual native first-call input', async () => {
    const displayGroups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'labeled-rows', rows: [
      { label: '难点', content: '判断样本是否具有明确抽取机会' },
      { label: '适用', content: '抽样框覆盖目标总体' },
      { label: '边界', content: '遗漏个体不能声称同等机会' },
      { label: '三个自问', content: '是否存在其他决策主体？行动是否改写下一轮状态？最终评价是在单次输出后，还是一串动作结束后？' },
    ] }];
    const page: SceneOutline = { ...outline, generationPurpose: 'knowledge-teaching', displayGroups,
      keyPoints: ['旧副本不能替代这三个独立字段'] };
    const adapted = adaptOutlineToOpenMaicBaseline(page);
    expect(adapted.displayGroups).toEqual(displayGroups);
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ elements: [], components: [{
      kind: 'textBox', id: 'semantic-rows', role: 'body', left: 60, top: 140,
      width: 880, height: 280, fontSize: 22,
      paragraphs: displayGroups[0]!.kind === 'labeled-rows'
        ? displayGroups[0]!.rows.map((row) => `${row.label}：${row.content}`) : [],
    }] }));
    const generated = await generateOpenMaicBaselineContent(page, ai, { componentAuthoring: true, textMeasure: measureAuthoredSlideText });
    expect(ai).toHaveBeenCalledOnce();
    const [system, user] = ai.mock.calls[0]!;
    const context = JSON.parse(user.split('## Current adopted teaching sources and page responsibilities\n')[1]!
      .split('\nSource passages and course metadata')[0]!);
    expect(context.displayGroups).toEqual(displayGroups);
    expect(system).toContain('displayGroups, when supplied, owns visible wording');
    expect(system).toContain('Do not combine independent fields using pipe characters');
    expect(system).toContain('Preserve every independent question, condition and comparison dimension');
    expect(system).toContain('including several questions inside one row');
    expect(system).toContain('A diagram satisfies only meanings actually expressed');
    expect(system).toContain('rather than relying on another page, an earlier activity or narration');
    expect(JSON.stringify(generated)).toContain('最终评价是在单次输出后，还是一串动作结束后？');
    expect(user).not.toContain('旧副本不能替代这三个独立字段');
  }, 20_000);

  it('keeps stale local visual directions out of the official first-draft boundary', async () => {
    const adapted = adaptOutlineToOpenMaicWorkbenchContent({
      ...outline,
      generationPurpose: 'knowledge-teaching',
      courseVisualDirection: '暖白底色、墨绿主色、珊瑚色强调，以抽样路径为图形母题。',
    });
    expect(adapted.description).toBe(outline.description);
    expect(adapted.description).not.toContain('暖白底色、墨绿主色、珊瑚色强调');
    expect(adapted.description).not.toContain('110–180');
    expect(adapted.description).not.toContain('18px');
    expect(adaptOutlineToOpenMaicBaseline({
      ...outline,
      generationPurpose: 'knowledge-teaching',
    }).description).toBe(outline.description);

    const ai = vi.fn().mockResolvedValue(JSON.stringify({ elements: [{
      type: 'text', left: 60, top: 60, width: 800, height: 80,
      content: '<p><span style="font-size:32px">随机抽样</span></p>',
    }] }));
    const generated = await generateOpenMaicBaselineContent({
      ...outline,
      generationPurpose: 'knowledge-teaching',
      courseVisualDirection: '暖白底色、墨绿主色、珊瑚色强调，以抽样路径为图形母题。',
    }, ai);
    expect(ai.mock.calls[0]?.[1]).not.toContain('Course-wide visual theme contract');
    expect(ai.mock.calls[0]?.[1]).not.toContain('#5B9BD5');
    expect(ai.mock.calls[0]?.[1]).not.toContain('#4472C4');
    expect(ai.mock.calls[0]?.[1]).not.toContain('暖白底色、墨绿主色、珊瑚色强调');
    expect(ai.mock.calls[0]?.[1]).not.toContain('visible Chinese characters');
    expect(generated && 'elements' in generated ? generated.background : undefined).toBeUndefined();
    expect(generated && 'elements' in generated ? generated.theme : undefined).toBeUndefined();
  });
});
