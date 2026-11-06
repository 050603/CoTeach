// @vitest-environment node

import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '../types/generation';
import type { TeachingAnimationResource } from '../teaching-animation/types';

const mocks = vi.hoisted(() => ({ capture: vi.fn(), ownership: vi.fn(),
  root: `${process.cwd()}/.cache/animation-poster-test-${process.pid}-${Date.now()}` }));
vi.mock('../teaching-animation/browser-audit', () => ({ captureTeachingAnimationFinalFrame: mocks.capture }));
vi.mock('./classroom-storage', () => ({ CLASSROOMS_DIR: mocks.root,
  assertClassroomMutationOwnership: mocks.ownership, isValidClassroomId: (id: string) => /^[a-zA-Z0-9_-]+$/.test(id) }));
import { createTeachingAnimationPosterSlide, isTeachingAnimationPosterSlide } from './animation-slide-poster';

const outline = { id: 'page', type: 'slide', title: '真实结论', description: '推导', keyPoints: ['结论'],
  estimatedDuration: 60, order: 0 } as SceneOutline;
const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 2, id: 'animation', title: '推导', question: '如何得到结果？',
  rationale: '保留推理', sourceBasis: ['合成测试依据'], visualIdea: '条件到结论', manuscriptFingerprint: 'saved',
  width: 1280, height: 720, layers: [], scene: { html: '<p data-node="result">x=2</p>', css: 'p{font-size:32px}' },
  beats: [{ id: 'final', goal: '结论', explanation: '真实终点', durationMs: 1000, speechId: 'speech',
    speechAnchor: { quote: '得到结论' }, poses: [], states: [{ nodeId: 'result' }] }],
  exit: { speechId: 'speech', speechAnchor: { quote: '结束' } } };
let png: Buffer;
beforeAll(async () => { png = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#fcfbf8' } }).png().toBuffer(); });
beforeEach(() => { vi.resetAllMocks(); mocks.capture.mockImplementation(async () => png); mocks.ownership.mockResolvedValue(undefined); });
afterEach(async () => { await fs.rm(mocks.root, { recursive: true, force: true }); });
afterAll(async () => { await fs.rm(mocks.root, { recursive: true, force: true }); });
const request = () => ({ outline, resources: [structuredClone(resource)], resourceClassroomId: 'classroom' });
function imagePath(src: string) { return path.join(mocks.root, src.slice('/api/openmaic/classroom-media/'.length)); }

describe('teaching animation static slide', () => {
  it('keeps the exact last resource and produces a standalone final-frame image without a classroom namespace', async () => {
    const last = { ...resource, id: 'last-resource' };
    const resources = [resource, last]; const before = structuredClone(resources);
    const slide = await createTeachingAnimationPosterSlide({ outline, resources });
    expect(mocks.capture).toHaveBeenCalledExactlyOnceWith(last, { signal: undefined });
    expect(slide.elements).toEqual([expect.objectContaining({ type: 'image', src: `data:image/png;base64,${png.toString('base64')}`,
      left: 0, top: 0, width: 1000, height: 562.5, fixedRatio: true })]);
    expect(resources).toEqual(before); expect(mocks.ownership).not.toHaveBeenCalled();
    expect(isTeachingAnimationPosterSlide(slide, resources)).toBe(true);
  });
  it('writes an authenticated content-addressed media image atomically and reuses the completed bytes', async () => {
    const first = await createTeachingAnimationPosterSlide(request());
    const second = await createTeachingAnimationPosterSlide(request());
    expect(second).toEqual(first); expect(mocks.capture).toHaveBeenCalledOnce();
    expect(isTeachingAnimationPosterSlide(first, request().resources)).toBe(true);
    const image = first.elements[0]; if (image.type !== 'image') throw new Error('missing poster image');
    expect(image.src).toMatch(/^\/api\/openmaic\/classroom-media\/classroom\/media\/animation-final-[a-f0-9]{64}\.png$/);
    expect(await fs.readFile(imagePath(image.src))).toEqual(png);
    expect((await fs.stat(imagePath(image.src))).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(path.dirname(imagePath(image.src)))).toEqual([path.basename(imagePath(image.src))]);
    expect(mocks.ownership).toHaveBeenCalledTimes(5);
  });
  it('invalidates a changed resource without overwriting the previous poster', async () => {
    const input = request(); const first = await createTeachingAnimationPosterSlide(input);
    input.resources[0].scene!.html = '<p data-node="result">x=3</p>';
    const changed = await createTeachingAnimationPosterSlide(input);
    expect(changed.elements).not.toEqual(first.elements); expect(mocks.capture).toHaveBeenCalledTimes(2);
    expect(isTeachingAnimationPosterSlide(first, input.resources)).toBe(false);
    expect(isTeachingAnimationPosterSlide({ elements: [] }, input.resources)).toBe(false);
    expect(await fs.readdir(path.join(mocks.root, 'classroom/media'))).toHaveLength(2);
  });
  it('reuses the same poster after persisted JSON reorders object keys', async () => {
    const input = request(); const first = await createTeachingAnimationPosterSlide(input);
    function reordered(value: unknown): unknown {
      if (Array.isArray(value)) return value.map(reordered);
      return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reordered(child)])) : value;
    }
    const restored = reordered(input.resources) as TeachingAnimationResource[];
    expect(JSON.stringify(restored)).not.toBe(JSON.stringify(input.resources));
    expect(await createTeachingAnimationPosterSlide({ ...input, resources: restored })).toEqual(first);
    expect(isTeachingAnimationPosterSlide(first, restored)).toBe(true);
    expect(mocks.capture).toHaveBeenCalledOnce();
  });
  it('recaptures a missing or corrupted persisted bitmap instead of trusting the content-addressed name alone', async () => {
    const slide = await createTeachingAnimationPosterSlide(request());
    const image = slide.elements[0]; if (image.type !== 'image') throw new Error('missing poster image');
    const filename = imagePath(image.src);
    await fs.writeFile(filename, 'incomplete');
    expect(await createTeachingAnimationPosterSlide(request())).toEqual(slide);
    expect(await fs.readFile(filename)).toEqual(png);
    await fs.unlink(filename);
    expect(await createTeachingAnimationPosterSlide(request())).toEqual(slide);
    expect(mocks.capture).toHaveBeenCalledTimes(3);
  });
  it('shares concurrent capture work and preserves each waiting request cancellation', async () => {
    let finish!: () => void;
    mocks.capture.mockImplementationOnce(async () => { await new Promise<void>(resolve => { finish = resolve; }); return png; });
    const first = createTeachingAnimationPosterSlide(request());
    await vi.waitFor(() => expect(mocks.capture).toHaveBeenCalledOnce());
    const second = createTeachingAnimationPosterSlide(request());
    const controller = new AbortController();
    const canceled = createTeachingAnimationPosterSlide({ ...request(), signal: controller.signal });
    const rejected = expect(canceled).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort(); await rejected;
    finish(); expect(await second).toEqual(await first);
    expect(mocks.capture).toHaveBeenCalledOnce();
  });
  it('rejects stale ownership before capture and before publishing captured bytes', async () => {
    mocks.ownership.mockRejectedValueOnce(new Error('stale version'));
    await expect(createTeachingAnimationPosterSlide(request())).rejects.toThrow('stale version');
    expect(mocks.capture).not.toHaveBeenCalled();
    mocks.ownership.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('stale after capture'));
    await expect(createTeachingAnimationPosterSlide(request())).rejects.toThrow('stale after capture');
    await expect(fs.stat(mocks.root)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('retains real capture failures and rejects a nonmatching bitmap instead of saving a blank placeholder', async () => {
    mocks.capture.mockRejectedValueOnce(new Error('Chromium unavailable'));
    await expect(createTeachingAnimationPosterSlide(request())).rejects.toThrow('Chromium unavailable');
    mocks.capture.mockResolvedValueOnce(await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer());
    await expect(createTeachingAnimationPosterSlide(request())).rejects.toThrow('画面文件无效');
    await expect(fs.stat(mocks.root)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('rejects missing resources, invalid namespaces and an already canceled request before any capture', async () => {
    await expect(createTeachingAnimationPosterSlide({ outline, resources: [] })).rejects.toThrow('缺少可用');
    await expect(createTeachingAnimationPosterSlide({ ...request(), resourceClassroomId: '../escape' })).rejects.toThrow('Invalid classroom id');
    await expect(createTeachingAnimationPosterSlide({ ...request(), signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.capture).not.toHaveBeenCalled();
  });
});
