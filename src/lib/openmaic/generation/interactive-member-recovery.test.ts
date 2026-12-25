// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { recoverSplitInteractiveMember } from './interactive-member-recovery';
import { findInteractiveRuntimeContractIssues } from './interactive-quality';

const original = 'model.panel.showGrid = true; const copy = { showGrid: !!model.panel.show Grid };';
const script = (source: string) => `<script>${source}</script>`;

describe('recoverSplitInteractiveMember', () => {
  it('removes only the whitespace at a corroborated field read and keeps the player contract', () => {
    const html = '<!doctype html>\r\n<p>show Grid 🌱</p>\r\n<button type="button" data-activity-reset>Reset</button>'
      + '<button type="button" data-activity-complete>Done</button>' + script('\r\n' + original);
    const options = { activityLifecycle: 'player-managed-v1' as const };
    expect(findInteractiveRuntimeContractIssues(html, options)).toEqual([expect.stringContaining('Unexpected token')]);
    const recovered = recoverSplitInteractiveMember(html);
    expect(recovered).toBe(html.replace('panel.show Grid', 'panel.showGrid'));
    expect(findInteractiveRuntimeContractIssues(recovered, options)).toEqual([]);
    expect(recoverSplitInteractiveMember(recovered)).toBe(recovered);
  });

  it('accepts module syntax and tabs without looking across script boundaries', () => {
    const html = '<script type="module">export const f = () => ({ pointId: state.point\tId }); state.pointId = 0;</script>';
    expect(recoverSplitInteractiveMember(html)).toBe(html.replace('point\tId', 'pointId'));
    const split = script('model.panel.showGrid = false;') + script('const snap = { showGrid: model.panel.show Grid };');
    expect(recoverSplitInteractiveMember(split)).toBe(split);
  });

  it('never rewrites ambiguous projections, method calls, assignments, or two faults', () => {
    for (const source of [
      original.replace('model.panel.showGrid', 'other.panel.showGrid'),
      original.replace('model.panel.showGrid = true;', '/* model.panel.showGrid */'),
      original.replace('model.panel.showGrid = true;', 'const hint = "model.panel.showGrid";'),
      original.replace('showGrid:', 'visible:'),
      original.replace('show Grid', 'show Grid()'),
      original.replace('!!model.panel.show Grid', 'model.panel.show Grid = true'),
      original.replace('show Grid', 'show\nGrid'),
      original.replace('show Grid', 'show/* note */Grid'),
      original.replace('show Grid', 'show Grid +'),
      original.replaceAll('model.panel', 'getModel().panel'),
      'const current = model.panel.show Grid; model.panel.showGrid = true;',
      'const text = "show Grid"; const flag = model.panel.show && Grid;',
    ]) expect(recoverSplitInteractiveMember(script(source))).toBe(script(source));
    for (const extra of [script(original), script('const x = ;'), '<button onclick="foo(">Click</button>']) {
      const html = script(original) + extra;
      expect(recoverSplitInteractiveMember(html)).toBe(html);
    }
  });

  it('preserves inert markup and never edits event attributes or external scripts', () => {
    for (const html of [
      '<textarea>' + script(original) + '</textarea>', '<!--' + script(original) + '-->',
      '<template>' + script(original) + '</template>', '<button onclick="' + original + '">Run</button>',
      ...['src="external.js"', 'nomodule', 'type="application/json"', 'type="text/plain"']
        .map(attr => `<script ${attr}>${original}</script>`),
    ]) expect(recoverSplitInteractiveMember(html)).toBe(html);
  });
});
