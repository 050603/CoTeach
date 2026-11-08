import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '@openmaic/lib/types/action';
import type { Scene } from '@openmaic/lib/types/stage';
import type { ActionEngine } from '@openmaic/lib/action/engine';
import type { AudioPlayer } from '@openmaic/lib/utils/audio-player';
import { PlaybackEngine } from './engine';
import type { PlaybackEngineCallbacks } from './types';
import { normalizeRetiredGuidedActions } from '@openmaic/lib/utils/speech-pause';

function createEngine(actions: Action[], callbacks: PlaybackEngineCallbacks = {}) {
  const actionEngine = {
    clearEffects: vi.fn(), execute: vi.fn().mockResolvedValue(undefined),
    restoreWhiteboard: vi.fn().mockResolvedValue(undefined),
  } as unknown as ActionEngine;
  const audioPlayer = {
    play: vi.fn().mockResolvedValue(false), onEnded: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(),
    isPlaying: vi.fn().mockReturnValue(false), hasActiveAudio: vi.fn().mockReturnValue(false),
  } as unknown as AudioPlayer;
  const scene = { id: 'case', stageId: 'stage', type: 'slide', order: 0, title: '路线选择',
    content: { type: 'slide', elements: [] }, actions } as unknown as Scene;
  return { engine: new PlaybackEngine([scene], actionEngine, audioPlayer, callbacks), actionEngine, audioPlayer };
}

function pauseActions(seconds: number, purpose: string): Action[] {
  return [{ id: 'pause', type: 'speech', text: '', timelinePauseSec: seconds, timelinePausePurpose: purpose },
    { id: 'after-pause', type: 'wb_close' }] as Action[];
}

describe('PlaybackEngine retired guided controls', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(['guided-thinking', 'case-observation'])(
    'skips a saved %s control immediately without audio or a learner gate', async purpose => {
      const onActivityStart = vi.fn(), onSpeechStart = vi.fn();
      const { engine, actionEngine, audioPlayer } = createEngine(pauseActions(3600, purpose), { onActivityStart, onSpeechStart });
      engine.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(actionEngine.execute).toHaveBeenCalledOnce();
      expect(audioPlayer.play).not.toHaveBeenCalled();
      expect(onSpeechStart).not.toHaveBeenCalled();
      expect(onActivityStart).not.toHaveBeenCalled();
      expect(engine.completeActivity('case')).toBe(false);
      expect(engine.isExhausted()).toBe(true);
      expect(engine.getMode()).toBe('idle');
    },
  );

  it('removes only proven generated case controls, preserving narration, laser and normal boards', () => {
    const actions = [
      { id: 'explain', type: 'speech', text: '依次观察流程。' },
      { id: 'page:case:whiteboard-0001:open', type: 'wb_open' },
      { id: 'page:case:whiteboard-0001:title', type: 'wb_draw_text', content: '情境' },
      { id: 'page:case:close', type: 'wb_close' },
      { id: 'laser', type: 'laser', elementId: 'node' },
      { id: 'page:whiteboard-0001:open', type: 'wb_open' },
      { id: 'normal-close', type: 'wb_close' },
    ] as Action[];
    expect(normalizeRetiredGuidedActions(actions, 'page').map(action => action.id)).toEqual([
      'explain', 'laser', 'page:whiteboard-0001:open', 'normal-close',
    ]);
    expect(actions).toHaveLength(7);
  });

  it('preserves nonempty speech even if legacy data carries a retired purpose', () => {
    const spoken = { id: 'speech', type: 'speech', text: '有效讲解。', timelinePausePurpose: 'guided-thinking' } as Action;
    expect(normalizeRetiredGuidedActions([spoken])).toEqual([spoken]);
  });

  it.each(['page-transition', 'learner-reflection'])('retains the historical 400 ms cap for %s', async purpose => {
    const { engine, actionEngine } = createEngine(pauseActions(60, purpose));
    engine.start();
    await vi.advanceTimersByTimeAsync(399);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(actionEngine.execute).toHaveBeenCalledOnce();
  });
});
