// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { redrawCandidate } from './interactive-redraw';
import { verifyInteractiveDraft } from './interactive-runtime-repair';
import type { InteractiveAudit } from './interactive-browser-audit';
import type { GeneratedInteractiveContent, SceneOutline } from '../types/generation';

const guard = 'if (width === savedWidth && height === savedHeight) return;';
const drawing = [
  'function show() {',
  'const width = 300, height = 80;',
  guard,
  'savedWidth = width; savedHeight = height;',
  'const label = document.getElementById("label");',
  'label.setAttribute("x", width / 2);',
  'label.textContent = mode.value + " %";',
  '}',
].join('\n');
const change = (source: string) => redrawCandidate(source, [{ start: 0, end: source.length }]);
const controls = '<select id="mode"><option value="25">Low</option><option value="50">High</option></select>'
  + '<output id="reading">25 %</output><svg width="300" height="80"><text y="24" id="label">25 %</text></svg>'
  + '<button type="button" data-activity-reset>重置</button><button type="button" data-activity-complete>完成</button>';
const content: GeneratedInteractiveContent = {
  html: '<!doctype html><html><body>' + controls + '<script>let savedWidth, savedHeight; const mode = document.getElementById("mode");'
    + drawing + 'function apply(){document.getElementById("reading").textContent = mode.value + " %"; show();}'
    + 'mode.onchange = apply; document.querySelector("[data-activity-reset]").onclick = () => {mode.value = "25";apply()};apply();</script></body></html>',
  widgetType: 'simulation', executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1',
};
const outline = { id: 'humidity', type: 'interactive', widgetType: 'simulation', title: '湿度' } as SceneOutline;
const request = { outline, content, actions: [], diagnostic: vi.fn() };
const initial: InteractiveAudit = { status: 'checked', ready: true, operated: true, reset: true, actions: 0,
  errors: [], staleGraphic: true, observedChange: true, diagnostics: ['核对图示'] };

describe('local diagram redraw candidate', () => {
  it.each([guard, 'if(Math.abs(width - savedWidth) < 0.5 && Math.abs(height - savedHeight) < 0.5) return;'])(
    'changes only a paired dimension cache exit (%s)', value => {
      expect(change(drawing.replace(guard, value))).toBe(drawing.replace(guard, ''));
    },
  );
  it('preserves validity guards, business logic, listeners, unrelated and ambiguous candidates', () => {
    for (const s of [
      drawing.replace(guard, 'if (!width || !height) return;'),
      drawing.replace(guard, 'if (width === savedWidth && height === savedHeight && !dirty) return;'),
      drawing.replace('savedHeight = height', 'model.value = height'),
      drawing.replace('const label', 'mode.addEventListener("input", show); const label'),
      drawing.replace('mode.value + " %"', '"constant"'),
      drawing + drawing.replace('show', 'other'),
      JSON.stringify(drawing),
    ]) expect(change(s)).toBeUndefined();
  });
  it('keeps the authored source when a correction is inconclusive or introduces a reset issue', async () => {
    const patch = vi.fn();
    for (const failed of [{}, { graphicChanged: true, reset: false }, { graphicChanged: true, diagnostics: ['new issue'] }]) {
      const audit = vi.fn().mockResolvedValueOnce(initial)
        .mockResolvedValueOnce({ ...initial, staleGraphic: undefined, ...failed });
      expect(await verifyInteractiveDraft({ ...request, audit, patch })).toBe(content);
      expect(audit).toHaveBeenCalledTimes(2);
    }
    expect(patch).not.toHaveBeenCalled();
  });
  it('reports embedded assessment separately and leaves ordinary model choices intact', async () => {
    const diagnostic = vi.fn(), patch = vi.fn();
    const audit = async () => ({ ...initial, diagnostics: undefined, staleGraphic: undefined });
    const form = '<fieldset data-question="q"><input type="radio"><button data-check="q">检查</button></fieldset>';
    await verifyInteractiveDraft({ ...request, audit, patch, diagnostic, content: { ...content,
      html: content.html.replace('<body>', '<body><input type="radio">') } });
    expect(diagnostic).not.toHaveBeenCalled();
    const page = { ...content, html: content.html.replace('<body>', '<body>' + form) };
    expect(await verifyInteractiveDraft({ ...request, audit, patch, diagnostic, content: page })).toBe(page);
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('章节小测'));
    expect(patch).not.toHaveBeenCalled();
  });
  it.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('proves a real readout and diagram change before adopting the correction', async () => {
    const patch = vi.fn();
    const result = await verifyInteractiveDraft({ ...request, patch });
    expect(result.html).toBe(content.html.replace(guard, ''));
    expect(patch).not.toHaveBeenCalled();
  }, 20000);
});
