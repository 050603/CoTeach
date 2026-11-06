// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Scene } from '@openmaic/lib/types/stage';
import { SlideExportClient } from './slide-export-client';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), fonts: vi.fn(), canvas: vi.fn() }));
vi.mock('@openmaic/lib/export/prepare-playback-snapshot', () => ({ preparePlaybackSnapshot: mocks.prepare, preparePlaybackChartFonts: mocks.fonts }));
vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ I18nProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/openmaic/slide-renderer/Editor/ReadonlySlideCanvas', () => ({ ReadonlySlideCanvas: (props: { scene: Scene }) => {
  mocks.canvas(props);
  return <div>播放器组件</div>;
} }));
vi.mock('@/components/openmaic/slide-renderer/components/element/CodeElement/BaseCodeElement', () => ({ prepareCodeHighlighting: vi.fn() }));

const scene = { id: 'page', content: { type: 'slide', canvas: { viewportSize: 640, viewportRatio: 0.75, elements: [] } } } as unknown as Scene;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('isolated playback export canvas', () => {
  it('stays empty until supplied a page, preserves native dimensions and waits for assets', async () => {
    let prepared!: () => void;
    mocks.prepare.mockImplementation(() => new Promise<void>((resolve) => { prepared = resolve; }));
    const { container } = render(<SlideExportClient />);
    expect(container.querySelector('main')).toBeNull();
    let completed = false;
    let waiting!: Promise<void>;
    await act(async () => { waiting = window.__openPblRenderExportSlide!(scene).then(() => { completed = true; }); });
    await waitFor(() => expect(mocks.prepare).toHaveBeenCalled());
    expect(container.querySelector('main')?.style.width).toBe('640px');
    expect(container.querySelector('main')?.style.height).toBe('480px');
    expect(completed).toBe(false);
    prepared();
    await waiting;
    expect(completed).toBe(true);
  });

  it('propagates preparation errors and unregisters the browser entry on unmount', async () => {
    mocks.prepare.mockRejectedValue(new Error('图片无法加载'));
    const { unmount } = render(<SlideExportClient />);
    let waiting!: Promise<void>;
    await act(async () => { waiting = window.__openPblRenderExportSlide!(scene); waiting.catch(() => undefined); });
    await expect(waiting).rejects.toThrow('图片无法加载');
    unmount();
    expect(window.__openPblRenderExportSlide).toBeUndefined();
  });

  it('renders only the selected relationship frame and shares page context across every capture', async () => {
    mocks.prepare.mockResolvedValue(undefined);
    const source = { ...scene, content: { type: 'slide' as const, canvas: { ...(scene.content.type === 'slide' ? scene.content.canvas : {}),
      elements: ['title', 'first', 'second'].map((id) => ({ id, type: 'text' as const, left: 0, top: 0, width: 100, height: 30,
        rotate: 0, content: id, defaultFontName: 'Arial', defaultColor: '#111' })),
      relationshipPresentation: { version: 'relationship-presentation-v1' as const, layoutVersion: 'measured-relations-v1' as const, regions: [{
        id: 'relation', sourceFingerprint: 'saved', mode: 'phased' as const,
        nodes: [{ id: 'a', label: '前提' }, { id: 'b', label: '结果' }], edges: [],
        elementIds: ['first', 'second'], nodeElementIds: { a: ['first'], b: ['second'] }, edgeElementIds: {},
        frames: [{ id: 'one', elementIds: ['first'] }, { id: 'two', elementIds: ['second'] }],
      }] },
    } } } as Scene;
    render(<SlideExportClient />);
    let waiting!: Promise<void>;
    await act(async () => { waiting = window.__openPblRenderExportSlide!(source); });
    await waiting;
    expect(mocks.canvas.mock.lastCall?.[0].scene.content.canvas.elements.map((element: { id: string }) => element.id))
      .toEqual(['title', 'first']);
    await act(async () => { waiting = window.__openPblRenderExportSlide!(source, 1); });
    await waiting;
    expect(mocks.canvas.mock.lastCall?.[0].scene.content.canvas.elements.map((element: { id: string }) => element.id))
      .toEqual(['title', 'second']);
    await expect(window.__openPblRenderExportSlide!(source, 2)).rejects.toThrow('当前页面范围');
  });
});
