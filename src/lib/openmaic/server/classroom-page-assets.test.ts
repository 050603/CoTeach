import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import type { SceneOutline } from '../types/generation';
import type { Scene } from '../types/stage';

const mocks = vi.hoisted(() => ({ media: vi.fn(), speech: vi.fn(), replace: vi.fn(), execution: vi.fn() }));
vi.mock('@/lib/course-generation/execution-context', () => ({ currentGenerationExecution: mocks.execution }));
vi.mock('./classroom-media-generation', () => ({ generateMediaForClassroom: mocks.media,
  generateTTSForClassroom: mocks.speech, replaceMediaPlaceholders: mocks.replace }));
import { prepareClassroomPageAssets, prewarmClassroomPageAssets } from './classroom-asset-generation';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.execution.mockReturnValue({ jobId: 'job', courseId: 'course', executionId: 'execution' });
  mocks.media.mockResolvedValue({ mediaMap: { 'image-a': '/saved/image.png' }, failures: [] });
  mocks.speech.mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());
const outline = { id: 'page-a', type: 'slide', mediaGenerations: [
  { type: 'image', elementId: 'image-a', prompt: 'A source-grounded illustration' },
  { type: 'video', elementId: 'video-a', prompt: 'An optional video' },
] } as SceneOutline;
const timing = { providerId: 'qwen-tts', modelId: 'locked-model', voiceId: 'locked-voice', language: 'zh-CN', speed: 1 };
const page = () => ({ id: 'page-a', type: 'slide', actions: [{ id: 'speech-a', type: 'speech', text: '保留完整原讲稿。' }],
  content: { type: 'quiz', questions: [] } } as unknown as Scene);

describe('frozen-page assets', () => {
  it('reuses a healthy adopted image from an earlier namespace without buying it again', async () => {
    vi.spyOn(fs, 'stat').mockResolvedValue({ isFile: () => true, size: 100 } as never);
    const scene = page();
    const url = '/api/openmaic/classroom-media/previous-lesson/media/image-a.png';
    scene.content = { type: 'slide', canvas: { elements: [{ id: 'image-a', type: 'image', src: url }] } } as Scene['content'];
    const warmup = prewarmClassroomPageAssets({ kind: 'image', outline, scene, classroomId: 'new-final',
      enableImageGeneration: true, enableTTS: false, ttsTimingSelection: timing })!;
    await warmup.settled;
    await prepareClassroomPageAssets({ outline, scene, classroomId: 'new-final', enableImageGeneration: true,
      enableTTS: false, ttsTimingSelection: timing, prewarmed: [warmup] });
    expect(mocks.media).not.toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith([scene], { 'image-a': url }, [outline]);
  });

  it('warms images before scene assembly and binds the same result once after it settles', async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    mocks.media.mockImplementation(async () => { await gate; return { mediaMap: { 'image-a': '/saved/image.png' }, failures: [] }; });
    const warmup = prewarmClassroomPageAssets({ kind: 'image', outline, classroomId: 'stable-final',
      enableImageGeneration: true, enableTTS: false, ttsTimingSelection: timing })!;
    const scene = page();
    const pending = prepareClassroomPageAssets({ outline, scene, classroomId: 'stable-final',
      enableImageGeneration: true, enableTTS: false, ttsTimingSelection: timing, prewarmed: [warmup] });
    try {
      await vi.waitFor(() => expect(mocks.media).toHaveBeenCalledOnce());
      expect(mocks.replace).not.toHaveBeenCalled();
    } finally { finish(); await pending; }
    expect(mocks.media).toHaveBeenCalledOnce();
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith([scene], { 'image-a': '/saved/image.png' }, [outline]);
  });

  it('warms canonical speech privately, then re-enters the existing final TTS binder with untouched speech IDs and text', async () => {
    const scene = page();
    mocks.speech.mockImplementationOnce(async (temporary: Scene[]) => { temporary[0].actions![0] = {
      ...temporary[0].actions![0], audioUrl: '/private/warmed.wav', audioDurationSec: 12,
    } as NonNullable<Scene['actions']>[number]; });
    const warmup = prewarmClassroomPageAssets({ kind: 'tts', outline, scene, classroomId: 'stable-final',
      enableImageGeneration: false, enableTTS: true, ttsTimingSelection: timing })!;
    await warmup.settled;
    expect(scene.actions![0]).toEqual({ id: 'speech-a', type: 'speech', text: '保留完整原讲稿。' });
    await prepareClassroomPageAssets({ outline, scene, classroomId: 'stable-final',
      enableImageGeneration: false, enableTTS: true, ttsTimingSelection: timing, prewarmed: [warmup] });
    expect(mocks.speech).toHaveBeenCalledTimes(2);
    expect(mocks.speech.mock.calls[1][0]).toEqual([scene]);
    expect(mocks.speech.mock.calls[0][1]).toBe(mocks.speech.mock.calls[1][1]);
  });

  it('defers GLM long speech whose split depends on unknown animation anchors and skips nondurable/default-provider warmups', async () => {
    const scene = page(); scene.actions = [{ id: 'long-original', type: 'speech', text: '原'.repeat(1025) }];
    const request = { kind: 'tts' as const, outline, scene, classroomId: 'stable-final',
      enableImageGeneration: false, enableTTS: true, ttsTimingSelection: { ...timing, providerId: 'glm-tts' } };
    expect(prewarmClassroomPageAssets(request)).toBeUndefined();
    expect(prewarmClassroomPageAssets({ ...request, scene: page(), ttsTimingSelection: { ...timing, providerId: 'default' } })).toBeUndefined();
    mocks.execution.mockReturnValue(undefined);
    expect(prewarmClassroomPageAssets({ ...request, scene: page() })).toBeUndefined();
    expect(mocks.speech).not.toHaveBeenCalled();
  });

  it('rejects changed canonical speech before any replacement synthesis or binding', async () => {
    const scene = page();
    const warmup = prewarmClassroomPageAssets({ kind: 'tts', outline, scene, classroomId: 'stable-final',
      enableImageGeneration: false, enableTTS: true, ttsTimingSelection: timing })!;
    await warmup.settled;
    if (scene.actions![0].type === 'speech') scene.actions![0].text += '改变了原稿';
    await expect(prepareClassroomPageAssets({ outline, scene, classroomId: 'stable-final', enableImageGeneration: false,
      enableTTS: true, ttsTimingSelection: timing, prewarmed: [warmup] })).rejects.toMatchObject({ code: 'CLASSROOM_PAGE_ASSET_IDENTITY_CHANGED' });
    expect(mocks.speech).toHaveBeenCalledOnce();
  });

  it('starts images and speech together using the final namespace and excludes optional video', async () => {
    let imagesDone!: () => void;
    const images = new Promise<void>(resolve => { imagesDone = resolve; });
    mocks.media.mockImplementation(async () => { await images; return { mediaMap: { 'image-a': '/saved/image.png' }, failures: [] }; });
    mocks.speech.mockResolvedValue(undefined);
    const scene = page();
    const pending = prepareClassroomPageAssets({ outline, scene, classroomId: 'stable-final',
      enableImageGeneration: true, enableTTS: true, ttsTimingSelection: timing });
    await vi.waitFor(() => expect(mocks.speech).toHaveBeenCalledOnce());
    expect(mocks.media).toHaveBeenCalledWith([outline], 'stable-final', '', { image: true, video: false }, undefined);
    expect(mocks.speech).toHaveBeenCalledWith([scene], 'stable-final', '', undefined, timing);
    imagesDone(); await pending;
    expect(mocks.replace).toHaveBeenCalledWith([scene], { 'image-a': '/saved/image.png' }, [outline]);
    expect(scene.actions?.[0]).toMatchObject({ id: 'speech-a', text: '保留完整原讲稿。' });
  });

  it.each(['image', 'tts'] as const)('does not hold the other resource behind a slow %s warmup', async kind => {
    const gate = Promise.withResolvers<void>();
    const scene = page();
    const request = { outline, scene, classroomId: 'stable-final', enableImageGeneration: true,
      enableTTS: true, ttsTimingSelection: timing };
    if (kind === 'image') mocks.media.mockImplementationOnce(async () => {
      await gate.promise;
      return { mediaMap: { 'image-a': '/saved/image.png' }, failures: [] };
    });
    else mocks.speech.mockImplementationOnce(() => gate.promise);
    const warmup = prewarmClassroomPageAssets({ ...request, kind })!;
    const pending = prepareClassroomPageAssets({ ...request, prewarmed: [warmup] });
    try {
      await vi.waitFor(() => expect(kind === 'image' ? mocks.speech : mocks.replace).toHaveBeenCalledOnce());
      expect(mocks.media).toHaveBeenCalledOnce();
      expect(mocks.speech).toHaveBeenCalledOnce();
    } finally { gate.resolve(); await pending; }
    expect(mocks.media).toHaveBeenCalledOnce();
    expect(mocks.speech).toHaveBeenCalledTimes(kind === 'tts' ? 2 : 1);
  });

  it('checks every warmup identity before dispatch and drains the original operation on mismatch', async () => {
    const gate = Promise.withResolvers<void>();
    mocks.speech.mockImplementationOnce(() => gate.promise);
    const scene = page();
    const request = { outline, scene, classroomId: 'stable-final', enableImageGeneration: true,
      enableTTS: true, ttsTimingSelection: timing };
    const warmup = prewarmClassroomPageAssets({ ...request, kind: 'tts' })!;
    const pending = prepareClassroomPageAssets({ ...request, classroomId: 'changed', prewarmed: [warmup] });
    let settled = false;
    void pending.finally(() => { settled = true; }).catch(() => undefined);
    try {
      await vi.waitFor(() => expect(mocks.speech).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
      expect(mocks.media).not.toHaveBeenCalled();
    } finally { gate.resolve(); }
    await expect(pending).rejects.toMatchObject({ code: 'CLASSROOM_PAGE_ASSET_IDENTITY_CHANGED' });
    expect(mocks.speech).toHaveBeenCalledOnce();
  });

  it('drains successful paid work before surfacing the other resource failure', async () => {
    let speechDone!: () => void;
    const speech = new Promise<void>(resolve => { speechDone = resolve; });
    mocks.media.mockRejectedValue(new Error('image storage unavailable'));
    mocks.speech.mockImplementation(() => speech);
    let settled = false;
    const pending = prepareClassroomPageAssets({ outline, scene: page(), classroomId: 'stable-final',
      enableImageGeneration: true, enableTTS: true, ttsTimingSelection: timing });
    void pending.then(() => { settled = true; }, () => { settled = true; });
    await vi.waitFor(() => expect(mocks.speech).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    speechDone(); await expect(pending).rejects.toThrow('image storage unavailable');
    expect(mocks.speech).toHaveBeenCalledOnce();
    expect(mocks.media).toHaveBeenCalledOnce();
  });
});
