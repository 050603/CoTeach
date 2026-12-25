// @vitest-environment node
import { chromium } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '../types/generation';
import { auditInteractiveBrowser } from '../server/interactive-browser-audit';
import { patchHtmlForIframe } from '../utils/iframe';
import { prepareFiniteExploration } from './finite-exploration';
import { generateSceneContent } from './scene-generator';

const control = { id: 'lens', type: 'select', label: '物镜', initialValue: 4,
  options: [{ value: 10, label: '10×' }, { value: 4, label: '4×' }, { value: 40, label: '40×' }] };
const widget = { designIdea: '固定目镜，更换物镜', stateModel: 'finite-choices-v1', controls: [control] };
const plan = { version: 'guided-operation-v1' as const, estimatedOperationSec: 60,
  initialVisibleTargetIds: ['lens', 'image', 'total', 'before', 'why', 'clear', 'finish'],
  stages: [{ id: 'look', targetIds: ['lens', 'total'], segmentIds: ['guide'],
    operation: '换物镜', feedback: '比较总放大倍数', completion: '自主完成' }] };
const content = {
  instruction: '换个物镜，观察总放大倍数', observation: '从 4× 物镜开始。', readingLabel: '总放大倍数',
  previousLabel: '上次', currentLabel: '本次', resetLabel: '重置', completeLabel: '完成探索',
  targets: { image: 'model', total: 'reading', before: 'comparison', why: 'feedback', clear: 'reset', finish: 'complete' },
  states: [40, 4, 10].map(value => ({ value, reading: value * 10 + '×', explanation: '目镜 10× 乘以物镜 ' + value + '×' })),
  diagram: '<svg viewBox="0 0 400 220"><text x="50" y="60" data-value="input"></text><text x="50" y="150" data-value="reading"></text></svg>',
};
const outline: SceneOutline = { id: 's1', order: 1, title: '显微镜', description: '观察放大倍数',
  type: 'interactive', widgetType: 'simulation', widgetOutline: widget, keyPoints: ['放大倍数'],
  interactiveGenerationPolicy: 'baseline-interactive-v3', interactionPlan: plan };
const options = { interactiveExecutionPolicy: 'learner-paced-v1', interactiveActivityLifecycle: 'player-managed-v1',
  simulationPolicy: 'bound-state-v1' } as const;
const prepare = () => prepareFiniteExploration(widget, plan)!;

describe('finite exploration', () => {
  it('limits the compiler to opted-in, complete, single-step selectors', () => {
    expect(prepareFiniteExploration({ ...widget, stateModel: undefined }, plan)).toBeUndefined();
    expect(prepareFiniteExploration(widget, { ...plan, stages: [...plan.stages, ...plan.stages] })).toBeUndefined();
    for (const controls of [[control, control], [{ ...control, type: 'range' }], [{ ...control, initialValue: 0 }],
      [{ ...control, options: [...control.options, { value: '4', label: 'alias' }] }]]) {
      expect(prepareFiniteExploration({ ...widget, controls }, plan)).toBeUndefined();
    }
  });
  it('recognizes untagged finite systems only when all variable domains and initial quantities agree', () => {
    const draft = { designIdea: '比较不同质量的物体', expectedOutput: '固定加速度下的合力',
      controls: [{ ...control, id: 'mass', label: '质量', initialValue: '4',
        options: [4, 8, 16].map(value => ({ value: String(value), label: value + ' kg' })) }],
      keyVariables: [{ name: '质量', unit: 'kg', initialValue: 4, range: [4, 8, 16] },
        { name: '加速度', unit: 'm/s²', initialValue: 2, range: [2] }],
      initialState: { mass: { value: 4, unit: 'kg' }, acceleration: { value: 2, unit: 'm/s²' }, force: { value: 8, unit: 'N' } },
      readouts: [{ id: 'force', label: '合力' }], resetControl: { id: 'clear', label: '重置' },
      completionControl: { id: 'finish', label: '完成' } };
    const operation = { ...plan, stages: [{ ...plan.stages[0], targetIds: ['mass', 'force'] }] };
    const inferred = prepareFiniteExploration(draft, operation);
    expect(inferred?.system).toContain('finite, single-control');
    expect(inferred?.compile('<html>saved</html>')).toBe('<html>saved</html>');
    for (const patch of [{ timeline: {} }, { stateModel: 'continuous' }, { initialState: {} },
      { keyVariables: [{ ...draft.keyVariables[0], range: [4, 16] }, draft.keyVariables[1]] },
      { keyVariables: [draft.keyVariables[0], { ...draft.keyVariables[1], range: [2, 3] }] }]) {
      expect(prepareFiniteExploration({ ...draft, ...patch }, operation)).toBeUndefined();
    }
  });

  it('keeps the full historical request without a new policy pin', async () => {
    const call = vi.fn().mockResolvedValue('');
    await generateSceneContent(outline, call, { ...options, simulationPolicy: undefined });
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][0]).toContain('complete HTML5');
    expect(call.mock.calls[0][0]).not.toContain('data-maic-gauge');
  });
  it('applies the bright classroom surface only to newly pinned documents', async () => {
    const call = vi.fn().mockResolvedValue(JSON.stringify(content));
    const create = (nativePromptVersion: 'v17' | 'v18') => generateSceneContent(outline, call, { ...options, nativePromptVersion });
    const previous = await create('v17');
    const current = await create('v18');
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[0][0]).toContain('teal accent');
    expect(call.mock.calls[1][0]).toContain('vivid blue reading');
    expect(previous && 'html' in previous && previous.html).not.toContain('data-maic-classroom');
    expect(current).toMatchObject({ html: expect.stringContaining('data-maic-classroom="bright-v1"') });
  });
  it('keeps the source and budget reference, builds HTML from one provider response', async () => {
    const call = vi.fn().mockResolvedValue(JSON.stringify(content));
    const budget = vi.fn();
    const result = await generateSceneContent(outline, call, { ...options, onInteractiveBudgetReference: budget,
      referenceMaterials: [{ id: 'ref', fileName: '课本', mimeType: 'text/plain', content: '显微镜的目镜固定为十倍。' }] });
    expect(call).toHaveBeenCalledOnce();
    expect(budget).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][0]).toContain('finite, single-control');
    expect(call.mock.calls[0][1]).toContain('目镜固定为十倍。');
    expect(result).toMatchObject({ html: expect.stringContaining('data-maic-model'), widgetConfig: { type: 'simulation' },
      initialVisibleTargetIds: plan.initialVisibleTargetIds });
  });
  it('rejects ambiguous state tables, missing targets and unbound or active drawings', () => {
    const compile = (patch: object) => prepare().compile(JSON.stringify({ ...content, ...patch }));
    for (const states of [content.states.slice(1), [...content.states, content.states[0]],
      [...content.states.slice(1), { ...content.states[0], value: 20 }]]) expect(() => compile({ states })).toThrow();
    expect(() => compile({ targets: {} })).toThrow(/target/);
    expect(() => compile({ diagram: content.diagram.replace('data-value="reading"', '') })).toThrow(/bindings/);
    expect(() => compile({ diagram: content.diagram.replace('</svg>', '<script>alert(1)</script></svg>') })).toThrow();
    const html = compile({ diagram: content.diagram.replace('<svg ', '<svg onload="evil()" fill="url(https://evil)" '),
      observation: '</script><img src=x>', instruction: '<img src=x>' });
    expect(html).not.toMatch(/evil|<img src/);
  });
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('finite exploration player', () => {
  it('moves a colliding caption and readout together inside their existing anchor', async () => {
    const diagram = '<svg viewBox="0 0 420 240"><rect x="130" y="24" width="120" height="44"/>'
      + '<text x="80" y="111" font-size="18">Reference</text><text x="130" y="102" font-size="18">Lens</text>'
      + '<text x="130" y="133" font-size="18" data-value="input"></text>'
      + '<text x="320" y="145" data-value="reading"></text></svg>';
    const doc = prepare().compile(JSON.stringify({ ...content, diagram }), true);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true });
      await page.setContent(doc);
      const positions = () => page.locator('svg text').evaluateAll(labels => labels.map(t => t.getBoundingClientRect()));
      const [fixed, moved, value] = await positions();
      expect(moved.left).toBeGreaterThan(fixed.right);
      expect(value.left).toBeCloseTo(moved.left);
      await page.selectOption('select', '40');
      expect((await positions())[1].left).toBe(moved.left);
      expect(await page.locator('svg rect').getAttribute('x')).toBe('130');
    } finally { await browser.close(); }
  }, 15_000);

  it('passes the production readiness and operation checks as a managed selection', async () => {
    const result = await auditInteractiveBrowser({
      html: prepare().compile(JSON.stringify(content)), widgetType: 'simulation',
      executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1', initialVisibleTargetIds: plan.initialVisibleTargetIds,
    }, []);
    expect(result).toMatchObject({ status: 'checked', ready: true, errors: [], operated: true, reset: true });
  }, 12_000);

  it('synchronizes the SVG and current/previous readings, including reverse order, restore and reset', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1160, height: 710 } });
      await page.setContent('<iframe style="width:100%;height:680px" sandbox="allow-scripts"></iframe>');
      const doc = prepare().compile(JSON.stringify(content));
      await page.evaluate(html => { document.querySelector('iframe')!.srcdoc = html; }, patchHtmlForIframe(doc, {
        executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1', initialVisibleTargetIds: plan.initialVisibleTargetIds,
      }));
      const frame = page.frames()[1]!;
      const read = () => frame.locator('svg text,output,dd,#why').allTextContents();
      await frame.waitForSelector('output');
      const start = await read();
      expect(start).toEqual(['4×', '40×', '40×', '—', '4× → 40×', content.observation]);
      await frame.selectOption('select', '40');
      await frame.selectOption('select', '10');
      expect(await read()).toEqual(['10×', '100×', '100×', '40× → 400×', '10× → 100×', '目镜 10× 乘以物镜 10×']);
      const send = (data: object) => page.evaluate(d => document.querySelector('iframe')!.contentWindow!.postMessage(d, '*'), data);
      await send({ type: 'SET_WIDGET_STATE', state: { lens: 4 } });
      await expect.poll(() => frame.locator('output').textContent()).toBe('40×');
      await send({ __maicInteractive: true, kind: 'apply-state', state: { lens: { value: '10' }, 'lens-previous': { value: '40' } } });
      await expect.poll(read).toEqual(['10×', '100×', '100×', '40× → 400×', '10× → 100×', '目镜 10× 乘以物镜 10×']);
      await frame.click('#clear');
      expect(await read()).toEqual(start);
      expect(await frame.locator('#finish').isEnabled()).toBe(true);
      expect(await frame.evaluate(() => document.body.scrollHeight)).toBeLessThanOrEqual(680);
    } finally { await browser.close(); }
  }, 20_000);
});
