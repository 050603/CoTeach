'use client';

import { useId, useRef, type RefObject } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useSceneSelector } from '@openmaic/lib/contexts/scene-context';
import { useCanvasStore } from '@openmaic/lib/store/canvas';
import type { SlideContent } from '@openmaic/lib/types/stage';
import type { PPTElement } from '@openmaic/dsl';
import { padSpotlightGeometry, visualTargetKey } from '@openmaic/lib/utils/visual-target';
import {
  useVisualTargetFragmentGeometries,
  useVisualTargetGeometry,
} from './useVisualTargetGeometry';

/**
 * Spotlight overlay component
 *
 * Uses DOM measurement (getBoundingClientRect) to compute spotlight position,
 * avoiding alignment offsets from percentage coordinate conversion.
 */
interface SpotlightOverlayProps {
  /** Explicit rendered slide root used to isolate duplicate element ids. */
  rootRef: RefObject<HTMLElement | null>;
  /**
   * @deprecated Targeting uses data-slide-element-id. Retained while the
   * editor preview caller migrates to an explicit root ref.
   */
  domIdPrefix?: string;
}

export function SpotlightOverlay({ rootRef }: SpotlightOverlayProps) {
  const spotlightElementId = useCanvasStore.use.spotlightElementId();
  const spotlightOptions = useCanvasStore.use.spotlightOptions();
  const canvasScale = useCanvasStore.use.canvasScale();
  const viewportSize = useCanvasStore.use.viewportSize();
  const viewportRatio = useCanvasStore.use.viewportRatio();
  const containerRef = useRef<HTMLDivElement>(null);
  const maskId = `spotlight-mask-${useId().replace(/:/g, '')}`;

  const elements = useSceneSelector<SlideContent, PPTElement[]>(
    (content) => content.canvas.elements,
  );

  const selector = spotlightOptions?.selector;
  const targetElementIds = spotlightOptions?.targetElementIds;
  const targetKey = spotlightElementId
    ? visualTargetKey({ elementId: spotlightElementId, targetElementIds, selector })
    : 'inactive';
  const rect = useVisualTargetGeometry({
    containerRef,
    rootRef,
    elementId: spotlightElementId,
    targetElementIds,
    selector,
    canvasScale,
    contentRevision: elements,
  });
  const fragments = useVisualTargetFragmentGeometries({
    containerRef,
    rootRef,
    elementId: spotlightElementId,
    targetElementIds,
    selector,
    canvasScale,
    contentRevision: elements,
  });
  const rects = (fragments.length ? fragments : rect ? [rect] : [])
    .map((fragment) => padSpotlightGeometry(fragment, viewportSize, viewportSize * viewportRatio));

  const active = !!spotlightElementId && !!spotlightOptions && !!rect;
  const dimness = spotlightOptions?.dimness ?? 0.7;

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 z-[100] pointer-events-none overflow-hidden"
    >
      <AnimatePresence mode="sync">
        {active && rect && (
          <motion.div
            key={`spotlight-${targetKey}`}
            data-visual-cue="spotlight"
            data-visual-target-id={spotlightElementId}
            data-visual-target-ids={targetElementIds?.join(' ')}
            // Phrase-timed emphasis must be visible at its audio cue; waiting
            // for the previous target's exit and a fade-in delays the lesson.
            initial={{ opacity: 1 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            className="absolute inset-0"
          >
            <svg
              width="100%"
              height="100%"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-0"
            >
              <defs>
                <mask id={maskId}>
                  {/* White background = show mask layer (dimmed) */}
                  <rect x="0" y="0" width="100" height="100" fill="white" />
                  {/* Black rectangle = hide mask layer (highlighted area / cutout) */}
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

              {/* Dimmed Background. No backdrop-filter: combined with SVG <mask>
                 it breaks compositing (backdrop bypasses the mask cutout) in some
                 browsers, leaving the focused area dimmed despite the cutout.
                 Tailwind 3 silently dropped `backdrop-blur-[1.5px]` on SVG via
                 --tw-* variables; Tailwind 4 emits the property directly and
                 surfaced the bug. */}
              <rect
                width="100"
                height="100"
                fill={`rgba(0,0,0,${dimness})`}
                mask={`url(#${maskId})`}
              />

              {/* THE ONE BORDER - white border */}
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
