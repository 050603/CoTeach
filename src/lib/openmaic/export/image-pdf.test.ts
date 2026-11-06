// @vitest-environment node

import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Scene, SlideContent } from '@openmaic/lib/types/stage';
import { buildImagePdfBlob } from './image-pdf';

const mocks = vi.hoisted(() => ({ render: vi.fn(), fillText: vi.fn(), font: vi.fn() }));
vi.mock('./playback-slide-image', async (importOriginal) => ({ ...await importOriginal<typeof import('./playback-slide-image')>(),
  renderPlaybackSlideImage: mocks.render,
}));
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

function slide(id: string, phased = false): Scene & { content: SlideContent } {
  return { id, title: id, stageId: 'stage', type: 'slide', order: 0,
    content: { type: 'slide', canvas: {
      id, viewportSize: 1000, viewportRatio: 0.5625,
      theme: { fontName: 'Noto Sans SC', fontColor: '#111', backgroundColor: '#fff', themeColors: [] },
      elements: ['shared', 'first', 'second'].map((part) => ({ id: `${id}-${part}`, type: 'text', left: 0, top: 100, width: 800,
        height: 100, rotate: 0, content: part, defaultFontName: 'Noto Sans SC', defaultColor: '#111' })),
      ...(phased ? { relationshipPresentation: { version: 'relationship-presentation-v1' as const, layoutVersion: 'measured-relations-v1' as const, regions: [{
        id: 'region', sourceFingerprint: 'original', mode: 'phased' as const,
        nodes: [{ id: 'a', label: '前提' }, { id: 'b', label: '结果' }], edges: [],
        elementIds: [`${id}-first`, `${id}-second`], nodeElementIds: { a: [`${id}-first`], b: [`${id}-second`] }, edgeElementIds: {},
        frames: [{ id: 'one', label: '前提', elementIds: [`${id}-first`] }, { id: 'two', label: '结果', elementIds: [`${id}-second`] }],
      }] } } : {}),
    } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.render.mockReset().mockResolvedValue(png);
  vi.stubGlobal('document', { fonts: { load: mocks.font }, createElement: () => ({ width: 0, height: 0,
    getContext: () => ({ fillRect: vi.fn(), fillText: mocks.fillText }), toDataURL: () => png,
  }) });
});
afterEach(() => vi.unstubAllGlobals());

describe('rendered-image PDF', () => {
  it('expands every phase, preserves page proportions and paints original-page labels in Chinese', async () => {
    const legacy = slide('intro');
    legacy.content.canvas.viewportRatio = 0.75;
    const phased = slide('relationship', true);
    const source = [legacy, phased];
    const before = structuredClone(source);
    const progress = vi.fn();
    const blob = await buildImagePdfBlob(source, progress);
    expect(blob.type).toBe('application/pdf');
    const pdf = await PDFDocument.load(await blob.arrayBuffer());
    expect(pdf.getPageCount()).toBe(3);
    expect(pdf.getPages().map((page) => page.getSize())).toEqual([
      { width: 720, height: 540 }, { width: 720, height: 422.28 }, { width: 720, height: 422.28 },
    ]);
    expect(mocks.render.mock.calls.slice(1).map(([scene]) => scene.content.canvas.elements.map((element: { id: string }) => element.id)))
      .toEqual([['relationship-shared', 'relationship-first'], ['relationship-shared', 'relationship-second']]);
    expect(mocks.fillText.mock.calls.map(([label]) => label)).toEqual(['原第 2 页 · 步骤 1/2 · 前提', '原第 2 页 · 步骤 2/2 · 结果']);
    expect(mocks.font).toHaveBeenCalled();
    expect(progress.mock.calls.map(([value]) => value)).toEqual([
      { completed: 0, total: 3 }, { completed: 1, total: 3 }, { completed: 2, total: 3 }, { completed: 3, total: 3 },
    ]);
    expect(source).toEqual(before);
  });

  it('exports legacy pages once and does not require footer canvas rendering', async () => {
    vi.unstubAllGlobals();
    const blob = await buildImagePdfBlob([slide('legacy')]);
    expect((await PDFDocument.load(await blob.arrayBuffer())).getPageCount()).toBe(1);
    expect(mocks.fillText).not.toHaveBeenCalled();
  });

  it('refuses empty exports and reports the exact failing relationship step', async () => {
    await expect(buildImagePdfBlob([])).rejects.toThrow('暂无可导出');
    mocks.render.mockResolvedValueOnce(png).mockRejectedValueOnce(new Error('图片缺失'));
    await expect(buildImagePdfBlob([slide('relationship', true)])).rejects.toThrow('第 1 页“relationship”（步骤 2/2）导出失败：图片缺失');
  });
});
