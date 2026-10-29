// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import type { PPTElement } from '@openmaic/dsl';
import type { Scene } from '@openmaic/lib/types/stage';

const mocks = vi.hoisted(() => ({ root: '', render: vi.fn(), dispatcher: vi.fn(), fetch: vi.fn(), close: vi.fn() }));
vi.mock('@openmaic/lib/export/render-playback-slide', async original => ({
  ...await original<typeof import('@openmaic/lib/export/render-playback-slide')>(), renderPlaybackSlide: mocks.render,
}));
vi.mock('@openmaic/lib/server/classroom-storage', () => ({
  get CLASSROOMS_DIR() { return mocks.root; },
  isValidClassroomId: (id: string) => /^[a-zA-Z0-9_-]+$/.test(id),
}));
vi.mock('@openmaic/lib/server/ssrf-guard', () => ({ createSsrfSafeDispatcher: mocks.dispatcher }));
vi.mock('undici', () => ({ fetch: mocks.fetch }));

let png: Buffer;
let capture: Buffer;
let resolveImages: typeof import('./lecture-chat-reference-images').resolveLectureChatReferenceImages;
const text: PPTElement = { id: 'text', type: 'text', left: 4, top: 2, width: 30, height: 10, rotate: 0,
  content: '<p>概念</p>', defaultFontName: 'Arial', defaultColor: '#000' };
const uploadPath = '/api/uploads/12345678-1234-4234-8234-123456789abc';
function image(src: string, patch: Partial<PPTElement> = {}): PPTElement {
  return { id: 'image', type: 'image', left: 20, top: 10, width: 20, height: 10,
    rotate: 0, fixedRatio: true, src, ...patch } as PPTElement;
}
function scene(elements: PPTElement[] = [image(`data:image/png;base64,${png.toString('base64')}`)]): Scene {
  return { id: 'scene', stageId: 'stage', title: '独立测试页', type: 'slide', order: 0, actions: [],
    content: { type: 'slide', canvas: { id: 'slide', viewportSize: 100, viewportRatio: 0.5,
      elements, theme: { fontName: 'Arial', fontColor: '#000', backgroundColor: '#fff', themeColors: ['#00f'] } } } } as Scene;
}

describe('lecture chat real visual references', () => {
  beforeAll(async () => {
    mocks.root = await fs.mkdtemp(path.join(tmpdir(), 'lecture-reference-'));
    await fs.mkdir(path.join(mocks.root, 'classroom', 'media'), { recursive: true });
    png = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#f00' } }).png().toBuffer();
    capture = await sharp({ create: { width: 200, height: 100, channels: 4, background: '#fff' } })
      .composite([{ input: await sharp({ create: { width: 40, height: 20, channels: 4, background: '#f00' } }).png().toBuffer(), left: 40, top: 20 }])
      .png().toBuffer();
    await fs.writeFile(path.join(mocks.root, 'classroom', 'media', 'image.png'), png);
  });
  beforeEach(async () => {
    vi.useRealTimers();
    vi.resetModules();
    mocks.render.mockReset().mockResolvedValue(capture);
    mocks.dispatcher.mockReset().mockResolvedValue({ dispatcher: { pinned: true }, close: mocks.close });
    mocks.close.mockReset().mockResolvedValue(undefined);
    mocks.fetch.mockReset().mockImplementation(async () => new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } }));
    ({ resolveLectureChatReferenceImages: resolveImages } = await import('./lecture-chat-reference-images'));
  });
  afterEach(() => { vi.useRealTimers(); });
  afterAll(async () => { await fs.rm(mocks.root, { recursive: true, force: true }); });

  it('uses real page pixels and keeps overall selection numbering when text precedes an image', async () => {
    const source = scene([text, image(`data:image/png;base64,${png.toString('base64')}`)]);
    const original = structuredClone(source);
    const images = await resolveImages(source, 'version-1', ['text', 'image']);
    expect(images).toHaveLength(2);
    expect(images[0].image).toEqual(capture);
    expect(images[1].label).toBe('引用 2（图片）');
    expect(await sharp(images[1].image).metadata()).toMatchObject({ width: 40, height: 20 });
    const { data } = await sharp(images[1].image).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([255, 0, 0]);
    expect(source).toEqual(original);
    expect(mocks.render.mock.calls[0][0]).toMatchObject({ actions: [], content: { canvas: {
      elements: [text, expect.objectContaining({ type: 'image', src: expect.stringMatching(/^data:image\/png;base64,/) })],
    } } });
  });

  it('decodes percent-encoded UTF-8 SVG and rasterizes it before capture, retaining its actual colored pixels', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><title>概念图：甲</title><rect width="8" height="8" fill="#00ff00"/></svg>';
    const source = scene([image(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)]);
    mocks.render.mockImplementationOnce(async (prepared: Scene) => {
      if (prepared.type !== 'slide') throw new Error('slide expected');
      const embedded = prepared.content.canvas.elements[0];
      if (embedded.type !== 'image') throw new Error('image expected');
      expect(embedded.src).toMatch(/^data:image\/png;base64,/);
      const normalized = Buffer.from(embedded.src.split(',')[1], 'base64');
      return sharp({ create: { width: 200, height: 100, channels: 4, background: '#fff' } })
        .composite([{ input: await sharp(normalized).resize(40, 20).png().toBuffer(), left: 40, top: 20 }]).png().toBuffer();
    });
    const pictures = await resolveImages(source, 'svg-uri', ['image']);
    const { data, info } = await sharp(pictures[1].image).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 40, height: 20 });
    expect([...data.subarray(0, 3)]).toEqual([0, 255, 0]);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(source.content.type === 'slide' && source.content.canvas.elements[0]).toHaveProperty('src',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  });

  it('rejects malformed percent escapes, invalid UTF-8 and other unapproved URI image encodings', async () => {
    for (const payload of ['%ZZ', '%E4%B8', '%ED%A0%80']) {
      await expect(resolveImages(scene([image(`data:image/svg+xml;charset=utf-8,${payload}`)]), 'malformed-svg', ['image']))
        .rejects.toThrow('UTF-8 编码无效');
    }
    for (const src of ['data:text/html;charset=utf-8,%3Cscript%3E', 'data:image/png;charset=utf-8,%89PNG',
      'data:image/svg+xml;charset=iso-8859-1,%3Csvg%2F%3E']) {
      await expect(resolveImages(scene([image(src)]), 'unsupported-uri', ['image'])).rejects.toThrow('不支持');
    }
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('bounds both percent-encoded input and decoded UTF-8 byte length before rasterization', async () => {
    const maximum = 25 * 1024 * 1024;
    await expect(resolveImages(scene([image('data:image/svg+xml;charset=utf-8,' + '%20'.repeat(maximum + 1))]),
      'encoded-size', ['image'])).rejects.toThrow('大小限制');
    await expect(resolveImages(scene([image('data:image/svg+xml;charset=utf-8,' + '甲'.repeat(Math.floor(maximum / 3) + 1))]),
      'decoded-size', ['image'])).rejects.toThrow('大小限制');
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('includes center-rotated bounds and clips crops at the visible page edge', async () => {
    const source = scene([image(`data:image/png;base64,${png.toString('base64')}`, { left: -8, rotate: 90 })]);
    const images = await resolveImages(source, 'rotated', ['image']);
    // Center=(2,15); rotated x=[-3,7], y=[5,25], scale=2.
    expect(await sharp(images[1].image).metadata()).toMatchObject({ width: 14, height: 40 });
    const offscreen = scene([image(`data:image/png;base64,${png.toString('base64')}`, { left: -50 })]);
    await expect(resolveImages(offscreen, 'offscreen', ['image'])).rejects.toThrow('可见范围');
  });

  it('captures charts and supplies structured page rendering without requiring any image assets', async () => {
    const source = scene([{ id: 'chart', type: 'chart', left: 10, top: 5, width: 50, height: 30, rotate: 0,
      chartType: 'bar', data: { labels: ['甲', '乙'], legends: ['分数'], series: [[1, 2]] }, themeColors: ['#f00'] } as PPTElement]);
    const images = await resolveImages(source, 'chart', ['chart']);
    expect(images[1].label).toContain('图表');
    expect(await sharp(images[1].image).metadata()).toMatchObject({ width: 100, height: 60 });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('authorizes exact managed paths before every cached lookup and never reads a foreign inserted URL', async () => {
    const source = scene([image('https://old.school/api/openmaic/classroom-media/classroom/media/image.png?version=1')]);
    const authorizeMediaPath = vi.fn(async () => true);
    await resolveImages(source, 'private', ['image'], undefined, { authorizeMediaPath });
    await resolveImages(source, 'private', ['image'], undefined, { authorizeMediaPath });
    expect(mocks.render).toHaveBeenCalledOnce();
    expect(authorizeMediaPath.mock.calls).toEqual([
      ['/api/openmaic/classroom-media/classroom/media/image.png'],
      ['/api/openmaic/classroom-media/classroom/media/image.png'],
    ]);
    await expect(resolveImages(source, 'private', ['image'], undefined, { authorizeMediaPath: async () => false }))
      .rejects.toThrow('无权读取');
    await expect(resolveImages(source, 'private', ['image'])).rejects.toThrow('无权读取');
    expect(mocks.render).toHaveBeenCalledOnce();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('reads uploads through the authenticated callback on every call and reuses exact bytes for rendering and cache freshness', async () => {
    let uploaded = png;
    const readUploadAsset = vi.fn(async () => new Response(new Uint8Array(uploaded), { headers: { 'content-type': 'image/png' } }));
    const source = scene([text, image(`https://old.school${uploadPath}?rev=1`),
      image(`${uploadPath}?rev=2`, { id: 'same-upload' })]);
    const pictures = await resolveImages(source, 'uploaded-image', ['text', 'image'], undefined, { readUploadAsset });
    expect(pictures[1].label).toContain('引用 2');
    expect(await sharp(pictures[1].image).metadata()).toMatchObject({ width: 40, height: 20 });
    expect(readUploadAsset).toHaveBeenCalledOnce();
    expect(readUploadAsset).toHaveBeenCalledWith(uploadPath, expect.any(AbortSignal));
    const first = mocks.render.mock.calls[0][0] as Scene;
    if (first.type !== 'slide') throw new Error('slide expected');
    const initial = first.content.canvas.elements[1];
    if (initial.type !== 'image') throw new Error('image expected');
    expect(initial.src).toMatch(/^data:image\/png;base64,/);
    expect(first.content.canvas.elements[2]).toHaveProperty('src', initial.src);
    await resolveImages(source, 'uploaded-image', ['image'], undefined, { readUploadAsset });
    expect(readUploadAsset).toHaveBeenCalledTimes(2);
    expect(mocks.render).toHaveBeenCalledOnce();
    uploaded = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#0f0' } }).png().toBuffer();
    await resolveImages(source, 'uploaded-image', ['image'], undefined, { readUploadAsset });
    expect(readUploadAsset).toHaveBeenCalledTimes(3);
    expect(mocks.render).toHaveBeenCalledTimes(2);
    const updated = mocks.render.mock.calls[1][0] as Scene;
    if (updated.type !== 'slide') throw new Error('slide expected');
    const replacement = updated.content.canvas.elements[1];
    if (replacement.type !== 'image') throw new Error('image expected');
    const { data } = await sharp(Buffer.from(replacement.src.split(',')[1], 'base64')).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([0, 255, 0]);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('rejects upload access denial even after a cached authorized capture, and cancels denied response bodies', async () => {
    const source = scene([image(uploadPath)]);
    await expect(resolveImages(source, 'upload-access', ['image'])).rejects.toThrow('无权读取');
    await resolveImages(source, 'upload-access', ['image'], undefined, {
      readUploadAsset: async () => new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } }),
    });
    const cancel = vi.fn();
    await expect(resolveImages(source, 'upload-access', ['image'], undefined, {
      readUploadAsset: async () => new Response(new ReadableStream({ cancel }), { status: 404 }),
    })).rejects.toThrow('无权读取');
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.render).toHaveBeenCalledOnce();
  });

  it('allows only exact upload UUID paths and validates uploaded image type and size before capture', async () => {
    const readUploadAsset = vi.fn(async () => new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } }));
    for (const src of ['/api/uploads/private-id', `${uploadPath}/edit`, `${uploadPath}%2fprivate`,
      '/api/uploads/%31' + uploadPath.split('/').at(-1)?.slice(1), '/api/private/image']) {
      await expect(resolveImages(scene([image(src)]), 'invalid-upload', ['image'], undefined, { readUploadAsset })).rejects.toThrow();
    }
    expect(readUploadAsset).not.toHaveBeenCalled();
    const invalidHeaders: Array<Record<string, string>> = [{ 'content-type': 'application/json' },
      { 'content-type': 'image/png', 'content-length': String(26 * 1024 * 1024) }];
    for (const headers of invalidHeaders) {
      const cancel = vi.fn();
      readUploadAsset.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers }));
      await expect(resolveImages(scene([image(uploadPath)]), 'bad-upload', ['image'], undefined, { readUploadAsset })).rejects.toThrow('类型或大小');
      expect(cancel).toHaveBeenCalledOnce();
    }
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('cancels a late upload response when its caller has already left', async () => {
    let deliver!: (response: Response) => void;
    const readUploadAsset = vi.fn(() => new Promise<Response>(resolve => { deliver = resolve; }));
    const controller = new AbortController();
    const pending = resolveImages(scene([image(uploadPath)]), 'upload-cancel', ['image'], controller.signal, { readUploadAsset });
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(readUploadAsset).toHaveBeenCalledOnce());
    controller.abort();
    await rejected;
    const cancel = vi.fn();
    deliver(new Response(new ReadableStream({ cancel }), { headers: { 'content-type': 'image/png' } }));
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('rejects unsupported protocols, encoded path escapes and symlinks leaving classroom storage', async () => {
    for (const src of ['file:///etc/passwd', '/api/uploads/private-id', 'blob:http://school/id',
      '/api/openmaic/classroom-media/classroom/media/%2fetc.png']) {
      await expect(resolveImages(scene([image(src)]), 'invalid', ['image'])).rejects.toThrow();
    }
    const external = path.join(mocks.root, 'outside.png');
    const link = path.join(mocks.root, 'classroom', 'media', 'outside.png');
    await fs.writeFile(external, png);
    await fs.symlink(external, link);
    try {
      await expect(resolveImages(scene([image('/api/openmaic/classroom-media/classroom/media/outside.png')]), 'symlink', ['image'],
        undefined, { authorizeMediaPath: async () => true })).rejects.toThrow('超出课堂存储');
    } finally { await fs.unlink(link); }
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('invalidates a cached page when authorized local media is replaced at the same URL', async () => {
    const source = scene([image('/api/openmaic/classroom-media/classroom/media/image.png')]);
    const options = { authorizeMediaPath: vi.fn(async () => true) };
    const file = path.join(mocks.root, 'classroom', 'media', 'image.png');
    const replacement = path.join(mocks.root, 'classroom', 'media', 'replacement.png');
    const green = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#0f0' } }).png().toBuffer();
    try {
      await resolveImages(source, 'same-page-version', ['image'], undefined, options);
      await resolveImages(source, 'same-page-version', ['image'], undefined, options);
      expect(mocks.render).toHaveBeenCalledOnce();
      await fs.writeFile(replacement, green);
      await fs.rename(replacement, file);
      await resolveImages(source, 'same-page-version', ['image'], undefined, options);
      expect(mocks.render).toHaveBeenCalledTimes(2);
      expect(options.authorizeMediaPath).toHaveBeenCalledTimes(3);
      const prepared = mocks.render.mock.calls[1][0] as Scene;
      if (prepared.type !== 'slide') throw new Error('slide expected');
      const embedded = prepared.content.canvas.elements[0];
      if (embedded.type !== 'image') throw new Error('image expected');
      const { data } = await sharp(Buffer.from(embedded.src.split(',')[1], 'base64')).raw().toBuffer({ resolveWithObject: true });
      expect([...data.subarray(0, 3)]).toEqual([0, 255, 0]);
    } finally { await fs.writeFile(file, png); }
  });

  it('refreshes mutable remote assets after a minute while sharing requests within that interval', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(42 * 60_000);
    try {
      const source = scene([image('https://media.school/image.png')]);
      await resolveImages(source, 'remote-refresh', ['image']);
      clock.mockReturnValue(42 * 60_000 + 59_000);
      await resolveImages(source, 'remote-refresh', ['image']);
      expect(mocks.render).toHaveBeenCalledOnce();
      expect(mocks.fetch).toHaveBeenCalledOnce();
      clock.mockReturnValue(43 * 60_000);
      await resolveImages(source, 'remote-refresh', ['image']);
      expect(mocks.render).toHaveBeenCalledTimes(2);
      expect(mocks.fetch).toHaveBeenCalledTimes(2);
    } finally { clock.mockRestore(); }
  });

  it('pins every redirect through the existing SSRF dispatcher and cleans up blocked requests', async () => {
    mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private.png' } }));
    mocks.dispatcher.mockResolvedValueOnce({ dispatcher: {}, close: mocks.close }).mockRejectedValueOnce(new Error('Local/private network URLs are not allowed'));
    await expect(resolveImages(scene([image('https://media.school/image.png')]), 'ssrf', ['image'])).rejects.toThrow('Local/private');
    expect(mocks.dispatcher.mock.calls).toEqual([['https://media.school/image.png'], ['http://127.0.0.1/private.png']]);
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('inlines background and shape images with one bounded fetch per source and no source mutation', async () => {
    const source = scene([image('https://media.school/image.png'), { id: 'shape', type: 'shape', left: 50, top: 0,
      width: 20, height: 20, rotate: 0, viewBox: [20, 20], path: 'M0,0 L20,0 L20,20 Z', fill: '#fff',
      pattern: 'https://media.school/image.png', fixedRatio: true }]);
    if (source.type !== 'slide') throw new Error('slide expected');
    source.content.canvas.background = { type: 'image', image: { src: 'https://media.school/image.png', size: 'cover' } };
    await resolveImages(source, 'shared-asset', ['image']);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledWith('https://media.school/image.png', expect.objectContaining({ redirect: 'manual', dispatcher: { pinned: true } }));
    const prepared = mocks.render.mock.calls[0][0] as Scene;
    if (prepared.type !== 'slide') throw new Error('slide expected');
    expect(prepared.content.canvas.background?.image?.src).toMatch(/^data:image\/png;base64,/);
    expect(prepared.content.canvas.elements[1]).toHaveProperty('pattern', prepared.content.canvas.background?.image?.src);
    expect(source.content.canvas.background.image?.src).toBe('https://media.school/image.png');
  });

  it('rejects oversized or undecodable remote assets and does not cache failures', async () => {
    const source = scene([image('https://media.school/image.png')]);
    mocks.fetch.mockResolvedValueOnce(new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png', 'content-length': String(26 * 1024 * 1024) } }));
    await expect(resolveImages(source, 'bad-asset', ['image'])).rejects.toThrow('大小');
    mocks.fetch.mockResolvedValueOnce(new Response('not an image', { headers: { 'content-type': 'image/png' } }));
    await expect(resolveImages(source, 'bad-asset', ['image'])).rejects.toThrow();
    await expect(resolveImages(source, 'bad-asset', ['image'])).resolves.toHaveLength(2);
    expect(mocks.render).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledTimes(3);
  });

  it('shares inflight captures while one student cancels and keeps successful cache entries by page version', async () => {
    let finish!: (value: Buffer) => void;
    mocks.render.mockImplementationOnce(() => new Promise<Buffer>(resolve => { finish = resolve; }));
    const source = scene();
    const controller = new AbortController();
    const first = resolveImages(source, 'concurrent', ['image'], controller.signal);
    const second = resolveImages(source, 'concurrent', ['image']);
    await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledOnce());
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    finish(capture);
    await expect(second).resolves.toHaveLength(2);
    await resolveImages(source, 'concurrent', ['image']);
    expect(mocks.render).toHaveBeenCalledOnce();
    await resolveImages(source, 'new-version', ['image']);
    expect(mocks.render).toHaveBeenCalledTimes(2);
  });

  it('expires stuck renders and permits a new successful request without poisoned cache entries', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => deadline.signal);
    mocks.render.mockImplementationOnce(() => new Promise(() => undefined));
    const source = scene();
    const pending = resolveImages(source, 'deadline', ['image']);
    const rejection = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledOnce());
    expect(timeout).toHaveBeenCalledWith(45_000);
    deadline.abort(new DOMException('deadline reached', 'TimeoutError'));
    await rejection;
    timeout.mockRestore();
    await expect(resolveImages(source, 'deadline', ['image'])).resolves.toHaveLength(2);
  });

  it('bounds retained screenshot entries and re-renders evicted page versions', async () => {
    const source = scene();
    for (let index = 0; index < 33; index++) await resolveImages(source, `bounded-${index}`, ['image']);
    await resolveImages(source, 'bounded-32', ['image']);
    expect(mocks.render).toHaveBeenCalledTimes(33);
    await resolveImages(source, 'bounded-0', ['image']);
    expect(mocks.render).toHaveBeenCalledTimes(34);
  });

  it('validates element identities and skips expensive rendering for text-only references', async () => {
    expect(await resolveImages(scene([text]), 'text', ['text'])).toEqual([]);
    await expect(resolveImages(scene(), 'unknown', ['missing'])).rejects.toThrow('已变更');
    await expect(resolveImages(scene(), 'duplicates', ['image', 'image'])).rejects.toThrow('无效');
    await expect(resolveImages(scene(), 'too-many', Array.from({ length: 9 }, (_, i) => `id-${i}`))).rejects.toThrow('无效');
    expect(mocks.render).not.toHaveBeenCalled();
  });
});
