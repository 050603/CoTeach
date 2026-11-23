'use client';

import { useId, type RefObject } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import type { SpotlightEffectOptions } from '../types/effects';
import type { PercentageGeometry } from '../utils/geometry';
import { useVisualTargetGeometry, useVisualTargetFragmentGeometries } from '../hooks/useVisualTargetGeometry';
import { padSpotlightGeometry, visualTargetKey } from '../utils/visualTarget';

export interface SpotlightOverlayProps {
  options?: SpotlightEffectOptions;
  /** Native canvas dimensions used for scale-independent 4px frame spacing. */
  canvasSize?: { width: number; height: number };
  /** Pre-resolved geometry. When omitted, the target is measured within `rootRef`. */
  geometry?: PercentageGeometry | null;
  /** Per-line quote rectangles. Falls back to `geometry` for whole elements. */
  geometries?: PercentageGeometry[];
  /** Rendered slide root that owns the target. */
  rootRef?: RefObject<HTMLElement | null>;
  /** @deprecated Targets are scoped by `rootRef`; retained for source compatibility. */
  elementIdPrefix?: string;
}

export function SpotlightOverlay({
  options,
  geometry,
  geometries,
  rootRef,
  canvasSize,
}: SpotlightOverlayProps) {
  const measuredGeometry = useVisualTargetGeometry(
    rootRef,
    geometry === undefined ? options : undefined,
  );
  const measuredFragments = useVisualTargetFragmentGeometries(
    rootRef,
    geometry === undefined && geometries === undefined ? options : undefined,
  );
  const rect = geometry === undefined ? measuredGeometry : geometry;
  const fragments = geometries ?? measuredFragments;
  const rects = (fragments.length ? fragments : rect ? [rect] : [])
    .map((fragment) => padSpotlightGeometry(fragment, canvasSize?.width, canvasSize?.height));
  const active = !!options?.elementId && !!rect;
  const targetKey = options ? visualTargetKey(options) : 'inactive';
  const maskId = `spotlight-mask-${useId().replace(/:/g, '')}`;

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 100,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    >
      <AnimatePresence mode="sync">
        {active && rect && (
          <motion.div
            key={`spotlight-${targetKey}`}
            data-visual-cue="spotlight"
            data-visual-target-id={options?.elementId}
            data-visual-target-ids={options?.targetElementIds?.join(' ')}
            initial={{ opacity: 1 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            style={{ position: 'absolute', inset: 0 }}
          >
            <svg
              width="100%"
              height="100%"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              style={{ position: 'absolute', inset: 0 }}
            >
              <defs>
                <mask id={maskId}>
                  <rect x="0" y="0" width="100" height="100" fill="white" />
                  {rects.map((fragment, index) => (
                    <rect
                      key={index}
                      fill="black"
                      x={fragment.x}
                      y={fragment.y}
                      width={fragment.w}
                      height={fragment.h}
                      rx={0.4}
                    />
                  ))}
                </mask>
              </defs>

              <rect
                width="100"
                height="100"
                fill={`rgba(0,0,0,${options?.dimOpacity ?? 0.7})`}
                mask={`url(#${maskId})`}
              />

              {rects.map((fragment, index) => (
                <motion.rect
                  key={index}
                  x={fragment.x}
                  y={fragment.y}
                  width={fragment.w}
                  height={fragment.h}
                  rx={0.4}
                  initial={{ opacity: 1 }}
                  animate={{ opacity: 1 }}
                  fill="none"
                  stroke="rgba(255,255,255,0.7)"
                  strokeWidth="1.2"
                  style={{ vectorEffect: 'non-scaling-stroke' } as React.CSSProperties}
                  transition={{ duration: 0.08 }}
                />
              ))}
            </svg>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
