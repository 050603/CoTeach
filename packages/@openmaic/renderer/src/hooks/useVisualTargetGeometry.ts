'use client';

import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';
import type { PercentageGeometry } from '../utils/geometry';
import {
  resolveVisualTarget,
  visualTargetRectToPercentageGeometry,
  type ResolveVisualTargetGeometryOptions,
  type VisualTarget,
} from '../utils/visualTarget';

function sameGeometry(a: PercentageGeometry | null, b: PercentageGeometry | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function sameGeometries(a: PercentageGeometry[], b: PercentageGeometry[]): boolean {
  return a.length === b.length && a.every((geometry, index) => sameGeometry(geometry, b[index] ?? null));
}

function useVisualTargetMeasurements(
  rootRef: RefObject<HTMLElement | null> | undefined,
  target: VisualTarget | undefined,
) {
  const [measurement, setMeasurement] = useState<{
    geometry: PercentageGeometry | null;
    fragments: PercentageGeometry[];
  }>({ geometry: null, fragments: [] });
  const elementId = target?.elementId;
  const targetIds = JSON.stringify(target?.targetElementIds);
  const imageRegion = JSON.stringify(target?.selector && 'imageRegion' in target.selector
    ? target.selector : undefined);
  const cellId = target?.selector && 'cellId' in target.selector ? target.selector.cellId : undefined;
  const rowIndex = target?.selector && 'rowIndex' in target.selector ? target.selector.rowIndex : undefined;
  const quote = target?.selector?.quote;
  const occurrence = target?.selector?.occurrence;

  const measure = useCallback(() => {
    const root = rootRef?.current;
    const selector = imageRegion !== undefined
      ? JSON.parse(imageRegion) as NonNullable<VisualTarget['selector']>
      : cellId !== undefined
      ? { cellId, quote, occurrence }
      : rowIndex !== undefined ? { rowIndex, quote, occurrence }
        : quote !== undefined ? { quote, occurrence } : undefined;
    const resolved = root && elementId ? resolveVisualTarget(root, {
      elementId,
      targetElementIds: targetIds === undefined ? undefined : JSON.parse(targetIds) as string[],
      selector,
    }) : null;
    const rootRect = root?.getBoundingClientRect();
    const geometry = resolved && rootRect
      ? visualTargetRectToPercentageGeometry(rootRect, resolved.rect) : null;
    const rects = resolved?.memberRects ?? (resolved?.textRects?.length ? resolved.textRects : resolved ? [resolved.rect] : []);
    const fragments = rootRect ? rects
      .map((rect) => visualTargetRectToPercentageGeometry(rootRect, rect))
      .filter((rect): rect is PercentageGeometry => rect !== null) : [];
    setMeasurement((previous) => (
      sameGeometry(previous.geometry, geometry) && sameGeometries(previous.fragments, fragments)
        ? previous : { geometry, fragments }
    ));
    return resolved?.observeElements ?? [];
  }, [cellId, elementId, imageRegion, occurrence, quote, rootRef, rowIndex, targetIds]);

  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- measure before paint so cues never flash at their previous target
    const members = measure();
    const root = rootRef?.current;
    if (!root || !elementId) return;
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => { measure(); });
    observer?.observe(root);
    for (const member of members) observer?.observe(member);
    // Target replacement and text/scale changes can leave the canvas size intact.
    const mutations = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver((records) => {
      if (!records.some((record) => record.type !== 'attributes'
        || (record.target instanceof Element && (
          record.target === root || record.target.closest('[data-slide-element-id]')
          || record.target.querySelector('[data-slide-element-id]')
        )))) return;
      for (const member of measure()) observer?.observe(member);
    });
    mutations?.observe(root, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['style', 'class', 'data-slide-element-id', 'data-slide-element-type', 'data-slide-cell-id', 'data-slide-row-index'],
    });
    const remeasure = () => { measure(); };
    window.addEventListener('resize', remeasure);
    const fonts = root.ownerDocument.fonts;
    let cancelled = false;
    void fonts?.ready.then(() => { if (!cancelled) measure(); });
    fonts?.addEventListener?.('loadingdone', remeasure);
    return () => {
      cancelled = true;
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener('resize', remeasure);
      fonts?.removeEventListener?.('loadingdone', remeasure);
    };
  }, [elementId, measure, rootRef]);
  return measurement;
}

export function useVisualTargetGeometry(
  rootRef: RefObject<HTMLElement | null> | undefined,
  target: VisualTarget | undefined,
  options: ResolveVisualTargetGeometryOptions = {},
): PercentageGeometry | null {
  const { geometry, fragments } = useVisualTargetMeasurements(rootRef, target);
  return options.quoteRect === 'first-fragment' && target?.selector?.quote !== undefined
    ? fragments[0] ?? geometry : geometry;
}

/** Resolve up to four ordered laser waypoints without creating variable hook counts. */
export function useVisualTargetPathGeometry(
  rootRef: RefObject<HTMLElement | null> | undefined,
  targets: readonly VisualTarget[] | undefined,
): PercentageGeometry[] | null {
  const first = useVisualTargetGeometry(rootRef, targets?.[0]);
  const second = useVisualTargetGeometry(rootRef, targets?.[1]);
  const third = useVisualTargetGeometry(rootRef, targets?.[2]);
  const fourth = useVisualTargetGeometry(rootRef, targets?.[3]);
  if (!targets || targets.length === 0) return [];
  const resolved = [first, second, third, fourth].slice(0, targets.length);
  return resolved.every((geometry): geometry is PercentageGeometry => geometry !== null) ? resolved : null;
}

/** One box per rendered quote line, or a single box for a complete/composite target. */
export function useVisualTargetFragmentGeometries(
  rootRef: RefObject<HTMLElement | null> | undefined,
  target: VisualTarget | undefined,
): PercentageGeometry[] {
  return useVisualTargetMeasurements(rootRef, target).fragments;
}
