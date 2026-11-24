import type { Scene } from '@openmaic/lib/types/stage';

/** Leave the finished slide visible long enough to read before auto-advancing. */
export const SLIDE_END_PAUSE_MS = 1_500;

export function sceneAutoAdvanceDelayMs(scene: Pick<Scene, 'type'>): number {
  return scene.type === 'quiz' || scene.type === 'interactive' ? 350 : SLIDE_END_PAUSE_MS;
}
