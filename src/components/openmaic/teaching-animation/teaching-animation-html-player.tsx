'use client';

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import { allowFormulaLineBreaks } from './formula-line-breaks';
// Chromium does not register @font-face rules from the shadow stylesheet.
// Register the pinned package fonts in the document as well: missing private
// glyphs can otherwise turn a visible nonzero condition into an equality.
import 'katex/dist/katex.min.css';
import { recordTeachingAnimationLayout, teachingAnimationLayoutEnvironment } from '@openmaic/lib/teaching-animation/layout-receipt';
import type { TeachingAnimationCursor } from '@openmaic/lib/teaching-animation/types';
import { compileTeachingAnimationHtmlScene, sampleTeachingAnimationNodeStates } from '@openmaic/lib/teaching-animation/html-scene';
import type { SampledAnimationNodeState } from '@openmaic/lib/teaching-animation/html-scene';

const hostCss = `:host{display:block;width:100%;height:100%;min-width:0;min-height:0;color:#243446;background:#fcfbf8;font-family:'Noto Sans SC',sans-serif;font-size:24px;line-height:1.4}*{box-sizing:border-box}h1,h2,h3,h4,p,pre,ul,ol{margin:0}h1,h2,h3,h4{font-size:32px;line-height:1.3}pre,code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:inherit}pre{white-space:pre-wrap;overflow-wrap:anywhere}svg{display:block;max-width:100%;height:auto}table{border-collapse:collapse}td,th{padding:8px 12px;text-align:left}.animation-document{container-type:inline-size;width:100%;min-height:100%;padding:24px;font-size:24px;line-height:1.4;overflow-wrap:anywhere}.katex-display{margin:0;text-align:inherit}.katex-display>.katex{text-align:inherit}[data-animation-wrap-math]>.katex-display>.katex,[data-animation-wrap-math] .katex-html{white-space:normal}[data-animation-wrap-math] .animation-math-text-run{width:auto;max-width:100%;white-space:normal}[data-node]{transition:none!important;animation:none!important}[data-animation-emphasis="true"]{outline:3px solid #c88a25;outline-offset:5px;border-radius:4px}`;

export type TeachingAnimationTextBounds = { nodeId: string; text: string; left: number; top: number; right: number; bottom: number; precision: 'ink' | 'line-box' };
type MeasuredTeachingText = TeachingAnimationTextBounds & { formula?: HTMLElement };
type CopyMotion = { nodeId: string; fromNodeId: string; sameSourceText: boolean };
/** Boxes below come only from visible text leaves, never panel backgrounds.
 * Range-only evidence is explicitly a possible collision, not glyph proof. */
export function teachingAnimationCopyTextIssues(texts: readonly TeachingAnimationTextBounds[], motions: readonly CopyMotion[]): string[] {
  const issues = new Set<string>();
  for (const motion of motions) for (const moving of texts.filter((text) => text.nodeId === motion.nodeId)) for (const other of texts) {
    if (other.nodeId === motion.nodeId || other.nodeId === motion.fromNodeId && motion.sameSourceText) continue;
    if (Math.min(moving.right, other.right) - Math.max(moving.left, other.left) <= 1
      || Math.min(moving.bottom, other.bottom) - Math.max(moving.top, other.top) <= 1) continue;
    const evidence = moving.precision === 'ink' && other.precision === 'ink' ? '可视字形重叠' : '文字布局边界相交，需复核实际字形';
    issues.add(`复制节点“${motion.nodeId}”从“${motion.fromNodeId}”移动时与已显示文字“${other.nodeId}”${evidence}；须保留原对象并安排安全转运区域或错开教学阶段`);
  }
  return [...issues];
}

let inkContext: CanvasRenderingContext2D | null | undefined;
/** Passive ARIA changes the accessibility tree, never the painted result.
 * Controlled nodes carry real opacity/visibility styles; inspect those and
 * their ancestors so decorative SVG labels cannot hide visual diagnostics. */
export function isTeachingAnimationNodePainted(node: Element, boundary?: Element): boolean {
  let current: Element | null = node;
  while (current && current !== boundary) {
    const style = getComputedStyle(current);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
      || Number(style.opacity || 1) <= 0.01) return false;
    current = current.parentElement;
  }
  return true;
}

function visibleTeachingTextBounds(scene: HTMLElement): MeasuredTeachingText[] {
  const texts: MeasuredTeachingText[] = [];
  if (inkContext === undefined && typeof CanvasRenderingContext2D !== 'undefined') inkContext = document.createElement('canvas').getContext('2d');
  const walker = document.createTreeWalker(scene, NodeFilter.SHOW_TEXT);
  let leaf: Node | null;
  while ((leaf = walker.nextNode())) {
    const raw = leaf.textContent ?? ''; if (!raw.trim()) continue;
    const parent = leaf.parentElement; const owner = parent?.closest<HTMLElement>('[data-node]');
    if (!parent || !owner || parent.closest('.katex-mathml') || parent.closest('svg')) continue;
    if (!isTeachingAnimationNodePainted(parent, scene)) continue;
    const range = document.createRange();
    const start = raw.search(/\S/), end = raw.length - (raw.match(/\s*$/)?.[0].length ?? 0);
    range.setStart(leaf, start); range.setEnd(leaf, end);
    if (typeof range.getClientRects !== 'function') continue;
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    const text = raw.slice(start, end); const style = getComputedStyle(parent);
    for (const rect of rects) {
      let bounds = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }; let precision: 'ink' | 'line-box' = 'line-box';
      if (inkContext && rects.length === 1 && !text.includes('\n')) {
        inkContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        inkContext.textAlign = 'left'; inkContext.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
        const metric = inkContext.measureText(text); const fontHeight = metric.fontBoundingBoxAscent + metric.fontBoundingBoxDescent;
        if (Number.isFinite(fontHeight) && fontHeight > 0 && Number.isFinite(metric.actualBoundingBoxAscent)
          && Math.abs(metric.width - rect.width) <= Math.max(2, rect.width * 0.05)) {
          const baseline = rect.top + (rect.height - fontHeight) / 2 + metric.fontBoundingBoxAscent;
          bounds = { left: rect.left - metric.actualBoundingBoxLeft, right: rect.left + metric.actualBoundingBoxRight,
            top: baseline - metric.actualBoundingBoxAscent, bottom: baseline + metric.actualBoundingBoxDescent }; precision = 'ink';
        }
      }
      const formula = parent.closest<HTMLElement>('[data-math]');
      texts.push({ nodeId: owner.getAttribute('data-node')!, text, ...bounds, precision, ...(formula ? { formula } : {}) });
    }
  }
  return texts;
}

/** Real DOM measurements remain diagnostics. Overflow must never silently
 * shrink the explanation, discard a value, or mark an unreadable frame good. */
export function measureTeachingAnimationHtmlScene(root: ShadowRoot): string[] {
  const scene = root.querySelector<HTMLElement>('[data-animation-scene]');
  if (!scene || !scene.getBoundingClientRect().width) return [];
  const viewport = root.host.getBoundingClientRect(); const issues = new Set<string>();
  const formulaLabels = new Map<HTMLElement, string>(); const formulaCounts = new Map<string, number>();
  const formulaBoxes = new Map<HTMLElement, DOMRect>();
  for (const formula of scene.querySelectorAll<HTMLElement>('[data-math]')) {
    const owner = formula.closest<HTMLElement>('[data-node]'); if (!owner) continue;
    const id = owner.getAttribute('data-node')!;
    if (formula === owner) { formulaLabels.set(formula, id); continue; }
    const index = (formulaCounts.get(id) ?? 0) + 1; formulaCounts.set(id, index);
    formulaLabels.set(formula, `${id}（子公式${index}）`);
    if (!isTeachingAnimationNodePainted(formula, scene)) continue;
    const bounds = formula.getBoundingClientRect(); formulaBoxes.set(formula, bounds);
    if (bounds.left < viewport.left - 1 || bounds.right > viewport.right + 1 || bounds.top < viewport.top - 1 || bounds.bottom > viewport.bottom + 1)
      issues.add(`公式“${formulaLabels.get(formula)}”超出当前显示区域，需重新编排完整教学阶段`);
    if (formula.hasAttribute('data-animation-formula-error') || formula.querySelector('.katex-error'))
      issues.add(`公式“${formulaLabels.get(formula)}”无法排版`);
  }
  for (const node of scene.querySelectorAll<HTMLElement>('[data-node]')) {
    if (!isTeachingAnimationNodePainted(node, scene)) continue;
    const id = node.getAttribute('data-node'); const bounds = node.getBoundingClientRect();
    if (bounds.left < viewport.left - 1 || bounds.right > viewport.right + 1 || bounds.top < viewport.top - 1 || bounds.bottom > viewport.bottom + 1)
      issues.add(`教学节点“${id}”超出当前显示区域，需重新编排完整教学阶段`);
    if (!(node instanceof SVGElement) && parseFloat(getComputedStyle(node).fontSize) < 24)
      issues.add(`教学节点“${id}”正文小于24px`);
    if (node.hasAttribute('data-math') && (node.hasAttribute('data-animation-formula-error') || node.querySelector('.katex-error'))) issues.add(`公式“${id}”无法排版`);
  }
  const texts = visibleTeachingTextBounds(scene);
  const normalizedText = (node: Element | null) => (node?.getAttribute('data-math') ?? node?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const motions = [...scene.querySelectorAll<HTMLElement>('[data-animation-from-node]')].map((node) => {
    const fromNodeId = node.getAttribute('data-animation-from-node')!;
    return { nodeId: node.getAttribute('data-node')!, fromNodeId,
      sameSourceText: normalizedText(node) === normalizedText(scene.querySelector(`[data-node="${fromNodeId}"]`)) };
  });
  teachingAnimationCopyTextIssues(texts, motions).forEach((issue) => issues.add(issue));
  for (const text of texts) {
    const owner = scene.querySelector<HTMLElement>(`[data-node="${text.nodeId}"]`)!; const bounds = owner.getBoundingClientRect();
    const outside = (area: DOMRect) => text.left < area.left - 1 || text.right > area.right + 1 || text.top < area.top - 1 || text.bottom > area.bottom + 1;
    const evidence = text.precision === 'ink' ? '可视字形' : '文字布局边界（需复核实际字形）';
    if (outside(viewport)) issues.add(`教学节点“${text.nodeId}”的${evidence}超出当前显示区域`);
    if (owner.hasAttribute('data-math') && outside(bounds)) issues.add(`公式“${text.nodeId}”的${evidence}超出自身排版区域，须检查分式、上下标和相邻公式`);
    if (text.formula && text.formula !== owner) {
      const formulaBounds = formulaBoxes.get(text.formula) ?? text.formula.getBoundingClientRect();
      if (outside(formulaBounds)) issues.add(`公式“${formulaLabels.get(text.formula) ?? text.nodeId}”的${evidence}超出自身排版区域，须检查分式、上下标和相邻公式`);
    }
  }
  return [...issues];
}

/** Unroll the original alternating pattern through the revealed length, then
 * end with a gap longer than the path. Keeping its original phase preserves
 * positive/negative offsets and odd SVG patterns without masks or clones. */
function revealedDashPattern(value: string, offset: number, length: number, draw: number): { array: string; offset: number } | undefined {
  const parsed = value.trim().split(/[\s,]+/).map((part) => /^\d*\.?\d+(?:e[+-]?\d+)?(?:px)?$/i.test(part) ? parseFloat(part) : NaN);
  if (!parsed.length || parsed.some((part) => !Number.isFinite(part) || part < 0) || !Number.isFinite(length) || length <= 0) return;
  const pattern = parsed.length % 2 ? [...parsed, ...parsed] : parsed;
  const period = pattern.reduce((sum, part) => sum + part, 0); if (!period) return;
  const phase = ((offset % period) + period) % period;
  const cutoff = phase + length * draw; const result: number[] = [];
  let cursor = 0;
  while (cutoff - cursor > 1e-9) {
    // A malformed or subpixel-dense vector must not allocate unbounded CSS.
    if (result.length >= 32768) return;
    const part = Math.min(pattern[result.length % pattern.length], cutoff - cursor);
    result.push(part / length); cursor += part;
  }
  if (!result.length) result.push(0);
  if (result.length % 2) result.push(2); else result[result.length - 1] += 2;
  return { array: result.join(' '), offset: phase / length };
}

function applyVectorDraw(node: Element, draw: number) {
  const shapes = [...(node.matches('path,line,polyline,polygon,circle,ellipse,rect') ? [node] : []), ...node.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect')];
  for (const shape of shapes) {
    if (shape.closest('defs,clipPath') || !(shape instanceof SVGElement)) continue;
    // Always read the original computed presentation, not the temporary
    // normalized dash pattern left by a paused or backwards media frame.
    shape.removeAttribute('pathLength'); shape.style.removeProperty('stroke-dasharray'); shape.style.removeProperty('stroke-dashoffset');
    shape.style.removeProperty('fill-opacity');
    if (draw >= 0.999) continue;
    const computed = getComputedStyle(shape);
    const originalDash = computed.strokeDasharray || shape.closest('[stroke-dasharray]')?.getAttribute('stroke-dasharray') || 'none';
    const originalOffset = parseFloat(computed.strokeDashoffset || shape.closest('[stroke-dashoffset]')?.getAttribute('stroke-dashoffset') || '0');
    const geometry = shape as SVGGeometryElement;
    let pattern: ReturnType<typeof revealedDashPattern>;
    if (originalDash !== 'none' && typeof geometry.getTotalLength === 'function') {
      try { pattern = revealedDashPattern(originalDash, Number.isFinite(originalOffset) ? originalOffset : 0, geometry.getTotalLength(), draw); }
      catch { /* Invalid geometry retains the existing simple reveal fallback. */ }
    }
    const authored = computed.fillOpacity || shape.closest('[fill-opacity]')?.getAttribute('fill-opacity') || '1';
    const value = parseFloat(authored) / (authored.endsWith('%') ? 100 : 1);
    shape.setAttribute('pathLength', '1'); shape.style.strokeDasharray = pattern?.array ?? '1'; shape.style.strokeDashoffset = String(pattern?.offset ?? 1 - draw);
    shape.style.fillOpacity = String((Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1) * draw);
  }
}

/** A semantic drawing may contain several independently revealed nodes. Only
 * an authored draw action owns its strokes: a child's default completed state
 * must not erase its parent's drawing, while an explicit child action wins.
 * Resolve every shape from the absolute frame so seeks also clear old owners. */
function applyAuthoredVectorDraw(scene: Element, states: ReadonlyMap<string, SampledAnimationNodeState>, owners: ReadonlySet<string>) {
  for (const shape of scene.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect')) {
    if (!(shape instanceof SVGElement) || shape.closest('defs,clipPath')) continue;
    let current: Element | null = shape; let draw = 1;
    while (current && current !== scene) {
      const id = current.getAttribute('data-node');
      if (id && owners.has(id) && states.has(id)) { draw = states.get(id)!.draw ?? 1; break; }
      current = current.parentElement;
    }
    applyVectorDraw(shape, draw);
  }
}

/** SVG transforms use parent coordinates, while pop is a small screen-pixel
 * arrival. Invert the parent's linear screen transform so nested scale/rotate
 * cannot change its size or direction. Prefixing preserves authored geometry,
 * path motion and pivot rotation; the next absolute frame resets it. */
function applySvgPop(node: SVGElement, offsetY: number) {
  const parent = node.parentElement as unknown as SVGGraphicsElement | null;
  const matrix = parent?.getScreenCTM?.();
  let x = 0, y = offsetY;
  if (matrix) {
    const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
    if (Number.isFinite(determinant) && Math.abs(determinant) > 1e-12) {
      x = -matrix.c * offsetY / determinant; y = matrix.a * offsetY / determinant;
    }
  }
  node.setAttribute('transform', `translate(${x} ${y}) ${node.getAttribute('transform') ?? ''}`.trim());
}

/** A large semantic panel is not the ink it contains. Wrap only its original
 * text leaves, retaining every character and normal inline layout; KaTeX owns
 * its own internal tree and is highlighted at its actual inline math box. */
function prepareTextInk(scene: HTMLElement) {
  const walker = document.createTreeWalker(scene, NodeFilter.SHOW_TEXT); const leaves: Text[] = [];
  let leaf: Node | null;
  while ((leaf = walker.nextNode())) if (leaf.textContent?.trim() && leaf.parentElement?.closest('[data-node]')
    && !leaf.parentElement.closest('svg,[data-math],.katex')) leaves.push(leaf as Text);
  for (const text of leaves) {
    const ink = document.createElement('span'); ink.setAttribute('data-animation-ink', 'true');
    // The wrapper must not acquire model rules aimed at authored spans.
    // Unset keeps inherited typography and whitespace, with inline layout.
    ink.style.setProperty('all', 'unset', 'important');
    text.replaceWith(ink); ink.appendChild(text);
  }
}

/** Compute from the absolute frame, including every controlled ancestor.
 * Parent and child highlights never accumulate, leak to future content or
 * erase each other according to DOM iteration order. */
function applyTextHighlights(scene: Element, states: ReadonlyMap<string, SampledAnimationNodeState>) {
  for (const ink of scene.querySelectorAll<HTMLElement>('[data-animation-ink],.katex')) {
    let current: Element | null = ink; let highlight = 0; let shown = true;
    while (current && current !== scene) {
      const id = current.getAttribute('data-node'); const state = id ? states.get(id) : undefined;
      if (id && (!state || state.visible === false || state.opacity <= 0)) shown = false;
      highlight = Math.max(highlight, state?.highlight ?? 0); current = current.parentElement;
    }
    highlight = shown ? highlight : 0;
    ink.setAttribute('data-animation-ink-highlight', String(highlight));
    if (highlight) ink.style.setProperty('background-color', `rgba(200,138,37,${highlight * 0.22})`, 'important');
    else ink.style.removeProperty('background-color');
  }
}

/** React owns the scene lifetime; the existing audio cursor owns every state.
 * Passive model HTML/CSS lives in a shadow root, with no script or clock. */
export function TeachingAnimationHtmlPlayer({ resource, beatIndex, progress, eventDurationMs, measurementRevision }: TeachingAnimationCursor & { measurementRevision?: number }) {
  const host = useRef<HTMLDivElement>(null); const root = useRef<ShadowRoot | null>(null);
  const originalGeometry = useRef(new Map<Element, Record<string, string | null>>());
  const [layoutRevision, setLayoutRevision] = useState(0);
  const layoutCache = useRef<{ key: string; bounds: Map<string, DOMRect> } | null>(null);
  const diagnosticCache = useRef(new Map<string, string[]>());
  const scene = useMemo(() => compileTeachingAnimationHtmlScene(resource.scene), [resource.scene]);
  const states = useMemo(() => sampleTeachingAnimationNodeStates(resource, beatIndex, progress, eventDurationMs), [resource, beatIndex, progress, eventDurationMs]);
  useLayoutEffect(() => {
    if (!host.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setLayoutRevision((revision) => revision + 1));
    const invalidate = () => setLayoutRevision((revision) => revision + 1);
    const observed = host.current; observer.observe(observed);
    observed.addEventListener('scroll', invalidate, { passive: true });
    document.fonts?.addEventListener('loadingdone', invalidate);
    window.addEventListener('resize', invalidate);
    return () => { observer.disconnect(); observed.removeEventListener('scroll', invalidate); document.fonts?.removeEventListener('loadingdone', invalidate); window.removeEventListener('resize', invalidate); };
  }, []);
  useLayoutEffect(() => {
    const element = host.current; if (!element || !scene) return;
    layoutCache.current = null; diagnosticCache.current.clear();
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' }); root.current = shadow;
    const base = document.createElement('style'); base.textContent = hostCss;
    const styles = document.createElement('style'); styles.textContent = scene.css;
    const content = document.createElement('div'); content.className = 'animation-document'; content.setAttribute('data-animation-scene', 'html');
    content.setAttribute('role', 'img'); content.setAttribute('aria-label', resource.question); content.innerHTML = scene.html;
    // Conceal future content before the subtree enters the document. Model
    // styles cannot override these host-owned visibility/opacity priorities.
    for (const node of content.querySelectorAll<HTMLElement>('[data-node]')) {
      node.style.setProperty('opacity', '0', 'important'); node.style.setProperty('visibility', 'hidden', 'important'); node.setAttribute('aria-hidden', 'true');
    }
    originalGeometry.current = new Map([...content.querySelectorAll('[data-node]')].filter((node) => node instanceof SVGElement)
      .map((node) => [node, Object.fromEntries(['cx', 'cy', 'transform'].map((name) => [name, node.getAttribute(name)]))]));
    shadow.replaceChildren(base, styles, content);
    let active = true;
    if (content.querySelector('[data-math]')) {
      const mathCss = document.createElement('link'); mathCss.rel = 'stylesheet';
      // Global CSS registers the fonts, but formula layout rules still need
      // this local pinned stylesheet inside the shadow root.
      mathCss.href = '/api/openmaic/interactive-runtime/katex/0.18.2/katex.min.css'; shadow.prepend(mathCss);
      mathCss.addEventListener('load', () => { void (document.fonts?.ready ?? Promise.resolve()).then(() => { if (active) setLayoutRevision((revision) => revision + 1); }); });
      for (const node of content.querySelectorAll<HTMLElement>('[data-math]')) {
        try {
          katex.render(node.getAttribute('data-math')!, node, { trust: false, throwOnError: true, strict: 'ignore', maxExpand: 1000, displayMode: true, output: 'htmlAndMathml' });
          allowFormulaLineBreaks(node);
        }
        catch { node.textContent = node.getAttribute('data-math'); node.setAttribute('data-animation-formula-error', 'true'); }
      }
    }
    if (resource.actionPolicy === 'authored-v1') prepareTextInk(content);
    return () => { active = false; shadow.replaceChildren(); root.current = null; };
  }, [scene, resource.question, resource.actionPolicy]);
  useLayoutEffect(() => {
    const shadow = root.current; if (!shadow) return;
    const nodes = [...shadow.querySelectorAll<HTMLElement>('[data-node]')];
    // Measure the authored normal-flow layout before applying this absolute
    // frame. A previous seek's transform must not become the next origin.
    for (const node of nodes) {
      node.style.removeProperty('transform');
      if (node instanceof SVGElement) for (const [name, value] of Object.entries(originalGeometry.current.get(node) ?? {})) {
        if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
      }
    }
    const viewport = shadow.host.getBoundingClientRect();
    const layoutKey = JSON.stringify([layoutRevision, teachingAnimationLayoutEnvironment(shadow)]);
    if (layoutCache.current?.key !== layoutKey || viewport.width <= 0 || viewport.height <= 0) {
      layoutCache.current = { key: layoutKey, bounds: new Map(nodes.map((node) => [node.getAttribute('data-node')!, node.getBoundingClientRect()])) };
      diagnosticCache.current.clear();
    }
    const layout = layoutCache.current.bounds;
    for (const node of nodes) {
      const state = states.get(node.getAttribute('data-node')!); const visible = Boolean(state && state.visible !== false && state.opacity > 0);
      node.style.setProperty('opacity', visible ? String(state!.opacity) : '0', 'important');
      node.style.setProperty('visibility', visible ? 'visible' : 'hidden', 'important');
      node.setAttribute('aria-hidden', String(!visible)); node.setAttribute('data-animation-emphasis', String(Boolean(visible && state?.emphasis)));
      node.setAttribute('data-animation-highlight', String(visible ? state?.highlight ?? 0 : 0));
      if (state?.actionProgress) node.setAttribute('data-animation-actions', JSON.stringify(state.actionProgress)); else node.removeAttribute('data-animation-actions');
      if (state?.draw !== undefined) node.setAttribute('data-animation-draw', String(state.draw)); else node.removeAttribute('data-animation-draw');
      if (visible && state?.highlight) {
        if (node instanceof SVGElement) node.style.setProperty('filter', `drop-shadow(0 0 3px rgba(200,138,37,${state.highlight}))`);
        else if (resource.actionPolicy !== 'authored-v1') node.style.setProperty('box-shadow', `inset 0 -0.15em 0 rgba(200,138,37,${state.highlight * 0.35})`);
      } else { node.style.removeProperty('box-shadow'); node.style.removeProperty('filter'); }
      if (state?.fromNodeId && visible) node.setAttribute('data-animation-from-node', state.fromNodeId); else node.removeAttribute('data-animation-from-node');
      if (node instanceof SVGElement) {
        if (resource.actionPolicy !== 'authored-v1' && state?.draw !== undefined) applyVectorDraw(node, state.draw);
        const svg = node.closest('svg'); const path = state?.trace && svg?.querySelector<SVGPathElement>(`[id="${state.trace.pathId}"]`);
        if (path && typeof path.getTotalLength === 'function' && typeof path.getPointAtLength === 'function') {
          try {
            let point = path.getPointAtLength(path.getTotalLength() * Math.max(0, Math.min(1, state!.traceProgress ?? 0)));
            const pathMatrix = path.getCTM?.(); const parent = node.parentElement as unknown as SVGGraphicsElement;
            const parentMatrix = parent.getCTM?.();
            if (pathMatrix && parentMatrix && typeof svg?.createSVGPoint === 'function') {
              const local = svg.createSVGPoint(); local.x = point.x; local.y = point.y;
              point = local.matrixTransform(pathMatrix).matrixTransform(parentMatrix.inverse());
            }
            if (node.tagName.toLowerCase() === 'circle') { node.setAttribute('cx', String(point.x)); node.setAttribute('cy', String(point.y)); }
            else node.setAttribute('transform', `translate(${point.x} ${point.y}) ${originalGeometry.current.get(node)?.transform ?? ''}`.trim());
          } catch { node.setAttribute('data-animation-path-error', 'true'); }
        }
        if (state?.rotate && (state.rotateOrigin || typeof (node as unknown as SVGGraphicsElement).getBBox === 'function')) {
          try {
            const box = state.rotateOrigin ? undefined : (node as unknown as SVGGraphicsElement).getBBox();
            const center = state.rotateOrigin ?? { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
            const rotation = `rotate(${state.rotate} ${center.x} ${center.y})`;
            node.setAttribute('transform', `${node.getAttribute('transform') ?? ''} ${rotation}`.trim());
          } catch { node.setAttribute('data-animation-rotation-error', 'true'); }
        }
        node.setAttribute('data-animation-rotation', String(state?.rotate ?? 0));
        if (state?.offsetY) applySvgPop(node, state.offsetY);
      } else {
        let dx = 0, dy = state?.offsetY ?? 0;
        if (state?.fromNodeId) {
          const from = layout.get(state.fromNodeId); const to = layout.get(state.nodeId);
          if (from && to) { const remaining = 1 - (state.motionProgress ?? 1); dx = (from.left - to.left) * remaining; dy += (from.top - to.top) * remaining; }
        }
        if (dx || dy || state?.fromNodeId) node.style.setProperty('transform', `translate(${dx}px, ${dy}px)`, 'important');
      }
    }
    if (resource.actionPolicy === 'authored-v1') {
      const owners = new Set(resource.beats.slice(0, beatIndex + 1).flatMap((beat) => (beat.actions ?? [])
        .filter((action) => action.effect === 'draw').map((action) => action.nodeId)));
      applyAuthoredVectorDraw(shadow.querySelector('[data-animation-scene]')!, states, owners);
      applyTextHighlights(shadow.querySelector('[data-animation-scene]')!, states);
    }
    // Static frames share measured evidence. Moving states retain their own
    // actual-frame measurement; no old resource, font or viewport verdict leaks.
    const frameKey = JSON.stringify([...states].map(([id, state]) => [id, state.visible !== false && state.opacity > 0.01,
      state.fromNodeId, state.motionProgress, state.rotate, state.rotateOrigin, state.trace, state.traceProgress, state.offsetY]));
    let diagnostics = diagnosticCache.current.get(frameKey);
    if (!diagnostics) {
      diagnostics = measureTeachingAnimationHtmlScene(shadow);
      if (diagnosticCache.current.size >= 64) diagnosticCache.current.delete(diagnosticCache.current.keys().next().value!);
      diagnosticCache.current.set(frameKey, diagnostics);
    }
    host.current?.setAttribute('data-animation-layout-issues', JSON.stringify(diagnostics));
    recordTeachingAnimationLayout(shadow, { resource, beatIndex, progress, eventDurationMs }, diagnostics);
  }, [states, scene, layoutRevision, resource, beatIndex, progress, eventDurationMs, measurementRevision]);
  return <div ref={host} className="h-full min-h-0 w-full min-w-0 overflow-auto" data-animation-html-host data-animation-action-policy={resource.actionPolicy} />;
}
