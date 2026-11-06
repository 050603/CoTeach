import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectTeachingAnimationSvgPaint } from './svg-paint-audit';

class Point {
  constructor(public x: number, public y: number) {}
  matrixTransform() { return this; }
}
const box = (left: number, top: number, width: number, height: number) => ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() {} }) as DOMRect;
function fixture() {
  vi.stubGlobal('DOMPoint', Point);
  const host = document.createElement('div'); document.body.append(host); const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<div data-animation-scene><svg data-node="relationship"><polygon style="fill:rgb(0,0,0);fill-opacity:1;stroke:none"/></svg><div data-node="panel"></div></div>';
  const shape = root.querySelector('polygon')! as unknown as SVGGeometryElement;
  const panel = root.querySelector('[data-node="panel"]')! as HTMLElement;
  panel.style.cssText = 'background-color:rgb(255,255,255);background-image:none;background-clip:border-box;filter:none;border-radius:0px;opacity:1';
  const matrix = { a: 1, b: 0, c: 0, d: 1 } as DOMMatrix;
  Object.assign(shape, { getBBox: () => ({ x: 20, y: 20, width: 10, height: 10 }), getScreenCTM: () => matrix,
    isPointInFill: () => true, isPointInStroke: () => false, getBoundingClientRect: () => box(20, 20, 10, 10) });
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(box(0, 0, 100, 100));
  Object.defineProperty(root, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [panel, shape]) });
  return { root, shape, panel };
}
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe('opaque HTML paint coverage', () => {
  it('checks a primitive without its own semantic ID, proving the full conservative ink box and paint order', () => {
    const { root } = fixture();
    expect(inspectTeachingAnimationSvgPaint(root)).toMatchObject({ status: 'checked', primitives: [{ owner: 'relationship', tag: 'polygon', samples: 25,
      uncoveredSamples: 0, occludedSamples: 25, fullyOccludedBy: ['panel'] }] });
  });
  it('uses a reversible real-paint probe even for pointer-events:none and preserves priorities', () => {
    const { root, panel, shape } = fixture(); panel.style.setProperty('pointer-events', 'none', 'important'); shape.style.pointerEvents = 'none';
    Object.defineProperty(root, 'elementsFromPoint', { value: vi.fn(() => {
      expect(panel.style.getPropertyValue('pointer-events')).toBe('auto'); expect(shape.style.getPropertyValue('pointer-events').toLowerCase()).toBe('visiblepainted'); return [panel, shape];
    }) });
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0].fullyOccludedBy).toEqual(['panel']);
    expect(panel.style.getPropertyValue('pointer-events')).toBe('none'); expect(panel.style.getPropertyPriority('pointer-events')).toBe('important');
    expect(shape.style.pointerEvents).toBe('none');
  });
  it('retains quantitative partial evidence without inferring complete occlusion from samples alone', () => {
    const { root, panel, shape } = fixture();
    vi.mocked(panel.getBoundingClientRect).mockReturnValue(box(0, 0, 25, 100));
    Object.defineProperty(root, 'elementsFromPoint', { value: vi.fn((x: number) => x < 25 ? [panel, shape] : [shape, panel]) });
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0]).toMatchObject({ samples: 25, occludedSamples: 10, uncoveredSamples: 15, fullyOccludedBy: [] });
  });
  it('does not mistake ancestor backgrounds, lower HTML or another SVG token for a covering HTML panel', () => {
    const { root, panel, shape } = fixture();
    root.querySelector('[data-animation-scene]')!.append(shape.closest('svg')!); panel.append(shape.closest('svg')!);
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0].fullyOccludedBy).toEqual([]);
    root.querySelector('[data-animation-scene]')!.append(shape.closest('svg')!);
    const token = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    Object.defineProperty(root, 'elementsFromPoint', { value: vi.fn(() => [token, shape, panel]) });
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0]).toMatchObject({ occludedSamples: 0, uncoveredSamples: 25 });
  });
  it('does not prove opaque coverage through transparent panels or rounded-corner gaps', () => {
    const { root, panel } = fixture(); panel.style.backgroundColor = 'rgba(255,255,255,.5)';
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0].fullyOccludedBy).toEqual([]);
    panel.style.backgroundColor = 'rgb(255,255,255)'; panel.style.borderRadius = '40px';
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0].fullyOccludedBy).toEqual([]);
  });
  it('keeps missing APIs and no effective ink samples explicitly incomplete, including thrown geometry', () => {
    const { root, shape } = fixture(); Object.assign(shape, { isPointInFill: undefined });
    expect(inspectTeachingAnimationSvgPaint(root)).toMatchObject({ status: 'partial', primitives: [{ samples: 0, reason: expect.stringContaining('API') }] });
    Object.assign(shape, { isPointInFill: () => false });
    expect(inspectTeachingAnimationSvgPaint(root)).toMatchObject({ status: 'partial', primitives: [{ reason: expect.stringContaining('有效墨迹') }] });
    Object.assign(shape, { getBBox: () => { throw new Error('geometry'); } });
    expect(inspectTeachingAnimationSvgPaint(root)).toMatchObject({ status: 'partial', primitives: [{ reason: expect.stringContaining('失败') }] });
  });
  it('checks gradient-painted ink instead of silently treating URL paint as empty', () => {
    const { root, shape } = fixture(); shape.style.setProperty('fill', 'url(#gradient)'); document.body.append(root.host);
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0]).toMatchObject({ samples: 25, fullyOccludedBy: ['panel'] });
  });
  it('measures stroke-only ink and conservatively includes transformed stroke caps in full-cover proof', () => {
    const { root, shape, panel } = fixture(); shape.style.cssText = 'fill:none;stroke:rgb(0,0,0);stroke-width:2px;stroke-opacity:1;stroke-miterlimit:4'; document.body.append(root.host);
    Object.assign(shape, { getTotalLength: () => 10, getPointAtLength: (at: number) => ({ x: 20 + at, y: 25 }), isPointInStroke: () => true });
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0]).toMatchObject({ samples: 12, fullyOccludedBy: ['panel'] });
    vi.mocked(panel.getBoundingClientRect).mockReturnValue(box(19, 19, 12, 12));
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0].fullyOccludedBy).toEqual([]);
  });
  it('restores all probe styles when a browser hit-test API throws', () => {
    const { root, shape, panel } = fixture(); panel.style.pointerEvents = 'none'; shape.style.pointerEvents = 'none';
    Object.defineProperty(root, 'elementsFromPoint', { value: () => { throw new Error('hit test unavailable'); } });
    expect(inspectTeachingAnimationSvgPaint(root)).toMatchObject({ status: 'partial', primitives: [{ reason: expect.stringContaining('失败') }] });
    expect(panel.style.pointerEvents).toBe('none'); expect(shape.style.pointerEvents).toBe('none');
  });
  it('excludes definitions and paintless/future objects, preserving draw-in-progress evidence', () => {
    const { root, shape } = fixture();
    shape.closest('svg')!.setAttribute('data-animation-draw', '.5');
    expect(inspectTeachingAnimationSvgPaint(root).primitives[0].drawing).toBe(true);
    shape.style.setProperty('fill-opacity', '0'); document.body.append(root.host); expect(inspectTeachingAnimationSvgPaint(root).primitives).toEqual([]);
    shape.style.setProperty('fill-opacity', '1'); shape.style.visibility = 'hidden'; document.body.append(root.host); expect(inspectTeachingAnimationSvgPaint(root).primitives).toEqual([]);
    shape.style.visibility = 'visible'; document.body.append(root.host); const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs'); shape.replaceWith(defs); defs.append(shape);
    expect(inspectTeachingAnimationSvgPaint(root).primitives).toEqual([]);
  });
});
