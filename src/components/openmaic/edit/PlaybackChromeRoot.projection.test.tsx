import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSyncState } from '@openmaic/components/stage-experience';
import type { Scene } from '@openmaic/lib/types/stage';
import type { PlaybackEngineCallbacks } from '@openmaic/lib/playback/types';
import { useSettingsStore } from '@openmaic/lib/store/settings';
import { useStageStore } from '@openmaic/lib/store';
import { dispatchPlaybackModalBlock } from '@openmaic/lib/playback/activity-events';

const playback = vi.hoisted(() => ({ engines: [] as Array<{
  mode: string; cursor: number; complete: () => void; pause: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn>;
  continuePlayback: ReturnType<typeof vi.fn>; restoreFromSnapshot: ReturnType<typeof vi.fn>;
}>, tts: { pause: vi.fn(), resume: vi.fn(), cleanup: vi.fn() } }));

vi.mock('@openmaic/lib/playback', () => ({
  computePlaybackView: () => ({ isTopicActive: false, isInLiveFlow: false }),
  PlaybackEngine: class {
    mode = 'idle';
    cursor = 0;
    pause = vi.fn(() => { this.mode = 'paused'; });
    resume = vi.fn(() => { this.mode = 'playing'; });
    continuePlayback = vi.fn(() => { this.mode = 'playing'; });
    restoreFromSnapshot = vi.fn((snapshot: PlaybackSyncState['snapshot']) => { this.cursor = snapshot.actionIndex; });
    stop = vi.fn(() => { this.mode = 'idle'; });
    getMode = () => this.mode;
    getSnapshot = () => ({ sceneId: 'one', sceneIndex: 0, actionIndex: this.cursor, consumedDiscussions: [] });
    start = vi.fn(() => { this.mode = 'playing'; });
    complete = () => { this.mode = 'idle'; this.callbacks.onComplete?.(); };
    constructor(_scenes: unknown, _actions: unknown, _audio: unknown, private callbacks: PlaybackEngineCallbacks) { playback.engines.push(this); }
  },
}));
vi.mock('@openmaic/lib/action/engine', () => ({ ActionEngine: class {} }));
vi.mock('@openmaic/lib/utils/audio-player', () => ({ createAudioPlayer: () => ({
  requestPlaybackWarmup: vi.fn(), setMuted: vi.fn(), setVolume: vi.fn(), setPlaybackRate: vi.fn(),
  pause: vi.fn(), resume: vi.fn(), isPlaying: () => false, hasActiveAudio: () => false, destroy: vi.fn(),
}) }));
vi.mock('@openmaic/lib/hooks/use-discussion-tts', () => ({ useDiscussionTTS: () => playback.tts }));
vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@openmaic/components/stage/scene-sidebar', () => ({ SceneSidebar: () => null }));
vi.mock('@openmaic/components/canvas/canvas-area', () => ({ CanvasArea: () => <div>Projected canvas</div> }));
vi.mock('@openmaic/components/roundtable', () => ({ Roundtable: () => null }));
vi.mock('@openmaic/components/roundtable/lecture-subtitle-dock', () => ({ mergeFragmentedLectureCues: (cues: unknown) => cues }));
vi.mock('@openmaic/components/chat/chat-area', () => ({ ChatArea: () => null }));
vi.mock('@openmaic/lib/orchestration/registry/store', () => ({
  agentsToParticipants: () => [],
  useAgentRegistry: Object.assign((selector: (state: { agents: object }) => unknown) => selector({ agents: {} }), {
    getState: () => ({ getAgent: () => undefined }),
  }),
}));

import { PlaybackChromeRoot } from './PlaybackChromeRoot';

beforeEach(() => {
  playback.engines.length = 0;
  const scene = { id: 'one', stageId: 'room', title: '投屏页面', type: 'slide', order: 0,
    actions: [{ id: 'speech', type: 'speech', text: '教师讲解。' }],
    content: { type: 'slide', canvas: { id: 'canvas', viewportSize: 1000, viewportRatio: 0.5625,
      theme: { backgroundColor: '#ffffff', fontName: 'Arial', fontColor: '#000000', themeColors: [] }, elements: [] } },
  } as Scene;
  useStageStore.setState({ mode: 'playback', stage: { id: 'room', name: '资源', createdAt: 1, updatedAt: 1 },
    scenes: [scene], currentSceneId: scene.id, outlines: [], generatingOutlines: [], failedOutlines: [] });
});
afterEach(() => {
  cleanup();
  dispatchPlaybackModalBlock({ source: 'learning-display', blocked: false, restorePlayback: false });
  dispatchPlaybackModalBlock({ source: 'learning-introduction', blocked: false, restorePlayback: false });
  useStageStore.getState().clearStore();
});

const state = (version: number, actionIndex: number): PlaybackSyncState => ({ version, engineMode: 'playing',
  snapshot: { sceneId: 'one', sceneIndex: 0, actionIndex, consumedDiscussions: [] } });

describe('projected resource display interruption', () => {
  it('does not start a newly mounted projection behind an existing block and catches up to the latest teacher state on return', () => {
    dispatchPlaybackModalBlock({ source: 'learning-display', blocked: true, restorePlayback: false });
    const view = render(<PlaybackChromeRoot experience="projected-readonly" playbackState={state(1, 1)} />);
    const engine = playback.engines[0];
    expect(engine.continuePlayback).not.toHaveBeenCalled();
    expect(engine.resume).not.toHaveBeenCalled();
    const latest = state(2, 4);
    view.rerender(<PlaybackChromeRoot experience="projected-readonly" playbackState={latest} />);
    expect(engine.restoreFromSnapshot).not.toHaveBeenCalled();
    act(() => dispatchPlaybackModalBlock({ source: 'learning-display', blocked: false, restorePlayback: false }));
    expect(engine.restoreFromSnapshot).toHaveBeenLastCalledWith(latest.snapshot);
    expect(engine.continuePlayback).toHaveBeenCalledOnce();
    expect(playback.engines).toHaveLength(1);
  });

  it('keeps an existing projection paused through teacher updates and resumes even if props/version do not change during interruption', () => {
    const snapshot = state(5, 2);
    const view = render(<PlaybackChromeRoot experience="projected-readonly" playbackState={snapshot} />);
    const engine = playback.engines[0];
    expect(engine.mode).toBe('playing');
    act(() => dispatchPlaybackModalBlock({ source: 'learning-display', blocked: true, restorePlayback: false }));
    expect(engine.mode).toBe('paused');
    const newer = state(6, 7);
    view.rerender(<PlaybackChromeRoot experience="projected-readonly" playbackState={newer} />);
    expect(engine.cursor).toBe(2);
    expect(engine.resume).not.toHaveBeenCalled();
    act(() => dispatchPlaybackModalBlock({ source: 'learning-display', blocked: false, restorePlayback: false }));
    expect(engine.cursor).toBe(7);
    expect(engine.mode).toBe('playing');
    const restores = engine.restoreFromSnapshot.mock.calls.length;
    act(() => dispatchPlaybackModalBlock({ source: 'learning-display', blocked: true, restorePlayback: false }));
    act(() => dispatchPlaybackModalBlock({ source: 'learning-display', blocked: false, restorePlayback: false }));
    expect(engine.restoreFromSnapshot).toHaveBeenCalledTimes(restores + 1);
    expect(engine.mode).toBe('playing');
    expect(playback.engines).toHaveLength(1);
  });
});


describe('learning introduction interruption', () => {
  it.each(['before', 'after'] as const)('requires manual continuation when the introduction opens %s lecture completion', async (timing) => {
    vi.useFakeTimers();
    const previousAutoPlay = useSettingsStore.getState().autoPlayLecture;
    useSettingsStore.setState({ autoPlayLecture: true });
    try {
      const scene = useStageStore.getState().scenes[0];
      useStageStore.setState({ scenes: [scene, { ...scene, id: 'two', order: 1 }] });
      render(<PlaybackChromeRoot experience="student-course" />);
      const engine = playback.engines[0];
      if (timing === 'after') act(() => engine.complete());
      act(() => dispatchPlaybackModalBlock({ source: 'learning-introduction', blocked: true, restorePlayback: false }));
      if (timing === 'before') act(() => engine.complete());
      act(() => dispatchPlaybackModalBlock({ source: 'learning-introduction', blocked: false, restorePlayback: false }));
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      expect(useStageStore.getState().currentSceneId).toBe('one');
      expect(engine.resume).not.toHaveBeenCalled();
      expect(engine.continuePlayback).not.toHaveBeenCalled();

      fireEvent.keyDown(window, { key: ' ' });
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      expect(useStageStore.getState().currentSceneId).toBe('two');
    } finally {
      cleanup();
      useSettingsStore.setState({ autoPlayLecture: previousAutoPlay });
      vi.useRealTimers();
    }
  });
});
