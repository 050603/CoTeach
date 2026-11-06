'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Slide } from '@openmaic/dsl';
import { getRelationshipFrameCount, getRelationshipFrameLabel } from '@openmaic/lib/relationship-presentation';
import { relationshipPageScope, useRelationshipPresentationStore } from '@openmaic/lib/store/relationship-presentation';
import { useCanvasStore } from '@openmaic/lib/store/canvas';

/** A step changes the view of this page, never the course page cursor. */
export function RelationshipFrameControls({ slide, sceneId, stageId, onBeforeChange }: {
  readonly slide: Slide;
  readonly sceneId: string;
  readonly stageId?: string;
  readonly onBeforeChange?: () => void;
}) {
  const scope = relationshipPageScope(stageId, sceneId);
  const count = getRelationshipFrameCount(slide);
  const selected = useRelationshipPresentationStore((state) => state.scope === scope ? state.frameIndex : 0);
  const index = Math.max(0, Math.min(count - 1, selected));
  if (count < 2) return null;
  const select = (next: number) => {
    onBeforeChange?.();
    useCanvasStore.getState().setActiveElementIdList([]);
    useRelationshipPresentationStore.getState().selectFrame(scope, next, count);
  };
  const buttonClass = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-500/10 disabled:pointer-events-none disabled:opacity-25 dark:text-gray-400';
  return <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="本页关系步骤">
    <button type="button" className={buttonClass} disabled={index === 0} aria-label="上一步关系" onClick={() => select(index - 1)}>
      <ChevronLeft className="h-3.5 w-3.5" />
    </button>
    <span className="whitespace-nowrap text-[11px] tabular-nums text-gray-500 dark:text-gray-400"
      title={getRelationshipFrameLabel(slide, index)} aria-live="polite">步骤 {index + 1}/{count}</span>
    <button type="button" className={buttonClass} disabled={index === count - 1} aria-label="下一步关系" onClick={() => select(index + 1)}>
      <ChevronRight className="h-3.5 w-3.5" />
    </button>
  </div>;
}
