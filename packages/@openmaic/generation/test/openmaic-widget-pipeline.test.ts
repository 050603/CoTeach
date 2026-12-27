import { expect, it, vi } from 'vitest';
import {
  OPENMAIC_COHERENCE_INTERACTIVE_POLICY, generateWidgetContent, interactiveLibraryUrl,
  postProcessOpenMaicInteractiveHtml, type SceneOutline,
} from '@openmaic/generation';

it('keeps named, ordered data and the course style in a single widget request', async () => {
  const samples = { readings: [[0, null, 3], [2, 0, 1]], locked: false };
  const scene: SceneOutline = {
    id: 'samples', type: 'interactive', title: 'Samples', order: 1, description: 'Compare readings',
    keyPoints: [], widgetType: 'simulation', design: 'Bright blue #0077cc',
    widgetOutline: { concept: 'Samples', keyVariables: samples },
    interactiveGenerationPolicy: OPENMAIC_COHERENCE_INTERACTIVE_POLICY,
  };
  const html = '<html><body><input type="range"><script type="application/json">{"x":0}</script>' +
    '<script type="module">export const x = 0;</script><script>throw Error("do not execute");</script></body></html>';
  const call = vi.fn(async (_system: string, _user: string) => html);
  expect((await generateWidgetContent(scene, call))?.html).toBe(html);
  expect(call).toHaveBeenCalledOnce();
  const [, user] = call.mock.calls[0]!;
  expect(user).toContain(JSON.stringify(samples));
  expect(user).toContain(scene.design);
});

it('rewrites compatible library references without altering script literals or incompatible versions', () => {
  const url = 'https://unpkg.com/chart.js@4';
  const old = 'https://unpkg.com/chart.js@2';
  const script = `<script>const example = "${url}";</script>`;
  const page = postProcessOpenMaicInteractiveHtml(
    `<script src="${url}" integrity="sha384-old"></script><script src="${old}"></script>${script}`,
  );
  expect(page).toContain(`src="${interactiveLibraryUrl('chart.js')}"`);
  expect(page).not.toContain('sha384-old');
  expect(page).toContain(`src="${old}"`);
  expect(page).toContain(script);
});

it('typesets visible formulas once when reopening a widget and leaves source code untouched', () => {
  const script = '<script>const label = "$x$";</script>';
  const page = postProcessOpenMaicInteractiveHtml(`<html><body>${script}<p>$x$</p></body></html>`);
  expect(page).toContain(script);
  expect(page).toContain('<p>\\(x\\)</p>');
  expect(page).toContain(interactiveLibraryUrl('katex'));
  expect(postProcessOpenMaicInteractiveHtml(page)).toBe(page);
});
