// @vitest-environment node
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { patchHtmlForIframe } from './iframe';

const policy = {
  executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1',
  initialVisibleTargetIds: ['plot', 'temperature', 'reading'],
} as const;
const plot = '<svg id="plot" viewBox="0 0 500 350" style="width:100%;display:block"><rect width="500" height="350" fill="wheat"/>' +
  '<text x="30" y="75" font-size="20"><tspan data-maic-bind="reading">12</tspan> °C</text></svg>';
const input = '<select id="temperature" data-sync style="height:44px"><option>12</option><option>32</option></select>';
const output = '<output id="reading">12</output>';
const workspace = `<div data-maic-workspace><section data-maic-model>${plot}</section><section data-maic-panel>${input}${output}</section></div>`;
const stacked = `<main><section>${plot}</section><section>${input}</section><section>${output}</section></main>`;
const handler = '<script>document.querySelector("select").onchange = function(){document.querySelector("output").textContent = this.value}</script>';

it('preserves unmarked legacy layouts and allows marked thumbnail previews', () => {
  expect(patchHtmlForIframe(stacked)).not.toContain('data-iframe-stacked-workspace');
  expect(patchHtmlForIframe(workspace)).toContain('data-iframe-workspace');
  expect(patchHtmlForIframe(stacked.replace('data-maic-bind', 'data-label'), policy)).not.toContain('data-iframe-stacked-workspace');
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('embedded exploration layout', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  async function mount(page: Page, body: string) {
    await page.setContent('<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>');
    const html = patchHtmlForIframe(`<!doctype html><html><body>${body}${handler}</body></html>`, policy);
    await page.evaluate(source => { document.querySelector('iframe')!.srcdoc = source; }, html);
    const frame = page.frames()[1]!;
    await frame.waitForSelector('#temperature');
    return frame;
  }

  it.each([['explicit regions', workspace], ['earlier stacked SVG and mirrors', stacked]])(
    'keeps model, input and reading in view for %s and stacks on phones', async (_, body) => {
      const page = await browser.newPage({ offline: true, viewport: { width: 1160, height: 710 } });
      try {
        const frame = await mount(page, body);
        const positions = () => frame.evaluate(() => {
          const rect = (id: string) => document.getElementById(id)!.getBoundingClientRect();
          const plot = rect('plot'), input = rect('temperature'), value = rect('reading');
          return {
            together: plot.right <= input.left && Math.max(plot.bottom, input.bottom, value.bottom) <= innerHeight,
            stacked: input.top >= plot.bottom,
            overflow: document.body.scrollWidth > innerWidth,
          };
        });
        for (const [width, height] of [[1160, 710], [390, 844], [1280, 720]] as const) {
          await page.setViewportSize({ width, height });
          await expect.poll(positions).toMatchObject({ together: width > 390, stacked: width === 390, overflow: false });
        }
        await frame.selectOption('select', '32');
        expect(await frame.textContent('tspan')).toBe('32');
      } finally { await page.close(); }
    }, 15000,
  );

  it.each([
    ['already fits', stacked.replace('500 350', '500 120')],
    ['authored grid', stacked.replace('<main>', '<main style="display:grid">')],
    ['non-scaling wide content', stacked.replace('height:44px', 'height:44px;width:900px')],
    ['illegible labels', stacked.replace('font-size="20"', 'font-size="8"')],
    ['missing bindings', stacked.replace('data-maic-bind="reading"', 'data-maic-bind="missing"')],
  ])('leaves the original flow intact for %s', async (_, body) => {
    const page = await browser.newPage({ offline: true, viewport: { width: 1160, height: 710 } });
    try {
      const frame = await mount(page, body);
      expect(await frame.locator('main').getAttribute('data-iframe-columns')).toBeNull();
    } finally { await page.close(); }
  });
});
