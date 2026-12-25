import { afterAll, describe, expect, it, vi } from 'vitest';
import type { TextMeasureInput } from '../../../../packages/@openmaic/generation/src/text-layout-compiler';
import { closeSpatialMeasurementBrowser, measureAuthoredSlideText, measureWhiteboardFormula, preflightSlideMeasurement } from './slide-spatial-measurement';

afterAll(closeSpatialMeasurementBrowser);

const spec: TextMeasureInput = { html: '', text: '', width: 400, fontSize: 18, fontWeight: 400,
  fontFamily: 'Noto Sans SC', padding: 10, preserveRichText: true, lineHeight: 1.5, paragraphSpace: 5, align: 'left' };

describe('actual browser font ink for native layouts', () => {
  it('rejects missing worker assets before authoring and recovers after the runtime is restored', async () => {
    await closeSpatialMeasurementBrowser();
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/missing-slide-worker-assets');
    try {
      await expect(preflightSlideMeasurement()).rejects.toMatchObject({
        name: 'SpatialMeasurementUnavailableError', cause: { code: 'ENOENT' },
      });
    } finally { cwd.mockRestore(); }
    await expect(preflightSlideMeasurement()).resolves.toBeUndefined();
  }, 20_000);

  it('matches native table paragraph spacing while preserving the legacy cell gap', async () => {
    const cell: TextMeasureInput = { ...spec, tableCell: true, fontSize: 16,
      padding: 0, paddingCss: '1px 5px', lineHeight: 1.55, paragraphSpace: 0,
      text: '第一段\n第二段', html: '<p>第一段</p><p>第二段</p>' };
    const current = await measureAuthoredSlideText({ ...cell, tableLayoutVersion: 'measured-native-table-v1' });
    const legacy = await measureAuthoredSlideText(cell);
    expect(current.lines).toEqual(['第一段', '第二段']);
    expect(legacy.lines).toEqual(current.lines);
    expect(current.height).toBeGreaterThanOrEqual(51);
    expect(current.height).toBeLessThanOrEqual(53);
    expect(legacy.height - current.height).toBeGreaterThan(5);
    expect(legacy.height - current.height).toBeLessThan(8);
  }, 20_000);

  it('measures formula intrinsic geometry with native KaTeX fonts and no width inflation', async () => {
    const simple = await measureWhiteboardFormula('x');
    const fraction = await measureWhiteboardFormula('\\frac{x^2+1}{x-1}');
    const long = await measureWhiteboardFormula('a+b+c+d+e+f+g+h');
    expect(simple.width).toBeGreaterThan(5);
    expect(simple.width).toBeLessThan(50);
    expect(simple.height).toBeGreaterThan(20);
    expect(fraction.height).toBeGreaterThan(simple.height);
    expect(long.width).toBeGreaterThan(fraction.width);
    const original = { ...simple };
    simple.width = 999;
    expect(await measureWhiteboardFormula('x')).toEqual(original);
    await expect(measureWhiteboardFormula('\\frac{')).rejects.toThrow();
  }, 20_000);
  it('keeps capacity and component layout identical without computing native glyph ink', async () => {
    const plain: TextMeasureInput = { ...spec, preserveRichText: undefined,
      text: '控制条件保持相同\n甲乙两组才可比较', html: '<p>控制条件保持相同</p><p>甲乙两组才可比较</p>' };
    const capacity = await measureAuthoredSlideText(plain);
    const foreground = await measureAuthoredSlideText({ ...plain, preserveRichText: true });
    expect(capacity.inkRects).toBeUndefined();
    expect(foreground.inkRects).toHaveLength(16);
    expect(capacity).toMatchObject({ height: foreground.height, naturalWidth: foreground.naturalWidth, lines: foreground.lines });
  }, 20_000);

  it('measures page 8 header ink rather than the padded line box', async () => {
    const measured = await measureAuthoredSlideText({ ...spec, fontSize: 22, fontWeight: 700, lineHeight: 1.3,
      text: '设计阶段', html: '<p style="font-size:22px;font-weight:bold;">设计阶段</p>' });
    expect(measured.lines).toEqual(['设计阶段']);
    expect(measured.inkRects).toHaveLength(4);
    expect(measured.inkBottom).toBeLessThan(measured.height - 5);
    expect(Math.min(...measured.inkRects!.map((rect) => rect.top))).toBeGreaterThan(spec.padding);
  }, 20_000);

  it('uses actual rich font sizes, baseline positions and shape padding without changing content', async () => {
    const measured = await measureAuthoredSlideText({ ...spec, padding: 0, text: '标签正文',
      html: '<p style="font-size:16px;font-weight:bold;line-height:1.3;">标签</p><p style="font-size:18px;line-height:1.5;">正文</p>' });
    expect(measured.lines).toEqual(['标签', '正文']);
    expect(measured.inkRects).toHaveLength(4);
    const [label, body] = [measured.inkRects!.slice(0, 2), measured.inkRects!.slice(2)];
    expect(Math.min(...body.map((rect) => rect.top))).toBeGreaterThan(Math.max(...label.map((rect) => rect.top + rect.height)));
    expect(Math.max(...body.map((rect) => rect.height))).toBeGreaterThan(Math.max(...label.map((rect) => rect.height)));
  }, 20_000);

  it('leaves unsupported decorated foregrounds on conservative font bounds', async () => {
    const measured = await measureAuthoredSlideText({ ...spec, text: '必要条件',
      html: '<p><span style="text-decoration:underline;">必要条件</span></p>' });
    expect(measured.lines).toEqual(['必要条件']);
    expect(measured.inkRects).toBeUndefined();
    expect(measured.inkBottom).toBeGreaterThan(0);
  }, 20_000);
});
