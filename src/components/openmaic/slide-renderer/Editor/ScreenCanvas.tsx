'use client';

import { ScreenElement } from './ScreenElement';
import { HighlightOverlay } from './HighlightOverlay';
import { SpotlightOverlay } from './SpotlightOverlay';
import { LaserPointerOverlay } from './LaserPointerOverlay';
import { useSlideBackgroundStyle } from '@openmaic/lib/hooks/use-slide-background-style';
import { useCanvasStore } from '@openmaic/lib/store';
import { useSceneData, useSceneSelector } from '@openmaic/lib/contexts/scene-context';
import { useStageStore } from '@openmaic/lib/store/stage';
import { findElementGeometry } from '@openmaic/lib/utils/geometry';
import type { SlideContent } from '@openmaic/lib/types/stage';
import type { PercentageGeometry } from '@openmaic/lib/types/action';
import type { Slide, SlideBackground } from '@openmaic/dsl';
import { useViewportSize } from './Canvas/hooks/useViewportSize';
import { useEffect, useRef, useMemo } from 'react';
import { resolveLectureChatPage, useLectureChatScope, useLectureChatSelection } from '@/components/openmaic-bridge/lecture-chat-context';
import { MAX_LECTURE_REFERENCES } from '@/lib/courses/lecture-chat-references';
import { projectRelationshipSlide } from '@openmaic/lib/relationship-presentation';
import { relationshipPageScope, useRelationshipPresentationStore } from '@openmaic/lib/store/relationship-presentation';

export function ScreenCanvas({ fitToContainer = false }: { readonly fitToContainer?: boolean }) {
  const canvasScale = useCanvasStore.use.canvasScale();
  const scope = useLectureChatScope();
  const selection = useLectureChatSelection();
  const { sceneId } = useSceneData<SlideContent>();
  const scene = useStageStore((state) => state.scenes.find((entry) => entry.id === sceneId));
  const page = scope ? resolveLectureChatPage(scene, scope.classroomId) : null;
  const pageKey = page ? JSON.stringify([page.classroomId, page.sceneId]) : null;
  const pageSelection = pageKey && selection?.pageKey === pageKey ? selection : null;
  const selecting = !!pageSelection?.selecting;
  const finishSelection = pageSelection?.finishSelection;
  const canvas = useSceneSelector<SlideContent, Slide>(
    (content) => content.canvas,
  );
  const relationshipScope = relationshipPageScope(scene?.stageId, sceneId);
  const relationshipFrameIndex = useRelationshipPresentationStore((state) => state.scope === relationshipScope ? state.frameIndex : 0);
  const elements = useMemo(() => projectRelationshipSlide(canvas, relationshipFrameIndex).elements, [canvas, relationshipFrameIndex]);
  const canvasRef = useRef<HTMLDivElement>(null);
  const slideRootRef = useRef<HTMLDivElement>(null);

  // Viewport size and positioning
  const { viewportStyles } = useViewportSize(canvasRef, fitToContainer);

  // Get background style
  const background = useSceneSelector<SlideContent, SlideBackground | undefined>(
    (content) => content.canvas.background,
  );
  const { backgroundStyle } = useSlideBackgroundStyle(background);

  // Get visual effect state
  const zoomTarget = useCanvasStore.use.zoomTarget();

  useEffect(() => {
    if (!selecting || !finishSelection) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finishSelection();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [selecting, finishSelection]);

  // Compute zoom target geometry
  const zoomGeometry = useMemo<PercentageGeometry | null>(() => {
    if (!zoomTarget) return null;
    const element = elements.find((el) => el.id === zoomTarget.elementId);
    if (!element) return null;
    return findElementGeometry(
      { type: 'slide', content: { canvas: { elements } } } as Record<string, unknown>,
      zoomTarget.elementId,
    );
  }, [zoomTarget, elements]);

  return (
    <div className="relative h-full w-full overflow-hidden select-none" ref={canvasRef}
      data-lecture-reference-selecting={selecting || undefined}>
      <div
        ref={slideRootRef}
        className="pbl-classroom-light absolute shadow-[0_0_0_1px_rgba(0,0,0,0.01),0_0_12px_0_rgba(0,0,0,0.1)] rounded-lg overflow-hidden transition-transform duration-700"
        style={{
          width: `${viewportStyles.width * canvasScale}px`,
          height: `${viewportStyles.height * canvasScale}px`,
          left: `${viewportStyles.left}px`,
          top: `${viewportStyles.top}px`,
          ...(zoomTarget && zoomGeometry
            ? {
                transform: `scale(${zoomTarget.scale})`,
                transformOrigin: `${zoomGeometry.centerX}% ${zoomGeometry.centerY}%`,
              }
            : {}),
        }}
      >
        {/* Background layer */}
        <div
          className="w-full h-full bg-position-center rounded-lg"
          style={{ ...backgroundStyle }}
        ></div>

        {/* Content layer - scaled */}
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{
            width: `${viewportStyles.width}px`,
            height: `${viewportStyles.height}px`,
            transform: `scale(${canvasScale})`,
          }}
        >
          {elements.map((element, index) => (
            <ScreenElement key={element.id} elementInfo={element} elementIndex={index + 1}
              referenceSelection={pageSelection ? {
                active: selecting,
                selectedIndex: pageSelection.referenceElementIds.indexOf(element.id),
                limitReached: pageSelection.referenceElementIds.length >= MAX_LECTURE_REFERENCES,
                onToggle: pageSelection.toggleReference,
                scale: canvasScale * (zoomTarget?.scale || 1),
              } : undefined} />
          ))}

          {/* Highlight overlay - stacked above elements */}
          {!selecting && <HighlightOverlay />}
        </div>

        {/* Spotlight overlay - covers the entire slide, positioned via DOM measurement */}
        {!selecting && <SpotlightOverlay rootRef={slideRootRef} />}
        {!selecting && <LaserPointerOverlay rootRef={slideRootRef} />}
      </div>
    </div>
  );
}
