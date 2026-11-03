'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { PPTElement } from '@openmaic/dsl';
import { demonstrationSvgMarkup, WhiteboardDemonstration } from './whiteboard-demonstration';
import { isWhiteboardDemonstrationSource } from '@openmaic/lib/whiteboard/drawing-timeline';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const snapshot = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.(REDUCED_MOTION).matches);
const subscribe = (callback: () => void) => {
  const media = window.matchMedia?.(REDUCED_MOTION);
  media?.addEventListener('change', callback);
  return () => media?.removeEventListener('change', callback);
};
export const drawingFraction = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
const part = (progress: number, index: number, count: number) => drawingFraction(progress * count - index);

/** Inline only the compiler's self-contained geometry. Arbitrary SVG images
 * keep the browser's image security boundary and use a scan reveal instead. */
export function drawingSvgMarkup(src: string): string | undefined {
  if (!src.startsWith('data:image/svg+xml') || typeof DOMParser === 'undefined') return;
  try {
    const comma = src.indexOf(',');
    const source = src.slice(0, comma).includes(';base64') ? atob(src.slice(comma + 1)) : decodeURIComponent(src.slice(comma + 1));
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') return;
    const tags = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);
    const attributes = new Set(['xmlns', 'viewBox', 'width', 'height', 'x', 'y', 'x1', 'x2', 'y1', 'y2',
      'd', 'points', 'cx', 'cy', 'r', 'rx', 'ry', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
      'stroke-linejoin', 'stroke-miterlimit', 'fill-rule', 'clip-rule', 'opacity', 'fill-opacity', 'stroke-opacity', 'transform']);
    for (const node of [doc.documentElement, ...doc.documentElement.querySelectorAll('*')]) {
      if (!tags.has(node.localName)) return;
      for (const attribute of [...node.attributes]) {
        if (!attributes.has(attribute.name) || /url\s*\(|javascript:|data:/i.test(attribute.value)) return;
      }
    }
    if (!doc.documentElement.hasAttribute('viewBox')) {
      const width = doc.documentElement.getAttribute('width') ?? '';
      const height = doc.documentElement.getAttribute('height') ?? '';
      if (!/^\d+(?:\.\d+)?(?:px)?$/.test(width) || !/^\d+(?:\.\d+)?(?:px)?$/.test(height)) return;
      doc.documentElement.setAttribute('viewBox', `0 0 ${Number.parseFloat(width)} ${Number.parseFloat(height)}`);
    }
    doc.documentElement.setAttribute('width', '100%');
    doc.documentElement.setAttribute('height', '100%');
    return new XMLSerializer().serializeToString(doc.documentElement);
  } catch { return; }
}

/** Stable unchanged rows survive insertion/replacement. A bounded LCS avoids
 * turning a small inserted line into a redraw of every later line. */
export function changedDrawingCodeLines(previous: string | undefined, current: readonly string[]): boolean[] {
  if (previous === undefined) return current.map(() => true);
  const old = previous.split('\n');
  if (old.length * current.length > 100_000) {
    let before = 0;
    return current.map((line) => {
      const match = old.indexOf(line, before);
      if (match < 0) return true;
      before = match + 1;
      return false;
    });
  }
  const columns = current.length + 1;
  const matrix = new Uint32Array((old.length + 1) * columns);
  for (let i = old.length - 1; i >= 0; i--) for (let j = current.length - 1; j >= 0; j--) {
    matrix[i * columns + j] = old[i] === current[j] ? matrix[(i + 1) * columns + j + 1] + 1
      : Math.max(matrix[(i + 1) * columns + j], matrix[i * columns + j + 1]);
  }
  const changed = current.map(() => true);
  for (let i = 0, j = 0; i < old.length && j < current.length;) {
    if (old[i] === current[j]) { changed[j] = false; i++; j++; }
    else if (matrix[(i + 1) * columns + j] >= matrix[i * columns + j + 1]) i++;
    else j++;
  }
  return changed;
}

type InkLine = { x: number; y: number; width: number; height: number };
/** Actual DOM rows, including rich spans and browser wrapping. The original
 * complete text stays mounted; masks never change its line breaks or font. */
export function measureDrawingTextLines(node: HTMLElement): InkLine[] {
  const origin = node.getBoundingClientRect();
  const sx = origin.width && node.offsetWidth ? origin.width / node.offsetWidth : 1;
  const sy = origin.height && node.offsetHeight ? origin.height / node.offsetHeight : sx;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const boxes: InkLine[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode;
    if (!text.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const rect of typeof range.getClientRects === 'function' ? [...range.getClientRects()] : []) {
      if (!rect.width || !rect.height) continue;
      const box = { x: (rect.left - origin.left) / sx, y: (rect.top - origin.top) / sy, width: rect.width / sx, height: rect.height / sy };
      const line = boxes.find((line) => Math.min(line.y + line.height, box.y + box.height) - Math.max(line.y, box.y) > Math.min(line.height, box.height) * 0.35);
      if (!line) boxes.push(box);
      else {
        const right = Math.max(line.x + line.width, box.x + box.width);
        const bottom = Math.max(line.y + line.height, box.y + box.height);
        line.x = Math.min(line.x, box.x); line.y = Math.min(line.y, box.y);
        line.width = right - line.x; line.height = bottom - line.y;
      }
    }
  }
  return boxes.sort((a, b) => a.y - b.y || a.x - b.x);
}

function textMask(node: HTMLElement, lines: InkLine[], progress: number): string {
  const rect = node.getBoundingClientRect();
  const width = node.offsetWidth || rect.width;
  const height = node.offsetHeight || rect.height;
  if (!lines.length || !width || !height) return `linear-gradient(to right,#000 ${progress * 100}%,transparent ${progress * 100}%)`;
  const total = lines.reduce((sum, line) => sum + line.width, 0);
  let remaining = progress * total;
  const rectangles = lines.map((line) => {
    const visible = Math.max(0, Math.min(line.width, remaining));
    remaining -= line.width;
    return visible > 0 ? `<rect x="${line.x - 1}" y="${line.y - 1}" width="${visible + 1}" height="${line.height + 2}" fill="white"/>` : '';
  }).join('');
  return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${rectangles}</svg>`)}")`;
}

type PaintNode = HTMLElement | SVGElement;

/** A pure media-clock view: progress is the only time input. Resize/font/load
 * observers update geometry, never advance the drawing. */
export function WhiteboardDrawing({ element, progress, previousCode, children }: {
  element: PPTElement; progress: number; previousCode?: string; children: ReactNode;
}) {
  const nativeRef = useRef<HTMLDivElement>(null);
  const vectorRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef(progress);
  const drawRef = useRef<() => void>(() => {});
  const reduced = useSyncExternalStore(subscribe, snapshot, () => false);
  const [vector, setVector] = useState<string>();
  const [demonstration, setDemonstration] = useState<string>();
  useLayoutEffect(() => {
    const eligible = element.type === 'image' && !element.clip && !element.flipH && !element.flipV
      && !element.filters && !element.colorMask && !element.shadow && !element.outline && !element.radius && !element.softEdge;
    const scene = eligible && isWhiteboardDemonstrationSource(element.src) ? demonstrationSvgMarkup(element.src) : undefined;
    setDemonstration(scene);
    setVector(eligible && !scene ? drawingSvgMarkup(element.src) : undefined);
  }, [element]);

  useLayoutEffect(() => {
    const wrapper = nativeRef.current;
    const native = wrapper?.firstElementChild as HTMLElement | undefined;
    if (!wrapper || !native) return;
    const saved = new Map<PaintNode, Map<string, string>>();
    const attributes = new Map<Element, string | null>();
    const style = (node: PaintNode, property: string, value: string) => {
      if (!saved.has(node)) saved.set(node, new Map());
      const values = saved.get(node)!;
      if (!values.has(property)) values.set(property, node.style.getPropertyValue(property));
      node.style.setProperty(property, value);
    };
    const reset = () => {
      for (const [node, values] of saved) for (const [property, value] of values) {
        if (value) node.style.setProperty(property, value); else node.style.removeProperty(property);
      }
      for (const [node, value] of attributes) {
        if (value === null) node.removeAttribute('pathLength'); else node.setAttribute('pathLength', value);
      }
    };
    const text = element.type === 'text' ? native.querySelector<HTMLElement>('.text')
      : element.type === 'shape' ? native.querySelector<HTMLElement>('.shape-text .ProseMirror-static') : undefined;
    let lines = text ? measureDrawingTextLines(text) : [];
    const changedCodeRows = element.type === 'code' ? changedDrawingCodeLines(previousCode, element.lines.map((line) => line.content)) : [];
    const draw = () => {
      reset();
      const value = reduced ? 1 : drawingFraction(progressRef.current);
      if (demonstration) { style(native, 'visibility', 'hidden'); return; }
      if (value >= 1) return;
      const vectorRoot = vectorRef.current;
      if (element.type === 'image' && vector && vectorRoot) style(native, 'visibility', 'hidden');
      const pathRoot = element.type === 'image' && vector && vectorRoot ? vectorRoot : native;
      if (element.type === 'line' || element.type === 'shape' || element.type === 'image' && vector) {
        const paths = [...pathRoot.querySelectorAll<SVGElement>('path,circle,ellipse,rect,line,polyline,polygon')]
          .filter((node) => !node.closest('defs'));
        paths.forEach((node, index) => {
          const fraction = part(value, index, paths.length);
          const computed = getComputedStyle(node);
          if (!attributes.has(node)) attributes.set(node, node.getAttribute('pathLength'));
          node.setAttribute('pathLength', '1');
          style(node, 'stroke-dasharray', '1');
          style(node, 'stroke-dashoffset', String(1 - fraction));
          style(node, 'opacity', fraction > 0 ? computed.opacity || '1' : '0');
          style(node, 'marker-start', 'none'); style(node, 'marker-end', 'none');
          style(node, 'transition', 'none');
          if ((!computed.stroke || computed.stroke === 'none' || Number.parseFloat(computed.strokeWidth) === 0)
            && computed.fill && computed.fill !== 'none') {
            style(node, 'stroke', computed.fill); style(node, 'stroke-width', '2.6');
          }
          const fillOpacity = Number.parseFloat(computed.fillOpacity);
          style(node, 'fill-opacity', String(drawingFraction(fraction * 2 - 1) * (Number.isFinite(fillOpacity) ? fillOpacity : 1)));
        });
        if (text) {
          style(text, 'mask-image', textMask(text, lines, value));
          style(text, 'mask-repeat', 'no-repeat');
        }
        if (!paths.length) style(native, 'mask-image', `linear-gradient(to right,#000 ${value * 100}%,transparent ${value * 100}%)`);
      } else if (element.type === 'text' && text) {
        style(text, 'mask-image', textMask(text, lines, value));
        style(text, 'mask-repeat', 'no-repeat');
      } else if (element.type === 'code') {
        const body = native.querySelector<HTMLElement>('.overflow-auto > div');
        const rows = [...body?.children ?? []] as HTMLElement[];
        const count = changedCodeRows.filter(Boolean).length;
        let index = 0;
        for (const [line, row] of rows.entries()) if (changedCodeRows[line]) {
          const fraction = part(value, index++, count);
          style(row, 'mask-image', `linear-gradient(to right,#000 ${fraction * 100}%,transparent ${fraction * 100}%)`);
        }
      } else style(native, 'mask-image', `linear-gradient(to right,#000 ${value * 100}%,transparent ${value * 100}%)`);
    };
    drawRef.current = draw;
    const measure = () => { if (text) lines = measureDrawingTextLines(text); draw(); };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(native);
    if (text) observer?.observe(text);
    native.addEventListener('load', measure, true);
    document.fonts?.addEventListener('loadingdone', measure);
    let active = true;
    void document.fonts?.ready.then(() => { if (active) measure(); });
    draw();
    return () => {
      active = false; observer?.disconnect(); native.removeEventListener('load', measure, true);
      document.fonts?.removeEventListener('loadingdone', measure); reset(); drawRef.current = () => {};
    };
  }, [element, previousCode, reduced, vector, demonstration]);
  useLayoutEffect(() => { progressRef.current = progress; drawRef.current(); }, [progress]);

  return <>
    <div ref={nativeRef} data-whiteboard-drawing-native="true"
      data-whiteboard-drawing-progress={reduced ? 1 : drawingFraction(progress)}
      data-whiteboard-drawing-state={reduced || drawingFraction(progress) >= 1 ? 'complete' : 'drawing'}
      data-whiteboard-drawing-mode={demonstration ? 'demonstration' : element.type === 'text' ? 'text-lines' : element.type === 'code' ? 'code-lines'
        : element.type === 'line' || element.type === 'shape' || element.type === 'image' && vector ? 'paths' : 'scan'}
      style={{ display: 'contents' }}>{children}</div>
    {element.type === 'image' && demonstration && <div
      aria-hidden="true" style={{ position: 'absolute', left: element.left, top: element.top, width: element.width, height: element.height,
        transform: `rotate(${element.rotate}deg)`, pointerEvents: 'none' }}>
      <WhiteboardDemonstration markup={demonstration} progress={reduced ? 1 : progress} />
    </div>}
    {element.type === 'image' && vector && !reduced && drawingFraction(progress) < 1 && <div
      ref={vectorRef} data-whiteboard-vector-drawing="true" aria-hidden="true"
      style={{ position: 'absolute', left: element.left, top: element.top, width: element.width, height: element.height,
        transform: `rotate(${element.rotate}deg)`, pointerEvents: 'none' }} dangerouslySetInnerHTML={{ __html: vector }} />}
  </>;
}
