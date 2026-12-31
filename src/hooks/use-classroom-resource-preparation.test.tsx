import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassroomResourceManifest } from '@/lib/browser/classroom-resource-contract';

const cache = vi.hoisted(() => ({ activate: vi.fn(), clearCourse: vi.fn(), handles: [] as Array<{ start: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }> }));
vi.mock('@/lib/browser/classroom-resource-cache', () => ({
  activateClassroomResourceCache: cache.activate,
  clearClassroomResourcesForCourse: cache.clearCourse,
}));
import { useClassroomResourcePreparation } from './use-classroom-resource-preparation';
import { gatewayFetch } from '@/lib/browser/campus-gateway';

const manifest: ClassroomResourceManifest = { protocol: 1, studentId: 'student', courseId: 'course', classroomId: 'classroom', version: 'v1',
  classroom: { url: '/api/openmaic/classroom?id=classroom', etag: '"content"', bytes: 120 }, assets: [] };
const options = { courseId: 'course', classroomId: 'classroom', studentId: 'student', status: 'teaching' };
const response = (value = manifest) => Response.json({ success: true, manifest: value });

beforeEach(() => {
  cache.handles.length = 0;
  cache.activate.mockReset().mockImplementation((value: ClassroomResourceManifest) => {
    const handle = { scope: { studentId: value.studentId, courseId: value.courseId, classroomId: value.classroomId, version: value.version }, start: vi.fn(), dispose: vi.fn(async () => undefined) };
    cache.handles.push(handle);
    return handle;
  });
  cache.clearCourse.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('caches', {});
  vi.stubGlobal('fetch', vi.fn(async () => response()));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('student classroom preparation lifecycle', () => {
  it('uses page-only gateway preparation without CacheStorage and revokes it on a login document', async () => {
    const prefix = '/https/77726476706e69737468656265737421ab1234';
    vi.stubGlobal('location', new URL(`https://webvpn.bnu.edu.cn${prefix}/student/classroom/course`));
    vi.stubGlobal('caches', undefined);
    const transport = vi.mocked(fetch);
    vi.stubGlobal('fetch', gatewayFetch(transport));
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await waitFor(() => expect(view.result.current.scope?.studentId).toBe('student'));
    expect(transport).toHaveBeenCalledWith(prefix + '/api/openmaic/classroom-preparation?courseId=course&id=classroom',
      expect.objectContaining({ cache: 'no-store' }));
    transport.mockResolvedValueOnce(new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(view.result.current.scope).toBeNull());
    expect(cache.handles[0].dispose).toHaveBeenCalledWith({ clear: true });
    expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student');
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('authorizes a waiting-page course without automatically entering it and keeps durable bytes across navigation', async () => {
    const view = renderHook(() => useClassroomResourcePreparation({ courseId: 'course', status: 'scheduled' }));
    await waitFor(() => expect(view.result.current.scope?.studentId).toBe('student'));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/openmaic/classroom-preparation?courseId=course', expect.objectContaining({ cache: 'no-store' }));
    expect(cache.handles[0].start).toHaveBeenCalledOnce();
    view.unmount();
    expect(cache.handles[0].dispose).toHaveBeenCalledWith();
    expect(cache.clearCourse).not.toHaveBeenCalled();
  });

  it('stops on denied pre-entry access without a POST or repeated background retries', async () => {
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 403 }));
    const view = renderHook(() => useClassroomResourcePreparation({ courseId: 'course', status: 'scheduled' }));
    await waitFor(() => expect(cache.clearCourse).toHaveBeenCalledWith('course', undefined));
    act(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cache.activate).not.toHaveBeenCalled();
    expect(view.result.current.scope).toBeNull();
  });

  it.each(['studentId', 'courseId', 'classroomId'] as const)('never activates a response for a different %s', async field => {
    vi.mocked(fetch).mockImplementation(async () => response({ ...manifest, [field]: 'other' }));
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await waitFor(() => expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student'));
    expect(cache.activate).not.toHaveBeenCalled();
    expect(view.result.current.scope).toBeNull();
  });

  it('clears only this classroom course when it finishes, including a fresh finished-page mount', async () => {
    const view = renderHook(({ status }) => useClassroomResourcePreparation({ ...options, status }), { initialProps: { status: 'teaching' } });
    await waitFor(() => expect(view.result.current.scope).not.toBeNull());
    view.rerender({ status: 'finished' });
    await waitFor(() => expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student'));
    expect(view.result.current.scope).toBeNull();
    expect(cache.handles[0].dispose).toHaveBeenCalledWith();
    view.unmount();
    cache.clearCourse.mockClear();
    renderHook(() => useClassroomResourcePreparation({ ...options, status: 'finished' }));
    expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student');
  });

  it('withdraws an activated scope if a fresh authorization check is denied', async () => {
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await waitFor(() => expect(view.result.current.scope).not.toBeNull());
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 401 }));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(view.result.current.scope).toBeNull());
    expect(cache.handles[0].dispose).toHaveBeenCalledWith({ clear: true });
    expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student');
  });

  it('revalidates before foreground reuse and adopts a changed file version instead of the prior cached revision', async () => {
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await waitFor(() => expect(view.result.current.scope?.version).toBe('v1'));
    vi.mocked(fetch).mockImplementation(async () => response({ ...manifest, version: 'v2' }));
    let scope: unknown;
    await act(async () => { scope = await view.result.current.getScope(200, undefined, true); });
    expect(scope).toMatchObject({ version: 'v2', studentId: 'student' });
    expect(view.result.current.scope?.version).toBe('v2');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(cache.handles[0].dispose).toHaveBeenCalledWith();
  });

  it('does not activate a late response after the student changes', async () => {
    let finish!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockImplementationOnce(async () => response({ ...manifest, studentId: 'next-student' }));
    const view = renderHook(({ studentId }) => useClassroomResourcePreparation({ ...options, studentId }), { initialProps: { studentId: 'student' } });
    view.rerender({ studentId: 'next-student' });
    await waitFor(() => expect(view.result.current.scope?.studentId).toBe('next-student'));
    await act(async () => { finish(response()); });
    expect(cache.activate).toHaveBeenCalledTimes(1);
    expect(view.result.current.scope?.studentId).toBe('next-student');
  });

  it('does not reuse a previous authorization after switching away and back during loading', async () => {
    const view = renderHook(({ courseId }) => useClassroomResourcePreparation({ ...options, courseId }), { initialProps: { courseId: 'course' } });
    await waitFor(() => expect(view.result.current.scope).toMatchObject({ courseId: 'course' }));
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => {}));
    view.rerender({ courseId: 'other' });
    view.rerender({ courseId: 'course' });
    expect(view.result.current.scope).toBeNull();
    expect(view.result.current.confirmation).toBe(0);
    await expect(view.result.current.getScope(0)).resolves.toBeNull();
  });

  it('withdraws access before a slow cache clear finishes and only clears the authorized learner', async () => {
    const view = renderHook(() => useClassroomResourcePreparation({ courseId: 'course', status: 'scheduled' }));
    await waitFor(() => expect(view.result.current.scope?.studentId).toBe('student'));
    let finish!: () => void;
    cache.handles[0].dispose.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(cache.handles[0].dispose).toHaveBeenCalled());
    expect(view.result.current.scope).toBeNull();
    await expect(view.result.current.getScope(0)).resolves.toBeNull();
    await act(async () => { finish(); });
    expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student');
  });

  it('keeps the new pending request when StrictMode aborts the previous request for the same scope', async () => {
    const requests: Array<{ signal: AbortSignal | null | undefined; finish: (value: Response) => void }> = [];
    vi.mocked(fetch).mockImplementation((_url, init) => new Promise(resolve => {
      requests.push({ signal: init?.signal, finish: resolve });
    }));
    const view = renderHook(() => useClassroomResourcePreparation(options), {
      wrapper: StrictMode,
    });
    expect(requests).toHaveLength(2);
    expect(requests[0].signal?.aborted).toBe(true);
    expect(requests[1].signal?.aborted).toBe(false);
    await act(async () => { requests[0].finish(response()); });
    expect(cache.activate).not.toHaveBeenCalled();
    const scope = view.result.current.getScope(200);
    await act(async () => { requests[1].finish(response()); });
    await expect(scope).resolves.toMatchObject({ version: 'v1', studentId: 'student' });
    expect(cache.activate).toHaveBeenCalledOnce();
  });

  it('bounds waiting for optional authorization so foreground HTTP can proceed', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(() => new Promise(() => undefined));
    const view = renderHook(() => useClassroomResourcePreparation(options));
    const scope = view.result.current.getScope(200);
    await act(async () => { await vi.advanceTimersByTimeAsync(201); });
    await expect(scope).resolves.toBeNull();
    expect(cache.activate).not.toHaveBeenCalled();
  });

  it('recovers two manifest transport timeouts on a stationary waiting page without extending foreground scope waits', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const signals: AbortSignal[] = [];
    vi.mocked(fetch).mockImplementation((_url, init) => {
      signals.push(init!.signal!);
      return signals.length <= 2 ? new Promise<Response>(() => undefined) : Promise.resolve(response());
    });
    const view = renderHook(() => useClassroomResourcePreparation({ courseId: 'course', status: 'scheduled' }));
    const scope = view.result.current.getScope(200);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await expect(scope).resolves.toBeNull();
    expect(signals[0].aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(9_800); });
    expect(signals[0].aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(signals[1].aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(view.result.current.scope?.version).toBe('v1');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(cache.activate).toHaveBeenCalledOnce();
    expect(cache.clearCourse).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([408, 425, 429, 500, 502, 503, 504])('automatically retries a transient manifest response %i', async status => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status }));
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cache.clearCourse).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.result.current.scope?.version).toBe('v1');
  });

  it('spreads independent waiting-page retries with jitter instead of synchronizing their next requests', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(1);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    renderHook(() => useClassroomResourcePreparation(options));
    renderHook(() => useClassroomResourcePreparation(options));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_124); });
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetch).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(375); });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it.each([400, 401, 403, 404, 409, 410])('clears denied manifest scope %i without timer or event retries', async status => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status }));
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student');
    act(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(view.result.current.scope).toBeNull();
  });

  it('allows a fresh explicit foreground check after participation changes without automatically retrying the denied waiting page', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }));
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(view.result.current.scope).toBeNull();
    let scope: unknown;
    await act(async () => { scope = await view.result.current.getScope(200, undefined, true); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(scope).toMatchObject({ studentId: 'student', courseId: 'course', version: 'v1' });
    expect(view.result.current.scope?.version).toBe('v1');
  });

  it.each(['courseId', 'classroomId', 'studentId'] as const)('cancels the old manifest retry when %s changes', async field => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async () => response({ ...manifest, [field]: 'next' }));
    const view = renderHook(({ value }) => useClassroomResourcePreparation({ ...options, [field]: value }), {
      initialProps: { value: options[field] },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    view.rerender({ value: 'next' });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.result.current.scope?.[field]).toBe('next');
  });

  it.each(['unmount', 'finished', 'disabled'] as const)('cancels queued manifest recovery on %s', async change => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const view = renderHook(({ status, enabled }) => useClassroomResourcePreparation({ ...options, status, enabled }), {
      initialProps: { status: 'teaching', enabled: true },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    if (change === 'unmount') view.unmount();
    else view.rerender({ status: change === 'finished' ? 'finished' : 'teaching', enabled: change !== 'disabled' });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
    if (change === 'finished') expect(cache.clearCourse).toHaveBeenCalledWith('course', 'student');
    else expect(cache.clearCourse).not.toHaveBeenCalled();
  });

  it('pauses queued retries while hidden or offline and resumes one request on visibility or network recovery', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const view = renderHook(() => useClassroomResourcePreparation(options));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    hidden.mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetch).toHaveBeenCalledTimes(2);
    online.mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(2);
    online.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(view.result.current.scope?.version).toBe('v1');
  });

  it('uses ordinary loading without requesting preparation when CacheStorage is unavailable', () => {
    vi.stubGlobal('caches', undefined);
    renderHook(() => useClassroomResourcePreparation(options));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('prepares after a hidden waiting tab becomes visible without requiring a reload', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const view = renderHook(() => useClassroomResourcePreparation(options));
    expect(fetch).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(view.result.current.scope?.version).toBe('v1'));
  });
});
