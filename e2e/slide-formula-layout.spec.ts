import { expect, test } from '@playwright/test';
import type { PPTLatexElement } from '@openmaic/dsl';
import katex from 'katex';

function formula(id: string, latex: string, width: number, height: number, top: number, leqno = false): PPTLatexElement {
  return { id, type: 'latex', left: 50, top, width, height, rotate: 0, latex,
    html: katex.renderToString(latex, { displayMode: true, output: 'html', leqno }) };
}

test('fits equation numbers and compact symbol labels inside their authored slide boxes', async ({ page }) => {
  const elements = [
    formula('right', String.raw`y_t=f(g,H_t,U_t)\tag{1.2}`, 240, 38, 50),
    formula('left', String.raw`z=x+y\tag{4}`, 110, 30, 110, true),
    formula('symbol', String.raw`\pi`, 30, 12, 160),
    formula('subscript', 's_t', 30, 16, 190),
    formula('tall', 's_t', 120, 60, 220),
    formula('expression', 'x+y', 90, 20, 320),
  ];
  await page.goto('/internal/slide-layout-audit');
  await page.waitForFunction(() => Boolean(window.__openPblAuditSlide));
  await page.evaluate(async elements => window.__openPblAuditSlide!({ outlineId: 'formula-layout', content: { elements } }), elements);
  for (const id of ['right', 'left']) {
    const host = page.locator(`[data-review-element="${id}"]`);
    const { gap, fits } = await host.evaluate((host, id) => {
      const tag = host.querySelector('.katex-tag')!.getBoundingClientRect();
      const bases = [...host.querySelectorAll('.katex-html > .katex-base')].map(node => node.getBoundingClientRect());
      const frame = host.querySelector('.base-element-latex')!.getBoundingClientRect();
      return { gap: id === 'left' ? bases[0]!.left - tag.right : tag.left - bases.at(-1)!.right,
        fits: [tag, ...bases].every(box => box.left >= frame.left - 1 && box.right <= frame.right + 1) };
    }, id);
    expect(gap).toBeGreaterThan(5);
    expect(fits).toBe(true);
  }
  for (const id of ['symbol', 'subscript']) {
    const host = page.locator(`[data-review-element="${id}"]`);
    const metrics = await host.evaluate(host => {
      const frame = host.querySelector('.base-element-latex')!.getBoundingClientRect();
      const strut = host.querySelector('.katex-strut')!.getBoundingClientRect();
      const inner = host.querySelector<HTMLElement>('div[style*="scale("]')!;
      const font = Number.parseFloat(getComputedStyle(host.querySelector('.mathnormal')!).fontSize);
      return { size: font * new DOMMatrix(getComputedStyle(inner).transform).a,
        fits: strut.top >= frame.top - 1 && strut.bottom <= frame.bottom + 1 };
    });
    expect(metrics.size).toBeGreaterThan(14);
    expect(metrics.fits).toBe(true);
  }
  for (const id of ['tall', 'expression']) {
    await expect(page.locator(`[data-review-element="${id}"] .katex`)).not.toHaveCSS('line-height', '0px');
  }
});
