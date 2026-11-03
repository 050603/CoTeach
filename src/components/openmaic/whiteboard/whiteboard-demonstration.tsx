'use client';

import { memo, useLayoutEffect, useRef } from 'react';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const NUMBER = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const numeric = new RegExp(`^${NUMBER}$`);
const translation = new RegExp(`^translate\\(\\s*(${NUMBER})[\\s,]+(${NUMBER})\\s*\\)$`);
const curve = new RegExp(`^M\\s*(${NUMBER})[\\s,]+(${NUMBER})\\s*Q\\s*(${NUMBER})[\\s,]+(${NUMBER})[\\s,]+(${NUMBER})[\\s,]+(${NUMBER})\\s*$`);
const tags = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan']);
const numberAttributes = new Set(['width', 'height', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'stroke-width', 'stroke-miterlimit', 'font-size', 'letter-spacing', 'dx', 'dy', 'data-from-x', 'data-from-y']);
const opacityAttributes = new Set(['opacity', 'fill-opacity', 'stroke-opacity', 'data-from-opacity']);
const nonnegativeAttributes = new Set(['width', 'height', 'r', 'rx', 'ry', 'stroke-width', 'stroke-miterlimit', 'font-size']);
const choices: Record<string, readonly string[]> = {
  'stroke-linecap': ['butt', 'round', 'square'],
  'stroke-linejoin': ['miter', 'round', 'bevel'],
  'fill-rule': ['nonzero', 'evenodd'],
  'clip-rule': ['nonzero', 'evenodd'],
  'font-family': ['Noto Sans SC'],
  'font-weight': ['400', '500', '600', '700'],
  'text-anchor': ['start', 'middle', 'end'],
  'dominant-baseline': ['auto', 'middle', 'central', 'hanging', 'alphabetic'],
  'data-scene-transition': ['reveal', 'move', 'withdraw', 'hold'],
};

const fraction = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
const finiteNumber = (value: string) => numeric.test(value) && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 1_000_000;
const numberList = (value: string) => value.trim().split(/[\s,]+/).filter(Boolean);

/** Only host-compiled, self-contained scene geometry crosses the image boundary.
 * No scripts, links, styles, SMIL, external paint, foreign content or entities. */
export function demonstrationSvgMarkup(src: string): string | undefined {
  if (!/^data:image\/svg\+xml(?:;charset=utf-8)?(?:;base64)?,/i.test(src) || typeof DOMParser === 'undefined') return;
  try {
    const comma = src.indexOf(',');
    const source = src.slice(0, comma).includes(';base64')
      ? new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(src.slice(comma + 1)), (character) => character.charCodeAt(0)))
      : decodeURIComponent(src.slice(comma + 1));
    const document = new DOMParser().parseFromString(source, 'image/svg+xml');
    const root = document.documentElement;
    if (document.doctype || document.querySelector('parsererror') || root.localName !== 'svg'
      || root.getAttribute('data-teaching-scene') !== '1') return;
    const viewBox = numberList(root.getAttribute('viewBox') ?? '');
    if (viewBox.length !== 4 || !viewBox.every(finiteNumber) || Number(viewBox[2]) <= 0 || Number(viewBox[3]) <= 0) return;
    let actors = 0;
    const keys = new Set<string>();
    for (const node of [root, ...root.querySelectorAll('*')]) {
      if (node.namespaceURI !== SVG_NAMESPACE || !tags.has(node.localName) || node !== root && node.localName === 'svg') return;
      for (const attribute of [...node.attributes]) {
        const { name, value } = attribute;
        if (/url\s*\(|javascript:|data:|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/i.test(value)) return;
        if (name === 'xmlns') { if (node !== root || value !== SVG_NAMESPACE) return; }
        else if (name === 'viewBox') { if (node !== root) return; }
        else if (name === 'data-teaching-scene') { if (node !== root || value !== '1') return; }
        else if (name === 'data-scene-key') { if (node.localName !== 'g' || !value.trim() || value.length > 256) return; }
        else if (numberAttributes.has(name)) {
          if (!finiteNumber(value) || nonnegativeAttributes.has(name) && Number(value) < 0) return;
        }
        else if (opacityAttributes.has(name)) { if (!finiteNumber(value) || Number(value) < 0 || Number(value) > 1) return; }
        else if (name === 'transform') { if (!translation.test(value) || !value.match(translation)!.slice(1).every(finiteNumber)) return; }
        else if (name === 'fill' || name === 'stroke') { if (!/^(?:none|#[\da-f]{3}|#[\da-f]{6}|#[\da-f]{8})$/i.test(value)) return; }
        else if (name === 'data-from-d') {
          const coordinates = value.match(curve)?.slice(1);
          if (node.localName !== 'path' || !coordinates?.every(finiteNumber)) return;
        } else if (name === 'd') {
          if (!/^[MmZzLlHhVvCcSsQqTtAaEe\d+.,\s-]+$/.test(value)
            || !(value.match(new RegExp(NUMBER, 'g')) ?? []).every(finiteNumber)) return;
        } else if (name === 'points') {
          const values = numberList(value);
          if (values.length < 4 || values.length % 2 || !values.every(finiteNumber)) return;
        } else if (!choices[name]?.includes(value)) return;
      }
      if (node.hasAttribute('data-from-d') && (!curve.test(node.getAttribute('d') ?? '')
        || !node.closest('[data-scene-key]'))) return;
      if (node.hasAttribute('data-scene-key')) {
        const key = node.getAttribute('data-scene-key')!;
        if (keys.has(key) || node.parentElement !== root || !translation.test(node.getAttribute('transform') ?? '')
          || !node.hasAttribute('opacity') || !node.hasAttribute('data-from-x') || !node.hasAttribute('data-from-y')
          || !node.hasAttribute('data-from-opacity') || !node.hasAttribute('data-scene-transition')) return;
        keys.add(key); actors++;
      } else if (node.hasAttribute('data-scene-transition') || node.hasAttribute('data-from-x')
        || node.hasAttribute('data-from-y') || node.hasAttribute('data-from-opacity')) return;
    }
    if (!actors) return;
    root.setAttribute('width', '100%'); root.setAttribute('height', '100%');
    return new XMLSerializer().serializeToString(root);
  } catch { return; }
}

const SceneMarkup = memo(function SceneMarkup({ markup }: { markup: string }) {
  return <div style={{ width: '100%', height: '100%' }} dangerouslySetInnerHTML={{ __html: markup }} />;
});

/** Every actor uses one shared media fraction. There are no wall-clock timers,
 * per-path queues or future objects; backwards seeks render the same snapshot. */
export function WhiteboardDemonstration({ markup, progress }: { markup: string; progress: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const targets = useRef(new Map<string, string[]>());
  useLayoutEffect(() => {
    targets.current = new Map([...ref.current?.querySelectorAll<SVGGElement>('g[data-scene-key]') ?? []]
      .map((actor) => [actor.getAttribute('data-scene-key')!, [...actor.querySelectorAll<SVGPathElement>('path[data-from-d]')].map((path) => path.getAttribute('d')!)]));
  }, [markup]);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const raw = fraction(progress);
    const eased = raw * raw * (3 - 2 * raw);
    for (const actor of root.querySelectorAll<SVGGElement>('g[data-scene-key]')) {
      const target = actor.getAttribute('transform')!.match(translation)!;
      const x = Number(target[1]); const y = Number(target[2]);
      const fromX = Number(actor.getAttribute('data-from-x'));
      const fromY = Number(actor.getAttribute('data-from-y'));
      const opacity = Number(actor.getAttribute('opacity'));
      const fromOpacity = Number(actor.getAttribute('data-from-opacity'));
      const transition = actor.getAttribute('data-scene-transition');
      const movingPaths = [...actor.querySelectorAll<SVGPathElement>('path[data-from-d]')];
      const targetPaths = targets.current.get(actor.getAttribute('data-scene-key')!)!;
      if (raw >= 1) {
        actor.style.transform = ''; actor.style.opacity = '';
        for (const shape of actor.querySelectorAll<SVGElement>('path,rect,circle,ellipse,line,polyline,polygon')) {
          shape.removeAttribute('pathLength'); shape.style.strokeDasharray = ''; shape.style.strokeDashoffset = ''; shape.style.fillOpacity = '';
        }
        movingPaths.forEach((path, index) => path.setAttribute('d', targetPaths[index]));
        for (const text of actor.querySelectorAll<SVGTextElement>('text')) text.style.opacity = '';
        continue;
      }
      actor.style.transform = `translate(${fromX + (x - fromX) * eased}px, ${fromY + (y - fromY) * eased}px)`;
      actor.style.opacity = String(fromOpacity + (opacity - fromOpacity) * eased);
      if (transition === 'move') for (const [index, path] of movingPaths.entries()) {
        const from = path.getAttribute('data-from-d')!.match(curve)!.slice(1).map(Number);
        const to = targetPaths[index].match(curve)!.slice(1).map(Number);
        const coordinates = from.map((value, index) => Number((value + (to[index] - value) * eased).toFixed(6)));
        path.setAttribute('d', `M${coordinates[0]} ${coordinates[1]}Q${coordinates[2]} ${coordinates[3]} ${coordinates[4]} ${coordinates[5]}`);
      }
      if (transition !== 'reveal') continue;
      const ink = fraction(raw / 0.8);
      for (const shape of actor.querySelectorAll<SVGElement>('path,rect,circle,ellipse,line,polyline,polygon')) {
        shape.setAttribute('pathLength', '1');
        shape.style.strokeDasharray = '1'; shape.style.strokeDashoffset = String(1 - ink);
        shape.style.fillOpacity = String(fraction((raw - 0.25) / 0.65));
      }
      for (const text of actor.querySelectorAll<SVGTextElement>('text')) text.style.opacity = String(fraction((raw - 0.15) / 0.7));
    }
  }, [markup, progress]);
  return <div ref={ref} data-whiteboard-demonstration="true" data-whiteboard-scene-progress={fraction(progress)}
    style={{ width: '100%', height: '100%' }}><SceneMarkup markup={markup} /></div>;
}
