import type { PlaybackActivityEventDetail } from './activity-events';
import type { EngineMode } from './types';
import type { Scene } from '@openmaic/lib/types/stage';

export function isPlayerManagedExploration(scene: Pick<Scene, 'content'> | undefined): boolean {
  return scene?.content?.type === 'interactive'
    && scene.content.executionPolicy === 'learner-paced-v1'
    && (scene.content.activityLifecycle === 'player-managed-v1'
      || scene.content.activityLifecycle === 'openmaic-native-v1');
}

interface ActivityEngine {
  completeActivity: (sceneId: string, purpose: PlaybackActivityEventDetail['purpose']) => boolean;
  getMode: () => EngineMode;
  resume: () => void;
}

/** Honor explicit exploration navigation and release the gates on narrated activities. */
export function continueAfterActivityConfirmation(
  engine: ActivityEngine | null,
  detail: PlaybackActivityEventDetail,
  currentSceneId: string | null,
  modalBlocked: boolean,
  advanceCompletedQuiz: (sceneId: string) => void,
  continueExploration?: (sceneId: string) => void,
  narratedExploration = false,
): void {
  if (detail.sceneId !== currentSceneId) return;
  if (detail.purpose === 'interaction' && continueExploration) {
    if (modalBlocked) return;
    // A native page has no course navigation of its own. While narration is
    // running, release the pause and let the engine deliver the debrief. A
    // completion during the introduction is picked up by onActivityStart.
    if (narratedExploration && engine && engine.getMode() !== 'idle') {
      const released = engine.completeActivity(detail.sceneId, detail.purpose);
      if (released && engine.getMode() === 'paused') engine.resume();
    } else continueExploration(detail.sceneId);
    return;
  }
  const released = engine?.completeActivity(detail.sceneId, detail.purpose) ?? false;
  if (detail.purpose !== 'quiz' && detail.purpose !== 'quiz-submit') return;
  if (modalBlocked) return;

  const mode = engine?.getMode();
  if (mode === 'paused' && released) {
    engine?.resume();
  } else if (detail.purpose === 'quiz' && (!engine || mode === 'idle')) {
    advanceCompletedQuiz(detail.sceneId);
  }
}
