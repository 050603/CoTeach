import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackEngine } from './engine';
import type { ActionEngine } from '../action/engine';
import type { AudioPlayer } from '../utils/audio-player';
import type { Scene } from '../types/stage';
import type { SpeechAction } from '../types/action';
import { createDefaultSlideContent } from '../api/stage-api-defaults';
import { useRelationshipPresentationStore } from '../store/relationship-presentation';
import { useSettingsStore } from '../store/settings';

const cleanups: Array<() => void> = [];
function harness(options: { audio?: boolean; missingBinding?: boolean; sceneId?: string; aligned?: boolean } = {}) {
  let media = 0; let active = false; let playing = false;
  const speech: SpeechAction = { id: 'speech', type: 'speech', text: '条件变化结果', audioUrl: '/test.wav', audioDurationSec: 6,
    ...(options.aligned === false ? {} : { speechAlignment: { status: 'aligned' as const, version: 'test', textHash: '', audioHash: '',
      spans: Array.from('条件变化结果', (text, index) => ({ text, startChar: index, endChar: index + 1, startMs: index * 1000, endMs: (index + 1) * 1000 })) } }) };
  const content = createDefaultSlideContent();
  content.canvas.elements = ['a', 'b', 'c'].map((id) => ({ id, type: 'text' as const, content: id, left: 30, top: 50,
    width: 200, height: 80, rotate: 0, defaultColor: '#000000', defaultFontName: 'Arial' }));
  content.canvas.relationshipPresentation = { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
    id: 'relation', sourceFingerprint: 'original', mode: 'phased', nodes: [{ id: 'a', label: '条件' }, { id: 'b', label: '变化' }, { id: 'c', label: '结果' }],
    edges: [], elementIds: ['a', 'b', 'c'], nodeElementIds: { a: ['a'], b: ['b'], c: ['c'] }, edgeElementIds: {},
    frames: ['条件', '变化', '结果'].map((label, index) => ({ id: `frame-${index}`, elementIds: [['a'], ['b'], ['c']][index],
      ...(options.missingBinding && index === 1 ? {} : { speechBinding: { speechId: speech.id, speechAnchor: { quote: label } } }) })),
  }] };
  const scene: Scene = { id: options.sceneId ?? 'page', stageId: 'stage', type: 'slide', order: 0, title: '关系', content, actions: [speech] };
  const player = { play: vi.fn(async (_id: string, _url: string, ratio = 0) => { media = ratio * 6000; active = options.audio !== false; playing = active; return active; }),
    getCurrentTime: () => media, getDuration: () => 6000, hasActiveAudio: () => active, isPlaying: () => playing,
    pause: vi.fn(() => { playing = false; }), resume: vi.fn(() => { playing = true; }), stop: vi.fn(() => { active = false; playing = false; }),
    onEnded: vi.fn(), preloadNext: vi.fn() } as unknown as AudioPlayer;
  const actions = { execute: vi.fn().mockResolvedValue(undefined), clearEffects: vi.fn(), restoreWhiteboard: vi.fn().mockResolvedValue(undefined),
    executeWhiteboardTimeline: vi.fn(), resetWhiteboardDrawing: vi.fn() } as unknown as ActionEngine;
  const engine = new PlaybackEngine([scene], actions, player);
  cleanups.push(() => engine.stop());
  return { engine, scene, player, setMedia: (value: number) => { media = value; } };
}

beforeEach(() => { vi.useFakeTimers(); useRelationshipPresentationStore.getState().clear(); useSettingsStore.setState({ ttsEnabled: false, playbackSpeed: 1 }); });
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('native relationship clock', () => {
  it('uses real media time, freezes during pause, and restores an earlier frame after seek', async () => {
    const h = harness(); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    h.setMedia(2100); await vi.advanceTimersByTimeAsync(40);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(1);
    h.engine.pause(); h.setMedia(4500); await vi.advanceTimersByTimeAsync(80);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(1);
    h.engine.resume(); await vi.advanceTimersByTimeAsync(40);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(2);
    h.engine.playSpeechAt(0, 0.1); await vi.advanceTimersByTimeAsync(0);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(0);
    expect(h.scene.content.type === 'slide' && h.scene.content.canvas.elements).toHaveLength(3);
  });

  it.each([{ missingBinding: true }, { aligned: false }])('keeps manual access when timing is incomplete: %j', async (options) => {
    const h = harness(options); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    h.setMedia(4500); await vi.advanceTimersByTimeAsync(40);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(0);
    expect(useRelationshipPresentationStore.getState().diagnostics.join()).toContain('手动');
    useRelationshipPresentationStore.getState().selectFrame(JSON.stringify(['stage', 'page']), 2, 3);
    h.engine.pause(); expect(useRelationshipPresentationStore.getState().frameIndex).toBe(2);
    useRelationshipPresentationStore.getState().selectFrame(JSON.stringify(['stage', 'page']), 2, 3);
    await vi.advanceTimersByTimeAsync(100);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(2);
    h.engine.resume(); await vi.advanceTimersByTimeAsync(100);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(2);
  });

  it('does not advance through estimated reading time without real speech boundaries', async () => {
    const h = harness({ audio: false }); h.engine.start(); await vi.advanceTimersByTimeAsync(0);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(0);
    await vi.advanceTimersByTimeAsync(1500);
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(0);
    expect(useRelationshipPresentationStore.getState().diagnostics.join()).toContain('精确语音时钟');
  });

  it('ignores cleanup by an old engine after a replacement owns the same page', async () => {
    const old = harness(); old.engine.start(); await vi.advanceTimersByTimeAsync(0); old.engine.stop();
    const current = harness(); current.engine.start(); await vi.advanceTimersByTimeAsync(0);
    current.setMedia(4500); await vi.advanceTimersByTimeAsync(40); old.engine.stop();
    expect(useRelationshipPresentationStore.getState().frameIndex).toBe(2);
    expect(useRelationshipPresentationStore.getState().scope).toBe(JSON.stringify(['stage', 'page']));
  });
});
