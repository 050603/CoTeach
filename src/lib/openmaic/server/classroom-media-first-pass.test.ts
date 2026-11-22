import { beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import sharp from 'sharp';
import type { Scene } from '@openmaic/lib/types/stage';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import { buildTtsTimingPlan } from '@openmaic/lib/audio/tts-timing';

const mocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  imageProviders: vi.fn(),
  generateVideo: vi.fn(),
  generateTTS: vi.fn(),
  download: vi.fn(),
  alignSpeech: vi.fn(),
}));
vi.mock('@openmaic/lib/media/video-providers', async (original) => ({
  ...await original<typeof import('@openmaic/lib/media/video-providers')>(), generateVideo: mocks.generateVideo,
}));
vi.mock('@openmaic/lib/audio/tts-providers', () => ({ generateTTS: mocks.generateTTS }));
vi.mock('@openmaic/lib/media/image-providers', () => ({ generateImage: mocks.generateImage, IMAGE_PROVIDERS: { 'openai-image': { models: [{ id: 'image-model' }] } } }));
vi.mock('@openmaic/lib/server/proxy-fetch', () => ({ proxyFetch: mocks.download }));
vi.mock('@openmaic/lib/server/speech-alignment', async (original) => ({
  ...await original<typeof import('@openmaic/lib/server/speech-alignment')>(),
  alignSpeechFile: mocks.alignSpeech,
}));
vi.mock('@openmaic/lib/server/provider-config', () => ({
  getServerImageProviders: mocks.imageProviders, getServerVideoProviders: () => ({ veo: {}, seedance: {} }),
  resolveVideoApiKey: () => 'test-key', resolveVideoBaseUrl: () => undefined,
  getServerTTSProviders: () => ({ 'qwen-tts': {}, 'openai-tts': {} }),
  resolveImageApiKey: () => 'test-key', resolveImageBaseUrl: () => undefined,
  resolveTTSApiKey: () => 'test-key', resolveTTSBaseUrl: () => undefined,
  resolveTTSModel: () => 'configured-model', resolveTTSVoice: () => 'configured-voice',
  resolveTTSTimingCalibration: () => undefined, getTtsConcurrencyLimit: () => 1,
}));
vi.mock('@openmaic/lib/generation/generation-retry', async (original) => {
  const real = await original<typeof import('@openmaic/lib/generation/generation-retry')>();
  return { ...real, withGenerationRetry: <T>(operation: (attempt: number) => Promise<T>, options: import('@openmaic/lib/generation/generation-retry').GenerationRetryOptions<T>) => real.withGenerationRetry(operation, { ...options, sleep: async () => undefined }) };
});
import { generateMediaForClassroom, generateTTSForClassroom } from './classroom-media-generation';
import { collectPersistedClassroomMedia } from './classroom-asset-generation';
import { SpeechAlignmentError } from './speech-alignment';
import { prepareVideoTimingRequests } from './video-timing-plan';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.imageProviders.mockReturnValue({ 'openai-image': {} });
  vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
  vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
  vi.spyOn(fs, 'rename').mockResolvedValue(undefined);
  vi.spyOn(fs, 'link').mockResolvedValue(undefined);
  vi.spyOn(fs, 'unlink').mockResolvedValue(undefined);
  vi.spyOn(fs, 'readFile').mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  mocks.alignSpeech.mockImplementation(async ({ text, language }) => ({
    version: 'test-align-v1',
    textHash: 'text-hash',
    audioHash: 'audio-hash',
    inputHash: 'input-hash',
    language: language ?? 'English',
    durationMs: 1_000,
    spans: [{ text, startChar: 0, endChar: text.length, startMs: 0, endMs: 1_000 }],
  }));
});

const outlines = [{ mediaGenerations: [{ type: 'image', elementId: 'image-1', prompt: 'Observe water', aspectRatio: '16:9' }] }] as unknown as SceneOutline[];
function scenes(): Scene[] {
  return [{ id: 's1', order: 0, type: 'slide', actions: [{ id: 'page-1:speech-1', type: 'speech', text: 'Short narration.' }], timingPlan: buildTtsTimingPlan({ targetDurationSec: 10, providerId: 'qwen-tts', modelId: 'locked-model', voiceId: 'locked-voice', language: 'en-US' }) }] as unknown as Scene[];
}

function wavBytes(): Uint8Array {
  const bytes = new Uint8Array(48);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };
  ascii(0, 'RIFF'); view.setUint32(4, 40, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8_000, true); view.setUint32(28, 8_000, true);
  view.setUint16(32, 1, true); view.setUint16(34, 8, true); ascii(36, 'data');
  view.setUint32(40, 4, true); bytes.set([128, 128, 128, 128], 44);
  return bytes;
}

function chineseCourseWithEnglishNarration(): Scene[] {
  return [{
    id: 's1',
    title: '能量流动',
    order: 0,
    type: 'slide',
    actions: [{
      id: 'a1',
      type: 'speech',
      text: 'Today we will explain how energy moves through every level of this ecosystem.',
    }],
    timingPlan: buildTtsTimingPlan({
      targetDurationSec: 10,
      providerId: 'qwen-tts',
      modelId: 'locked-model',
      voiceId: 'locked-voice',
      language: 'zh-CN',
    }),
  }] as unknown as Scene[];
}

describe('first-pass media request boundaries', () => {
  it('leaves a queued image request immediately when its course is cancelled', async () => {
    const earlier = new AbortController();
    const cancelled = new AbortController();
    const next = new AbortController();
    const pending: Promise<unknown>[] = [];
    const enabled = { image: true, video: false };
    const base64 = (await sharp({ create: { width: 16, height: 9, channels: 3, background: '#444' } }).png().toBuffer()).toString('base64');
    mocks.imageProviders.mockReturnValue({ 'qwen-image': { defaultModel: 'image-model' } });
    mocks.generateImage.mockResolvedValue({ base64 });
    vi.stubEnv('OPENMAIC_QWEN_IMAGE_MIN_INTERVAL_MS', '60000');
    vi.useFakeTimers();
    try {
      await generateMediaForClassroom(outlines, 'primer', '', enabled);
      const start = (id: string, signal: AbortSignal) => {
        const request = generateMediaForClassroom(outlines, id, '', enabled, signal);
        pending.push(request);
        return request;
      };
      const earlierRequest = start('earlier', earlier.signal);
      const cancelledRequest = start('cancelled', cancelled.signal);
      await vi.waitFor(() => {
        expect(vi.mocked(fs.writeFile).mock.calls.filter(([name]) => String(name).endsWith('.started'))).toHaveLength(3);
      });

      const cancelledResult = expect(cancelledRequest).rejects.toMatchObject({ name: 'AbortError' });
      cancelled.abort();
      await cancelledResult;
      expect(mocks.generateImage).toHaveBeenCalledOnce();

      const earlierResult = expect(earlierRequest).rejects.toMatchObject({ name: 'AbortError' });
      earlier.abort();
      await earlierResult;
      const nextRequest = start('next', next.signal);
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(nextRequest).resolves.toMatchObject({ failures: [] });
      expect(mocks.generateImage).toHaveBeenCalledTimes(2);
    } finally {
      earlier.abort();
      cancelled.abort();
      next.abort();
      await Promise.allSettled(pending);
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('synthesizes the exact duration and provider persisted before narration budgeting', async () => {
    const prepared = prepareVideoTimingRequests({
      id: 'video-page', mediaGenerations: [{ type: 'video', elementId: 'v1', prompt: '实验过程', duration: 10 }],
    } as SceneOutline, 'seedance');
    mocks.generateVideo.mockResolvedValue({ url: 'https://cdn.example.test/video.mp4', duration: 10 });
    mocks.download.mockResolvedValue(new Response('video bytes'));
    const result = await generateMediaForClassroom([prepared.outline], 'test', '', { image: false, video: true });
    expect(result.failures).toHaveLength(0);
    expect(mocks.generateVideo).toHaveBeenCalledOnce();
    expect(mocks.generateVideo.mock.calls[0][0]).toMatchObject({ providerId: 'seedance' });
    expect(mocks.generateVideo.mock.calls[0][1]).toMatchObject({ duration: prepared.videoSec });
  });

  it('reuses only the receipted image and video actually displayed by an accepted trial page', async () => {
    const requests = [
      { type: 'image' as const, elementId: 'gen_img_1', prompt: 'Visible specimens' },
      { type: 'video' as const, elementId: 'gen_video_1', prompt: 'Observe a phase transition', duration: 10, videoProviderId: 'seedance' as const },
    ];
    const outline = { id: 'trial-page', mediaGenerations: requests } as SceneOutline;
    const enabled = { image: true, video: true };
    const image = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#fff' } }).png().toBuffer();
    mocks.generateImage.mockResolvedValue({ base64: image.toString('base64') });
    mocks.generateVideo.mockResolvedValue({ url: 'https://cdn.example.test/synthetic.mp4' });
    mocks.download.mockResolvedValue(new Response('video bytes'));
    const trial = await generateMediaForClassroom([outline], 'trial', '', enabled);
    expect(trial.failures).toEqual([]);
    const urls = Object.values(trial.mediaMap);
    const receipts = new Map(vi.mocked(fs.writeFile).mock.calls.flatMap(([name, bytes]) => {
      const path = String(name);
      return path.includes('.ready.json.') ? [[path.slice(0, path.indexOf('.ready.json.') + 11), String(bytes)] as const] : [];
    }));
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    vi.mocked(fs.readFile).mockImplementation(async filename => receipts.get(String(filename)) ?? Promise.reject(missing));
    const stat = vi.spyOn(fs, 'stat').mockResolvedValue({ isFile: () => true, size: 100 } as never);
    const trialPage = { outlineId: outline.id, content: { type: 'slide', canvas: { elements: [
      { type: 'video', src: trial.mediaMap.gen_video_1 },
    ] } }, actions: [{ type: 'wb_draw_image', src: trial.mediaMap.gen_img_1 }] } as Scene;
    const accepted = { classroomId: 'trial', outlineIds: [outline.id] };
    const collect = (page: Scene, approved = accepted) => collectPersistedClassroomMedia(requests, [page], 'full-course', approved);
    const referencedMedia = (await collect(trialPage)).byFingerprint;
    expect([...referencedMedia.values()].sort()).toEqual(urls.sort());
    const full = await generateMediaForClassroom([outline], 'full-course', '', enabled, undefined, undefined, { referencedMedia });
    expect(full).toEqual(trial);
    expect(mocks.generateImage).toHaveBeenCalledOnce();
    expect(mocks.generateVideo).toHaveBeenCalledOnce();
    expect((await collect({ ...trialPage, outlineId: 'unrelated-page' })).byFingerprint.size).toBe(0);
    expect((await collect(trialPage, { ...accepted, classroomId: 'unrelated-course' })).byFingerprint.size).toBe(0);
    const cachedPage = { ...trialPage, actions: [{ type: 'wb_draw_image', src: `${trial.mediaMap.gen_img_1}?v=1` }] } as Scene;
    expect((await collect(cachedPage)).byFingerprint.size).toBe(2);
    stat.mockResolvedValueOnce({ isFile: () => true, size: 0 } as never);
    expect((await collect(trialPage)).byFingerprint.size).toBe(1);
    receipts.clear();
    const missingMedia = (await collect(trialPage)).byFingerprint;
    expect(missingMedia.size).toBe(0);
    const acceptedMediaKeys = new Set(requests.map(request => `${request.type}:${request.elementId}`));
    const blocked = await generateMediaForClassroom([outline], 'full-course', '', enabled, undefined, undefined,
      { referencedMedia: missingMedia, acceptedMediaKeys });
    expect(blocked.mediaMap).toEqual({});
    expect(blocked.failures).toHaveLength(2);
    expect(mocks.generateImage).toHaveBeenCalledOnce();
    expect(mocks.generateVideo).toHaveBeenCalledOnce();
    const changed = { ...outline, mediaGenerations: [{ ...requests[0]!, prompt: 'Different specimens' }] };
    const fresh = await generateMediaForClassroom([changed], 'full-course', '', enabled, undefined, undefined, { referencedMedia });
    expect(fresh.failures).toEqual([]);
    expect(fresh.mediaMap.gen_img_1).not.toEqual(trial.mediaMap.gen_img_1);
    expect(mocks.generateImage).toHaveBeenCalledTimes(2);
  });

  it('fails a persisted duration incompatible with the selected provider without synthesizing a replacement', async () => {
    const result = await generateMediaForClassroom([{ mediaGenerations: [{
      type: 'video', elementId: 'v1', prompt: '实验过程', duration: 10, videoProviderId: 'veo',
    }] }] as SceneOutline[], 'test', '', { image: false, video: true });
    expect(result.failures[0].error).toContain('已锁定的视频时长');
    expect(mocks.generateVideo).not.toHaveBeenCalled();
  });

  it('does not redraw an image when the URL fails, including a resumed job', async () => {
    const result = { url: 'https://cdn.example.test/image.png' };
    mocks.generateImage.mockResolvedValue(result);
    mocks.download.mockResolvedValue(new Response('', { status: 403 }));
    expect((await generateMediaForClassroom(outlines, 'test', '', { image: true, video: false })).failures).toHaveLength(1);
    expect(mocks.generateImage).toHaveBeenCalledTimes(1);
    vi.mocked(fs.readFile).mockImplementation(async (filename) => {
      if (String(filename).includes('.pending-image-')) return JSON.stringify(result);
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    });
    expect((await generateMediaForClassroom(outlines, 'test', '', { image: true, video: false })).failures).toHaveLength(1);
    expect(mocks.generateImage).toHaveBeenCalledTimes(1);
    expect(mocks.download).toHaveBeenCalledTimes(2);
  });

  it('does not add orchestration retries to the provider HTTP boundary or invalid files', async () => {
    mocks.generateImage.mockRejectedValue(Object.assign(new Error('unavailable'), { statusCode: 503 }));
    await generateMediaForClassroom(outlines, 'test', '', { image: true, video: false });
    expect(mocks.generateImage).toHaveBeenCalledTimes(1);
    mocks.generateImage.mockReset().mockResolvedValue({ base64: Buffer.from('not an image').toString('base64') });
    const result = await generateMediaForClassroom(outlines, 'test', '', { image: true, video: false });
    expect(result.failures).toHaveLength(1);
    expect(mocks.generateImage).toHaveBeenCalledTimes(1);
  });

  it('downloads the same URL with bounded retries without another generation call', async () => {
    const png = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#fff' } }).png().toBuffer();
    mocks.generateImage.mockResolvedValue({ url: 'https://cdn.example.test/image.png' });
    mocks.download.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(new Response(new Uint8Array(png)));
    const result = await generateMediaForClassroom(outlines, 'test', '', { image: true, video: false });
    expect(result.failures).toHaveLength(0);
    expect(mocks.generateImage).toHaveBeenCalledTimes(1);
    expect(mocks.download).toHaveBeenCalledTimes(2);
  });

  it('uses the persisted page voice and never falls back on non-transient TTS failure', async () => {
    mocks.generateTTS.mockRejectedValue(Object.assign(new Error('unauthorized'), { statusCode: 401 }));
    await expect(generateTTSForClassroom(scenes(), 'test', '', undefined, { providerId: 'openai-tts', voiceId: 'new-voice' }))
      .rejects.toMatchObject({ name: 'ClassroomTtsIncompleteError', isRetryable: false });
    expect(mocks.generateTTS).toHaveBeenCalledTimes(1);
    expect(mocks.generateTTS.mock.calls[0][0]).toMatchObject({ providerId: 'qwen-tts', modelId: 'locked-model', voice: 'locked-voice', language: 'en-US', speed: 1 });
  });

  it('clears the invalidation marker after replacement audio is ready', async () => {
    const classroomScenes = scenes();
    const speech = classroomScenes[0].actions?.[0];
    if (speech?.type === 'speech') speech.audioInvalidated = true;
    mocks.generateTTS.mockResolvedValue({ audio: wavBytes(), format: 'wav' });

    await generateTTSForClassroom(classroomScenes, 'test', '');

    const generatedSpeech = classroomScenes[0].actions?.[0];
    expect(generatedSpeech).toMatchObject({
      audioId: expect.stringMatching(/^tts-[a-f0-9]{64}$/),
      audioUrl: expect.stringMatching(/^\/api\/openmaic\/classroom-media\/test\/audio\/tts-[a-f0-9]{64}\.wav$/),
      speechAlignment: {
        version: 'test-align-v1',
        status: 'aligned',
        textHash: 'text-hash',
        audioHash: 'audio-hash',
      },
    });
    expect(generatedSpeech?.type === 'speech' ? generatedSpeech.audioUrl : '').not.toContain(':');
    expect(generatedSpeech).not.toHaveProperty('audioInvalidated');
  });

  it('promotes a test lesson by reusing its audio and aligning the original local file', async () => {
    const classroomScenes = scenes();
    const speech = classroomScenes[0].actions![0];
    Object.assign(speech, { audioUrl: '/api/openmaic/classroom-media/test-lesson/audio/old.wav' });
    vi.spyOn(fs, 'stat').mockResolvedValue({ isFile: () => true, size: 48 } as never);

    await generateTTSForClassroom(classroomScenes, 'full-course', '');

    expect(mocks.generateTTS).not.toHaveBeenCalled();
    expect(mocks.alignSpeech).toHaveBeenCalledWith(expect.objectContaining({
      audioPath: expect.stringContaining('/test-lesson/audio/old.wav'),
    }));
    expect(classroomScenes[0].actions![0]).toMatchObject({ speechAlignment: { status: 'aligned' } });
  });

  it('regenerates a missing local clip but preserves an existing sibling on recovery', async () => {
    const classroomScenes = scenes();
    classroomScenes[0].actions!.push({ id: 'second', type: 'speech', text: 'Another explanation.', audioUrl: '/api/openmaic/classroom-media/old/audio/available.wav' });
    Object.assign(classroomScenes[0].actions![0], { audioUrl: '/api/openmaic/classroom-media/old/audio/missing.wav' });
    vi.spyOn(fs, 'stat').mockImplementation(async (file) => {
      if (String(file).includes('missing')) throw new Error('ENOENT');
      return { isFile: () => true, size: 48 } as never;
    });
    mocks.generateTTS.mockResolvedValue({ audio: wavBytes(), format: 'wav' });

    await generateTTSForClassroom(classroomScenes, 'full-course', '');

    expect(mocks.generateTTS).toHaveBeenCalledTimes(1);
    expect(mocks.alignSpeech).toHaveBeenCalledTimes(2);
    expect(classroomScenes[0].actions![1]).toMatchObject({ audioUrl: '/api/openmaic/classroom-media/old/audio/available.wav' });
  });

  it.each(['new', 'saved'])('keeps %s audio playable when timing is invalid and retries alignment without resynthesizing speech', async (audioState) => {
    const classroomScenes = scenes();
    const speech = classroomScenes[0].actions![0];
    const originalText = '基于问题的学习（Problem-Based Learning，PBL）。';
    Object.assign(speech, { text: originalText });
    if (audioState === 'saved') {
      Object.assign(speech, { audioUrl: '/api/openmaic/classroom-media/old/audio/available.wav' });
    }
    vi.spyOn(fs, 'stat').mockResolvedValue({ isFile: () => true, size: 48 } as never);
    mocks.generateTTS.mockResolvedValue({ audio: wavBytes(), format: 'wav' });
    mocks.alignSpeech.mockRejectedValueOnce(new SpeechAlignmentError(
      'INVALID_SPANS', 'Speech alignment service returned invalid token spans.', false,
    ));

    await expect(generateTTSForClassroom(classroomScenes, 'full-course', '')).resolves.toBeUndefined();
    expect(speech).toMatchObject({
      text: originalText,
      audioUrl: expect.stringContaining('/audio/'),
      speechAlignment: {
        status: 'failed', spans: [], error: 'Speech alignment service returned invalid token spans.',
      },
    });
    const audioUrl = speech.type === 'speech' ? speech.audioUrl : undefined;
    await generateTTSForClassroom(classroomScenes, 'full-course', '');
    expect(mocks.generateTTS).toHaveBeenCalledTimes(audioState === 'saved' ? 0 : 1);
    expect(speech).toMatchObject({ text: originalText, audioUrl, speechAlignment: { status: 'aligned' } });
  });

  it('still fails a real alignment service outage while preserving the existing audio', async () => {
    const classroomScenes = scenes();
    const audioUrl = '/api/openmaic/classroom-media/old/audio/available.wav';
    Object.assign(classroomScenes[0].actions![0], { audioUrl });
    vi.spyOn(fs, 'stat').mockResolvedValue({ isFile: () => true, size: 48 } as never);
    mocks.alignSpeech.mockRejectedValueOnce(new SpeechAlignmentError(
      'SERVICE_UNAVAILABLE', 'Speech alignment service is unavailable.', true,
    ));

    await expect(generateTTSForClassroom(classroomScenes, 'full-course', '')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(mocks.generateTTS).not.toHaveBeenCalled();
    expect(classroomScenes[0].actions![0]).toMatchObject({ audioUrl, speechAlignment: { status: 'failed' } });
  });

  it('synthesizes the complete first-draft speech without a language-content rejection', async () => {
    const classroomScenes = chineseCourseWithEnglishNarration();
    const originalText = classroomScenes[0].actions![0].type === 'speech' ? classroomScenes[0].actions![0].text : '';
    mocks.generateTTS.mockResolvedValue({ audio: wavBytes(), format: 'wav' });
    await generateTTSForClassroom(classroomScenes, 'test', '');
    expect(mocks.generateTTS).toHaveBeenCalledOnce();
    expect(mocks.generateTTS.mock.calls[0][1]).toBe(originalText);
    expect(classroomScenes[0].actions![0]).toMatchObject({ text: originalText, speechAlignment: { status: 'aligned' } });
  });

  it('retries transient TTS failures at most twice with the same configuration', async () => {
    mocks.generateTTS.mockRejectedValue(Object.assign(new Error('unavailable'), { statusCode: 503 }));
    await expect(generateTTSForClassroom(scenes(), 'test', '')).rejects.toThrow();
    expect(mocks.generateTTS).toHaveBeenCalledTimes(3);
    for (const [config] of mocks.generateTTS.mock.calls) expect(config).toMatchObject({ providerId: 'qwen-tts', modelId: 'locked-model', voice: 'locked-voice' });
  });

  it('does not repeat a successful synthesis when the returned WAV cannot be prepared', async () => {
    mocks.generateTTS.mockResolvedValue({ audio: new Uint8Array([1, 2, 3, 4]), format: 'wav' });
    await expect(generateTTSForClassroom(scenes(), 'test', '')).rejects.toMatchObject({ name: 'ClassroomTtsIncompleteError' });
    expect(mocks.generateTTS).toHaveBeenCalledTimes(1);
  });

  it('switches Qwen to its URL transport after an incomplete stream within the same retry budget', async () => {
    mocks.generateTTS
      .mockRejectedValueOnce(Object.assign(new Error('empty SSE'), { isRetryable: true, qwenUseNonStreamingOnRetry: true }))
      .mockResolvedValueOnce({ audio: wavBytes(), format: 'wav' });

    await generateTTSForClassroom(scenes(), 'test', '');

    expect(mocks.generateTTS).toHaveBeenCalledTimes(2);
    expect(mocks.generateTTS.mock.calls[0][0].providerOptions).toBeUndefined();
    expect(mocks.generateTTS.mock.calls[1][0].providerOptions).toEqual({ qwenTransport: 'download' });
  });
});

// Provider fixtures exercise saved results; shared quota has separate Redis integration coverage.
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({
  withScheduledProviderCall: <T>(_request: unknown, work: () => Promise<T>) => work(),
}));
