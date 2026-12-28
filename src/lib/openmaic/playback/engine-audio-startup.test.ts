import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionEngine } from '@openmaic/lib/action/engine';
import { useSettingsStore } from '@openmaic/lib/store/settings';
import type { Scene, SlideContent } from '@openmaic/lib/types/stage';
import type { AudioPlayer } from '@openmaic/lib/utils/audio-player';
import { PlaybackEngine } from './engine';

function emptySlide(): SlideContent {
  return { type: 'slide', canvas: {
    id: 'audio-slide', viewportSize: 1000, viewportRatio: 0.5625,
    theme: { backgroundColor: '#fff', themeColors: ['#16766d'], fontColor: '#222', fontName: 'sans-serif' },
    elements: [],
  } };
}

type PlaybackSceneFixture = Pick<Scene, 'id' | 'actions'> & { type: 'slide' | 'quiz'; ttsPolicy?: Scene['ttsPolicy'] };

function createPendingNarration(scenes?: PlaybackSceneFixture[]) {
  let resolvePlayback!: (started: boolean) => void;
  let rejectPlayback!: (error: Error) => void;
  const pendingPlayback = new Promise<boolean>((resolve, reject) => {
    resolvePlayback = resolve;
    rejectPlayback = reject;
  });
  let active = true;
  let playing = false;
  let currentTimeMs = 0;
  let onEnded: (() => void) | undefined;
  const play = vi.fn().mockImplementationOnce(() => pendingPlayback).mockImplementation(() => {
    active = true;
    playing = true;
    return Promise.resolve(true);
  });
  const preloadNext = vi.fn();
  const player = {
    play,
    preloadNext,
    onEnded: vi.fn((callback: () => void) => { onEnded = callback; }),
    pause: vi.fn(() => { playing = false; }),
    resume: vi.fn(),
    stop: vi.fn(() => { active = false; playing = false; }),
    hasActiveAudio: vi.fn(() => active),
    isPlaying: vi.fn(() => playing),
    getCurrentTime: vi.fn(() => currentTimeMs),
    getDuration: vi.fn(() => 10_000),
  } as unknown as AudioPlayer;
  const actionEngine = {
    clearEffects: vi.fn(),
    restoreWhiteboard: vi.fn().mockResolvedValue(undefined),
  } as unknown as ActionEngine;
  const scene: Scene = {
    id: 'lesson',
    stageId: 'audio-stage', title: 'Audio lesson', order: 0,
    type: 'slide',
    content: emptySlide(),
    ttsPolicy: 'target-duration',
    actions: [
      { id: 'first', type: 'speech', text: '首页第一句', audioUrl: '/first.wav' },
      { id: 'second', type: 'speech', text: '下一句', audioUrl: '/second.wav' },
    ],
  };
  const onSpeechStart = vi.fn();
  const onSpeechProgress = vi.fn();
  const onComplete = vi.fn();
  const engine = new PlaybackEngine((scenes ?? [scene]).map((item, index): Scene => ({
    stageId: 'audio-stage', title: item.id, order: index,
    ...item,
    ...(item.type === 'quiz' ? { type: 'quiz', content: { type: 'quiz', questions: [] } }
      : { type: 'slide', content: emptySlide() }),
  })), actionEngine, player, {
    onSpeechStart,
    onSpeechProgress,
    onComplete,
    onError: vi.fn(),
  });
  return {
    engine, play, preloadNext, onSpeechStart, onSpeechProgress, onComplete,
    fail(error: Error | null) {
      active = false;
      if (error) rejectPlayback(error);
      else resolvePlayback(false);
    },
    startAudio() {
      active = true;
      playing = true;
      resolvePlayback(true);
    },
    advanceAudio(timeMs: number) { currentTimeMs = timeMs; },
    endAudio() {
      active = false;
      playing = false;
      onEnded?.();
    },
  };
}

describe('PlaybackEngine audio startup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const settings = useSettingsStore.getState();
    vi.spyOn(useSettingsStore, 'getState').mockReturnValue({
      ...settings,
      ttsProvidersConfig: {
        ...settings.ttsProvidersConfig,
        'browser-native-tts': { apiKey: '', baseUrl: '', enabled: false },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('does not skip or start twice when pause and resume race with subtitle restoration', async () => {
    const { engine, play, startAudio } = createPendingNarration();
    engine.playSpeechAt(0, 0, 2750, 3);
    engine.pause();
    engine.resume();
    await vi.advanceTimersByTimeAsync(0);
    startAudio();
    await vi.advanceTimersByTimeAsync(0);
    expect(play.mock.calls).toEqual([['', '/first.wav', 0, 2750]]);
    engine.stop();
  });

  it('keeps the interrupted position across follow-up questions and an unsuccessful discussion', async () => {
    const { engine, play, startAudio, advanceAudio } = createPendingNarration();
    engine.start();
    startAudio();
    await vi.advanceTimersByTimeAsync(0);
    advanceAudio(7525);
    engine.pause();
    engine.handleUserInterrupt('第一问');
    engine.pause();
    engine.handleUserInterrupt('再问一次');
    engine.handleDiscussionError();
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(play.mock.calls).toEqual([['', '/first.wav', 0], ['', '/first.wav', 0.7525, 7525]]);
    engine.stop();
  });

  it('starts a browser voice at the selected original character and resumes from its last boundary', async () => {
    const text = '第一句。  第二句话。\n 第三句话。';
    const start = text.indexOf('第二');
    const spoken: SpeechSynthesisUtterance[] = [];
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} });
    vi.stubGlobal('speechSynthesis', {
      speak: (utterance: SpeechSynthesisUtterance) => spoken.push(utterance),
      cancel: vi.fn(), getVoices: () => [{ voiceURI: 'test', lang: 'zh-CN' }],
    });
    const settings = useSettingsStore.getState();
    vi.mocked(useSettingsStore.getState).mockReturnValue({ ...settings, ttsEnabled: true,
      ttsProvidersConfig: { ...settings.ttsProvidersConfig,
        'browser-native-tts': { apiKey: '', baseUrl: '', enabled: true } } });
    const { engine, fail, onSpeechProgress } = createPendingNarration([{
      id: 'native', type: 'slide', actions: [{ id: 'lecture', type: 'speech', text }],
    }]);
    engine.playSpeechAt(0, 0.25, 1000, start);
    await vi.advanceTimersByTimeAsync(0);
    fail(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(spoken[0].text).toBe('第二句话。');
    expect(onSpeechProgress.mock.calls).toEqual([[start / text.length]]);
    spoken[0].onboundary?.({ charIndex: 2 } as SpeechSynthesisEvent);
    engine.pause();
    engine.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(spoken[1].text).toBe('句话。');
    expect(onSpeechProgress).toHaveBeenLastCalledWith((start + 2) / text.length);
    spoken[0].onend?.({} as SpeechSynthesisEvent);
    spoken[1].onend?.({} as SpeechSynthesisEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(spoken.map((utterance) => utterance.text)).toEqual(['第二句话。', '句话。', '第三句话。']);
    expect(onSpeechProgress).toHaveBeenLastCalledWith(text.indexOf('第三') / text.length);
    engine.stop();
  });

  it.each([
    ['failed download', new Error('Narration download failed'), 0],
    ['missing narration', null, 0],
    ['failed subtitle seek', new Error('Narration seek failed'), 0.4],
  ] as const)('retries the unheard speech after %s settles while paused', async (_label, error, startRatio) => {
    const { engine, play, fail, onSpeechStart, onComplete } = createPendingNarration();
    if (startRatio > 0) engine.playSpeechAt(0, startRatio);
    else engine.start();
    await vi.advanceTimersByTimeAsync(0);
    engine.pause();
    fail(error);
    await vi.advanceTimersByTimeAsync(0);

    expect(onSpeechStart.mock.calls.map(([text]) => text)).toEqual(['首页第一句']);
    // The Play control resumes a paused engine or continues a failed idle cue.
    if (engine.getMode() === 'paused') engine.resume();
    else engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);

    expect(play.mock.calls).toEqual([
      ['', '/first.wav', startRatio],
      ['', '/first.wav', startRatio],
    ]);
    expect(onSpeechStart.mock.calls.map(([text]) => text)).toEqual(['首页第一句', '首页第一句']);
    expect(onComplete).not.toHaveBeenCalled();
    engine.stop();
  });

  it('samples the actual media clock on hide, stop and seek without advancing a pending clip', async () => {
    const { engine, startAudio, advanceAudio, onSpeechProgress } = createPendingNarration();
    engine.start();
    engine.captureSpeechProgress();
    expect(onSpeechProgress.mock.calls).toEqual([[0]]);
    startAudio();
    await vi.advanceTimersByTimeAsync(0);
    advanceAudio(7999);
    engine.captureSpeechProgress();
    expect(onSpeechProgress).toHaveBeenLastCalledWith(0.7999);
    advanceAudio(8000);
    engine.playSpeechAt(1, 0.5);
    expect(onSpeechProgress.mock.calls).toContainEqual([0.8]);
    await vi.advanceTimersByTimeAsync(0);
    advanceAudio(8500);
    engine.stop();
    expect(onSpeechProgress).toHaveBeenLastCalledWith(0.85);
    advanceAudio(9500);
    engine.captureSpeechProgress();
    expect(onSpeechProgress).toHaveBeenLastCalledWith(0.85);
  });

  it('captures the final media position when paused between clock ticks', async () => {
    const { engine, startAudio, advanceAudio, onSpeechProgress } = createPendingNarration();
    engine.start();
    startAudio();
    await vi.advanceTimersByTimeAsync(0);
    advanceAudio(8000);
    engine.pause();
    expect(onSpeechProgress).toHaveBeenLastCalledWith(0.8);
    engine.stop();
  });

  it('tracks reading fallback progress without counting paused time', async () => {
    const { engine, fail, onSpeechProgress } = createPendingNarration([
      { id: 'reading', type: 'slide', actions: [{ id: 'a', type: 'speech', text: '先读题' }] },
    ]);
    engine.start();
    fail(null);
    await vi.advanceTimersByTimeAsync(600);
    engine.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(onSpeechProgress.mock.lastCall?.[0]).toBeCloseTo(0.3);
    engine.resume();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSpeechProgress.mock.lastCall?.[0]).toBeCloseTo(0.8);
    engine.stop();
  });

  it('waits for delayed playback before advancing subtitles or the next speech', async () => {
    const {
      engine, play, startAudio, advanceAudio, endAudio,
      onSpeechStart, onSpeechProgress, onComplete,
    } = createPendingNarration();
    engine.start();
    await vi.advanceTimersByTimeAsync(15_000);

    expect(play).toHaveBeenCalledOnce();
    expect(onSpeechProgress.mock.calls).toEqual([[0]]);
    expect(onSpeechStart.mock.calls.map(([text]) => text)).toEqual(['首页第一句']);
    expect(onComplete).not.toHaveBeenCalled();

    startAudio();
    await vi.advanceTimersByTimeAsync(0);
    advanceAudio(2_000);
    await vi.advanceTimersByTimeAsync(80);
    expect(onSpeechProgress).toHaveBeenLastCalledWith(0.2);
    expect(play).toHaveBeenCalledOnce();

    endAudio();
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenLastCalledWith('', '/second.wav', 0);
    expect(onSpeechStart.mock.calls.map(([text]) => text)).toEqual(['首页第一句', '下一句']);
    engine.stop();
  });

  it.each([
    ['same page', [{ id: 'next', type: 'speech', text: '下一句', audioUrl: '/next.mp3' }], [], '/next.mp3'],
    ['adjacent lecture page', [], [{ id: 'next-page', type: 'slide', actions: [{ id: 'next', type: 'speech', text: '下一页', audioUrl: '/next.mp3' }] }], '/next.mp3'],
    ['discussion', [{ id: 'discuss', type: 'discussion' }, { id: 'next', type: 'speech', text: '下一句', audioUrl: '/next.mp3' }], [], undefined],
    ['quiz gate', [], [{ id: 'quiz', type: 'quiz', actions: [{ id: 'next', type: 'speech', text: '测验', audioUrl: '/quiz.mp3' }] }], undefined],
    ['unprepared narration', [{ id: 'unprepared', type: 'speech', text: '尚未生成' }, { id: 'next', type: 'speech', text: '下一句', audioUrl: '/next.mp3' }], [], undefined],
    ['more distant page', [], [{ id: 'empty', type: 'slide', actions: [] }, { id: 'distant', type: 'slide', actions: [{ id: 'next', type: 'speech', text: '后续页', audioUrl: '/distant.mp3' }] }], undefined],
  ])('limits speculative audio to the next contiguous lecture segment: %s', async (_label, laterActions, laterScenes, expectedUrl) => {
    const { engine, startAudio, preloadNext } = createPendingNarration([
      { id: 'current', type: 'slide', actions: [
        { id: 'first', type: 'speech', text: '当前讲解', audioUrl: '/current.mp3' },
        ...laterActions,
      ] },
      ...laterScenes,
    ] as PlaybackSceneFixture[]);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(preloadNext).not.toHaveBeenCalled();
    startAudio();
    await vi.advanceTimersByTimeAsync(0);
    expect(preloadNext).toHaveBeenCalledExactlyOnceWith(expectedUrl);
    engine.stop();
  });
});
