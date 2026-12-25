// @vitest-environment node
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { withGraphicIntegrity } from './graphic-integrity';

const triangle = (id: string, right = false) => (
  `<marker id="${id}" refX="${right ? 6 : 2}" refY="4" orient="auto" markerWidth="8" markerHeight="8">
    <path fill="red" d="${right ? 'M0 0 L8 4 L0 8 Z' : 'M8 0 L0 4 L8 8 Z'}"/>
  </marker>`
);
const documentWith = (body: string) => `<!doctype html><html><head></head><body style="margin:0">
  <svg width="300" height="160" stroke-width="3">${body}</svg>
</body></html>`;

it('adds one self-contained guard before authored scripts without rewriting the drawing', () => {
  const plain = documentWith('<circle r="10"/>');
  expect(withGraphicIntegrity(plain)).toBe(plain);
  const source = documentWith(`<defs>${triangle('tip')}</defs><script>window.draw()</script>`);
  const html = withGraphicIntegrity(source);
  expect(html.slice(html.indexOf('</head>'))).toBe(source.slice(source.indexOf('</head>')));
  expect(html.indexOf('data-maic-graphic-integrity')).toBeLessThan(html.indexOf('window.draw()'));
  expect(withGraphicIntegrity(html)).toBe(html);
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('SVG direction evidence', () => {
  it('renders confirmed tips at the correct end, rechecks redraws and withdraws ambiguous corrections', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 300, height: 160 }, offline: true });
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const body = `<defs>${triangle('left')}${triangle('right', true)}</defs>
        <text x="0" y="12">从右向左</text>
        <g stroke="black" marker-end="url(#left)">
          <line x1="236" y1="36" x2="66" y2="36"/>
          <line x1="236" y1="70" x2="66" y2="70"/>
        </g>
        <line x1="236" y1="112" x2="66" y2="112" aria-label="left to right" stroke="black" marker-start="url(#right)"/> `;
      await page.setContent(withGraphicIntegrity(documentWith(body)));
      const flags = () => page.locator('marker').evaluateAll(els =>
        els.map(el => el.getAttribute('data-maic-arrow-correction')));
      await expect.poll(flags).toEqual(['end', 'start']);
      // The wide red bases should now be on the shaft, not beyond its ends.
      const { data, info } = await sharp(await page.screenshot()).raw().toBuffer({ resolveWithObject: true });
      const red = (x: number, y: number) => {
        const i = (y * info.width + x) * info.channels;
        return data[i]! > 200 && data[i + 1]! < 50;
      };
      expect([red(81, 29), red(51, 29), red(220, 105), red(251, 105)]).toEqual([true, false, true, false]);
      await page.locator('svg').evaluate(svg => {
        svg.insertAdjacentHTML('beforeend', '<line marker-start="url(#left)" x2="100" y2="100"/>');
      });
      await expect.poll(flags).toEqual([null, 'start']);
      await page.locator('svg').evaluate((svg, original) => { svg.innerHTML = original; }, body);
      await expect.poll(flags).toEqual(['end', 'start']);
      await page.locator('text').evaluate(el => { el.textContent = '从左向右'; });
      await expect.poll(flags).toEqual([null, 'start']);
      expect(await page.locator('#left path').getAttribute('d')).toBe('M8 0 L0 4 L8 8 Z');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('leaves ambiguous, intentional, transformed, bidirectional and non-arrow marks alone', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true });
      const reversed = 'x1="240" x2="40" y1="40" y2="40" aria-label="right to left"';
      const body = `<defs>
        ${['mid', 'unlabelled', 'arc', 'both', 'transformed', 'inward'].map(id => triangle(id)).join('')}
        ${triangle('fixed').replace('auto', '0')}
        ${triangle('drawing').replace('L0 4', 'Q4 0 0 4')}
        ${triangle('dot').replace(/<path[^>]+>/, '<circle cx="4" cy="4" r="3"/>')}
      </defs>
      <polyline points="220 10 180 10 40 10" marker-mid="url(#mid)" aria-label="right to left"/>
      <line x1="240" x2="40" marker-end="url(#unlabelled)"/>
      <path d="M240 10 A100 100 0 0 1 40 10" marker-end="url(#arc)" aria-label="right to left"/>
      <line ${reversed} marker-start="url(#both)" marker-end="url(#both)"/>
      <line ${reversed} transform="scale(-1 1)" marker-end="url(#transformed)"/>
      <line x1="240" x2="40" marker-end="url(#inward)" aria-label="left to right"/>
      <line ${reversed} marker-end="url(#fixed)"/>
      <line ${reversed} marker-end="url(#drawing)"/>
      <line ${reversed} marker-end="url(#dot)"/>`;
      await page.setContent(withGraphicIntegrity(documentWith(body)));
      await expect.poll(() => page.locator('#mid').getAttribute('data-maic-arrow-review')).toBe('mid');
      expect(await page.locator('[data-maic-arrow-correction]').count()).toBe(0);
      expect(await page.locator('[data-maic-arrow-review]').evaluateAll(nodes => nodes.map(n => n.id)))
        .toEqual(['mid', 'unlabelled', 'arc', 'transformed', 'inward']);
    } finally {
      await browser.close();
    }
  }, 20_000);
});
