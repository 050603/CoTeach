import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import sharp from 'sharp';
import { createFifoConcurrencyLimiter } from '@/lib/course-generation/llm-concurrency';
import type { SceneOutline } from '@openmaic/lib/types/generation';

const mocks = vi.hoisted(() => ({
  root: `${process.cwd()}/.cache/media-recovery-${process.pid}-${Date.now()}`,
  image: vi.fn(), video: vi.fn(), fetch: vi.fn(), admission: vi.fn(),
}));
vi.mock('@openmaic/lib/server/classroom-storage', () => ({ CLASSROOMS_DIR: mocks.root }));
vi.mock('@openmaic/lib/server/proxy-fetch', () => ({ proxyFetch: mocks.fetch }));
vi.mock('@openmaic/lib/media/image-providers', () => ({
  generateImage: mocks.image, IMAGE_PROVIDERS: { seedream: { models: [{ id: 'image-model' }] } },
}));
vi.mock('@openmaic/lib/media/video-providers', () => ({
  generateVideo: mocks.video, normalizeVideoOptions: (_id: string, options: unknown) => options,
  VIDEO_PROVIDERS: { seedance: { models: [{ id: 'video-model' }] } },
}));
vi.mock('@openmaic/lib/server/provider-config', () => ({
  getServerImageProviders: () => ({ seedream: { defaultModel: 'image-model' } }),
  getServerVideoProviders: () => ({ seedance: { defaultModel: 'video-model' } }),
  resolveImageApiKey: () => 'test-key', resolveImageBaseUrl: () => 'https://provider.example',
  resolveVideoApiKey: () => 'test-key', resolveVideoBaseUrl: () => 'https://provider.example',
}));

import { downloadToBuffer, generateMediaForClassroom } from './classroom-media-generation';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.admission.mockImplementation((_request: unknown, work: () => Promise<unknown>) => work());
  mocks.image.mockResolvedValue({ url: 'https://provider.example/image.png', width: 1, height: 1 });
  mocks.video.mockResolvedValue({ url: 'https://provider.example/video.mp4' });
});
afterEach(async () => { await fs.rm(mocks.root, { recursive: true, force: true }); });

function outline(type: 'image' | 'video', prompt = '课堂示例'): SceneOutline[] {
  return [{ id: 'page', type: 'slide', title: '讲解', description: '', keyPoints: [], order: 0,
    mediaGenerations: [{ type, elementId: 'asset', prompt, aspectRatio: '16:9', duration: 5 }] }];
}

describe('image and video generation recovery integration', () => {
  it('does not leave an unknown request after an image is cancelled before reaching its provider slot', async () => {
    const limiter = createFifoConcurrencyLimiter(1, true);
    mocks.admission.mockImplementation((request: { signal?: AbortSignal }, work: () => Promise<unknown>) => limiter.run(work, { signal: request.signal }));
    const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
    const result = { base64: image.toString('base64'), width: 1, height: 1 };
    let release!: () => void;
    mocks.image.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return result;
    }).mockResolvedValue(result);
    const first = generateMediaForClassroom(outline('image'), 'occupying-slot', '', { image: true, video: false });
    await vi.waitFor(() => expect(mocks.image).toHaveBeenCalledOnce());
    const controller = new AbortController();
    const queued = generateMediaForClassroom(outline('image'), 'queued', '', { image: true, video: false }, controller.signal);
    await vi.waitFor(async () => {
      expect((await fs.readdir(`${mocks.root}/queued/media`)).some((file) => file.endsWith('.started'))).toBe(true);
    });
    controller.abort();
    const rejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await first;
    await rejected;
    const resumed = await generateMediaForClassroom(outline('image'), 'queued', '', { image: true, video: false });
    expect(resumed.failures).toEqual([]);
    expect(mocks.image).toHaveBeenCalledTimes(2);
  });

  it.each(['image', 'video'] as const)('reuses %s provider results after download failure and files before scene URL backfill', async (type) => {
    const bytes = type === 'image'
      ? await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer()
      : Buffer.from('synthetic video');
    mocks.fetch.mockResolvedValueOnce(new Response('not ready', { status: 404 }));
    const first = await generateMediaForClassroom(outline(type), 'lesson', '', { image: true, video: true });
    expect(first.failures).toHaveLength(1);
    mocks.fetch.mockResolvedValueOnce(new Response(new Uint8Array(bytes)));
    const resumed = await generateMediaForClassroom(outline(type), 'lesson', '', { image: true, video: true });
    expect(resumed.failures).toEqual([]);
    expect(resumed.mediaMap.asset).toContain('/media/generated-');
    // Call again with the original placeholder: the page save may not have happened.
    const restarted = await generateMediaForClassroom(outline(type), 'lesson', '', { image: true, video: true });
    expect(restarted.mediaMap).toEqual(resumed.mediaMap);
    expect(type === 'image' ? mocks.image : mocks.video).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a finished resource after its prompt changes', async () => {
    mocks.fetch.mockImplementation(async () => new Response('synthetic video'));
    const before = await generateMediaForClassroom(outline('video'), 'lesson', '', { image: false, video: true });
    const after = await generateMediaForClassroom(outline('video', '不同的课堂示例'), 'lesson', '', { image: false, video: true });
    expect(after.mediaMap.asset).not.toBe(before.mediaMap.asset);
    expect(mocks.video).toHaveBeenCalledTimes(2);
  });
});

describe('generated resource streamed download limit', () => {
  it.each([undefined, '1'])('stops an oversized stream despite Content-Length=%s and never retries it', async (contentLength) => {
    const chunk = new Uint8Array(1024 * 1024);
    let reads = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { reads += 1; controller.enqueue(chunk); }, cancel,
    }, { highWaterMark: 0 });
    mocks.fetch.mockResolvedValueOnce(new Response(body, { headers: contentLength ? { 'content-length': contentLength } : {} }));
    await expect(downloadToBuffer('https://provider.example/large.mp4')).rejects.toMatchObject({ isRetryable: false });
    expect(reads).toBe(101);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it('rejects an oversized declared body without reading and cancels it', async () => {
    const pull = vi.fn();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    mocks.fetch.mockResolvedValueOnce(new Response(body, { headers: { 'content-length': String(101 * 1024 * 1024) } }));
    await expect(downloadToBuffer('https://provider.example/large.mp4')).rejects.toThrow('File too large');
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('concatenates successful chunks without trusting the declared length', async () => {
    const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])];
    const body = new ReadableStream<Uint8Array>({ pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk); else controller.close();
    } });
    mocks.fetch.mockResolvedValueOnce(new Response(body, { headers: { 'content-length': '1' } }));
    expect(await downloadToBuffer('https://provider.example/small.mp4')).toEqual(Buffer.from([1, 2, 3, 4, 5]));
  });
});

// Provider fixtures exercise saved results; shared quota has separate Redis integration coverage.
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({
  withScheduledProviderCall: mocks.admission,
}));
