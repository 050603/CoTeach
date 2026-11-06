/** Paint evidence is deliberately narrower than general visibility: it proves
 * opaque HTML covering SVG ink, and never infers missing teaching relations. */
export type TeachingAnimationSvgPaintPrimitive = {
  key: string;
  owner: string;
  tag: string;
  samples: number;
  uncoveredSamples: number;
  occludedSamples: number;
  unverifiedSamples: number;
  fullyOccludedBy: string[];
  /** A partially revealed stroke need not hit-test along its unrevealed part. */
  drawing: boolean;
  reason?: string;
};
export type TeachingAnimationSvgPaintFrame = {
  status: 'checked' | 'partial' | 'unavailable';
  primitives: TeachingAnimationSvgPaintPrimitive[];
  reason?: string;
};

type OpaquePanel = { element: HTMLElement; id: string; safe: { left: number; top: number; right: number; bottom: number } };
const shapes = 'path,line,polyline,polygon,rect,circle,ellipse';
function painted(element: Element): boolean {
  for (let current: Element | null = element; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || Number(style.opacity || 1) <= .01) return false;
  }
  return true;
}
function colorAlpha(color: string): number {
  const values = color.match(/[\d.]+/g)?.map(Number);
  return !values || !/^rgba?\(/.test(color) ? 0 : values.length > 3 ? values[3] : 1;
}
function opaquePanel(element: Element): OpaquePanel | undefined {
  if (!(element instanceof HTMLElement) || !painted(element)) return;
  const style = getComputedStyle(element);
  if (colorAlpha(style.backgroundColor) < .999 || style.backgroundImage !== 'none' || style.filter !== 'none'
    || !['border-box', 'padding-box', 'content-box'].includes(style.backgroundClip)) return;
  for (let current: Element | null = element; current; current = current.parentElement)
    if (Number(getComputedStyle(current).opacity || 1) < .999) return;
  const box = element.getBoundingClientRect();
  // The central rectangle excludes every rounded corner. Conservatism here
  // leaves partial evidence rather than claiming a rounded gap is opaque.
  const radius = Math.max(...[style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius]
    .flatMap((value) => value.split(/\s+/).map((part) => parseFloat(part) * (part.endsWith('%') ? Math.max(box.width, box.height) / 100 : 1))));
  if (!Number.isFinite(radius)) return;
  const inset = (side: 'Top' | 'Right' | 'Bottom' | 'Left') => (style.backgroundClip === 'border-box' ? 0 : parseFloat(style[`border${side}Width`]) || 0)
    + (style.backgroundClip === 'content-box' ? parseFloat(style[`padding${side}`]) || 0 : 0);
  return { element, id: element.getAttribute('data-node') ?? element.tagName.toLowerCase(), safe: {
    left: box.left + Math.max(radius, inset('Left')), top: box.top + Math.max(radius, inset('Top')),
    right: box.right - Math.max(radius, inset('Right')), bottom: box.bottom - Math.max(radius, inset('Bottom')) } };
}
const pointerStyle = (element: HTMLElement | SVGElement) => ({ element, value: element.style.getPropertyValue('pointer-events'), priority: element.style.getPropertyPriority('pointer-events') });
const restorePointer = ({ element, value, priority }: ReturnType<typeof pointerStyle>) => {
  if (value) element.style.setProperty('pointer-events', value, priority); else element.style.removeProperty('pointer-events');
};

/** Runs after the real player has applied the absolute frame. A synchronous,
 * reversible hit-test probe includes pointer-events:none ink in the browser's
 * real paint order. It changes no geometry, pixels, authoring or timing. */
export function inspectTeachingAnimationSvgPaint(root: ShadowRoot): TeachingAnimationSvgPaintFrame {
  const scene = root.querySelector('[data-animation-scene]');
  if (!scene) return { status: 'unavailable', primitives: [], reason: '播放器场景不可用' };
  const primitives: TeachingAnimationSvgPaintPrimitive[] = [];
  const panels = [...scene.querySelectorAll('*')].map(opaquePanel).filter((panel): panel is OpaquePanel => Boolean(panel));
  const saved = panels.map(({ element }) => pointerStyle(element));
  try {
    for (const { element } of panels) element.style.setProperty('pointer-events', 'auto', 'important');
    for (const [index, element] of [...scene.querySelectorAll<SVGGeometryElement>(shapes)].entries()) {
      if (element.closest('defs,clipPath,.katex') || !painted(element)) continue;
      const style = getComputedStyle(element);
      const fill = style.fill !== 'none' && (style.fill.startsWith('url(') || colorAlpha(style.fill) > .01) && parseFloat(style.fillOpacity || '1') > .01;
      const stroke = style.stroke !== 'none' && (style.stroke.startsWith('url(') || colorAlpha(style.stroke) > .01) && parseFloat(style.strokeOpacity || '1') > .01 && parseFloat(style.strokeWidth) > 0;
      if (!fill && !stroke) continue;
      const draw = element.closest('[data-animation-draw]')?.getAttribute('data-animation-draw');
      const record: TeachingAnimationSvgPaintPrimitive = { key: String(index), owner: element.closest('[data-node]')?.getAttribute('data-node') ?? '(unowned)',
        tag: element.tagName.toLowerCase(), samples: 0, uncoveredSamples: 0, occludedSamples: 0, unverifiedSamples: 0, fullyOccludedBy: [], drawing: draw !== null && draw !== undefined && Number(draw) < .999 };
      primitives.push(record);
      if (typeof root.elementsFromPoint !== 'function' || typeof element.getBBox !== 'function' || typeof element.getScreenCTM !== 'function'
        || typeof element.isPointInFill !== 'function' || typeof element.isPointInStroke !== 'function' || typeof DOMPoint === 'undefined') {
        record.reason = 'SVG 墨迹几何或真实绘制顺序 API 不可用'; continue;
      }
      try {
        const matrix = element.getScreenCTM(); const box = element.getBBox();
        if (!matrix) { record.reason = 'SVG 屏幕变换不可用'; continue; }
        const points: DOMPoint[] = [];
        if (fill) for (let row = 0; row < 5; row++) for (let col = 0; col < 5; col++) {
          const point = new DOMPoint(box.x + box.width * (col + .5) / 5, box.y + box.height * (row + .5) / 5);
          if (element.isPointInFill(point)) points.push(point);
        }
        if (stroke && typeof element.getTotalLength === 'function' && typeof element.getPointAtLength === 'function') {
          const length = element.getTotalLength();
          for (let i = 0; i < 12 && length > 0; i++) {
            const point = element.getPointAtLength(length * (i + .5) / 12);
            if (element.isPointInStroke(point)) points.push(new DOMPoint(point.x, point.y));
          }
        }
        if (!points.length) { record.reason = 'SVG 未取得有效墨迹采样'; continue; }
        const screenBox = element.getBoundingClientRect();
        // getBoundingClientRect excludes stroke. Miter/round/square caps fit
        // within this conservative expansion, including a transformed stroke.
        const strokeMargin = stroke ? parseFloat(style.strokeWidth) * Math.max(1, parseFloat(style.strokeMiterlimit) || 4)
          * Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d)) : 0;
        const full = panels.filter(({ element: panel, safe }) => !panel.contains(element)
          && safe.left <= screenBox.left - strokeMargin && safe.top <= screenBox.top - strokeMargin
          && safe.right >= screenBox.right + strokeMargin && safe.bottom >= screenBox.bottom + strokeMargin);
        const fullCounts = new Map(full.map(({ element }) => [element, 0]));
        const original = pointerStyle(element);
        try {
          element.style.setProperty('pointer-events', 'visiblePainted', 'important');
          for (const point of points) {
            const position = point.matrixTransform(matrix);
            const stack = root.elementsFromPoint(position.x, position.y); const target = stack.indexOf(element); record.samples++;
            if (target < 0) { record.unverifiedSamples++; continue; }
            const before = stack.slice(0, target);
            const blockers = panels.filter(({ element: panel }) => !panel.contains(element) && before.includes(panel));
            if (blockers.length) record.occludedSamples++; else record.uncoveredSamples++;
            for (const { element: panel } of full) if (before.includes(panel)) fullCounts.set(panel, fullCounts.get(panel)! + 1);
          }
        } finally { restorePointer(original); }
        record.fullyOccludedBy = full.filter(({ element }) => fullCounts.get(element) === record.samples).map(({ id }) => id);
      } catch { record.reason = 'SVG 墨迹几何测量失败'; }
    }
  } finally { saved.forEach(restorePointer); }
  return { status: primitives.some((record) => record.reason || record.unverifiedSamples) ? 'partial' : 'checked', primitives };
}
