import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackEngine } from './engine';
import { addPageTimingPauses } from '../generation/activity-gate';
import type { SceneOutline } from '../types/generation';
import type { Scene } from '@openmaic/lib/types/stage';
import type { Action } from '@openmaic/lib/types/action';
import type { ActionEngine } from '@openmaic/lib/action/engine';
import type { AudioPlayer } from '@openmaic/lib/utils/audio-player';
import { useSceneRuntimeErrors } from '@openmaic/lib/store/scene-runtime-errors';

function activityScene(
  durationSec = 1,
  purpose: 'quiz' | 'interaction' = 'quiz',
): Scene {
  return {
    id: purpose === 'quiz' ? 'quiz-scene' : 'interaction-activity-scene',
    stageId: 'stage-1',
    order: 0,
    title: 'Quiz',
    type: 'quiz',
    content: { type: 'quiz', questions: [] },
    actions: [
      {
        id: 'activity-gate',
        type: 'speech',
        text: '',
        activityPauseSec: durationSec,
        activityPausePurpose: purpose,
      },
      { id: 'after-gate', type: 'wb_close' },
    ] as Action[],
  } as unknown as Scene;
}

function stagedQuizScene(): Scene {
  return {
    id: 'staged-quiz',
    stageId: 'stage-1',
    order: 0,
    title: 'Quiz',
    type: 'quiz',
    content: { type: 'quiz', questions: [] },
    actions: [
      { id: 'intro', type: 'speech', text: '请先独立作答' },
      { id: 'submit-gate', type: 'speech', text: '', activityPauseSec: 30, activityPausePurpose: 'quiz-submit' },
      { id: 'review', type: 'speech', text: '请对照解析检查依据' },
      { id: 'review-gate', type: 'speech', text: '', activityPauseSec: 30, activityPausePurpose: 'quiz' },
      { id: 'handoff', type: 'speech', text: '接下来学习新的方法' },
    ] as Action[],
  } as unknown as Scene;
}

function discussionScene(): Scene {
  return {
    id: 'discussion-scene',
    stageId: 'stage-1',
    order: 0,
    title: 'Discussion',
    type: 'slide',
    content: { type: 'slide', elements: [] },
    actions: [
      {
        id: 'discussion-1',
        type: 'discussion',
        topic: 'Try this',
      },
    ] as Action[],
  } as unknown as Scene;
}

function transitionScene(durationSec = 5): Scene {
  return {
    id: 'slide-scene',
    stageId: 'stage-1',
    order: 0,
    title: 'Slide',
    type: 'slide',
    content: { type: 'slide', elements: [] },
    actions: [
      {
        id: 'page-transition',
        type: 'speech',
        text: '',
        timelinePauseSec: durationSec,
        timelinePausePurpose: 'page-transition',
      },
      { id: 'after-transition', type: 'wb_close' },
    ] as Action[],
  } as unknown as Scene;
}

function legacyInteractiveScene(): Scene {
  return {
    id: 'interactive-scene',
    stageId: 'stage-1',
    order: 0,
    title: 'Simulation',
    type: 'interactive',
    content: { type: 'interactive', html: '<!doctype html><html></html>' },
    actions: [
      { id: 'intro', type: 'speech', text: '' },
      { id: 'auto-demo', type: 'widget_setState', state: { speed: 2 } },
      {
        id: 'activity-gate',
        type: 'speech',
        text: '',
        activityPauseSec: 5,
        activityPausePurpose: 'interaction',
      },
      { id: 'feedback', type: 'speech', text: '' },
    ] as Action[],
  } as unknown as Scene;
}

function legacySlideScene(): Scene {
  return {
    id: 'slide-scene',
    stageId: 'stage-1',
    order: 0,
    title: 'Explanation',
    type: 'slide',
    content: { type: 'slide', elements: [] },
    actions: [
      { id: 'intro', type: 'speech', text: '' },
      {
        id: 'legacy-gate',
        type: 'speech',
        text: '',
        activityPauseSec: 5,
        activityPausePurpose: 'interaction',
        activityPauseSource: 'page-timing',
      },
      { id: 'first-visual-action', type: 'wb_open' },
      { id: 'explanation', type: 'speech', text: '' },
    ] as Action[],
  } as unknown as Scene;
}

function createEngine(
  callbacks: ConstructorParameters<typeof PlaybackEngine>[3] = {},
  scene = activityScene(),
) {
  const actionEngine = {
    clearEffects: vi.fn(),
    execute: vi.fn().mockResolvedValue(undefined),
  } as unknown as ActionEngine;
  const audioPlayer = {
    play: vi.fn().mockResolvedValue(false),
    onEnded: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
    isPlaying: vi.fn().mockReturnValue(false),
    hasActiveAudio: vi.fn().mockReturnValue(false),
  } as unknown as AudioPlayer;
  const engine = new PlaybackEngine([scene], actionEngine, audioPlayer, callbacks);
  return { engine, actionEngine };
}

describe('PlaybackEngine activity gates', () => {
  beforeEach(() => { vi.useFakeTimers(); useSceneRuntimeErrors.getState().clearAll(); });
  afterEach(() => vi.useRealTimers());

  it('keeps a quiz blocked after its planned duration until the student completes it', async () => {
    const onActivityComplete = vi.fn();
    const { engine, actionEngine } = createEngine({ onActivityComplete });

    engine.start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(onActivityComplete).not.toHaveBeenCalled();
    expect(actionEngine.execute).not.toHaveBeenCalled();

    expect(engine.completeActivity('quiz-scene', 'quiz')).toBe(true);
    await vi.runAllTimersAsync();

    expect(onActivityComplete).toHaveBeenCalledWith(
      expect.objectContaining({ sceneId: 'quiz-scene', purpose: 'quiz' }),
      'user',
    );
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('plays review guidance after submission and the next-section handoff after review confirmation', async () => {
    const onSpeechStart = vi.fn();
    const onActivityStart = vi.fn();
    const { engine } = createEngine({ onSpeechStart, onActivityStart }, stagedQuizScene());

    engine.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onActivityStart).toHaveBeenLastCalledWith(expect.objectContaining({ purpose: 'quiz-submit' }));
    expect(engine.completeActivity('staged-quiz', 'quiz')).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onSpeechStart.mock.calls.map(([speech]) => speech)).toEqual(['请先独立作答']);

    expect(engine.completeActivity('staged-quiz', 'quiz-submit')).toBe(true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onSpeechStart.mock.calls.map(([speech]) => speech)).toEqual(['请先独立作答', '请对照解析检查依据']);
    expect(onActivityStart).toHaveBeenLastCalledWith(expect.objectContaining({ purpose: 'quiz' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onSpeechStart).toHaveBeenCalledTimes(2);

    expect(engine.completeActivity('staged-quiz', 'quiz')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(onSpeechStart.mock.calls.map(([speech]) => speech)).toEqual([
      '请先独立作答', '请对照解析检查依据', '接下来学习新的方法',
    ]);
    engine.stop();
  });

  it('retains the timeout fallback for interactive activities', async () => {
    const onActivityComplete = vi.fn();
    const { engine, actionEngine } = createEngine(
      { onActivityComplete },
      activityScene(1, 'interaction'),
    );

    engine.start();
    await vi.advanceTimersByTimeAsync(1000);

    expect(onActivityComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        sceneId: 'interaction-activity-scene',
        purpose: 'interaction',
      }),
      'timeout',
    );
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('keeps a persisted new interaction blocked beyond its estimate and across pause/resume', async () => {
    const scene = activityScene(1, 'interaction');
    scene.actions![0] = { ...scene.actions![0], activityCompletionPolicy: 'explicit-completion' } as Action;
    const onActivityComplete = vi.fn();
    const { engine, actionEngine } = createEngine({ onActivityComplete }, JSON.parse(JSON.stringify(scene)));
    engine.start();
    await vi.advanceTimersByTimeAsync(60_000);
    engine.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    engine.resume();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onActivityComplete).not.toHaveBeenCalled();
    expect(actionEngine.execute).not.toHaveBeenCalled();
    expect(engine.completeActivity('interaction-activity-scene', 'interaction')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
    expect(onActivityComplete).toHaveBeenCalledWith(expect.objectContaining({ completionPolicy: 'explicit-completion' }), 'user');
    engine.stop();
  });

  it('starts new interactive narration only after the actual iframe is ready, respecting pause', async () => {
    const scene = { ...legacyInteractiveScene(), type: 'interactive' as const, content: { type: 'interactive' as const, url: '', html: '<html></html>',
      executionPolicy: 'learner-paced-v1' as const }, actions: [{ id: 'instructions', type: 'speech', text: '观察这两个实际对象。' }] as Action[] };
    const onSpeechStart = vi.fn();
    const { engine } = createEngine({ onSpeechStart }, scene);
    engine.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onSpeechStart).not.toHaveBeenCalled();
    engine.pause();
    useSceneRuntimeErrors.getState().markReady(scene.id);
    await vi.advanceTimersByTimeAsync(1);
    expect(onSpeechStart).not.toHaveBeenCalled();
    engine.resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(onSpeechStart).toHaveBeenCalledOnce();
    engine.stop();
  });

  it('reports initialization failure without consuming narration or restarting generation', async () => {
    const scene = { ...legacyInteractiveScene(), type: 'interactive' as const, content: { type: 'interactive' as const, url: '', html: '<html></html>',
      executionPolicy: 'learner-paced-v1' as const }, actions: [{ id: 'instructions', type: 'speech', text: '先操作再比较。' }] as Action[] };
    const onSpeechStart = vi.fn(), onError = vi.fn();
    const { engine } = createEngine({ onSpeechStart, onError }, scene);
    engine.start();
    useSceneRuntimeErrors.getState().addError(scene.id, 'initial view hidden');
    expect(onError).toHaveBeenCalledOnce();
    expect(engine.getSnapshot().actionIndex).toBe(0);
    expect(onSpeechStart).not.toHaveBeenCalled();
    useSceneRuntimeErrors.getState().clearScene(scene.id);
    useSceneRuntimeErrors.getState().markReady(scene.id);
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(1);
    expect(onSpeechStart).toHaveBeenCalledOnce();
    engine.stop();
  });

  it('continues once when the student completes early', async () => {
    const { engine, actionEngine } = createEngine();
    engine.start();

    expect(engine.completeActivity('quiz-scene', 'quiz')).toBe(true);
    expect(engine.completeActivity('quiz-scene', 'quiz')).toBe(false);
    await vi.runAllTimersAsync();

    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('preserves the remaining activity time across pause and resume', async () => {
    const { engine, actionEngine } = createEngine({}, activityScene(1, 'interaction'));
    engine.start();
    await vi.advanceTimersByTimeAsync(400);
    engine.pause();
    await vi.advanceTimersByTimeAsync(1000);
    expect(actionEngine.execute).not.toHaveBeenCalled();

    engine.resume();
    await vi.advanceTimersByTimeAsync(599);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('executes a fixed transition pause without exposing a learner activity gate', async () => {
    const onActivityStart = vi.fn();
    const actionEngine = {
      clearEffects: vi.fn(),
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActionEngine;
    const audioPlayer = {
      play: vi.fn().mockResolvedValue(false),
      onEnded: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      isPlaying: vi.fn().mockReturnValue(false),
      hasActiveAudio: vi.fn().mockReturnValue(false),
    } as unknown as AudioPlayer;
    const engine = new PlaybackEngine(
      [transitionScene()],
      actionEngine,
      audioPlayer,
      { onActivityStart },
    );

    engine.start();
    await vi.advanceTimersByTimeAsync(399);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    expect(onActivityStart).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(actionEngine.execute).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'after-transition' }),
    );
  });

  it('preserves the remaining fixed transition across pause and resume', async () => {
    const actionEngine = {
      clearEffects: vi.fn(),
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActionEngine;
    const audioPlayer = {
      play: vi.fn().mockResolvedValue(false),
      onEnded: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      isPlaying: vi.fn().mockReturnValue(false),
      hasActiveAudio: vi.fn().mockReturnValue(false),
    } as unknown as AudioPlayer;
    const engine = new PlaybackEngine(
      [transitionScene()],
      actionEngine,
      audioPlayer,
    );

    engine.start();
    await vi.advanceTimersByTimeAsync(200);
    engine.pause();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(actionEngine.execute).not.toHaveBeenCalled();

    engine.resume();
    await vi.advanceTimersByTimeAsync(199);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('records completion while paused and continues only after resume', async () => {
    const { engine, actionEngine } = createEngine();
    engine.start();
    engine.pause();

    expect(engine.completeActivity('quiz-scene', 'quiz')).toBe(true);
    await vi.runAllTimersAsync();
    expect(actionEngine.execute).not.toHaveBeenCalled();

    engine.resume();
    await vi.runAllTimersAsync();
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('plays every persisted canonical paragraph before opening the interactive activity', async () => {
    const events: string[] = [];
    const actionEngine = { clearEffects: vi.fn(), execute: vi.fn().mockResolvedValue(undefined) } as unknown as ActionEngine;
    const audioPlayer = { play: vi.fn().mockResolvedValue(false), onEnded: vi.fn(), pause: vi.fn(), resume: vi.fn(),
      stop: vi.fn(), isPlaying: vi.fn().mockReturnValue(false), hasActiveAudio: vi.fn().mockReturnValue(false) } as unknown as AudioPlayer;
    const scene: Scene = { ...legacyInteractiveScene(), actions: [
      { id: 'intro', type: 'speech', text: '先观察结果。' },
      { id: 'conditions', type: 'speech', text: '保持其余条件不变。' },
      { id: 'instructions', type: 'speech', text: '现在调整参数。' },
      { id: 'gate', type: 'speech', text: '', activityPauseSec: 60, activityPausePurpose: 'interaction',
        activityPauseSource: 'page-timing', activityPausePosition: 'after-narration' },
    ] as Action[] };
    const engine = new PlaybackEngine([JSON.parse(JSON.stringify(scene))], actionEngine, audioPlayer, {
      onSpeechStart: (text) => { events.push(text); }, onActivityStart: () => { events.push('activity'); },
    });
    engine.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events).toEqual(['先观察结果。', '保持其余条件不变。', '现在调整参数。', 'activity']);
    expect(engine.completeActivity('interactive-scene', 'interaction')).toBe(true);
    engine.stop();
  });

  it('opens the planned exploration before feedback and waits for an explicit continuation', async () => {
    const events: string[] = [];
    const outline = { id: 'page', type: 'interactive', interactionPlan: {
      version: 'guided-operation-v1', stages: [{ segmentIds: ['guide'] }], estimatedOperationSec: 10,
    } } as unknown as SceneOutline;
    const scene: Scene = { ...legacyInteractiveScene(), type: 'interactive',
      content: { type: 'interactive', url: '', html: '<html></html>', executionPolicy: 'learner-paced-v1' },
      actions: addPageTimingPauses(outline, [
        { id: 'guide', type: 'speech', text: '请先操作。' },
        { id: 'focus', type: 'widget_highlight', target: '#output' },
        { id: 'result', type: 'speech', text: '现在解释现象。' },
      ], 'learner-paced-v1'),
    };
    const { engine, actionEngine } = createEngine({
      onSpeechStart: text => { events.push(text); },
      onActivityStart: () => { events.push('wait'); },
    }, JSON.parse(JSON.stringify(scene)));
    engine.start();
    useSceneRuntimeErrors.getState().markReady(scene.id);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events).toEqual(['请先操作。', 'wait']);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    expect(engine.completeActivity(scene.id, 'interaction')).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(actionEngine.execute).toHaveBeenCalledWith(expect.objectContaining({ id: 'focus' }));
    expect(events).toEqual(['请先操作。', 'wait', '现在解释现象。']);
    engine.stop();
  });

  it('normalizes legacy interactive scenes so automation waits for the learner', async () => {
    const onActivityStart = vi.fn();
    const actionEngine = {
      clearEffects: vi.fn(),
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActionEngine;
    const audioPlayer = {
      play: vi.fn().mockResolvedValue(false),
      onEnded: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      isPlaying: vi.fn().mockReturnValue(false),
      hasActiveAudio: vi.fn().mockReturnValue(false),
    } as unknown as AudioPlayer;
    const engine = new PlaybackEngine(
      [legacyInteractiveScene()],
      actionEngine,
      audioPlayer,
      { onActivityStart },
    );

    engine.start();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(onActivityStart).toHaveBeenCalledWith(
      expect.objectContaining({
        sceneId: 'interactive-scene',
        purpose: 'interaction',
        durationSec: 30,
      }),
    );
    expect(actionEngine.execute).not.toHaveBeenCalled();

    expect(engine.completeActivity('interactive-scene', 'interaction')).toBe(true);
    await vi.runAllTimersAsync();
    expect(actionEngine.execute).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'auto-demo', type: 'widget_setState' }),
    );
  });

  it('does not expose a persisted slide timing pause as an operation gate', async () => {
    const onActivityStart = vi.fn();
    const actionEngine = {
      clearEffects: vi.fn(),
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActionEngine;
    const audioPlayer = {
      play: vi.fn().mockResolvedValue(false),
      onEnded: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      isPlaying: vi.fn().mockReturnValue(false),
      hasActiveAudio: vi.fn().mockReturnValue(false),
    } as unknown as AudioPlayer;
    const engine = new PlaybackEngine(
      [legacySlideScene()],
      actionEngine,
      audioPlayer,
      { onActivityStart },
    );

    engine.start();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(actionEngine.execute).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'first-visual-action' }),
    );
    expect(onActivityStart).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();
    expect(onActivityStart).not.toHaveBeenCalled();
  });

  it('re-schedules a delayed discussion trigger after pause and resume', async () => {
    const onProactiveShow = vi.fn();
    const actionEngine = {
      clearEffects: vi.fn(),
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as ActionEngine;
    const audioPlayer = {
      play: vi.fn().mockResolvedValue(false),
      onEnded: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      isPlaying: vi.fn().mockReturnValue(false),
      hasActiveAudio: vi.fn().mockReturnValue(false),
    } as unknown as AudioPlayer;
    const engine = new PlaybackEngine(
      [discussionScene()],
      actionEngine,
      audioPlayer,
      { onProactiveShow },
    );

    engine.start();
    await vi.advanceTimersByTimeAsync(1_000);
    engine.pause();
    engine.resume();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(onProactiveShow).toHaveBeenCalledTimes(1);
    expect(onProactiveShow).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'discussion-1' }),
    );
  });

  it('continues playback when one visual action fails', async () => {
    const actionEngine = {
      clearEffects: vi.fn(),
      execute: vi.fn()
        .mockRejectedValueOnce(new Error('transient failure'))
        .mockResolvedValue(undefined),
    } as unknown as ActionEngine;
    const audioPlayer = {
      play: vi.fn().mockResolvedValue(false),
      onEnded: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      isPlaying: vi.fn().mockReturnValue(false),
      hasActiveAudio: vi.fn().mockReturnValue(false),
    } as unknown as AudioPlayer;
    const scene = {
      ...activityScene(),
      actions: [
        { id: 'open', type: 'wb_open' },
        { id: 'close', type: 'wb_close' },
      ] as Action[],
    } as Scene;
    const engine = new PlaybackEngine([scene], actionEngine, audioPlayer);

    engine.start();
    await vi.runAllTimersAsync();

    expect(actionEngine.execute).toHaveBeenCalledTimes(2);
  });
});
