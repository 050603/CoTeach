import { expect, it } from 'vitest';
import { TeachingAnimationSvgPaintAccumulator } from './svg-paint-evidence';
import type { TeachingAnimationSvgPaintFrame } from './svg-paint-audit';
const covered: TeachingAnimationSvgPaintFrame = { status: 'checked', primitives: [{ key: '0', owner: 'edge', tag: 'polygon', drawing: false,
  samples: 25, uncoveredSamples: 0, occludedSamples: 25, unverifiedSamples: 0, fullyOccludedBy: ['panel'] }] };
it('flags only a proven opaque HTML cover for the whole teaching beat and retains partial counts', () => {
  const audit = new TeachingAnimationSvgPaintAccumulator(); audit.add('906×516', 0, covered); audit.add('906×516', 0, covered);
  const result = audit.finish(); expect(result.issues).toHaveLength(1); expect(result.issues[0]).toContain('完整遮挡');
  expect(result.evidence.primitives[0]).toMatchObject({ samples: 50, occludedSamples: 50, fullyOccluded: true });
  expect(result.diagnosticOnlyIssues).toEqual([]);
});
it('does not call brief passage behind HTML a missing teaching relation', () => {
  const audit = new TeachingAnimationSvgPaintAccumulator(); audit.add('906×516', 0, covered);
  audit.add('906×516', 0, { status: 'checked', primitives: [{ ...covered.primitives[0], uncoveredSamples: 5, occludedSamples: 20, fullyOccludedBy: [] }] });
  expect(audit.finish().issues).toEqual([]); expect(audit.finish().evidence.primitives[0].fullyOccluded).toBe(false);
});
it('does not turn missing paint APIs, zero ink or an older client into quality passed', () => {
  const audit = new TeachingAnimationSvgPaintAccumulator(); audit.add('906×516', 0, undefined);
  audit.add('906×516', 1, { status: 'partial', primitives: [{ ...covered.primitives[0], samples: 0, reason: 'geometry unavailable' }] });
  expect(audit.finish().evidence.status).toBe('partial'); expect(audit.finish().issues).toHaveLength(2);
  expect(audit.finish().diagnosticOnlyIssues).toEqual(audit.finish().issues);
});
it('still checks motion and treats an unfinished reveal as incomplete unless a completed frame is verified', () => {
  const audit = new TeachingAnimationSvgPaintAccumulator();
  const drawing = { ...covered.primitives[0], drawing: true, unverifiedSamples: 15, fullyOccludedBy: [] };
  audit.add('906×516', 0, { status: 'partial', primitives: [drawing] });
  expect(audit.finish().issues[0]).toContain('不完整');
  audit.add('906×516', 0, { status: 'checked', primitives: [{ ...covered.primitives[0], uncoveredSamples: 25, occludedSamples: 0, fullyOccludedBy: [] }] });
  expect(audit.finish().issues).toEqual([]); expect(audit.finish().evidence.primitives[0].frames).toBe(2);
});
