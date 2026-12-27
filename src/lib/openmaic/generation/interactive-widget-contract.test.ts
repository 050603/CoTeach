import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { OPENMAIC_AGENCY_INTERACTIVE_POLICY, OPENMAIC_ADAPTIVE_INTERACTIVE_POLICY, generateSceneContent } from '@openmaic/generation';
import { normalizeInteractiveWidgetContract } from './interactive-widget-contract';
import { withInteractiveActivityContract, generateSceneContent as generateAppSceneContent } from './scene-generator';
import { createCourseOutputBudget } from './course-output-budget';
import type { SceneOutline } from '../types/generation';

function semanticFieldFixture(widgetType: 'game' | 'simulation' | 'code' | 'diagram' | 'visualization3d'): SceneOutline {
  return { id: `semantic-${widgetType}`, type: 'interactive', title: '类型与判别依据', order: 0,
    description: '独立展示采用的字段', keyPoints: ['条件 A|B，代码 a || b 保持原义。'], widgetType,
    widgetOutline: { concept: '类型与判别依据', task: '分类并说明依据，可修改重提', gameType: 'quiz',
      language: 'javascript', diagramType: 'flowchart', visualizationType: 'custom',
      responseInputs: [{ id: 'reason', targetId: 'reason-input', answerForm: '开放文字', prompt: '说明 A|B 的依据' }] },
    interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['reason-input'], estimatedOperationSec: 80,
      stages: [{ id: 'explain', targetIds: ['reason-input'], segmentIds: [], responseEvidenceIds: ['reason'],
        operation: '提交实际依据', feedback: '比较当前依据', completion: '提交并查看反馈，可修改重提' }] } };
}
const semanticFieldHtml = '<!doctype html><html><body><p>条件 A|B，代码 <code>a || b</code> 保持原义。</p><input id="reason-input"><button id="submit-btn">提交</button><button id="reset-btn">清空全部记录</button><script>document.addEventListener("DOMContentLoaded",function(){document.getElementById("submit-btn").addEventListener("click",function(){window.__maicActivity.complete({responses:{reason:document.getElementById("reason-input").value}});});document.getElementById("reset-btn").addEventListener("click",function(){window.__maicActivity.reset();});window.__maicActivity.ready();});</script></body></html>';

describe('interactive author/executor contract', () => {
  it('uses one target ID for initial SVG markup and action messages in concept diagrams', async () => {
    const outline = { ...semanticFieldFixture('diagram'), interactiveGenerationPolicy: 'baseline-interactive-v2' } as const;
    const html = semanticFieldHtml.replace('<input id="reason-input">', '<svg><g id="reason-input"><text>读数</text></g></svg>');
    const call = vi.fn().mockResolvedValue(html);
    const result = await generateAppSceneContent(outline, call, { interactiveExecutionPolicy: 'learner-paced-v1' });
    const [system] = call.mock.calls[0] as [string, string];
    expect(call).toHaveBeenCalledOnce();
    expect(system).toContain('<g id="n1"');
    expect(system).toContain('Declare the elements for initialVisibleTargetIds directly in the HTML or SVG markup.');
    expect(system).toContain('document.getElementById(key)');
    expect(system).toContain('only for edge labels without a supplied teaching target ID');
    expect(system).not.toMatch(/id="node-|getElementById\('node-/);
    expect(result).toMatchObject({ initialVisibleTargetIds: ['reason-input'] });
  });

  it('keeps the adopted 3D target IDs through the action bridge and re-rendering', async () => {
    const outline = { ...semanticFieldFixture('visualization3d'), interactiveGenerationPolicy: 'baseline-interactive-v2' } as const;
    const call = vi.fn().mockResolvedValue(semanticFieldHtml);

    await expect(generateAppSceneContent(outline, call, { interactiveExecutionPolicy: 'learner-paced-v1' }))
      .resolves.toMatchObject({ initialVisibleTargetIds: ['reason-input'] });
    const [system, prompt] = call.mock.calls[0] as [string, string];
    expect(call).toHaveBeenCalledOnce();
    expect(system).toContain('Use each supplied teaching target ID verbatim on its actual DOM control, visual object or result, including when re-rendering.');
    expect(system).toContain('document.getElementById(key)');
    expect(system).not.toMatch(/id="node-|getElementById\('node-/);
    expect(prompt).toContain('do not add prefixes or suffixes to a supplied ID');
  });

  it.each([
    { widgetType: 'game', sha256: 'e3683474ae006775e11790679a2c11208b33c194553bbe407efa8c1a45e81de6' },
    { widgetType: 'simulation', sha256: 'fec4a0f4132c14863804c058b41d5be388da0982832993865a01108936ad3494' },
    { widgetType: 'code', sha256: 'c3079a45471eb89b2f6c3b78e5dc441613d68dcdb45d585d8e782ccdc3f4c0e1' },
    { widgetType: 'diagram', sha256: 'ab11e9d18761cc25531d63b31c824069a2075e564ccf7669978816246cd4eb2d' },
    { widgetType: 'visualization3d', sha256: '1a0b96f7f7ad7219253964ae173ab453ea37d0d7444d3319e6775a7a33e5b8de' },
  ] as const)('versions semantic $widgetType field layout in the existing visual role while preserving the complete legacy request', async ({ widgetType, sha256 }) => {
    const outline = semanticFieldFixture(widgetType), before = structuredClone(outline);
    const oldCall = vi.fn().mockResolvedValue(semanticFieldHtml), newCall = vi.fn().mockResolvedValue(semanticFieldHtml);
    const oldOptions = { interactiveExecutionPolicy: 'learner-paced-v1', interactiveSubmissionPolicy: 'editable-resubmission-v1' } as const;
    const legacyOutput = await generateAppSceneContent(outline, oldCall, oldOptions);
    const output = await generateAppSceneContent(outline, newCall, { ...oldOptions,
      interactivePresentationPolicy: 'semantic-fields-v1' });
    expect(oldCall).toHaveBeenCalledOnce();
    expect(newCall).toHaveBeenCalledOnce();
    const [oldSystem, oldPrompt] = oldCall.mock.calls[0] as [string, string];
    const [system, prompt] = newCall.mock.calls[0] as [string, string];
    expect(createHash('sha256').update(JSON.stringify({ system: oldSystem, prompt: oldPrompt })).digest('hex')).toBe(sha256);
    expect(prompt).toBe(oldPrompt);
    expect(system.match(/Represent independent label\/value fields/g)).toHaveLength(1);
    expect(system).toContain('task instructions, per-case feedback, results and final summaries');
    expect(system).toContain('real DOM structure: separate rows or list items');
    expect(system).toContain('distinct <dt>/<dd> pairs');
    expect(system).toContain('multiple records share comparison dimensions');
    expect(system).toContain('when narrow screens wrap the content');
    expect(system).toContain('pipes (|, ｜ or ¦), repeated spaces');
    expect(system).toContain('Preserve legitimate mathematical notation, code operators such as a || b, quoted source text');
    expect(system).toContain('Visual grouping adds no response field or completion requirement');
    const visualHeading = { game: '## Teaching and visual design', simulation: '### 6. Visual Feedback',
      code: '## Layout Guidelines', diagram: '## Core Requirements', visualization3d: '## Design Requirements' }[widgetType];
    const sectionStart = system.indexOf(visualHeading), nextSection = system.indexOf('\n##', sectionStart + visualHeading.length);
    expect(system.indexOf('Represent independent label/value fields')).toBeGreaterThan(sectionStart);
    expect(system.indexOf('Represent independent label/value fields')).toBeLessThan(nextSection < 0 ? system.length : nextSection);
    expect(output).toEqual(legacyOutput);
    expect(output && 'html' in output && output.html).toContain('<p>条件 A|B，代码 <code>a || b</code> 保持原义。</p>');
    expect(outline).toEqual(before);
    for (const policyVersion of ['course-output-budget-v2', 'course-output-budget-v3'] as const) {
      const budget = createCourseOutputBudget({ policyVersion, resource: 'interactive' });
      expect(budget(system, prompt)).toBeGreaterThanOrEqual(budget(oldSystem, oldPrompt));
    }
  });

  it.each([
    { outline: { widgetOutline: { responseInputs: [{ id: 'reason', targetId: 'reason-input', answerForm: '开放文字', prompt: '写出依据' }] }, interactionPlan: {
      version: 'guided-operation-v1', initialVisibleTargetIds: ['reason-input'], estimatedOperationSec: 80,
      stages: [{ id: 'explain', targetIds: ['reason-input'], segmentIds: ['s1'], responseEvidenceIds: ['reason'] }],
    } }, learnerPaced: true, sha256: '55a877067c688d4b77c87baf780e9e12f6490c1d38c6a3a7dff2e14171e04565' },
    { outline: { widgetOutline: { task: '原任务' } }, learnerPaced: false,
      sha256: '1509a8db0629413b924fa1896a7398c755421d483033fd542f02014153760b57' },
  ])('preserves the complete legacy three-argument contract bytes $sha256', async fixture => {
    const call = vi.fn().mockResolvedValue('html');
    await withInteractiveActivityContract(call, fixture.outline as unknown as SceneOutline, fixture.learnerPaced)('system', 'page');
    const [system, prompt] = call.mock.calls[0] as [string, string];
    expect(createHash('sha256').update(JSON.stringify({ system, prompt })).digest('hex')).toBe(fixture.sha256);
    expect(prompt).not.toContain('Treat player navigation completion as idempotent');
  });
  it('assembles one versioned resubmission contract through the actual app author without lowering allocation', async () => {
    const outline = { id: 'editable-task', type: 'interactive', title: '提交依据并可修改', order: 0, description: '按实际任务重提',
      keyPoints: ['说明主体与状态变化'], widgetType: 'game', widgetOutline: { gameType: 'quiz', task: '选择并说明依据，可修改重提',
        responseInputs: [{ id: 'reason', targetId: 'reason-input', answerForm: '开放文字', prompt: '写出依据' }] },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['reason-input'], estimatedOperationSec: 80,
        stages: [{ id: 'explain', targetIds: ['reason-input'], segmentIds: [], responseEvidenceIds: ['reason'],
          operation: '提交实际依据', feedback: '比较当前依据', completion: '提交并查看反馈，可修改重提' }] },
    } satisfies SceneOutline;
    const html = '<!doctype html><html><body><input id="reason-input"><button id="submit-btn">提交</button><button id="reset-btn">清空全部记录</button><script>document.addEventListener("DOMContentLoaded", function () { document.getElementById("submit-btn").addEventListener("click", function () { window.__maicActivity.complete({responses:{reason:document.getElementById("reason-input").value}}); }); document.getElementById("reset-btn").addEventListener("click", function () { window.__maicActivity.reset(); }); window.__maicActivity.ready(); });</script></body></html>';
    const legacy = vi.fn().mockResolvedValue(html), editable = vi.fn().mockResolvedValue(html);
    await generateAppSceneContent(outline, legacy, { interactiveExecutionPolicy: 'learner-paced-v1' });
    const content = await generateAppSceneContent(outline, editable, { interactiveExecutionPolicy: 'learner-paced-v1',
      interactiveSubmissionPolicy: 'editable-resubmission-v1' });
    expect(content).toEqual(expect.objectContaining({ executionPolicy: 'learner-paced-v1' }));
    expect(legacy).toHaveBeenCalledTimes(1);
    expect(editable).toHaveBeenCalledTimes(1);
    const [oldSystem, oldPrompt] = legacy.mock.calls[0] as [string, string];
    const [system, prompt] = editable.mock.calls[0] as [string, string];
    expect(system).toBe(oldSystem);
    expect(prompt.match(/## Player activity lifecycle \(mandatory\)/g)).toHaveLength(1);
    expect(prompt.match(/Treat player navigation completion as idempotent/g)).toHaveLength(1);
    expect(prompt).toContain('On each valid submission or resubmission, including after prior completion');
    expect(prompt).toContain('scroll to that current feedback');
    expect(prompt).toContain('A completed flag may make navigation idempotent but must not suppress the current response notification');
    expect(prompt).toContain('Never send model answers, placeholders or values from an older submission');
    expect(prompt).toContain('Editing invalidates that response revision’s submitted/feedback-viewed state');
    expect(prompt).toContain('retain the other submitted task evidence');
    expect(prompt).not.toContain('- Call `window.__maicActivity.complete()` only after the learner');
    expect(prompt).not.toContain('Required stage evidence must be submitted and retained before completion. Send the actual current values');
    expect(oldPrompt).not.toContain('A completed flag may make navigation idempotent');
    for (const policyVersion of ['course-output-budget-v2', 'course-output-budget-v3'] as const) {
      const budget = createCourseOutputBudget({ policyVersion, resource: 'interactive' });
      expect(budget(system, prompt)).toBeGreaterThanOrEqual(budget(oldSystem, oldPrompt));
    }
  });

  it('passes adopted learner inputs and their stage references through the actual common authoring contract', async () => {
    const responseInputs = [{ id: 'reason', targetId: 'reason-input', answerForm: '表格填写或简短说明', prompt: '说明主体与状态变化的关系' }];
    const outline = { widgetOutline: { responseInputs }, interactionPlan: {
      version: 'guided-operation-v1', initialVisibleTargetIds: ['reason-input'], estimatedOperationSec: 80,
      stages: [{ id: 'explain', targetIds: ['reason-input'], segmentIds: ['s1'], responseEvidenceIds: ['reason'] }],
    } } as unknown as SceneOutline;
    const call = vi.fn().mockResolvedValue('html');
    await withInteractiveActivityContract(call, outline, true)('system', 'page');
    const prompt = call.mock.calls[0][1] as string;
    expect(prompt).toContain(JSON.stringify(responseInputs));
    expect(prompt).toContain('responseEvidenceIds');
    expect(prompt).toContain('real editable learner controls');
    expect(prompt).toContain('window.__maicActivity.complete({ responses: responses })');
    expect(prompt).toContain('full-activity reset clears responses');
    expect(prompt).toContain('source-allowed answer form');
    expect(prompt).toContain('fixed phrase, keyword match or character-count threshold');
  });
  it('keeps a narrated comparison reset separate from a full activity evidence clear', async () => {
    const call = vi.fn().mockResolvedValue('html');
    await withInteractiveActivityContract(call, { widgetOutline: { task: '浅背景至少3代，然后重置起始种群，切换深背景再至少3代' } } as SceneOutline, true)('system', 'page');
    const prompt = call.mock.calls[0][1] as string;
    expect(prompt).toContain('重置本轮/恢复起始状态');
    expect(prompt).toContain('preserve previously submitted conditions, observations and responses');
    expect(prompt).toContain('do not call `window.__maicActivity.reset()`');
    expect(prompt).toContain('清空全部记录');
    expect(prompt).toContain('Only that full-activity clear removes all learner evidence');
    expect(prompt).toContain('actual narrated workflow');
  });
  it.each(['game', 'simulation'] as const)('keeps current feedback visible before completion in the assembled %s production prompt', async widgetType => {
    const outline = { id: 'feedback-page', type: 'interactive', order: 0, title: '判断并查看依据',
      description: '按采用任务作答', keyPoints: ['查看本次反馈'], widgetType,
      widgetOutline: { gameType: 'quiz', task: '作答并查看依据', completionCondition: '提交并查看反馈' },
    } satisfies SceneOutline;
    const call = vi.fn().mockResolvedValue('<!doctype html><html><body>练习</body></html>');
    await generateSceneContent(outline, withInteractiveActivityContract(call, outline, true));
    expect(call).toHaveBeenCalledTimes(1);
    const [system, user] = call.mock.calls[0] as [string, string];
    expect(user).toContain('Render that feedback first; if outside the viewport');
    expect(user).toContain('Initial, hidden or still offscreen feedback is not viewed');
    expect(user).toContain('Do not add a separate confirmation button');
    expect(user).toContain('scrollIntoView');
    expect(user).toContain('before marking feedback viewed or completing');
    if (widgetType === 'game') {
      expect(system).toContain('feedback.scrollIntoView');
      expect(system).toContain('requestAnimationFrame');
      expect(system).toContain('style.visibility');
      expect(system.indexOf('feedback.scrollIntoView')).toBeLessThan(system.indexOf('window.__maicActivity.complete();'));
    }
  });
  it('does not invent response inputs for a task without source-required expression', async () => {
    const call = vi.fn().mockResolvedValue('html');
    await withInteractiveActivityContract(call, { widgetOutline: { task: '改变环境并观察' } } as SceneOutline, true)('system', 'page');
    expect(call.mock.calls[0][1]).not.toContain('Sole adopted input declarations');
  });
  it('uses the page operation with explicit instrument controls, readings and variable ranges', () => {
    const source = { widgetType: undefined, pageId: 'mirror', interactiveGenerationPolicy: 'baseline-interactive-v2' as const,
      learningTask: '切换镜型并移动物体', widgetOutline: { controls: ['镜型', '物距'], readouts: ['像的大小', '像的正倒'],
        keyVariables: [{ name: '物距', range: ['近', '远'] }], expectedOutput: '比较像与物体大小', designIdea: '移动物体时观察镜中的像' } };
    expect(normalizeInteractiveWidgetContract(source)).toEqual({ widgetType: 'simulation', widgetOutline: source.widgetOutline });
    expect(() => normalizeInteractiveWidgetContract({ ...source, learningTask: undefined })).toThrow();
  });

  it.each(['single-choice', 'multiple-choice', 'single-choice-quiz'])(
    'preserves every adopted quiz field while normalizing %s', widgetType => {
      const widgetOutline = { prompt: '库存更新到5后走哪里？', options: [{ id: 'A', text: '结束' }, { id: 'B', text: '补货' }],
        correctOptionId: 'A', feedback: '5<5不成立', sourceIds: ['source-1'], selection: 'single' };
      const original = JSON.stringify(widgetOutline);
      expect(normalizeInteractiveWidgetContract({ widgetType, widgetOutline })).toEqual({
        widgetType: 'game', widgetOutline: { ...widgetOutline, gameType: 'quiz', adoptedWidgetType: widgetType },
      });
      expect(JSON.stringify(widgetOutline)).toBe(original);
    });
  it('retains multiple-choice identity when the adopted source omits selection mode', () => {
    const widgetOutline = { prompt: '选择所有成立的条件', options: ['A', 'B', 'C'], correctOptionIds: ['A', 'C'] };
    expect(normalizeInteractiveWidgetContract({ widgetType: 'multiple-choice', widgetOutline })).toEqual({
      widgetType: 'game', widgetOutline: { ...widgetOutline, gameType: 'quiz', adoptedWidgetType: 'multiple-choice' },
    });
  });
  it('keeps the adopted simulation when only its executor tag was omitted', () => {
    const widgetOutline = { controls: [{ id: 'focus' }], readouts: [{ id: 'view' }], keyVariables: [{ name: 'focus' }],
      initialState: 'low power', feedback: 'the view changes with focus' };
    const input = { widgetType: undefined, interactiveGenerationPolicy: 'baseline-interactive-v2' as const, widgetOutline };
    expect(normalizeInteractiveWidgetContract(input)).toEqual({ widgetType: 'simulation', widgetOutline });
    expect(() => normalizeInteractiveWidgetContract({ ...input, widgetOutline: { ...widgetOutline, readouts: [] } })).toThrow();
    expect(() => normalizeInteractiveWidgetContract({ ...input, widgetOutline: { ...widgetOutline, gameType: 'quiz' } })).toThrow();
  });

  it.each(['diagram', 'simulation'] as const)('adopts native navigation for a complete learner-paced %s', async widgetType => {
    const outline = { id: 'focus', type: 'interactive', order: 0, title: 'Focus', description: 'Change the lens', keyPoints: [],
      interactiveGenerationPolicy: 'baseline-interactive-v2', widgetType, widgetOutline: { designIdea: 'Change focus' } } as SceneOutline;
    const html = '<html><body><input type="range"><button type="button" data-activity-reset>Reset</button>'
      + '<button type="button" data-activity-complete>Done</button></body></html>';
    const call = vi.fn().mockResolvedValue(html);
    expect(await generateAppSceneContent(outline, call, { interactiveExecutionPolicy: 'learner-paced-v1' }))
      .toMatchObject({ activityLifecycle: 'player-managed-v1', executionPolicy: 'learner-paced-v1' });
    call.mockResolvedValue(html.replace('data-activity-reset', 'disabled data-activity-reset'));
    expect(await generateAppSceneContent(outline, call, { interactiveExecutionPolicy: 'learner-paced-v1' })).toBeNull();
  });

  it.each(['simulation', 'diagram', 'code', 'game', 'visualization3d', 'procedural-skill'])(
    'retains supported %s configuration', widgetType => {
      const widgetOutline = { task: '完整任务' };
      expect(normalizeInteractiveWidgetContract({ widgetType, widgetOutline })).toEqual({ widgetType, widgetOutline });
    });
  it.each([{ widgetType: 'two-scenario-classification', widgetOutline: { scenarios: ['A', 'B'] } },
    { widgetType: 'game', widgetOutline: ['A', 'B'] }, { widgetType: 'game', widgetOutline: {} }])(
    'reports a source failure without guessing missing configuration', input => {
      expect(() => normalizeInteractiveWidgetContract({ ...input, pageId: 'p1' })).toThrow(expect.objectContaining({
        code: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID', artifactId: 'p1', stage: 'content', isRetryable: false,
      }));
    });
});

describe('native learner task ownership', () => {
  const widgetOutline = { concept: '调色' };
  const decision = { selected: true, learnerTask: '自选配色观察变化', reason: '内部选材依据' };
  const data = { widgetType: 'simulation', widgetOutline, pageId: 'a', interactionDecision: decision,
    interactiveGenerationPolicy: OPENMAIC_AGENCY_INTERACTIVE_POLICY, sectionInteractivePageCount: 1 } as const;

  it.each([
    ['simulation', { concept: '颜色混合', keyVariables: [{ name: '亮度' }] }],
    ['game', { gameType: 'puzzle', challenge: '重新排列', playerControls: ['拖动'] }],
    ['diagram', { diagramType: 'hierarchy', nodes: ['父', '子'] }],
    ['visualization3d', { visualizationType: 'geometry', objects: ['圆锥'], interactions: ['旋转'] }],
    ['code', { language: 'python', starterCode: 'print(1)' }],
  ] as const)('recognises one complete %s outline only when its discriminator was omitted', (widgetType, config) => {
    const outline = { ...config, learnerTask: '自由操作并观察结果' };
    const page = { ...data, widgetType: undefined, widgetOutline: outline };
    expect(normalizeInteractiveWidgetContract(page)).toEqual({ widgetType, widgetOutline: outline });
  });

  it('rejects conflicting, incomplete and ambiguous declarations and never reinterprets saved outlines', () => {
    const outline = { gameType: 'puzzle', challenge: '排序', playerControls: ['拖动'], learnerTask: '重新排列' };
    const page = { ...data, widgetType: undefined, widgetOutline: outline };
    expect(() => normalizeInteractiveWidgetContract({ ...page, widgetType: 'invalid' })).toThrow(/未知/);
    expect(() => normalizeInteractiveWidgetContract({ ...page, widgetOutline: { ...outline, learnerTask: undefined } })).toThrow(/未知/);
    expect(() => normalizeInteractiveWidgetContract({ ...page, widgetOutline: { ...outline, language: 'python', starterCode: 'print(1)' } })).toThrow(/未知/);
    expect(() => normalizeInteractiveWidgetContract({ ...page, interactiveGenerationPolicy: OPENMAIC_ADAPTIVE_INTERACTIVE_POLICY })).toThrow(/未知/);
    const nested = { ...widgetOutline, widgetType: 'simulation', learnerTask: '试调亮度' };
    expect(normalizeInteractiveWidgetContract({ ...page, widgetOutline: nested })).toEqual({ widgetType: 'simulation', widgetOutline: nested });
    expect(() => normalizeInteractiveWidgetContract({ ...page, widgetOutline: nested, widgetType: 'diagram' })).toThrow(/声明冲突/);
    expect(() => normalizeInteractiveWidgetContract({ ...page, widgetOutline: { widgetType: 'game' } })).toThrow(/缺少设计/);
  });

  it('keeps the adopted task separate from private rationale and only on the intended page', () => {
    const bind = (options: Partial<Parameters<typeof normalizeInteractiveWidgetContract>[0]>) =>
      normalizeInteractiveWidgetContract({ ...data, ...options }).widgetOutline;
    expect(bind({})).toEqual({ ...widgetOutline, learnerTask: decision.learnerTask });
    expect(bind({ sectionInteractivePageCount: 2 })).toEqual(widgetOutline);
    expect(bind({ sectionInteractivePageCount: 2, interactionDecision: { ...decision, pageId: 'a' } }).learnerTask).toEqual(decision.learnerTask);
    expect(bind({ interactionDecision: { ...decision, pageId: 'b' } })).toEqual(widgetOutline);
    expect(bind({ interactionDecision: { ...decision, selected: false } })).toEqual(widgetOutline);
    expect(bind({ widgetOutline: { ...widgetOutline, learnerTask: '观察第一步' } }).learnerTask).toBe('观察第一步');
    expect(bind({ interactiveGenerationPolicy: OPENMAIC_ADAPTIVE_INTERACTIVE_POLICY })).toEqual(widgetOutline);
    expect(widgetOutline).toEqual({ concept: '调色' });
  });
});
