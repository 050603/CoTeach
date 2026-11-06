'use client';

import Canvas from './Canvas';
import type { StageMode } from '@openmaic/lib/types/stage';
import { ScreenCanvas } from './ScreenCanvas';
import { useSceneData } from '@openmaic/lib/contexts/scene-context';
import type { SlideContent } from '@openmaic/lib/types/stage';
import { useStageStore } from '@openmaic/lib/store/stage';
import { RelationshipFrameControls } from '@openmaic/components/canvas/relationship-frame-controls';

/**
 * Slide Editor - wraps Canvas with SceneProvider
 */
export function SlideEditor({ mode, fitToContainer = false }: { readonly mode: StageMode; readonly fitToContainer?: boolean }) {
  const { sceneId, sceneData } = useSceneData<SlideContent>();
  const stageId = useStageStore((state) => state.scenes.find((scene) => scene.id === sceneId)?.stageId);
  return (
    <div className="flex flex-col h-full">
      {mode === 'autonomous' && <div className="flex shrink-0 justify-end px-2"><RelationshipFrameControls
        slide={sceneData.canvas} sceneId={sceneId} stageId={stageId}
      /></div>}
      <div className="flex-1 overflow-hidden">
        {mode === 'autonomous' ? <Canvas /> : <ScreenCanvas fitToContainer={fitToContainer} />}
      </div>
    </div>
  );
}
