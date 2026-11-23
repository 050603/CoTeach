import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionEngine } from '../action/engine';
import type { StageStore } from '../api/stage-api-types';
import { createDefaultSlideContent } from '../api/stage-api-defaults';
import { whiteboardIdForScene } from '../api/stage-api-whiteboard';
import { useCanvasStore } from '../store/canvas';
import { useSettingsStore } from '../store/settings';
import { useWhiteboardDrawingStore } from '../store/whiteboard-drawing';
import { useWhiteboardHistoryStore } from '../store/whiteboard-history';
import { useWhiteboardPagesStore } from '../store/whiteboard-pages';
import type { Action, SpeechAction, WbDrawTextAction } from '../types/action';
import type { Scene } from '../types/stage';
import type { AudioPlayer } from '../utils/audio-player';
import { PlaybackEngine } from './engine';

const cleanup: Array<() => void> = [];
const note = (id: string): WbDrawTextAction => ({ id, elementId: id, type: 'wb_draw_text', content: '完整推演条件',
  x: 40, y: id === 'first' ? 40 : 150, width: 500, height: 80, fontSize: 24 });
const speech = (id: string): SpeechAction => ({ id, type: 'speech', text: `${id}的完整讲词。`,
  audioUrl: `/${id}.wav`, audioDurationSec: 5 });

/** The real action engine owns its queue/timers and native board projection.
 * Only media transport and the surrounding in-memory stage are isolated. */
function harness(actions: Action[] = []) {
  const scene: Scene = { id: 'page-a', stageId: 'stage', title: '推演', type: 'slide', order: 0,
    content: createDefaultSlideContent(), actions };
  let state: ReturnType<StageStore['getState']> = {
    stage: { id: 'stage', name: '隔离课堂', createdAt: 1, updatedAt: 1, whiteboard: [] },
    scenes: [scene], currentSceneId: scene.id, mode: 'playback',
  };
  const stage: StageStore = {
    getState: () => state,
    setState: (partial) => { state = { ...state, ...partial }; },
    subscribe: () => () => undefined,
  };
  let active = false;
  let playing = false;
  const play = vi.fn().mockImplementation(async () => { active = true; playing = true; return true; });
  const player = {
    play, onEnded: vi.fn(), preloadNext: vi.fn(), getCurrentTime: () => 0, getDuration: () => 5000,
    isPlaying: () => playing, hasActiveAudio: () => active,
    pause: vi.fn(() => { playing = false; }), resume: vi.fn(() => { playing = true; }),
    stop: vi.fn(() => { active = false; playing = false; }),
  } as unknown as AudioPlayer;
  const actionEngine = new ActionEngine(stage, player);
  const onSpeechStart = vi.fn();
  const onComplete = vi.fn();
  const onError = vi.fn();
  const playback = new PlaybackEngine([scene], actionEngine, player, { onSpeechStart, onComplete, onError });
  cleanup.push(() => { playback.stop(); actionEngine.dispose(); });
  const elements = (sceneId = 'page-a') => stage.getState().stage?.whiteboard
    ?.find((board) => board.id === whiteboardIdForScene(sceneId))?.elements ?? [];
  return { stage, actionEngine, playback, play, onSpeechStart, onComplete, onError, elements };
}

beforeEach(() => {
  vi.useFakeTimers();
  useSettingsStore.setState({ playbackSpeed: 1 });
  useCanvasStore.getState().setWhiteboardOpen(false);
  useCanvasStore.getState().setWhiteboardClearing(false);
  useWhiteboardDrawingStore.getState().reset();
  useWhiteboardHistoryStore.getState().clearHistory();
  useWhiteboardPagesStore.setState({ pages: [], activePageKeys: {}, activeStageId: null,
    reviewPageId: null, reviewStageId: null });
});

afterEach(async () => {
  for (const dispose of cleanup.splice(0)) dispose();
  await vi.advanceTimersByTimeAsync(0);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useCanvasStore.getState().setWhiteboardOpen(false);
  useCanvasStore.getState().setWhiteboardClearing(false);
  useWhiteboardDrawingStore.getState().reset();
});

describe('real whiteboard drawing lifecycle', () => {
  it('freezes a legacy unbound draw and resumes its original await before advancing to the next action', async () => {
    const h = harness([{ id: 'open', type: 'wb_open' }, note('first'), note('second'), speech('spoken')]);
    h.playback.start();
    await vi.advanceTimersByTimeAsync(2100);
    const before = useWhiteboardDrawingStore.getState().frames.first.progress;
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(1);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    h.playback.pause();
    const frozen = useWhiteboardDrawingStore.getState().frames.first.progress;
    await vi.advanceTimersByTimeAsync(4000);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBe(frozen);
    expect(h.play).not.toHaveBeenCalled();
    h.playback.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    expect(h.play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.elements().map((element) => element.id)).toEqual(['first', 'second']);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBe(1);
    expect(useWhiteboardDrawingStore.getState().frames.second.progress).toBe(1);
    expect(h.play).toHaveBeenCalledOnce();
    expect(h.onSpeechStart.mock.calls.map(([text]) => text)).toEqual(['spoken的完整讲词。']);
    expect(h.onComplete).not.toHaveBeenCalled();
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('serializes fire-and-forget live draws so every earlier item finishes instead of remaining clipped', async () => {
    const h = harness();
    useCanvasStore.getState().setWhiteboardOpen(true);
    const first = h.actionEngine.execute(note('first'));
    const second = h.actionEngine.execute(note('second'));
    await vi.advanceTimersByTimeAsync(100);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBeLessThan(1);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);
    expect(h.elements().map((element) => element.id)).toEqual(['first', 'second']);
    expect(useWhiteboardDrawingStore.getState().frames).toMatchObject({ first: { progress: 1 }, second: { progress: 1 } });
  });

  it('holds queued live commands when paused during auto-opening and releases them only on resume', async () => {
    const h = harness();
    const opening = h.actionEngine.execute({ id: 'open', type: 'wb_open' });
    const writing = h.actionEngine.execute(note('first'));
    await vi.advanceTimersByTimeAsync(100);
    h.actionEngine.pauseEffects();
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.elements()).toEqual([]);
    expect(useWhiteboardDrawingStore.getState().frames).toEqual({});
    h.actionEngine.resumeEffects();
    await vi.advanceTimersByTimeAsync(600);
    await Promise.all([opening, writing]);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBe(1);
  });

  it('freezes erasing and prevents a queued next board from appearing while paused', async () => {
    const h = harness();
    useCanvasStore.getState().setWhiteboardOpen(true);
    const writing = h.actionEngine.execute(note('first'));
    await vi.advanceTimersByTimeAsync(600);
    await writing;
    const clearing = h.actionEngine.execute({ id: 'clear', type: 'wb_clear' });
    const next = h.actionEngine.execute(note('second'));
    await vi.advanceTimersByTimeAsync(100);
    expect(useCanvasStore.getState().whiteboardClearing).toBe(true);
    h.actionEngine.pauseEffects();
    const frozen = structuredClone(useWhiteboardDrawingStore.getState().frames);
    await vi.advanceTimersByTimeAsync(2000);
    expect(useWhiteboardDrawingStore.getState().frames).toEqual(frozen);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    h.actionEngine.resumeEffects();
    await vi.advanceTimersByTimeAsync(1500);
    await Promise.all([clearing, next]);
    expect(useCanvasStore.getState().whiteboardClearing).toBe(false);
    expect(h.elements().map((element) => element.id)).toEqual(['second']);
    expect(useWhiteboardDrawingStore.getState().frames.second.progress).toBe(1);
  });

  it.each(['stop', 'seek'] as const)('invalidates an old drawing await when playback performs %s', async (operation) => {
    const h = harness([{ id: 'open', type: 'wb_open' }, note('first'), speech('skipped'), speech('target')]);
    h.playback.start();
    await vi.advanceTimersByTimeAsync(2100);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBeLessThan(1);
    h.playback.stop();
    if (operation === 'seek') expect(h.playback.playSpeechAt(3)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    if (operation === 'seek') {
      expect(h.play).toHaveBeenCalledExactlyOnceWith('', '/target.wav', 0);
      expect(h.onSpeechStart.mock.calls.map(([text]) => text)).toEqual(['target的完整讲词。']);
      expect(h.playback.getMode()).toBe('playing');
      expect(h.playback.getSnapshot().actionIndex).toBe(4);
    } else {
      expect(h.play).not.toHaveBeenCalled();
      expect(h.onSpeechStart).not.toHaveBeenCalled();
      expect(h.playback.getMode()).toBe('idle');
    }
    expect(h.onComplete).not.toHaveBeenCalled();
    expect(h.onError).not.toHaveBeenCalled();
  });

  it.each(['auto-open', 'drawing'] as const)('drops old-page queued work and preserves the new page scope during %s', async (phase) => {
    const h = harness();
    if (phase === 'drawing') useCanvasStore.getState().setWhiteboardOpen(true);
    const first = h.actionEngine.execute(note('first'));
    const second = h.actionEngine.execute(note('second'));
    await vi.advanceTimersByTimeAsync(100);
    h.stage.setState({ currentSceneId: 'page-b' });
    useCanvasStore.getState().setWhiteboardOpen(false);
    useWhiteboardDrawingStore.getState().update('stage:page-b', { current: { progress: 0.45 } });
    await vi.advanceTimersByTimeAsync(4000);
    await Promise.all([first, second]);
    expect(h.elements('page-b')).toEqual([]);
    expect(useWhiteboardDrawingStore.getState()).toMatchObject({ scope: 'stage:page-b', frames: { current: { progress: 0.45 } } });
    expect(useWhiteboardDrawingStore.getState().frames.first).toBeUndefined();
    expect(useWhiteboardDrawingStore.getState().frames.second).toBeUndefined();
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
  });

  it('applies the selected 1x/1.5x speed to unbound drawing without counting paused wall time', async () => {
    const samples: Array<{ before: number; after: number }> = [];
    for (const playbackSpeed of [1, 1.5] as const) {
      const h = harness();
      useSettingsStore.setState({ playbackSpeed });
      useWhiteboardDrawingStore.getState().reset();
      useCanvasStore.getState().setWhiteboardOpen(true);
      const writing = h.actionEngine.execute(note('speed'));
      await vi.advanceTimersByTimeAsync(100);
      const before = useWhiteboardDrawingStore.getState().frames.speed.progress;
      h.actionEngine.pauseEffects();
      await vi.advanceTimersByTimeAsync(1000);
      expect(useWhiteboardDrawingStore.getState().frames.speed.progress).toBe(before);
      h.actionEngine.resumeEffects();
      await vi.advanceTimersByTimeAsync(100);
      const after = useWhiteboardDrawingStore.getState().frames.speed.progress;
      expect(after).toBeCloseTo(before * 2, 8);
      expect(after).toBeLessThan(1);
      samples.push({ before, after });
      await vi.advanceTimersByTimeAsync(1000);
      await writing;
      h.actionEngine.dispose();
    }
    expect(samples[0].before).toBeGreaterThan(0);
    expect(samples[1].before).toBeCloseTo(samples[0].before * 1.5, 8);
    expect(samples[1].after).toBeCloseTo(samples[0].after * 1.5, 8);
  });

  it.each(['pause', 'seek'] as const)('invalidates pending browser voices after %s and ignores old utterance boundary/end events', async (interruption) => {
    class ControlledUtterance {
      text: string;
      rate = 1;
      volume = 1;
      lang = '';
      voice: SpeechSynthesisVoice | null = null;
      onboundary: ((event: { charIndex: number }) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      constructor(text: string) { this.text = text; created.push(this); }
    }
    const created: ControlledUtterance[] = [];
    let voices: SpeechSynthesisVoice[] = [];
    const listeners = new Set<() => void>();
    const spoken: ControlledUtterance[] = [];
    const speak = vi.fn((utterance: ControlledUtterance) => { spoken.push(utterance); });
    vi.stubGlobal('SpeechSynthesisUtterance', ControlledUtterance);
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => voices,
      addEventListener: (_event: string, listener: () => void) => { listeners.add(listener); },
      removeEventListener: (_event: string, listener: () => void) => { listeners.delete(listener); },
    });
    const settings = useSettingsStore.getState();
    vi.spyOn(useSettingsStore, 'getState').mockReturnValue({ ...settings, ttsEnabled: true,
      ttsProvidersConfig: { ...settings.ttsProvidersConfig,
        'browser-native-tts': { apiKey: '', baseUrl: '', enabled: true } },
    });
    const oldSpeech = { ...speech('old'), text: '先看旧条件然后得出旧结论。' };
    const newSpeech = { ...speech('new'), text: '先看新条件然后得出新结论。' };
    const h = harness([
      { ...note('old-board'), speechId: oldSpeech.id, speechAnchor: { quote: '旧条件' } }, oldSpeech,
      { ...note('new-board'), speechId: newSpeech.id, speechAnchor: { quote: '新条件' } }, newSpeech,
    ]);
    h.play.mockResolvedValue(false);
    h.playback.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveLength(1);
    expect(speak).not.toHaveBeenCalled();
    if (interruption === 'pause') h.playback.pause();
    else expect(h.playback.playSpeechAt(3)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    voices = [{ voiceURI: 'test-voice', lang: 'zh-CN' } as SpeechSynthesisVoice];
    for (const listener of [...listeners]) listener();
    await vi.advanceTimersByTimeAsync(0);
    if (interruption === 'pause') {
      expect(speak).not.toHaveBeenCalled();
      h.playback.resume();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(speak).toHaveBeenCalledOnce();
    expect(spoken[0]).not.toBe(created[0]);
    const stale = spoken[0];
    const nextIndex = interruption === 'pause' ? 3 : 1;
    const nextSpeech = interruption === 'pause' ? newSpeech : oldSpeech;
    const nextBoard = interruption === 'pause' ? 'new-board' : 'old-board';
    expect(h.playback.playSpeechAt(nextIndex)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(speak).toHaveBeenCalledTimes(2);
    const current = spoken[1];
    expect(current.text).toBe(nextSpeech.text);
    current.onboundary!({ charIndex: 2 });
    current.onboundary!({ charIndex: 3 });
    const before = structuredClone(useWhiteboardDrawingStore.getState().frames);
    expect(before[nextBoard].progress).toBeGreaterThan(0);
    expect(before[nextBoard].progress).toBeLessThan(1);
    const cursor = h.playback.getSnapshot();
    stale.onboundary!({ charIndex: stale.text.length - 1 });
    stale.onend!();
    await vi.advanceTimersByTimeAsync(0);
    expect(useWhiteboardDrawingStore.getState().frames).toEqual(before);
    expect(h.playback.getSnapshot()).toEqual(cursor);
    expect(h.playback.getMode()).toBe('playing');
    expect(speak).toHaveBeenCalledTimes(2);
    expect(h.onComplete).not.toHaveBeenCalled();
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('clears the erasing presentation flag immediately when playback stops mid-clear', async () => {
    const h = harness([{ id: 'open', type: 'wb_open' }, note('first'), { id: 'clear', type: 'wb_clear' }, speech('future')]);
    h.playback.start();
    await vi.advanceTimersByTimeAsync(2520);
    expect(useCanvasStore.getState().whiteboardClearing).toBe(true);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    h.playback.stop();
    expect(useCanvasStore.getState().whiteboardClearing).toBe(false);
    expect(useWhiteboardDrawingStore.getState()).toMatchObject({ scope: null, frames: {} });
    await vi.advanceTimersByTimeAsync(4000);
    expect(useCanvasStore.getState().whiteboardClearing).toBe(false);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    expect(h.play).not.toHaveBeenCalled();
    expect(h.onComplete).not.toHaveBeenCalled();
  });

  it('finishes the retained old page ink when a page change has no replacement drawing clock', async () => {
    const h = harness();
    useCanvasStore.getState().setWhiteboardOpen(true);
    const writing = h.actionEngine.execute(note('first'));
    await vi.advanceTimersByTimeAsync(100);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBeGreaterThan(0);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBeLessThan(1);
    h.stage.setState({ currentSceneId: 'page-b' });
    await vi.advanceTimersByTimeAsync(100);
    await writing;
    expect(useWhiteboardDrawingStore.getState()).toMatchObject({ scope: 'stage:page-a', frames: { first: { progress: 1 } } });
    expect(h.elements('page-b')).toEqual([]);
    h.stage.setState({ currentSceneId: 'page-a' });
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(useWhiteboardDrawingStore.getState().frames.first.progress).toBe(1);
  });

  it('releases an in-flight draw and invalidates queued commands when its engine is disposed', async () => {
    const h = harness();
    useCanvasStore.getState().setWhiteboardOpen(true);
    const first = h.actionEngine.execute(note('first'));
    const second = h.actionEngine.execute(note('second'));
    await vi.advanceTimersByTimeAsync(100);
    h.actionEngine.dispose();
    await vi.advanceTimersByTimeAsync(4000);
    await Promise.all([first, second]);
    expect(h.elements().map((element) => element.id)).toEqual(['first']);
    expect(useWhiteboardDrawingStore.getState()).toMatchObject({ scope: null, frames: {} });
  });
});
