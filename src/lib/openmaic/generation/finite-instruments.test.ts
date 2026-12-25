// @vitest-environment node
import { chromium } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import { patchHtmlForIframe } from '../utils/iframe';
import type { SceneOutline } from '../types/generation';
import { prepareFiniteExploration } from './finite-exploration';
import { instrumentScale } from './finite-instruments';
import { generateSceneContent } from './scene-generator';

const selector = {
  type: 'select', id: 'valve', label: 'Valve', initialValue: 'medium',
  options: [{ value: 'low', label: 'Closed' }, { value: 'medium', label: 'Half' }, { value: 'high', label: 'Open' }],
};
const widget = { stateModel: 'finite-choices-v1', controls: [selector] };
const plan = {
  version: 'guided-operation-v1' as const, estimatedOperationSec: 30,
  initialVisibleTargetIds: ['valve', 'pipe', 'pressure', 'reset', 'finish'],
  stages: [{ id: 'a', targetIds: ['valve'], segmentIds: ['guide'], operation: 'Change valve',
    feedback: 'Read the pressure', completion: 'Continue' }],
};
const slot = '<circle cx="300" cy="130" r="90" fill="white" data-dial="reading"/>';
const caption = '<text x="10" y="70" data-value="input"/><text x="10" y="120" data-value="reading"/>';
const content = {
  instruction: 'Adjust the valve', observation: 'Check the gauge.', readingLabel: 'Pressure',
  previousLabel: 'Before', currentLabel: 'Now', resetLabel: 'Reset', completeLabel: 'Done',
  targets: { pipe: 'model', pressure: 'reading', reset: 'reset', finish: 'complete' },
  states: [
    { value: 'high', reading: '15 kPa', explanation: 'Open' },
    { value: 'low', reading: '0 kPa', explanation: 'Closed' },
    { value: 'medium', reading: '7.5 kPa', explanation: 'Half' },
  ],
  diagram: '<svg viewBox="0 0 420 260"><path d="M10 130H210"/>' + caption + slot + '</svg>',
};
const make = (instruments = true) => prepareFiniteExploration(widget, plan, instruments)!;
const compile = (patch = {}) => make().compile(JSON.stringify({ ...content, ...patch }), true);

describe('classroom instruments', () => {
  it('computes one linear scale for labels and needle, including negatives and decimals', () => {
    for (const values of [[-10, 0, 10], [1.5, 0.5, 0.75], [0, 5, 20], [-20, -10, -5]]) {
      const scale = instrumentScale(values.map(v => v + ' °C'))!;
      const majors = scale.marks.filter(m => m.label);
      const start = Number(majors[0].label);
      const end = Number(majors.at(-1)!.label);
      const interpolate = (angle: number) => start + (end - start) * (angle + 78) / 156;
      majors.forEach(tick => expect(interpolate(tick.angle)).toBeCloseTo(Number(tick.label)));
      values.forEach((v, i) => expect(interpolate(scale.angles[i])).toBeCloseTo(v));
    }
    for (const readings of [['1 A', '2 mA'], ['yes', 'no'], ['1 km', '1 km'], ['10 V', '≈ 6 V']]) {
      expect(instrumentScale(readings)).toBeUndefined();
    }
  });
  it('accepts a reserved instrument only with enough space and unambiguous state data', () => {
    expect(compile()).toContain('data-calibrated-dial');
    expect(compile()).toContain('M10 130H210');
    for (const replacement of [slot + slot, slot.replace('90', '10'), slot.replace('300', '400'),
      slot.replace('90', '90px'), slot.replace('circle', 'circle transform="scale(1)"')]) {
      expect(compile({ diagram: content.diagram.replace(slot, replacement) })).not.toContain('data-calibrated-dial');
    }
    const legacy = make(false);
    expect(legacy.system).toContain('No other changing labels, gauges');
    expect(legacy.compile(JSON.stringify(content), true)).not.toMatch(/data-needle|data-figure|data-dial/);
    expect(compile({ states: content.states.map(s => ({ ...s, reading: s.explanation })) })).not.toContain('data-needle');
  });
  it('does not infer apparatus or alter unmarked scenes from labels, units or shapes', () => {
    const unmarked = content.diagram.replace(' data-dial="reading"', '');
    const html = compile({ diagram: unmarked });
    expect(html).toContain('<circle cx="300" cy="130" r="90" fill="white"></circle>');
    expect(html).not.toMatch(/data-needle|data-calibrated-dial/);
    const unknown = unmarked.replace('</svg>', '<g data-for-value="other"><text>unknown</text></g></svg>');
    expect(() => compile({ diagram: unknown })).toThrow(/layer/);
    expect(make(false).compile(JSON.stringify({ ...content, diagram: unknown }), true)).not.toContain('data-for-value');
  });
  it('uses the new authoring direction and renderer only with the new option and one response', async () => {
    const outline: SceneOutline = { id: 'gauge', order: 1, title: 'Pressure', description: 'Pressure', type: 'interactive',
      widgetType: 'simulation', keyPoints: ['Pressure'], widgetOutline: widget,
      interactiveGenerationPolicy: 'baseline-interactive-v3', interactionPlan: plan };
    const call = vi.fn().mockResolvedValue(JSON.stringify(content));
    const result = await generateSceneContent(outline, call, {
      interactiveExecutionPolicy: 'learner-paced-v1', interactiveActivityLifecycle: 'player-managed-v1',
      simulationPolicy: 'bound-state-v1', nativePromptVersion: 'v18', classroomInstruments: true,
    });
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][0]).toContain('data-dial');
    expect(result).toMatchObject({ html: expect.stringContaining('data-calibrated-dial') });
  });

});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('projected instrument', () => {
  it('switches qualitative evidence on the same state path without creating a numeric scale', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true });
      const rows = content.states.map(s => ({ ...s, reading: s.explanation }));
      await page.setContent(compile({ states: rows, diagram: content.diagram.replace(slot,
        rows.map((s, i) => '<g data-for-value="' + s.value + '"><path d="M10 50L100 ' + (i + 1) * 20 + '"/></g>').join('')) }));
      const layers = page.locator('g[data-for-value]:visible');
      expect(await page.locator('[data-needle]').count()).toBe(0);
      expect(await layers.getAttribute('data-for-value')).toBe('medium');
      await page.selectOption('select', 'high');
      expect(await layers.getAttribute('data-for-value')).toBe('high');
      await page.evaluate(() => {
        document.querySelector('select')!.value = 'low';
        window.dispatchEvent(new CustomEvent('sync-apply'));
      });
      expect(await layers.getAttribute('data-for-value')).toBe('low');
      await page.click('#reset');
      expect(await layers.getAttribute('data-for-value')).toBe('medium');
    } finally { await browser.close(); }
  }, 20_000);
  it('keeps the needle, comparisons and digital value together on selection, playback and reset', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true });
      await page.setContent('<style>body{margin:0}iframe{width:100%;height:100vh;border:0}</style><iframe sandbox="allow-scripts"></iframe>');
      await page.evaluate(html => { document.querySelector('iframe')!.srcdoc = html; }, patchHtmlForIframe(compile(), {
        executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1', initialVisibleTargetIds: plan.initialVisibleTargetIds,
      }));
      const frame = page.frames()[1]!;
      const read = () => frame.locator('[data-needle]').evaluate(node => ({
        angle: node.getAttribute('transform'), meter: document.querySelector('[data-calibrated-dial] [data-value]')!.textContent,
        value: document.querySelector('output')!.textContent, previous: document.querySelector('[data-before]')!.textContent,
        level: document.querySelector<HTMLElement>('[data-bar=current]')!.style.getPropertyValue('--level'),
      }));
      const initial = await read();
      expect(initial).toMatchObject({ meter: '7.5 kPa', value: '7.5 kPa', angle: 'rotate(0)', previous: '—', level: '50%' });
      await frame.selectOption('select', 'high');
      expect(await read()).toMatchObject({ meter: '15 kPa', angle: 'rotate(78)', level: '100%' });
      await page.evaluate(() => document.querySelector('iframe')!.contentWindow!.postMessage({
        __maicInteractive: true, kind: 'apply-state', state: { valve: { value: 'low' }, 'valve-previous': { value: 'high' } },
      }, '*'));
      await expect.poll(read).toMatchObject({ meter: '0 kPa', value: '0 kPa', angle: 'rotate(-78)', previous: 'Open → 15 kPa', level: '0%' });
      await frame.click('#reset');
      expect(await read()).toEqual(initial);
      for (const [width, height] of [[1160, 710], [1280, 600], [390, 844]]) {
        await page.setViewportSize({ width, height });
        const metrics = await frame.evaluate(() => ({
          height: document.body.scrollHeight, width: document.body.scrollWidth,
          bottom: document.querySelector('footer')!.getBoundingClientRect().bottom,
          model: document.querySelector('[data-figure]')!.getBoundingClientRect().height,
        }));
        expect(metrics.width).toBeLessThanOrEqual(width);
        expect(metrics.height).toBeLessThanOrEqual(height);
        expect(metrics.bottom).toBeGreaterThan(height - 90);
        expect(metrics.model).toBeGreaterThan(height * 0.36);
      }
    } finally { await browser.close(); }
  }, 30_000);
});
