import type { VisualTargetSelector } from '@openmaic/dsl';
import { isImageRegionVisualTargetSelector } from '@openmaic/dsl';
import type { PercentageGeometry } from './geometry';

export interface VisualTarget {
  elementId: string;
  /** One spotlight spanning these explicit page elements; first id is elementId. */
  targetElementIds?: string[];
  selector?: VisualTargetSelector;
}

/** DOM target resolved inside one slide root. */
export interface ResolvedVisualTarget {
  /** Actual element or text-range bounds in viewport coordinates. */
  rect: DOMRect;
  /** Individual rendered line fragments for a quote target. */
  textRects?: DOMRect[];
  /** Separate cutouts when a composite frame would expose unrelated slide content. */
  memberRects?: DOMRect[];
  /** Element whose layout changes can invalidate `rect`. */
  observeElement: HTMLElement;
  /** Every member must be observed for a composite target. */
  observeElements: HTMLElement[];
}

export interface ResolveVisualTargetGeometryOptions {
  /** Use the first rendered quote fragment so a pointer never lands between lines. */
  quoteRect?: 'bounds' | 'first-fragment';
}

const ELEMENT_ID_ATTRIBUTE = 'data-slide-element-id';
const CELL_ID_ATTRIBUTE = 'data-slide-cell-id';
const ROW_INDEX_ATTRIBUTE = 'data-slide-row-index';

function findByDataAttribute(
  root: HTMLElement,
  attribute: string,
  value: string,
): HTMLElement | null {
  for (const candidate of root.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
    if (candidate.getAttribute(attribute) === value) return candidate;
  }
  return null;
}

/** Mirror the authored plain-text line breaks while retaining offsets into DOM text nodes. */
function findQuoteRanges(scope: HTMLElement, quote: string, occurrence: number): Range[] {
  if (!quote || !Number.isInteger(occurrence) || occurrence < 0) return [];
  const document = scope.ownerDocument;
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  const needle = quote.replaceAll('\u00a0', ' ');
  // Previously saved single-line selectors could span adjacent paragraphs without a separator.
  const includeBreaks = needle.includes('\n');
  let text = '';
  function visit(node: Node) {
    if (node.nodeType === 3) {
      const value = node as Text;
      const start = text.length;
      text += value.data.replaceAll('\u00a0', ' ');
      nodes.push({ node: value, start, end: text.length });
      return;
    }
    for (const child of node.childNodes) visit(child);
    if (includeBreaks && /^(?:BR|P|DIV|LI|H[1-6]|TR|TD|TH)$/.test(node.nodeName)) {
      text += '\n';
    }
  }
  visit(scope);

  let matchStart = -1;
  let fromIndex = 0;
  for (let index = 0; index <= occurrence; index += 1) {
    matchStart = text.indexOf(needle, fromIndex);
    if (matchStart < 0) return [];
    fromIndex = matchStart + needle.length;
  }

  const matchEnd = matchStart + needle.length;
  return nodes.filter(({ start, end }) => end > matchStart && start < matchEnd && end > start)
    .map(({ node, start, end }) => {
      const range = document.createRange();
      range.setStart(node, Math.max(0, matchStart - start));
      range.setEnd(node, Math.min(end, matchEnd) - start);
      return range;
    });
}

function unionRects(rects: DOMRect[]): DOMRect | null {
  if (!rects.length) return null;
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

/** Inline markup can split one visual line into several overlapping Range rects. */
function mergeLineRects(rects: DOMRect[], vertical: boolean): DOMRect[] {
  const lines: DOMRect[] = [];
  for (const rect of rects) {
    const index = lines.findIndex((line) => {
      const overlap = vertical
        ? Math.min(line.right, rect.right) - Math.max(line.left, rect.left)
        : Math.min(line.bottom, rect.bottom) - Math.max(line.top, rect.top);
      const extent = vertical ? Math.min(line.width, rect.width) : Math.min(line.height, rect.height);
      return overlap >= extent * 0.5;
    });
    if (index === -1) lines.push(rect);
    else lines[index] = unionRects([lines[index]!, rect])!;
  }
  return lines;
}

function getRangeRects(range: Range): DOMRect[] {
  return typeof range.getClientRects === 'function'
    ? Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
    : [];
}

/** Select text nodes individually so full-width paragraph boxes and padding are excluded. */
function getWholeTextRect(scope: HTMLElement): DOMRect | null {
  const document = scope.ownerDocument;
  const walker = document.createTreeWalker(scope, 4 /* NodeFilter.SHOW_TEXT */);
  const rects: DOMRect[] = [];
  let current: Node | null;
  while ((current = walker.nextNode())) {
    if (!current.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(current);
    rects.push(...getRangeRects(range));
  }
  return unionRects(rects);
}

/** Four native canvas pixels on every side, independent of the displayed slide scale. */
export function padSpotlightGeometry(
  geometry: PercentageGeometry,
  canvasWidth = 1000,
  canvasHeight = 562.5,
): PercentageGeometry {
  const padX = (4 / canvasWidth) * 100;
  const padY = (4 / canvasHeight) * 100;
  return {
    ...geometry,
    x: geometry.x - padX,
    y: geometry.y - padY,
    w: geometry.w + padX * 2,
    h: geometry.h + padY * 2,
  };
}

export function visualTargetRectToPercentageGeometry(
  rootRect: DOMRect,
  targetRect: DOMRect,
): PercentageGeometry | null {
  if (
    rootRect.width <= 0
    || rootRect.height <= 0
    || targetRect.width <= 0
    || targetRect.height <= 0
  ) {
    return null;
  }

  const x = ((targetRect.left - rootRect.left) / rootRect.width) * 100;
  const y = ((targetRect.top - rootRect.top) / rootRect.height) * 100;
  const w = (targetRect.width / rootRect.width) * 100;
  const h = (targetRect.height / rootRect.height) * 100;
  if (![x, y, w, h].every(Number.isFinite)) return null;

  return { x, y, w, h, centerX: x + w / 2, centerY: y + h / 2 };
}

/** Keep adjacent labels together. Split a composite only when its empty span
 * contains the center of another teaching element outside all requested members. */
function compositeIncludesOtherContent(root: HTMLElement, ids: string[], bounds: DOMRect, members: DOMRect[]): boolean {
  const containsCenter = (container: DOMRect, x: number, y: number) =>
    x > container.left && x < container.right && y > container.top && y < container.bottom;
  for (const element of root.querySelectorAll<HTMLElement>('[data-slide-element-id]')) {
    const id = element.getAttribute(ELEMENT_ID_ATTRIBUTE)!;
    if (ids.includes(id)) continue;
    const type = element.getAttribute('data-slide-element-type');
    // A background, border or unlabelled connector is not a separate teaching target.
    if (type === 'line' || (type === 'shape' && !element.textContent?.trim())) continue;
    const rect = resolveElementVisualTarget(element, { elementId: id })?.rect;
    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    if (containsCenter(bounds, x, y) && !members.some((member) => containsCenter(member, x, y))) return true;
  }
  return false;
}

/**
 * Resolve an effect target strictly inside one rendered slide root.
 * Fine-grained selectors intentionally return `null` when stale or invalid;
 * callers must not fall back to the enclosing element because that produces a
 * confident-looking cue for the wrong content.
 */
export function resolveVisualTarget(
  root: HTMLElement,
  target: VisualTarget,
): ResolvedVisualTarget | null {
  if (target.targetElementIds !== undefined) {
    const ids = target.targetElementIds;
    if (
      target.selector || ids.length < 2 || ids[0] !== target.elementId
      || ids.some((id) => !id) || new Set(ids).size !== ids.length
    ) return null;
    const members = ids.map((elementId) => resolveVisualTarget(root, { elementId }));
    if (members.some((member) => !member || member.rect.width <= 0 || member.rect.height <= 0)) return null;
    const resolved = members as ResolvedVisualTarget[];
    const memberRects = resolved.map((member) => member.rect);
    const rect = unionRects(memberRects);
    if (!rect) return null;
    return {
      rect,
      ...(compositeIncludesOtherContent(root, ids, rect, memberRects) ? { memberRects } : {}),
      observeElement: resolved[0]!.observeElement,
      observeElements: resolved.flatMap((member) => member.observeElements),
    };
  }

  const element = findByDataAttribute(root, ELEMENT_ID_ATTRIBUTE, target.elementId);
  return element ? resolveElementVisualTarget(element, target) : null;
}

function resolveElementVisualTarget(element: HTMLElement, target: VisualTarget): ResolvedVisualTarget | null {
  if (target.selector && 'imageRegion' in target.selector) {
    if (element.getAttribute('data-slide-element-type') !== 'image'
      || !isImageRegionVisualTargetSelector(target.selector)) return null;
    // The image viewport is the displayed rectangle; the inner img may be larger
    // after crop and must not define the authored normalized coordinate system.
    const viewport = element.querySelector<HTMLElement>('[data-slide-image-viewport]');
    if (!viewport) return null;
    const image = viewport.getBoundingClientRect();
    if (image.width <= 0 || image.height <= 0) return null;
    const region = target.selector.imageRegion;
    return {
      rect: new DOMRect(image.left + image.width * region.x, image.top + image.height * region.y,
        image.width * region.width, image.height * region.height),
      observeElement: viewport,
      observeElements: [viewport],
    };
  }

  let targetElement: HTMLElement;
  if (target.selector && 'cellId' in target.selector) {
    const cell = findByDataAttribute(element, CELL_ID_ATTRIBUTE, target.selector.cellId);
    if (!cell) return null;
    targetElement = cell;
  } else if (target.selector && 'rowIndex' in target.selector) {
    const row = findByDataAttribute(
      element,
      ROW_INDEX_ATTRIBUTE,
      String(target.selector.rowIndex),
    );
    if (!row) return null;
    targetElement = row;
  } else {
    targetElement = (element.getAttribute('data-slide-element-type') === 'image'
      ? element.querySelector<HTMLElement>('[data-slide-image-viewport]') : null)
      ?? element.querySelector<HTMLElement>('.element-content') ?? element;
  }

  if (target.selector?.quote !== undefined) {
    const quoteScope = targetElement;
    const ranges = findQuoteRanges(
      quoteScope,
      target.selector.quote,
      target.selector.occurrence ?? 0,
    );
    if (!ranges.length) return null;
    const vertical = getComputedStyle(quoteScope).writingMode.startsWith('vertical');
    const textRects = mergeLineRects(ranges.flatMap(getRangeRects), vertical);
    // Measuring each selected text node excludes the full-width paragraph boxes
    // browsers include when a Range spans several code lines.
    const rect = unionRects(ranges.map((range) => range.getBoundingClientRect()));
    if (!rect) return null;
    return {
      rect,
      textRects,
      observeElement: quoteScope,
      observeElements: [quoteScope],
    };
  }

  // The formula's allocated box may be much larger than its aligned KaTeX
  // content. Measure the visible formula, excluding its hidden MathML copy.
  if (!target.selector && element.getAttribute('data-slide-element-type') === 'latex') {
    const formula = targetElement.querySelector<HTMLElement>('.katex-html');
    const path = targetElement.querySelector<SVGPathElement>('svg > g > path');
    const rect = (formula ?? path)?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      return { rect, observeElement: targetElement, observeElements: [targetElement, ...(formula ? [formula] : [])] };
    }
  }

  // Lines may have a zero-height wrapper (horizontal paths). Measure their
  // rendered path and stroke rather than falling back to a full-slide wrapper.
  const line = !target.selector
    ? element.querySelector<SVGPathElement>('.base-element-line svg > path') : null;
  if (line) {
    const bounds = line.getBoundingClientRect();
    if (bounds.width <= 0 && bounds.height <= 0) return null;
    const matrix = line.getScreenCTM?.();
    const stroke = Number.parseFloat(line.getAttribute('stroke-width') ?? '1') || 1;
    const hasMarker = [line.getAttribute('marker-start'), line.getAttribute('marker-end')]
      .some((value) => value && value !== 'none');
    const extent = hasMarker ? Math.max(2, stroke) * 2.2 : stroke / 2;
    const padX = extent * (matrix ? Math.abs(matrix.a) + Math.abs(matrix.c) : 1);
    const padY = extent * (matrix ? Math.abs(matrix.b) + Math.abs(matrix.d) : 1);
    return {
      rect: new DOMRect(bounds.left - padX, bounds.top - padY, bounds.width + padX * 2, bounds.height + padY * 2),
      observeElement: targetElement,
      observeElements: [targetElement],
    };
  }

  // Shapes retain their complete visual bounds. Standalone text uses only its
  // actual glyph ranges, even when its declared height is smaller than its text.
  const textScope = !target.selector && targetElement.closest('.base-element-text, .editable-element-text')
    ? targetElement.querySelector<HTMLElement>('.text')
    : null;
  const rect = textScope ? getWholeTextRect(textScope) : targetElement.getBoundingClientRect();
  return rect ? { rect, observeElement: targetElement, observeElements: [targetElement] } : null;
}

/** Convert a resolved DOM target to the renderer's percentage coordinate system. */
export function resolveVisualTargetGeometry(
  root: HTMLElement,
  target: VisualTarget,
  options: ResolveVisualTargetGeometryOptions = {},
): PercentageGeometry | null {
  const resolved = resolveVisualTarget(root, target);
  if (!resolved) return null;
  const targetRect = options.quoteRect === 'first-fragment'
    ? (resolved.textRects?.[0] ?? resolved.rect)
    : resolved.rect;
  return visualTargetRectToPercentageGeometry(root.getBoundingClientRect(), targetRect);
}

export function visualTargetKey(target: VisualTarget): string {
  if (target.targetElementIds !== undefined) {
    return `${target.elementId}:elements:${JSON.stringify(target.targetElementIds)}`;
  }
  const selector = target.selector;
  if (!selector) return target.elementId;
  if ('imageRegion' in selector) {
    const { x, y, width, height } = selector.imageRegion;
    return `${target.elementId}:image:${x}:${y}:${width}:${height}`;
  }
  if ('cellId' in selector) {
    const quoteKey = selector.quote === undefined
      ? ''
      : `:quote:${selector.occurrence ?? 0}:${selector.quote}`;
    return `${target.elementId}:cell:${selector.cellId}${quoteKey}`;
  }
  if ('rowIndex' in selector) {
    const quoteKey = selector.quote === undefined
      ? ''
      : `:quote:${selector.occurrence ?? 0}:${selector.quote}`;
    return `${target.elementId}:row:${selector.rowIndex}${quoteKey}`;
  }
  return `${target.elementId}:quote:${selector.occurrence ?? 0}:${selector.quote}`;
}
