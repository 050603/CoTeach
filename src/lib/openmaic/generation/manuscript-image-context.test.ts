// @vitest-environment node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PPTImageElement } from '@openmaic/dsl';

const mocks = vi.hoisted(() => ({ asset: vi.fn(), remote: vi.fn(), dispatcher: vi.fn(), close: vi.fn() }));
const ROOT = path.join(tmpdir(), 'openpbl-manuscript-image-context-tests');
vi.mock('@/lib/db/client', () => ({ prisma: { fileAsset: { findFirst: mocks.asset } } }));
vi.mock('../server/classroom-storage', () => ({
  CLASSROOMS_DIR: path.join(tmpdir(), 'openpbl-manuscript-image-context-tests', 'classrooms'),
  isValidClassroomId: (id: string) => /^[a-z\d_-]+$/iu.test(id),
}));
vi.mock('../server/ssrf-guard', () => ({ createSsrfSafeDispatcher: mocks.dispatcher }));
vi.mock('undici', async original => ({ ...await original<typeof import('undici')>(), fetch: mocks.remote }));
import { prepareManuscriptImageContext } from './manuscript-image-context';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><rect width="80" height="40" fill="#eef2f7"/><text x="8" y="24" font-size="16">反馈</text></svg>';
const data = (bytes: Buffer, mime = 'image/png') => `data:${mime};base64,${bytes.toString('base64')}`;
const image = (src: string, extra: Partial<PPTImageElement> = {}): PPTImageElement => ({
  id: 'image-original', type: 'image', src, left: 60, top: 100, width: 80, height: 40, rotate: 0,
  fixedRatio: true, ...extra,
});
const previewBytes = (context: Awaited<ReturnType<typeof prepareManuscriptImageContext>>, index = 0) =>
  Buffer.from(context.images[index]!.src.split(',')[1]!, 'base64');
const png = () => sharp({ create: { width: 8, height: 4, channels: 3, background: '#2468ac' } }).png().toBuffer();

beforeEach(async () => {
  mocks.asset.mockReset(); mocks.remote.mockReset(); mocks.dispatcher.mockReset(); mocks.close.mockReset();
  mocks.dispatcher.mockResolvedValue({ dispatcher: { pinned: true }, close: mocks.close });
  await fs.mkdir(ROOT, { recursive: true });
});
afterEach(async () => { await fs.rm(ROOT, { recursive: true, force: true }); vi.unstubAllEnvs(); });

describe('immutable manuscript image context', () => {
  it('attaches actual raster pixels to their element ID without editing the slide', async () => {
    const content = { elements: [image(data(await png()))] }, before = structuredClone(content);
    const context = await prepareManuscriptImageContext(content);
    expect(context.diagnostics).toEqual([]);
    expect(context.attachments).toEqual([expect.objectContaining({ elementId: 'image-original', imageIndex: 0,
      imageId: 'slide-image:image-original', imageRegionAvailable: true, coordinateSpace: 'visible-image-rectangle' })]);
    expect(context.images).toEqual([{ id: 'slide-image:image-original', src: expect.stringMatching(/^data:image\/png;base64,/) }]);
    expect(await sharp(previewBytes(context)).metadata()).toMatchObject({ format: 'png', width: 80, height: 40 });
    expect(content).toEqual(before);
    expect(mocks.remote).not.toHaveBeenCalled(); expect(mocks.asset).not.toHaveBeenCalled();
  });

  it.each(['base64', 'uri'] as const)('rasterizes only passive SVG from %s data URLs while retaining its original slide asset', async encoding => {
    const src = encoding === 'base64' ? data(Buffer.from(svg), 'image/svg+xml')
      : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const element = image(src), context = await prepareManuscriptImageContext({ elements: [element] });
    expect(context.attachments[0]?.imageRegionAvailable).toBe(true);
    expect(context.diagnostics).toEqual([]);
    expect(await sharp(previewBytes(context)).metadata()).toMatchObject({ format: 'png', width: 80, height: 40 });
    expect(element.src).toBe(src);
  });

  it('presents exactly the rectangular crop and both flips, excluding the hidden original pixels', async () => {
    const pixels = Buffer.from([
      255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0,
      0, 0, 0, 255, 255, 255, 0, 255, 255, 255, 0, 255,
    ]);
    const src = data(await sharp(pixels, { raw: { width: 4, height: 2, channels: 3 } }).png().toBuffer());
    const element = image(src, { width: 2, height: 2, clip: { shape: 'rect', range: [[25, 0], [75, 100]] }, flipH: true, flipV: true });
    const context = await prepareManuscriptImageContext({ elements: [element] });
    expect(context.attachments[0]).toMatchObject({ imageRegionAvailable: true, flipH: true, flipV: true,
      clipRange: [[25, 0], [75, 100]] });
    const visible = await sharp(previewBytes(context)).removeAlpha().raw().toBuffer();
    expect([...visible]).toEqual([0, 255, 255, 255, 255, 255, 0, 0, 255, 0, 255, 0]);
  });

  it('preserves transparent clipping and marks rotated image coordinates unavailable', async () => {
    const context = await prepareManuscriptImageContext({ elements: [image(data(await png()), {
      clip: { shape: 'ellipse', range: [[0, 0], [100, 100]] }, rotate: 90,
    })] });
    expect(context.images).toHaveLength(1);
    expect(context.attachments[0]).toMatchObject({ rotationDeg: 90, imageRegionAvailable: false });
    expect(context.attachments[0]?.reason).toContain('仅可聚焦整图');
    const frame = await sharp(previewBytes(context)).raw().toBuffer({ resolveWithObject: true });
    expect(frame.info).toMatchObject({ width: 40, height: 80, channels: 4 });
    expect(frame.data[3]).toBe(0);
  });

  it.each([
    { clip: { shape: 'unsupported-shape', range: [[0, 0], [100, 100]] } },
    { clip: { shape: 'rect', range: [[50, 0], [25, 100]] } },
    { colorMask: '#000000' },
    { filters: { blur: 'blur(2px)' } },
    { softEdge: 8 },
  ] as Partial<PPTImageElement>[])('diagnoses unavailable visible-frame transformations and continues with other images: %j', async extra => {
    const src = data(await png());
    const context = await prepareManuscriptImageContext({ elements: [image(src, extra), image(src, { id: 'readable' })] });
    expect(context.images).toHaveLength(1);
    expect(context.attachments[0]).toMatchObject({ imageRegionAvailable: false });
    expect(context.attachments[0]).not.toHaveProperty('imageIndex');
    expect(context.attachments[1]).toMatchObject({ elementId: 'readable', imageIndex: 0, imageRegionAvailable: true });
    expect(context.diagnostics).toHaveLength(1);
  });

  it.each(['<script>alert(1)</script>', '<use href="https://example.invalid/hidden.svg#x"/>'])(
    'rejects executable or external SVG before rasterization or network access: %s', async unsafe => {
      const context = await prepareManuscriptImageContext({ elements: [image(data(Buffer.from(svg.replace('</svg>', `${unsafe}</svg>`)), 'image/svg+xml'))] });
      expect(context.images).toEqual([]); expect(context.attachments[0]?.imageRegionAvailable).toBe(false);
      expect(context.diagnostics).toHaveLength(1); expect(mocks.dispatcher).not.toHaveBeenCalled();
    },
  );

  it('reads saved upload and classroom image bytes through confined storage paths', async () => {
    const bytes = await png(), uploadDir = path.join(ROOT, 'uploads');
    await fs.mkdir(uploadDir, { recursive: true }); await fs.writeFile(path.join(uploadDir, 'original.png'), bytes);
    const mediaDir = path.join(ROOT, 'classrooms', 'lesson', 'images');
    await fs.mkdir(mediaDir, { recursive: true }); await fs.writeFile(path.join(mediaDir, 'original.png'), bytes);
    vi.stubEnv('UPLOAD_DIR', uploadDir);
    mocks.asset.mockResolvedValue({ storageKey: 'original.png', size: BigInt(bytes.length) });
    const context = await prepareManuscriptImageContext({ elements: [image('/api/uploads/owned-asset'),
      image('/api/openmaic/classroom-media/lesson/images/original.png', { id: 'classroom-original' })] });
    expect(context.images).toHaveLength(2); expect(context.diagnostics).toEqual([]);
    expect(context.attachments.every(item => item.imageRegionAvailable)).toBe(true);
    expect(mocks.asset).toHaveBeenCalledExactlyOnceWith({ where: { id: 'owned-asset', deletedAt: null },
      select: { storageKey: true, size: true } });
    expect(mocks.remote).not.toHaveBeenCalled();
  });

  it('rejects storage traversal, symlink escape and upload size mismatches without aborting the request', async () => {
    const bytes = await png(), uploadDir = path.join(ROOT, 'uploads'), mediaDir = path.join(ROOT, 'classrooms', 'lesson', 'images');
    await fs.mkdir(uploadDir, { recursive: true }); await fs.writeFile(path.join(uploadDir, 'original.png'), bytes);
    await fs.mkdir(mediaDir, { recursive: true }); await fs.symlink(path.join(uploadDir, 'original.png'), path.join(mediaDir, 'escape.png'));
    vi.stubEnv('UPLOAD_DIR', uploadDir);
    mocks.asset.mockResolvedValue({ storageKey: 'original.png', size: BigInt(bytes.length + 1) });
    const context = await prepareManuscriptImageContext({ elements: [
      image('/api/openmaic/classroom-media/lesson/images/escape.png'),
      image('/api/uploads/owned-asset', { id: 'wrong-size' }),
      image('/api/openmaic/classroom-media/lesson/images/%2Fetc%2Fpasswd', { id: 'invalid-path' }),
    ] });
    expect(context.images).toEqual([]); expect(context.diagnostics).toHaveLength(3);
    expect(context.attachments.every(item => item.imageRegionAvailable === false)).toBe(true);
    expect(mocks.remote).not.toHaveBeenCalled();
  });

  it('uses the existing DNS-pinned SSRF gate for every redirect and bounds response sizes', async () => {
    const bytes = await png();
    mocks.remote.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://cdn.example/visible.png' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } }));
    const context = await prepareManuscriptImageContext({ elements: [image('https://media.example/visible.png')] });
    expect(context.images).toHaveLength(1);
    expect(mocks.dispatcher.mock.calls.map(call => call[0])).toEqual(['https://media.example/visible.png', 'https://cdn.example/visible.png']);
    expect(mocks.remote).toHaveBeenCalledWith('https://cdn.example/visible.png', expect.objectContaining({
      dispatcher: { pinned: true }, redirect: 'manual', signal: expect.any(AbortSignal),
    }));
    expect(mocks.close).toHaveBeenCalledTimes(2);
    mocks.remote.mockResolvedValueOnce(new Response('not an image', { headers: { 'content-type': 'image/png', 'content-length': String(26 * 1024 * 1024) } }));
    const oversized = await prepareManuscriptImageContext({ elements: [image('https://media.example/too-large.png')] });
    expect(oversized.images).toEqual([]); expect(oversized.diagnostics).toHaveLength(1);
  });

  it('never treats a blocked remote URL, unreadable bytes or an unresolved placeholder as visible evidence', async () => {
    mocks.dispatcher.mockRejectedValue(new Error('Local/private addresses are forbidden'));
    const context = await prepareManuscriptImageContext({ elements: [image('https://127.0.0.1/private.png'),
      image(data(Buffer.from('not an image')), { id: 'corrupted' }), image('gen_img_pending', { id: 'pending' })] });
    expect(context.images).toEqual([]); expect(context.diagnostics).toHaveLength(3);
    expect(mocks.remote).not.toHaveBeenCalled();
  });
});
