// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateClassroomInput } from '@/lib/openmaic/server/classroom-generation';

const mocks = vi.hoisted(() => ({ assets: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { fileAsset: { findMany: mocks.assets } } }));
import { hydrateTextbookFigureBytes } from './job-runner';

const image: NonNullable<GenerateClassroomInput['textbookImages']>[number] = {
  id: 'original-figure', figureId: 'original-figure', assetId: 'asset-original', src: '/protected/original.png',
  pageNumber: 13, width: 1600, height: 1000, textbookRelation: 'direct', required: true,
  sourceTitle: '采用的教材', evidenceItemIds: ['evidence-original'], knowledgePointIds: ['knowledge-original'],
};
let uploadDir: string;
beforeEach(async () => {
  vi.resetAllMocks();
  uploadDir = await mkdtemp(path.join(tmpdir(), 'openpbl-page-figures-'));
  vi.stubEnv('UPLOAD_DIR', uploadDir);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(uploadDir, { recursive: true, force: true }); });

describe('page-local original textbook bytes', () => {
  it('preserves every original byte, dimensions, evidence identity and public source without resizing', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
    await writeFile(path.join(uploadDir, 'original.png'), bytes);
    mocks.assets.mockResolvedValue([{ id: image.assetId, storageKey: 'original.png', mimeType: 'image/png', size: BigInt(bytes.length) }]);
    const controller = new AbortController();
    const hydrated = await hydrateTextbookFigureBytes([image], controller.signal);
    expect(hydrated).toEqual([{ ...image, publicSrc: image.src, src: `data:image/png;base64,${bytes.toString('base64')}` }]);
    expect(mocks.assets).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: [image.assetId] }, deletedAt: null },
      select: { id: true, storageKey: true, mimeType: true, size: true } });
    expect(image.src).toBe('/protected/original.png');
  });

  it('does not load any asset or file for a cancelled queued page or a page without figures', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(hydrateTextbookFigureBytes([image], controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await hydrateTextbookFigureBytes([])).toBeUndefined();
    expect(mocks.assets).not.toHaveBeenCalled();
  });

  it('retains technical failure for incomplete original files and cancellation while waiting for asset metadata', async () => {
    await writeFile(path.join(uploadDir, 'original.png'), Buffer.from([1]));
    const asset = { id: image.assetId, storageKey: 'original.png', mimeType: 'image/png', size: BigInt(8) };
    mocks.assets.mockResolvedValue([asset]);
    await expect(hydrateTextbookFigureBytes([image])).rejects.toThrow('文件缺失或大小不一致');
    const controller = new AbortController();
    mocks.assets.mockImplementation(async () => { controller.abort(); return [asset]; });
    await expect(hydrateTextbookFigureBytes([image], controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
