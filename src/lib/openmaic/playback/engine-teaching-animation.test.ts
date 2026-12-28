import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackEngine } from './engine';
import type { ActionEngine } from '../action/engine';
import type { AudioPlayer } from '../utils/audio-player';
import type { Scene } from '../types/stage';
import type { Action, SpeechAction } from '../types/action';
import type { TeachingAnimationResource } from '../teaching-animation/types';
import { animationManuscriptFingerprint } from '../teaching-animation/resource';
import { useTeachingAnimationStore } from '../store/teaching-animation';
import { useCanvasStore } from '../store/canvas';
import { useSettingsStore } from '../store/settings';
import { createDefaultSlideContent } from '../api/stage-api-defaults';

const speech: SpeechAction = { id: 'speech', type: 'speech', text: '条件变换返回', audioUrl: '/isolated.wav', audioDurationSec: 6,
  speechAlignment: { status: 'aligned', version: 'test', textHash: '', audioHash: '', spans: Array.from('条件变换返回', (text, i) => ({ text, startChar: i, endChar: i + 1, startMs: i * 1000, endMs: (i + 1) * 1000 })) } };
const binding = (quote: string) => ({ speechId: speech.id, speechAnchor: { quote } });
const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 1, id: 'resource', title: '独立动画', question: '发生了什么变化', rationale: '观察变化过程', visualIdea: '实体移动而文字保持', sourceBasis: ['教材'],
  manuscriptFingerprint: animationManuscriptFingerprint([speech]), width: 1280, height: 720,
  layers: [{ id: 'text', kind: 'text', text: '条件', width: 200, height: 60, fontSize: 30, label: '必要条件' }],
  beats: [{ ...binding('条件'), id: 'a', goal: '条件', explanation: '依据', durationMs: 1000, poses: [{ layerId: 'text', x: 50, y: 100 }] },
    { ...binding('变换'), id: 'b', goal: '变化', explanation: '依据', durationMs: 1000, poses: [{ layerId: 'text', x: 500, y: 200 }] }], exit: binding('返回') };
const cleanups: (() => void)[] = [];
function harness(options: { stale?: boolean; audio?: boolean; sceneId?: string; resource?: TeachingAnimationResource | null; speech?: SpeechAction; cues?: Action[];
  teachingSurface?: Scene['teachingSurface']; audioReady?: Promise<boolean> } = {}) {
  let media = 0; let active = false; let playing = false; let ended: (() => void) | undefined;
  const player = { play: vi.fn(async (_id: string, _url: string, ratio = 0) => { media = ratio * 6000; active = options.audio !== false; playing = active; return active; }),
    getCurrentTime: () => media, getDuration: () => 6000, hasActiveAudio: () => active, isPlaying: () => playing,
    pause: vi.fn(() => { playing = false; }), resume: vi.fn(() => { playing = true; }), stop: vi.fn(() => { active = false; playing = false; }),
    onEnded: (callback: () => void) => { ended = callback; }, preloadNext: vi.fn() } as unknown as AudioPlayer;
  if (options.audioReady) player.play = vi.fn(async () => options.audioReady!);
  const actionEngine = { execute: vi.fn().mockResolvedValue(undefined), clearEffects: vi.fn(), restoreWhiteboard: vi.fn().mockResolvedValue(undefined),
    executeWhiteboardTimeline: vi.fn(), resetWhiteboardDrawing: vi.fn() } as unknown as ActionEngine;
  const scene: Scene = { id: options.sceneId ?? 'scene', stageId: 'stage', order: 0, title: '独立动画', type: 'slide', content: createDefaultSlideContent(),
    actions: [...options.cues ?? [], options.stale ? { ...speech, text: speech.text + '修改' } : options.speech ?? speech],
    teachingAnimations: options.resource === null ? [] : [options.resource ?? resource],
    ...(options.teachingSurface ? { teachingSurface: options.teachingSurface } : {}) };
  const engine = new PlaybackEngine([scene], actionEngine, player);
  cleanups.push(() => engine.stop());
  return { engine, actionEngine, player, end: () => ended?.(), setMedia: (value: number) => { media = value; } };
}
beforeEach(() => {
  vi.useFakeTimers();
  useTeachingAnimationStore.setState({ scope: null, live: null, history: [], reviewId: null, dismissed: null, ownsSurface: false, diagnostics: [] });
  useCanvasStore.getState().setWhiteboardOpen(false);
  useSettingsStore.setState({ ttsEnabled: true, playbackSpeed: 1 });
});
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('independent instructional resource playback', () => {
  it('shows the real initial frame while full-animation page audio is loading and before a delayed first anchor', async () => {
    let ready!: (started: boolean) => void;
    const delayed = structuredClone(resource);
    delayed.beats[0].speechAnchor = { quote: '件' };
    const h = harness({ teachingSurface: 'animation', resource: delayed,
      audioReady: new Promise<boolean>((resolve) => { ready = resolve; }) });
    h.engine.start();
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0 });
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    expect(useTeachingAnimationStore.getState().history).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0 });
    ready(true); await vi.advanceTimersByTimeAsync(0);
    // This explicit loading stub has no active audio clock; preview stays at
    // the actual initial state until the media provider starts its clock.
    expect(useTeachingAnimationStore.getState().history).toEqual([]);
    h.engine.stop();
    const playing = harness({ teachingSurface: 'animation', resource: delayed });
    playing.engine.start(); await vi.advanceTimersByTimeAsync(0);
    playing.setMedia(500); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0 });
    expect(useTeachingAnimationStore.getState().history).toEqual([]);
    playing.setMedia(1500); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0.5 });
  });
  it('holds completed frames after exit for full-animation pages while ordinary pages still return to PPT', async () => {
    const h = harness({ teachingSurface: 'animation' }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    h.setMedia(4000); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 1, progress: 1 });
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    h.engine.playSpeechAt(0, 0.05); await vi.advanceTimersByTimeAsync(0);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0.3 });
  });
  it('uses actual media time, freezes on pause and never creates whiteboard elements', async () => {
    const h = harness(); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    h.setMedia(400); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0.4 });
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    h.engine.pause(); h.setMedia(800); await vi.advanceTimersByTimeAsync(650);
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.4);
    h.engine.resume(); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.8);
    expect(h.actionEngine.executeWhiteboardTimeline).not.toHaveBeenCalled();
    expect(h.actionEngine.restoreWhiteboard).not.toHaveBeenCalled();
  });
  it('restores seek frames and resource history, then returns to the PPT at the exact exit anchor', async () => {
    const h = harness(); h.engine.playSpeechAt(0, 0.4); await vi.advanceTimersByTimeAsync(0);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 1, progress: 0.4 });
    h.engine.playSpeechAt(0, 0.05); await vi.advanceTimersByTimeAsync(0);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0.3 });
    expect(useTeachingAnimationStore.getState().history[0].cursor.beatIndex).toBe(1);
    h.setMedia(4000); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live).toBeNull();
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
    const entry = useTeachingAnimationStore.getState().history[0];
    expect(entry.cursor).toMatchObject({ beatIndex: 1, progress: 1 });
    useTeachingAnimationStore.getState().review(entry.id);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    useTeachingAnimationStore.getState().dismiss();
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
  });
  it('keeps an explicitly dismissed resource closed as its media clock continues', async () => {
    const h = harness(); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    useTeachingAnimationStore.getState().dismiss(); h.setMedia(500); await vi.advanceTimersByTimeAsync(80);
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.5);
    expect(useTeachingAnimationStore.getState().ownsSurface).toBe(false);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
  });
  it('does not multiply media time a second time at 1.5x and ignores a stopped page audio callback', async () => {
    const old = harness({ sceneId: 'old' }); old.engine.start(); await vi.advanceTimersByTimeAsync(0);
    old.setMedia(500); await vi.advanceTimersByTimeAsync(40);
    old.engine.stop();
    useSettingsStore.setState({ playbackSpeed: 1.5 });
    const current = harness({ sceneId: 'new' }); current.engine.start(); await vi.advanceTimersByTimeAsync(0);
    current.setMedia(800); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.8);
    old.end(); await vi.advanceTimersByTimeAsync(0);
    expect(useTeachingAnimationStore.getState().scope).toBe('stage:new');
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.8);
    expect(current.engine.getMode()).toBe('playing');
    old.engine.stop();
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.8);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
  });
  it('ignores repeated cleanup from an old engine after the same page starts a new engine', async () => {
    const old = harness(); old.engine.start(); await vi.advanceTimersByTimeAsync(0); old.engine.stop();
    const current = harness(); current.engine.start(); await vi.advanceTimersByTimeAsync(0);
    current.setMedia(800); await vi.advanceTimersByTimeAsync(40);
    old.engine.stop();
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.8);
    expect(useTeachingAnimationStore.getState().ownsSurface).toBe(true);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    current.setMedia(900); await vi.advanceTimersByTimeAsync(40);
    expect(useTeachingAnimationStore.getState().live?.progress).toBe(0.9);
  });

  it.each(['regenerated', 'removed', 'stale'] as const)('removes an obsolete same-page history before the replacement engine starts: %s', async (change) => {
    const old = harness(); old.engine.start(); await vi.advanceTimersByTimeAsync(0);
    old.setMedia(4000); await vi.advanceTimersByTimeAsync(40); old.engine.stop();
    const entry = useTeachingAnimationStore.getState().history[0];
    useTeachingAnimationStore.getState().review(entry.id);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    harness(change === 'regenerated' ? { resource: { ...resource, title: '重新编排的图示' } }
      : change === 'removed' ? { resource: null } : { stale: true });
    expect(useTeachingAnimationStore.getState().history).toEqual([]);
    expect(useTeachingAnimationStore.getState().reviewId).toBeNull();
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
    useTeachingAnimationStore.getState().review(entry.id);
    expect(useTeachingAnimationStore.getState().ownsSurface).toBe(false);
  });

  it('preserves already taught history when an unchanged page recreates its engine', async () => {
    const old = harness(); old.engine.start(); await vi.advanceTimersByTimeAsync(0);
    old.setMedia(4000); await vi.advanceTimersByTimeAsync(40); old.engine.stop();
    const entry = useTeachingAnimationStore.getState().history[0];
    harness({ resource: structuredClone(resource) });
    expect(useTeachingAnimationStore.getState().history).toEqual([entry]);
    useTeachingAnimationStore.getState().review(entry.id);
    expect(useTeachingAnimationStore.getState().ownsSurface).toBe(true);
  });
  it.each([null, [null]])('continues actual narration with a PPT diagnostic instead of throwing on broken saved alignment: %j', async (spans) => {
    const broken = { ...speech, speechAlignment: { ...speech.speechAlignment!, spans } } as unknown as SpeechAction;
    const h = harness({ speech: broken }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    h.setMedia(2000); await vi.advanceTimersByTimeAsync(40);
    expect(h.player.play).toHaveBeenCalled(); expect(h.engine.getMode()).toBe('playing');
    expect(useTeachingAnimationStore.getState().live).toBeNull();
    expect(useTeachingAnimationStore.getState().history).toEqual([]);
    expect(useTeachingAnimationStore.getState().diagnostics.join()).toContain('对齐');
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
  });
  it('uses actual browser speech boundaries and ignores canceled utterance callbacks', async () => {
    class Utterance {
      text: string; rate = 1; volume = 1; lang = ''; voice = null;
      onboundary?: (event: { charIndex: number }) => void;
      onend?: () => void;
      onerror?: (event: { error: string }) => void;
      constructor(text: string) { this.text = text; }
    }
    const spoken: Utterance[] = [];
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    vi.stubGlobal('speechSynthesis', { speak: (utterance: Utterance) => { spoken.push(utterance); }, cancel: vi.fn(),
      getVoices: () => [{ voiceURI: 'test', lang: 'zh-CN' }], addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const settings = useSettingsStore.getState();
    vi.spyOn(useSettingsStore, 'getState').mockReturnValue({ ...settings, ttsEnabled: true,
      ttsProvidersConfig: { ...settings.ttsProvidersConfig, 'browser-native-tts': { enabled: true, apiKey: '', baseUrl: '' } } });
    const h = harness({ audio: false }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    const old = spoken[0]; old.onboundary?.({ charIndex: 1 });
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0.5 });
    h.engine.pause(); old.onboundary?.({ charIndex: 3 }); old.onend?.(); await vi.advanceTimersByTimeAsync(650);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 0.5 });
    h.engine.resume(); await vi.advanceTimersByTimeAsync(0);
    expect(spoken[1].text).toBe(old.text.slice(1));
    // The new utterance starts at character 1. Its offset 2 is character 3
    // on the original animation timeline.
    spoken[1].onboundary?.({ charIndex: 2 });
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 1, progress: 0.5 });
    old.onend?.(); old.onboundary?.({ charIndex: 5 });
    expect(useTeachingAnimationStore.getState().live?.beatIndex).toBe(1);
  });
  it('retains a true diagnostic for a stale manuscript and continues the original narration', async () => {
    const h = harness({ stale: true }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    expect(useTeachingAnimationStore.getState().live).toBeNull();
    expect(useTeachingAnimationStore.getState().diagnostics.join()).toContain('指纹已过期');
    expect(h.player.play).toHaveBeenCalled();
  });
  it('shows only reached static steps during no-audio reading instead of inventing anchor milliseconds', async () => {
    useSettingsStore.setState({ ttsEnabled: false });
    const h = harness({ audio: false }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 1 });
    await vi.advanceTimersByTimeAsync(600);
    expect(useTeachingAnimationStore.getState().live).toMatchObject({ beatIndex: 0, progress: 1 });
    expect(useTeachingAnimationStore.getState().diagnostics.join()).toContain('无音频');
    h.engine.pause(); await vi.advanceTimersByTimeAsync(3000);
    expect(useTeachingAnimationStore.getState().live?.beatIndex).toBe(0);
    h.engine.resume(); await vi.advanceTimersByTimeAsync(3000);
    expect(useTeachingAnimationStore.getState().live).toBeNull();
    expect(useTeachingAnimationStore.getState().history[0].cursor).toMatchObject({ beatIndex: 1, progress: 1 });
  });
});


it('suppresses a stored PPT cue only while the animation is actually visible and restores it on dismissal', async () => {
  const cue: Action = { id: 'ppt-fallback', type: 'spotlight', elementId: 'condition', speechId: speech.id,
    speechAnchor: { quote: speech.text }, endSpeechAnchor: { quote: '返回' } };
  const h = harness({ cues: [cue] }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
  h.setMedia(1000); await vi.advanceTimersByTimeAsync(40);
  expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
  expect(h.actionEngine.execute).not.toHaveBeenCalledWith(expect.objectContaining({ id: cue.id }));
  useTeachingAnimationStore.getState().dismiss();
  await vi.advanceTimersByTimeAsync(40);
  expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
  expect(h.actionEngine.execute).toHaveBeenCalledWith(expect.objectContaining({ id: cue.id, type: 'spotlight' }));
});

it('uses the saved PPT cue when coarse audio alignment cannot play the HTML animation', async () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, layers: [], scene: { html: '<p data-node="text">条件变换返回</p>', css: 'p{font-size:32px}' },
    beats: resource.beats.map((beat) => ({ ...beat, poses: [], states: [{ nodeId: 'text' }] })) };
  const coarse: SpeechAction = { ...speech, speechAlignment: { ...speech.speechAlignment!, spans: [{ text: speech.text,
    startChar: 0, endChar: speech.text.length, startMs: 0, endMs: 6000 }] } };
  const cue: Action = { id: 'ppt-fallback', type: 'spotlight', elementId: 'condition', speechId: speech.id, speechAnchor: { quote: speech.text } };
  const h = harness({ speech: coarse, resource: html, cues: [cue] }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
  h.setMedia(1000); await vi.advanceTimersByTimeAsync(40);
  expect(useTeachingAnimationStore.getState().live).toBeNull();
  expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
  expect(h.actionEngine.execute).toHaveBeenCalledWith(expect.objectContaining({ id: cue.id, type: 'spotlight' }));
});
