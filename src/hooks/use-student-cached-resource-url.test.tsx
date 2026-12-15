import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudentResourceCacheProvider } from '@/components/classroom/student-resource-cache-context';
import type { ReactNode } from 'react';
const cache = vi.hoisted(() => ({ active: vi.fn(), read: vi.fn(), invalidate: vi.fn() }));
vi.mock('@/lib/browser/classroom-resource-cache', () => ({ isClassroomResourceCacheActive: cache.active, readCachedClassroomResource: cache.read, invalidateClassroomResource: cache.invalidate }));
import { useStudentCachedResourceUrl } from './use-student-cached-resource-url';
import { useSlideBackgroundStyle } from '@/lib/openmaic/hooks/use-slide-background-style';

const scope = { studentId: 'student', courseId: 'course', classroomId: 'classroom', version: 'v1' };
const source = '/api/openmaic/classroom-media/classroom/images/page.png';
const wrapper = ({ children }: { children: ReactNode }) => <StudentResourceCacheProvider value={scope}>{children}</StudentResourceCacheProvider>;

beforeEach(() => {
  cache.active.mockReset().mockReturnValue(true);
  cache.invalidate.mockReset();
  cache.read.mockReset().mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
  vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => 'blob:cached-slide'); static revokeObjectURL = vi.fn(); });
  vi.stubGlobal('Image', class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_source: string) { queueMicrotask(() => this.onload?.()); }
    removeAttribute() {}
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('student material DOM URLs', () => {
  it('maps the gateway image exactly once on a cache miss and after a blob decode error', async () => {
    const prefix = '/https/77726476706e69737468656265737421ab1234';
    vi.stubGlobal('location', new URL(`https://webvpn.bnu.edu.cn${prefix}/student/classroom/course`));
    cache.read.mockResolvedValueOnce(undefined);
    const view = renderHook(({ src }) => useStudentCachedResourceUrl(src), { wrapper, initialProps: { src: source } });
    await waitFor(() => expect(view.result.current.src).toBe(prefix + source));
    const next = prefix + source + '?version=next';
    view.rerender({ src: next });
    await waitFor(() => expect(view.result.current.src).toBe('blob:cached-slide'));
    act(() => { view.result.current.fallback(); });
    expect(view.result.current.src).toBe(next);
    expect(cache.invalidate).toHaveBeenCalledWith(next, scope);
  });

  it('leaves teacher/editor renders on the canonical URL with no cache reads', () => {
    const view = renderHook(() => useStudentCachedResourceUrl(source));
    expect(view.result.current.src).toBe(source);
    expect(cache.read).not.toHaveBeenCalled();
  });

  it('waits for the bounded lookup before mounting a URL and releases its local blob on unmount', async () => {
    const view = renderHook(() => useStudentCachedResourceUrl(source), { wrapper });
    expect(view.result.current.src).toBeUndefined();
    await waitFor(() => expect(view.result.current.src).toBe('blob:cached-slide'));
    expect(cache.read).toHaveBeenCalledWith(source, expect.objectContaining({ scope, timeoutMs: 200 }));
    expect(source).toBe('/api/openmaic/classroom-media/classroom/images/page.png');
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:cached-slide');
  });

  it('uses the exact original URL on a cache miss or lookup failure', async () => {
    cache.read.mockResolvedValueOnce(undefined);
    const view = renderHook(() => useStudentCachedResourceUrl(source), { wrapper });
    await waitFor(() => expect(view.result.current.src).toBe(source));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('ignores a late prior-image lookup when the slide changes', async () => {
    let finish!: (value: Blob) => void;
    cache.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(undefined);
    const view = renderHook(({ src }) => useStudentCachedResourceUrl(src), { wrapper, initialProps: { src: source } });
    view.rerender({ src: '/api/openmaic/classroom-media/classroom/images/next.png' });
    await waitFor(() => expect(view.result.current.src).toContain('/next.png'));
    await act(async () => { finish(new Blob(['late'])); });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('falls back to HTTP after a cached image fails to decode', async () => {
    const view = renderHook(() => useStudentCachedResourceUrl(source), { wrapper });
    await waitFor(() => expect(view.result.current.src).toBe('blob:cached-slide'));
    act(() => { view.result.current.fallback(); });
    expect(view.result.current.src).toBe(source);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:cached-slide');
  });

  it('ignores a previous slide error after the next cached image is ready', async () => {
    vi.mocked(URL.createObjectURL).mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:next');
    const view = renderHook(({ src }) => useStudentCachedResourceUrl(src), { wrapper, initialProps: { src: source } });
    await waitFor(() => expect(view.result.current.src).toBe('blob:first'));
    const staleFallback = view.result.current.fallback;
    view.rerender({ src: '/api/openmaic/classroom-media/classroom/images/next.png' });
    await waitFor(() => expect(view.result.current.src).toBe('blob:next'));
    act(staleFallback);
    expect(view.result.current.src).toBe('blob:next');
    expect(cache.invalidate).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:next');
  });

  it('resolves a slide background without changing its authored reference', async () => {
    const background = { type: 'image' as const, image: { src: source, size: 'cover' as const } };
    const view = renderHook(() => useSlideBackgroundStyle(background), { wrapper });
    expect(view.result.current.backgroundStyle.backgroundImage).toBeUndefined();
    await waitFor(() => expect(view.result.current.backgroundStyle.backgroundImage).toBe('url(blob:cached-slide)'));
    expect(background.image.src).toBe(source);
  });

  it.each(['decode error', 'never settles'])('falls back to the authored HTTP background when a cached image %s', async failure => {
    vi.useFakeTimers();
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_source: string) { if (failure === 'decode error') queueMicrotask(() => this.onerror?.()); }
      removeAttribute() {}
    });
    try {
      const background = { type: 'image' as const, image: { src: source, size: 'cover' as const } };
      const view = renderHook(() => useSlideBackgroundStyle(background), { wrapper });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(view.result.current.backgroundStyle.backgroundImage).toBe(`url(${source})`);
      expect(cache.invalidate).toHaveBeenCalledWith(source, scope);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:cached-slide');
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
