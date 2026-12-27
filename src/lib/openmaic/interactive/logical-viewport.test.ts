import { describe, expect, it } from 'vitest';
import { fitInteractiveContent, initialFit, readContentReport, type ContentReport } from './logical-viewport';
import { interactiveFitShim } from './content-fit-shim';

const report: ContentReport = {
  viewportWidth: 1200, viewportHeight: 720, contentWidth: 1200, contentHeight: 800, scrollRemaining: 80,
};
const apply = (state = initialFit, fields: Partial<ContentReport> = {}, screenWidth = 1200) =>
  fitInteractiveContent(state, { ...report, ...fields }, 1200, 720, screenWidth);

describe('interactive content fit', () => {
  it('keeps authored responsive sizes in compact slots and small previews', () => {
    const phone = { viewportWidth: 390, viewportHeight: 600, contentWidth: 390, contentHeight: 900, scrollRemaining: 300 };
    expect(fitInteractiveContent(initialFit, phone, 390, 600, 390)).toMatchObject({ scale: 1, moreBelow: true });
    expect(apply(initialFit, {}, 600)).toMatchObject({ scale: 1, moreBelow: true });
    expect(apply(initialFit, { contentHeight: 723, scrollRemaining: 3 })).toBe(initialFit);
  });

  it('fits a desktop page, ignores stale reports and stops when shrinking would not improve overflow', () => {
    const first = apply();
    expect(first).toMatchObject({ scale: 0.9, moreBelow: false });
    expect(apply(first)).toBe(first);
    expect(apply(first, { viewportWidth: 1333, viewportHeight: 800, contentHeight: 800, scrollRemaining: 0 }))
      .toMatchObject({ scale: 0.9, moreBelow: false });
    const next = apply(first, { viewportWidth: 1333, viewportHeight: 800, contentHeight: 888, scrollRemaining: 88 });
    expect(next).toMatchObject({ settled: true, scale: 1, moreBelow: true });
    expect(apply(next, { scrollRemaining: 0 })).toMatchObject({ scale: 1, moreBelow: false });
  });

  it('bounds the desktop reduction and removes the cue on the last screen', () => {
    const first = apply(initialFit, { contentHeight: 1500 });
    expect(first.scale).toBe(0.8);
    const size = { viewportWidth: 1500, viewportHeight: 900, contentHeight: 1500 };
    const floor = apply(first, { ...size, scrollRemaining: 600 });
    expect(floor).toMatchObject({ settled: true, scale: 0.8, moreBelow: true });
    expect(apply(floor, { ...size, scrollRemaining: 4 })).toMatchObject({ moreBelow: false });
  });

  it('rejects invalid dimensions and safely quotes a revision inside the sandbox script', () => {
    const data = { __maicInteractive: true, kind: 'content-extent', ...report };
    expect(readContentReport(data)).toMatchObject(report);
    for (const contentWidth of [1e9, -40, 0, Infinity, NaN, '600', null, undefined]) {
      expect(readContentReport({ ...data, contentWidth })).toBeNull();
    }
    expect(readContentReport({ ...data, kind: 'activity-ready' })).toBeNull();
    expect(interactiveFitShim('</script><script>')).not.toContain('</script><script>');
  });
});
