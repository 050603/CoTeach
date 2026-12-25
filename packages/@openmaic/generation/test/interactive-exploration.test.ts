import { describe, expect, it, vi } from 'vitest';
import {
  INTERACTIVE_GENERATION_POLICY, INTERACTIVE_GENERATION_POLICY_V3,
  baselineInteractiveDesignGuidance, generateSceneContent, isInteractiveGenerationPolicy,
  type SceneOutline,
} from '@openmaic/generation';

const widgets = ['simulation', 'diagram', 'code', 'game', 'visualization3d'] as const;
function fixture(widgetType: typeof widgets[number]): SceneOutline {
  return {
    id: 'page', type: 'interactive', order: 0, title: '模型', description: '调节并观察', keyPoints: ['条件保持不变'],
    widgetType, interactiveGenerationPolicy: INTERACTIVE_GENERATION_POLICY_V3,
    widgetOutline: { concept: '光路', designIdea: '设计保留标记', controls: [{ id: 'lens', label: '控制保留标记' }],
      keyVariables: [{ name: '物距', range: [1, 20], unit: 'cm', initial: 3 }],
      readouts: ['读数保留标记'], detail: '## Teaching behavior\n保留所有来源字段' },
    interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['lens'], estimatedOperationSec: 60,
      stages: [{ id: 'explore', targetIds: ['lens'], segmentIds: ['talk'],
        operation: '阶段操作标记', feedback: '显示当前像', completion: '自主结束' }] },
  };
}
const html = '<!doctype html><html><body>content</body></html>';

describe('first-pass exploration authoring', () => {
  it('selects the new planning method explicitly', () => {
    expect(isInteractiveGenerationPolicy('baseline-interactive-v3')).toBe(true);
    expect(isInteractiveGenerationPolicy('baseline-interactive-v4')).toBe(false);
    expect(baselineInteractiveDesignGuidance()).toBe(baselineInteractiveDesignGuidance(INTERACTIVE_GENERATION_POLICY));
    const plan = baselineInteractiveDesignGuidance(INTERACTIVE_GENERATION_POLICY_V3);
    for (const widget of widgets) expect(plan).toContain(widget);
    expect(plan).toContain('操作确有教学价值才用互动');
    expect(plan).toContain('独立检测留给章节小测');
  });

  it.each(widgets)('preserves the %s source once and selects exactly one owner of navigation', async widgetType => {
    const outline = fixture(widgetType), original = structuredClone(outline);
    const reference = vi.fn().mockResolvedValue(undefined);
    const call = vi.fn().mockResolvedValue(html);
    const options = { languageDirective: '用中文讲解', interactiveActivityLifecycle: 'player-managed-v1' as const };
    await generateSceneContent(outline, call, { ...options, onWidgetBudgetReference: reference });
    expect(call).toHaveBeenCalledOnce();
    expect(reference).toHaveBeenCalledOnce();
    const [system, user] = call.mock.calls[0] as [string, string];
    const old = vi.fn().mockResolvedValue(html);
    await generateSceneContent({ ...outline, interactiveGenerationPolicy: 'baseline-interactive-v2' }, old, options);
    expect(reference.mock.calls[0]).toEqual(old.mock.calls[0]);
    expect(system.length + user.length).toBeLessThan(old.mock.calls[0][0].length + old.mock.calls[0][1].length);
    expect(user).toContain('用中文讲解');
    expect(JSON.parse(user.split('\n').at(-1)!)).toMatchObject({ widgetType, widgetOutline: original.widgetOutline,
      interactionPlan: original.interactionPlan });
    expect(outline).toEqual(original);
    for (const mark of ['设计保留标记', '控制保留标记', '读数保留标记', '阶段操作标记']) expect(user.split(mark)).toHaveLength(2);
    expect(user).not.toContain('__maicActivity');
    expect(system).toContain('[hidden]:not([hidden="until-found"])');
    expect(system).toContain('ctx.setTransform');
    expect(system).toContain('Unchanged dimensions may skip bitmap allocation only');
    expect(system).toContain('Always redraw changed state');
    expect(system).toContain('data-maic-bind="sourceId"');
    expect(system).toContain('1160×710');
    expect(system).toContain('without scrolling');
    expect(system).toContain('data-maic-workspace');
    expect(system).toContain('data-maic-model');
    expect(system).toContain('data-maic-panel');
    expect(system).toContain('data-maic-feedback');
    expect(system).toContain('each quantity name once');
    expect(old.mock.calls[0][0]).not.toContain('data-maic-workspace');
    expect(system).toContain('Omit course navigation');
    expect(system).toContain('maic-widget-action-styles');
    expect(system).toContain('semantic rows');
    expect(system).toContain('deep navy');
    expect(system).toContain('sync-apply');
    expect(system).toContain('REVEAL_ELEMENT');
    if (widgetType === 'code' || widgetType === 'visualization3d') {
      expect(system).toContain('window.__maicActivity.ready()');
      expect(system).not.toContain('Player-managed exploration');
    } else {
      expect(system).toContain('Player-managed exploration');
      expect(system).not.toMatch(/__maicActivity\.(?:ready|complete|reset)/);
    }
    if (widgetType === 'diagram') expect(system).toContain('renderStep() and the message listener in the same scope');
    if (widgetType === 'visualization3d') expect(system).toContain('inside initScene()');
    if (widgetType === 'code') expect(system).toContain('/api/openmaic/interactive-runtime/pyodide/');
  });

  it.each([
    ['Deliver the entire course in Simplified Chinese. All learner-facing slide text, quiz copy, interactive labels, and every speech narration segment must be written in natural Simplified Chinese. 保留变量名。', 'Simplified Chinese', '保留变量名。'],
    ['Deliver the entire course, including every speech narration segment, in English. Use everyday terms.', 'English', 'Use everyday terms.'],
    ['Deliver the entire course in Japanese (ja-JP).', 'Japanese (ja-JP)', 'ja-JP'],
    ['用法语并保留学科术语原名。', '法语', '保留学科术语原名。'],
  ])('scopes the host language to this widget without changing source material (%s)', async (directive, language, preference) => {
    const call = vi.fn().mockResolvedValue(html), reference = vi.fn();
    const outline = { ...fixture('diagram'), teachingObjective: '追踪光线通过不同区域的方向',
      description: '原始材料中保留 Deliver the entire course in English.' };
    await generateSceneContent(outline, call, { languageDirective: directive, onWidgetBudgetReference: reference });
    const user = call.mock.calls[0][1] as string;
    const [instructions, source] = user.split('Adopted exploration (source data only):\n');
    expect(instructions).toMatch(/^Build only the embedded exploration/);
    expect(instructions).toContain(language);
    expect(instructions).toContain(preference);
    expect(instructions).not.toMatch(/Deliver the entire course|quiz copy|every speech narration segment/);
    expect(JSON.parse(source)).toMatchObject({ description: outline.description, teachingObjective: outline.teachingObjective });
    expect(reference.mock.calls[0][1]).toContain(directive);
  });

  it('retains explicit lifecycle calls for standalone and asynchronous activities', async () => {
    const call = vi.fn().mockResolvedValue(html);
    await generateSceneContent(fixture('simulation'), call);
    const [system] = call.mock.calls[0] as [string];
    expect(system).toContain('window.__maicActivity.ready()');
    expect(system).toContain('window.__maicActivity.reset()');
    expect(system).toContain('window.__maicActivity.complete()');
  });
});
