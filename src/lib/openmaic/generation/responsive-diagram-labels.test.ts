// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { withResponsiveDiagramLabels } from './responsive-diagram-labels';

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('responsive diagram labels', () => {
  it('restores a compact width-only scale when there is space and preserves hidden layers and authored controls', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 350, height: 600 } });
      const scale = (xs: number[]) => '<svg viewBox="0 0 300 100">'
        + xs.map((x, i) => '<text class="graduation" x="' + x + '" y="50">' + i + '</text>').join('')
        + '<text class="graduation" display="none" x="200" y="40">7</text></svg>';
      const html = '<html><head><style>@media (max-width:450px){.graduation {display:none}}</style></head>'
        + '<body><div data-maic-model>' + scale([20, 80, 140]) + scale([20, 21, 22]) + '</div></body></html>';
      const enhanced = withResponsiveDiagramLabels(html);
      expect(withResponsiveDiagramLabels(enhanced)).toBe(enhanced);
      await page.setContent(enhanced);
      await expect.poll(() => page.locator('svg:first-child text:visible').count()).toBe(3);
      expect(await page.locator('svg:last-child text:visible').count()).toBe(0);
      await page.setViewportSize({ width: 720, height: 600 });
      // Headless pages may not dispatch a resize event until the next paint.
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await expect.poll(() => page.locator('[data-maic-scale-size]').count()).toBe(0);
      expect(await page.locator('svg:first-child text:visible').count()).toBe(3);
    } finally { await browser.close(); }
  }, 20_000);
  it('moves only an obscured caption and never moves any marks or adds a new collision', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const diagram = '<div data-maic-model><svg width="360" height="260"><text x="24" y="140">Sample label</text>'
        + '<g data-maic-target="dots"><circle cx="52" cy="135" r="10"/><circle cx="78" cy="135" r="10"/></g></svg></div>';
      await page.setContent(withResponsiveDiagramLabels('<html><head></head><body>' + diagram + '</body></html>'));
      await page.waitForSelector('text[dy]');
      const layout = await page.evaluate(() => {
        const label = document.querySelector('text')!.getBBox();
        return [...document.querySelectorAll('circle')].map(c => {
          const box = c.getBBox();
          return [c.cx.baseVal.value, c.cy.baseVal.value, label.y + label.height < box.y || label.y > box.y + box.height];
        });
      });
      expect(layout).toEqual([[52, 135, true], [78, 135, true]]);
      const figure = '<svg role="img" width="300" height="160" viewBox="0 0 300 160">'
        + '<text x="275" y="80">Labels</text></svg>';
      const active = figure.replace('<text ', '<text tabindex="0" ');
      await page.setContent(withResponsiveDiagramLabels('<html><head></head><body><section data-maic-model data-maic-target="diagram">'
        + figure + active + '</section></body></html>'));
      await expect.poll(() => page.locator('svg').first().getAttribute('viewBox')).not.toBe('0 0 300 160');
      expect(await page.locator('svg').last().getAttribute('viewBox')).toBe('0 0 300 160');
    } finally { await browser.close(); }
  }, 20_000);
});
