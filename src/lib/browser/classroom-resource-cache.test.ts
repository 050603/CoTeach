// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CLASSROOM_ASSET_VERSION_HEADER, CLASSROOM_RESOURCE_CACHE_MAX_BYTES, CLASSROOM_RESOURCE_CACHE_TTL_MS, CLASSROOM_RESOURCE_PREPARE_HEADER, type ClassroomResourceManifest } from './classroom-resource-contract';

class MemoryCache {
  entries = new Map<string, Response>();
  async match(input: RequestInfo | URL) { return this.entries.get(String(input instanceof Request ? input.url : input))?.clone(); }
  async put(input: RequestInfo | URL, response: Response) {
    if (response.status !== 200) throw new Error('Only complete responses belong in CacheStorage');
    this.entries.set(String(input instanceof Request ? input.url : input), response.clone());
  }
  async keys() { return [...this.entries.keys()].map(url => new Request(url)); }
  async delete(input: RequestInfo | URL) { return this.entries.delete(String(input instanceof Request ? input.url : input)); }
}

describe('authorized classroom resource cache', () => {
  let manager: typeof import('./classroom-resource-cache');
  let storage: Map<string, MemoryCache>;
  let visibility: EventTarget & { hidden: boolean; readyState: string; fonts?: {
    ready: Promise<unknown>; status?: string; addEventListener?: EventTarget['addEventListener']; dispatchEvent?: EventTarget['dispatchEvent'];
  } };
  let connection: EventTarget & { saveData: boolean; effectiveType: string };
  let manifest: ClassroomResourceManifest;
  let requests: { url: string; range: string | null; signal: AbortSignal }[];
  const body = new Uint8Array(150_000).fill(12);
  const json = JSON.stringify({ stage: { id: 'classroom' }, scenes: [] });
  let fetchResource: Mock<(url: string, init: RequestInit) => Promise<Response>>;

  beforeEach(async () => {
    vi.resetModules(); vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0);
    storage = new Map(); requests = [];
    visibility = Object.assign(new EventTarget(), { hidden: false, readyState: 'complete' });
    connection = Object.assign(new EventTarget(), { saveData: false, effectiveType: '4g' });
    vi.stubGlobal('document', visibility);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { connection });
    vi.stubGlobal('location', new URL('https://classroom.example/student/classroom/course'));
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location }));
    vi.stubGlobal('caches', {
      open: async (name: string) => { if (!storage.has(name)) storage.set(name, new MemoryCache()); return storage.get(name)!; },
      keys: async () => [...storage.keys()], delete: async (name: string) => storage.delete(name),
    });
    manifest = { protocol: 1, studentId: 'student', courseId: 'course', classroomId: 'classroom', version: 'lesson-v1',
      classroom: { url: '/api/openmaic/classroom?id=classroom&courseId=course', etag: '"lesson-v1"', bytes: Buffer.byteLength(json) },
      assets: [{ url: '/api/openmaic/classroom-media/classroom/audio/first.wav?audio=compact', version: 'audio-v1', bytes: body.length, kind: 'audio' }] };
    manifest.sceneResources = [{ sceneId: 'one', urls: [manifest.assets[0].url] }];
    fetchResource = vi.fn(async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers); const range = headers.get('Range');
      requests.push({ url, range, signal: init.signal! });
      if (url.includes('/classroom?')) return new Response(json, { headers: { ETag: manifest.classroom.etag, 'Content-Type': 'application/json' } });
      expect(headers.get(CLASSROOM_RESOURCE_PREPARE_HEADER)).toBe('1');
      const match = /^bytes=(\d+)-(\d+)$/.exec(range!)!;
      const start = Number(match[1]); const end = Math.min(Number(match[2]), body.length - 1);
      return new Response(body.slice(start, end + 1), { status: 206, headers: {
        'Content-Range': `bytes ${start}-${end}/${body.length}`, ETag: '"audio-v1"',
        [CLASSROOM_ASSET_VERSION_HEADER]: 'audio-v1', 'Content-Type': 'audio/mpeg',
      } });
    });
    vi.stubGlobal('fetch', fetchResource);
    manager = await import('./classroom-resource-cache');
  });
  afterEach(async () => {
    await manager.clearAllClassroomResourceCaches();
    vi.clearAllTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
  });

  const gateway = 'https://webvpn.bnu.edu.cn';
  const prefix = '/https/77726476706e69737468656265737421ab1234';
  function enterGateway() {
    const address = new URL(`${gateway}${prefix}/student/classroom/course`);
    vi.stubGlobal('location', address);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: address }));
  }

  it('maps mixed gateway URLs once, prepares only authorized media, and keeps the bytes in this page', async () => {
    enterGateway();
    const lesson = manifest.classroom.url;
    const media = manifest.assets[0].url;
    manifest.classroom.url = prefix + lesson;
    manifest.assets.push({ ...manifest.assets[0], url: gateway + prefix + media });
    manifest.sceneResources![0].urls = [gateway + prefix + media, media, prefix + '/api/openmaic/classroom-media/classroom/not-authorized.mp3'];
    for (const url of ['/https/different123456789' + media, 'https://external.example' + media,
      prefix + '/api/openmaic/classroom-media/classroom/%2Eprivate']) {
      manifest.assets.push({ ...manifest.assets[0], url });
      manifest.sceneResources![0].urls.push(url);
    }
    const keys = vi.spyOn(caches, 'keys');
    const release = manager.acquireClassroomForeground(prefix + media);
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(0);
    release(); await vi.advanceTimersByTimeAsync(12_000);
    expect(requests.map(r => r.url)).toEqual([gateway + prefix + lesson, ...Array(3).fill(gateway + prefix + media)]);
    expect((await manager.readCachedClassroomResource(media, { scope: handle.scope }))?.size).toBe(body.length);
    expect((await manager.readCachedClassroomResource(prefix + media, { scope: handle.scope }))?.size).toBe(body.length);
    expect(await (await manager.readCachedClassroomResource(lesson, { scope: handle.scope }))?.text()).toBe(json);
    expect(await manager.readCachedClassroomResource(media, { scope: { ...handle.scope, studentId: 'other' } })).toBeUndefined();
    await manager.clearClassroomResourcesForCourse('course', 'student');
    expect(manager.isClassroomResourceCacheActive(media, handle.scope)).toBe(false);
    const next = manager.activateClassroomResourceCache(manifest);
    await handle.dispose();
    expect(manager.isClassroomResourceCacheActive(media, next.scope)).toBe(true);
    expect(await manager.readCachedClassroomResource(media, { scope: next.scope })).toBeUndefined();
    await manager.clearAllClassroomResourceCaches();
    expect(manager.isClassroomResourceCacheActive(media, next.scope)).toBe(false);
    expect(keys).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
  });

  it('leaves oversized gateway media on native HTTP without disabling the lesson', async () => {
    enterGateway();
    manifest.assets[0].bytes = 16 * 1024 * 1024 + 1;
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(requests).toHaveLength(1);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
    expect(await manager.readCachedClassroomResource(manifest.classroom.url, { scope: handle.scope })).toBeDefined();
  });

  it.each(['ignored Range', 'HTML', 'changed ETag', 'missing version'])('stops gateway preparation on %s and restores HTTP fallback', async failure => {
    enterGateway();
    const normal = fetchResource.getMockImplementation()!;
    const cancel = vi.fn();
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normal(url, init);
      if (new Headers(init.headers).get('Range') !== 'bytes=65536-131071') return response;
      if (failure === 'ignored Range') {
        response.headers.delete('Content-Range');
        return new Response(new ReadableStream({ cancel }), { headers: response.headers });
      }
      if (failure === 'HTML') response.headers.set('Content-Type', 'text/html; charset=utf-8');
      if (failure === 'changed ETag') response.headers.set('ETag', '"new"');
      if (failure === 'missing version') response.headers.delete(CLASSROOM_ASSET_VERSION_HEADER);
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(3);
    if (failure === 'ignored Range') expect(cancel).toHaveBeenCalledOnce();
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
  });

  it('downloads one bounded Range at a time, verifies versions, and reuses complete blobs across remounts', async () => {
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(requests.map(request => request.range)).toEqual([null, 'bytes=0-65535', 'bytes=65536-131071', 'bytes=131072-196607']);
    const blob = await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope });
    expect(blob?.size).toBe(body.length); expect(blob?.type).toBe('audio/mpeg');
    expect(await (await manager.readCachedClassroomResource(manifest.classroom.url, { scope: handle.scope }))?.text()).toBe(json);
    await handle.dispose();
    const next = manager.activateClassroomResourceCache(manifest); next.start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchResource).toHaveBeenCalledTimes(4);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: next.scope })).toBeDefined();
  });

  it('does not expose partial downloads, another student scope, or resources outside the manifest', async () => {
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    expect(await manager.readCachedClassroomResource(manifest.classroom.url, { scope: { ...handle.scope, studentId: 'another' } })).toBeUndefined();
    expect(await manager.readCachedClassroomResource('/api/openmaic/progress', { scope: handle.scope })).toBeUndefined();
    expect(manager.isClassroomResourceCacheActive(manifest.assets[0].url)).toBe(false);
  });

  it('cancels an in-flight background block for foreground audio, then resumes the queue', async () => {
    let pendingSignal: AbortSignal | undefined;
    const normalFetch = fetchResource.getMockImplementation()!;
    fetchResource.mockImplementationOnce(normalFetch).mockImplementationOnce((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      pendingSignal = init.signal!;
      pendingSignal.addEventListener('abort', () => reject(pendingSignal!.reason), { once: true });
    })).mockImplementation(normalFetch);
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(600);
    expect(pendingSignal?.aborted).toBe(false);
    const release = manager.acquireClassroomForeground(manifest.assets[0].url, handle.scope);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pendingSignal?.aborted).toBe(true);
    expect(fetchResource).toHaveBeenCalledTimes(2);
    release(); await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it('protects an existing foreground audio transfer when authorization arrives late or changes version', async () => {
    const release = manager.acquireClassroomForeground(manifest.assets[0].url);
    const first = manager.activateClassroomResourceCache(manifest); first.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(fetchResource).not.toHaveBeenCalled();
    await first.dispose();
    const next = manager.activateClassroomResourceCache({ ...manifest, version: 'next-version' }); next.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(fetchResource).not.toHaveBeenCalled();
    release(); release();
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: next.scope }))?.size).toBe(body.length);
  });

  it.each(['Save-Data', '2g', 'hidden'])('pauses preparation for %s and continues when conditions recover', async reason => {
    if (reason === 'Save-Data') connection.saveData = true;
    else if (reason === '2g') connection.effectiveType = '2g';
    else visibility.hidden = true;
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(10_000); expect(fetchResource).not.toHaveBeenCalled();
    connection.saveData = false; connection.effectiveType = '4g'; visibility.hidden = false;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it('shares one preparation subscription and does not delete resources when one host unmounts', async () => {
    const first = manager.activateClassroomResourceCache(manifest);
    const second = manager.activateClassroomResourceCache(manifest);
    first.start(); second.start(); await first.dispose();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(fetchResource).toHaveBeenCalledTimes(4);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: second.scope })).toBeDefined();
  });

  it.each(['version', 'range', 'short body', 'weak ETag', 'missing ETag'])('does not cache a resource with invalid %s', async failure => {
    const normalFetch = fetchResource.getMockImplementation()!;
    fetchResource.mockImplementation(async (url: string, init: RequestInit) => {
      const response = await normalFetch(url, init) as Response;
      if (!init.headers || !new Headers(init.headers).has('Range')) return response;
      if (failure === 'version') response.headers.set(CLASSROOM_ASSET_VERSION_HEADER, 'changed');
      else if (failure === 'range') response.headers.set('Content-Range', 'bytes 1-65536/150000');
      else if (failure === 'weak ETag') response.headers.set('ETag', 'W/"audio-v1"');
      else if (failure === 'missing ETag') response.headers.delete('ETag');
      else return new Response(new Uint8Array(10), { status: 206, headers: response.headers });
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
  });

  it('leaves oversized resources to ordinary HTTP without exceeding the per-course limit', async () => {
    manifest.assets[0].bytes = CLASSROOM_RESOURCE_CACHE_MAX_BYTES + 1;
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(fetchResource).toHaveBeenCalledOnce();
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
  });

  it.each([null, 150_044])('uses the versioned response size when the manifest hint is %s', async bytes => {
    manifest.assets[0].bytes = bytes;
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it('expires cached material without touching an unrelated learning outbox cache', async () => {
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000); await handle.dispose();
    const outbox = new MemoryCache(); storage.set('learning-outbox', outbox);
    vi.setSystemTime(Date.now() + CLASSROOM_RESOURCE_CACHE_TTL_MS + 1);
    const next = manager.activateClassroomResourceCache(manifest);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: next.scope })).toBeUndefined();
    await manager.clearClassroomResourcesForCourse('course', 'student');
    expect([...storage.keys()]).toEqual(['learning-outbox']);
    expect(storage.get('learning-outbox')).toBe(outbox);
  });

  it('degrades to ordinary HTTP when CacheStorage is unavailable', async () => {
    vi.stubGlobal('caches', undefined);
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    expect(fetchResource).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(manager.isClassroomResourceCacheActive(manifest.assets[0].url, handle.scope)).toBe(true);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
  });

  it('only replaces native prefetch for resources actually covered by the current preparation window', async () => {
    const next = { ...manifest.assets[0], url: '/api/openmaic/classroom-media/classroom/audio/adaptive.mp3' };
    manifest.assets.push(next);
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(true);
    expect(manager.isClassroomResourceCacheActive(next.url, handle.scope)).toBe(true);
    expect(manager.isClassroomResourcePreparationActive(next.url, handle.scope)).toBe(false);
    manager.setClassroomResourceWindow(handle.scope, null);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
  });

  it('retires a hanging storage initialization so normal prefetch can take over', async () => {
    vi.spyOn(caches, 'open').mockImplementation(() => new Promise(() => {}));
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    expect(fetchResource).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not let corrupt metadata from an inactive classroom disable this one', async () => {
    const other = 'openpbl-classroom-resources-v1:' + JSON.stringify(['student', 'elsewhere', 'other', 'old']);
    const corrupt = new MemoryCache();
    await corrupt.put('https://classroom.example/__openpbl_local_classroom_metadata__', new Response('{'));
    storage.set(other, corrupt);
    const current = manager.activateClassroomResourceCache(manifest);
    current.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: current.scope }))?.size).toBe(body.length);
  });

  it('bounds parallel header scans and reopens a long cached lesson within the foreground budget', async () => {
    const first = manager.activateClassroomResourceCache(manifest);
    first.start();
    await vi.advanceTimersByTimeAsync(12_000);
    await first.dispose();
    const cache = [...storage.values()][0];
    for (let i = 0; i < 24; i++) {
      await cache.put(new URL('/prior-' + i, location.href), new Response('x', { headers: { 'Content-Length': '1' } }));
    }
    let active = 0;
    let peak = 0;
    const match = cache.match.bind(cache);
    vi.spyOn(cache, 'match').mockImplementation(async input => {
      active++;
      peak = Math.max(active, peak);
      await new Promise(resolve => setTimeout(resolve, 20));
      active--;
      return match(input);
    });
    const next = manager.activateClassroomResourceCache(manifest);
    const reading = manager.readCachedClassroomResource(manifest.classroom.url, { scope: next.scope });
    await vi.advanceTimersByTimeAsync(200);
    expect(await (await reading)?.text()).toBe(json);
    expect(peak).toBe(4);
  });

  it.each(['initialization', 'clear'])('releases the shared namespace if a different classroom hangs during cache %s', async operation => {
    let tail = Promise.resolve<unknown>(undefined);
    vi.stubGlobal('navigator', { connection, locks: {
      request: (_name: string, work: unknown, callback?: () => Promise<void>) => {
        if (callback) return callback();
        tail = tail.then(work as () => Promise<void>, work as () => Promise<void>);
        return tail;
      },
    } });
    if (operation === 'initialization') vi.spyOn(caches, 'open').mockImplementationOnce(() => new Promise(() => {}));
    const stalled = manager.activateClassroomResourceCache(manifest);
    stalled.start();
    if (operation === 'clear') {
      await vi.advanceTimersByTimeAsync(12_000);
      vi.spyOn(caches, 'delete').mockImplementationOnce(() => new Promise(() => {}));
      const clearing = manager.clearClassroomResourceCache(stalled.scope);
      await vi.advanceTimersByTimeAsync(301);
      await clearing;
    }
    await vi.advanceTimersByTimeAsync(1_100);
    expect(manager.isClassroomResourceCacheUsable(manifest.classroom.url, stalled.scope)).toBe(false);
    const current = manager.activateClassroomResourceCache({ ...manifest, studentId: 'another' });
    current.start();
    await vi.advanceTimersByTimeAsync(12_000);
    const result = await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: current.scope });
    await stalled.dispose(); await current.dispose();
    expect(result?.size).toBe(body.length);
  });

  it('joins identical reads within one learner only, with independent caller cancellation and deadlines', async () => {
    const first = manager.activateClassroomResourceCache(manifest); first.start();
    await vi.advanceTimersByTimeAsync(12_000);
    const second = manager.activateClassroomResourceCache({ ...manifest, studentId: 'second-student' });
    await vi.advanceTimersByTimeAsync(1);
    const url = manifest.assets[0].url;
    const cache = [...storage.values()][0];
    const match = cache.match.bind(cache);
    const lookup = vi.spyOn(cache, 'match').mockImplementation(async input => {
      await new Promise(resolve => setTimeout(resolve, 80));
      return match(input);
    });
    const cancel = new AbortController();
    const aborted = manager.readCachedClassroomResource(url, { scope: first.scope, signal: cancel.signal });
    const short = manager.readCachedClassroomResource(url, { scope: first.scope, timeoutMs: 20 });
    const waiting = manager.readCachedClassroomResource(url + '#clip', { scope: first.scope });
    const other = manager.readCachedClassroomResource(url, { scope: second.scope });
    await vi.advanceTimersByTimeAsync(5);
    cancel.abort();
    expect(await aborted).toBeUndefined();
    expect(await other).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20);
    expect(await short).toBeUndefined();
    await vi.advanceTimersByTimeAsync(70);
    expect((await waiting)?.size).toBe(body.length);
    expect(lookup).toHaveBeenCalledOnce();
    expect(manager.isClassroomResourceCacheUsable(url, first.scope)).toBe(true);
  });

  it('discards shared reads if the classroom is cleared and reopened under the same name', async () => {
    const old = manager.activateClassroomResourceCache(manifest); old.start();
    await vi.advanceTimersByTimeAsync(12_000);
    const cache = [...storage.values()][0];
    const match = cache.match.bind(cache);
    vi.spyOn(cache, 'match').mockImplementation(async input => {
      const response = await match(input);
      await new Promise(resolve => setTimeout(resolve, 50));
      return response;
    });
    const url = manifest.assets[0].url;
    const readers = Array.from({ length: 3 }, () => manager.readCachedClassroomResource(url, { scope: old.scope }));
    await vi.advanceTimersByTimeAsync(1);
    await manager.clearClassroomResourceCache(old.scope);
    const next = manager.activateClassroomResourceCache(manifest);
    await vi.advanceTimersByTimeAsync(60);
    expect(await Promise.all(readers)).toEqual([undefined, undefined, undefined]);
    expect(await manager.readCachedClassroomResource(url, { scope: next.scope })).toBeUndefined();
  });

  it('bounds a stuck cache read and leaves another learner cache usable', async () => {
    const first = manager.activateClassroomResourceCache(manifest); first.start();
    await vi.advanceTimersByTimeAsync(12_000);
    const firstCache = [...storage.values()][0];
    vi.spyOn(firstCache, 'match').mockImplementation(() => new Promise(() => {}));
    const reading = manager.readCachedClassroomResource(manifest.assets[0].url, { scope: first.scope });
    await vi.advanceTimersByTimeAsync(200);
    expect(await reading).toBeUndefined();
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, first.scope)).toBe(false);
    const next = manager.activateClassroomResourceCache({ ...manifest, studentId: 'second-student' }); next.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: next.scope }))?.size).toBe(body.length);
  });

  it('does not repeatedly serve a decoder-rejected resource after a page change', async () => {
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    manager.invalidateClassroomResource(manifest.assets[0].url, handle.scope);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    manager.setClassroomResourceWindow(handle.scope, null);
    manager.setClassroomResourceWindow(handle.scope, 'one');
    await vi.advanceTimersByTimeAsync(12_000);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
    expect(await manager.readCachedClassroomResource(manifest.classroom.url, { scope: handle.scope })).toBeDefined();
    expect(requests.filter(request => request.range)).toHaveLength(3);
  });

  it('releases the background lane even when a failed transport ignores cancellation', async () => {
    fetchResource.mockImplementationOnce(() => new Promise(() => {}));
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(600);
    const release = manager.acquireClassroomForeground(manifest.assets[0].url, handle.scope);
    await vi.advanceTimersByTimeAsync(100);
    release();
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it('allows native prefetch during transient preparation failures', async () => {
    fetchResource.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(true);
  });

  it('restores native prefetch when optional persistent storage runs out of quota', async () => {
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(600);
    const cache = [...storage.values()][0];
    vi.spyOn(cache, 'put').mockRejectedValue(new DOMException('Storage full', 'QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(12_000);
    expect(manager.isClassroomResourceCacheActive(manifest.assets[0].url, handle.scope)).toBe(true);
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
  });

  it('never fetches business endpoints, foreign origins, unsafe source IDs, or private dot files from a malformed manifest', async () => {
    manifest.assets.push(...[
      '/api/openmaic/progress', '/api/courses/course/actions', '/api/ai/member',
      'https://other.example/api/openmaic/classroom-media/classroom/image.png',
      '/api/openmaic/classroom-media/bad%2Fid/image.png', '/api/openmaic/classroom-media/classroom/.receipt.json',
      '/api/openmaic/classroom-media/classroom/%2Esecret',
    ].map(url => ({ url, version: 'bad', bytes: 5, kind: 'image' as const })));
    manifest.sceneResources![0].urls = manifest.assets.map(asset => asset.url);
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(requests).toHaveLength(4);
    expect(requests.every(request => request.url.includes('/api/openmaic/classroom?')
      || request.url.includes('/api/openmaic/classroom-media/classroom/audio/first.wav'))).toBe(true);
    const wrong = manager.activateClassroomResourceCache({ ...manifest, courseId: 'bad', classroom: { ...manifest.classroom, url: '/api/openmaic/progress' } });
    wrong.start(); await vi.advanceTimersByTimeAsync(12_000);
    expect(requests).toHaveLength(4);
  });

  it('caps persistent caches across different courses instead of accumulating one limit per course forever', async () => {
    for (let index = 0; index < 7; index++) {
      const scoped = structuredClone(manifest); scoped.courseId = `course-${index}`;
      scoped.classroom.url = `/api/openmaic/classroom?id=classroom&courseId=${scoped.courseId}`;
      const handle = manager.activateClassroomResourceCache(scoped);
      await manager.readCachedClassroomResource(scoped.classroom.url, { scope: handle.scope });
      await handle.dispose();
    }
    expect(storage.size).toBeLessThanOrEqual(4);
    expect(fetchResource).not.toHaveBeenCalled();
  });

  it('bounds cache lookups and ignores late storage completion', async () => {
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    const cache = [...storage.values()][0];
    vi.spyOn(cache, 'match').mockImplementation(() => new Promise(() => {}));
    const lookup = manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope });
    await vi.advanceTimersByTimeAsync(200);
    await expect(lookup).resolves.toBeUndefined();
  });

  it('waits for initial page load and fonts before warming assets', async () => {
    visibility.readyState = 'loading';
    let fontsReady!: () => void;
    visibility.fonts = { ready: new Promise<void>(resolve => { fontsReady = resolve; }) };
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(5_000); expect(fetchResource).not.toHaveBeenCalled();
    visibility.readyState = 'complete'; window.dispatchEvent(new Event('load'));
    await vi.advanceTimersByTimeAsync(5_000); expect(fetchResource).not.toHaveBeenCalled();
    fontsReady(); await vi.advanceTimersByTimeAsync(12_000);
    expect(fetchResource).toHaveBeenCalledTimes(4);
  });

  it('caches explicitly authorized adopted-source media under the current student/course scope', async () => {
    manifest.assets[0].url = '/api/openmaic/classroom-media/adopted-source/audio/first.mp3';
    manifest.sceneResources![0].urls = [manifest.assets[0].url];
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
    expect(handle.scope.classroomId).toBe('classroom');
  });

  it('retains a foreground lesson response after decompression and does not download the JSON again', async () => {
    const handle = manager.activateClassroomResourceCache(manifest);
    const release = manager.acquireClassroomForeground(manifest.classroom.url, handle.scope);
    await manager.retainCachedClassroomResource(manifest.classroom.url, new Response(json, { headers: {
      ETag: manifest.classroom.etag, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': '9',
    } }), handle.scope);
    release(); handle.start(); await vi.advanceTimersByTimeAsync(12_000);
    expect(requests.every(request => request.range !== null)).toBe(true);
    expect(await (await manager.readCachedClassroomResource(manifest.classroom.url, { scope: handle.scope }))?.text()).toBe(json);
    expect(manager.matchesClassroomResourceVersion(handle.scope, manifest.classroom.url, manifest.classroom.etag)).toBe(true);
    expect(manager.matchesClassroomResourceVersion(handle.scope, manifest.classroom.url, '"older"')).toBe(false);
  });

  it('pauses for a later font-weight download and wakes after fonts finish', async () => {
    const fonts = Object.assign(new EventTarget(), { ready: Promise.resolve(), status: 'loaded' });
    visibility.fonts = fonts;
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchResource).toHaveBeenCalledOnce();
    fonts.status = 'loading'; fonts.dispatchEvent(new Event('loading'));
    await vi.advanceTimersByTimeAsync(5_000); expect(fetchResource).toHaveBeenCalledOnce();
    fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone'));
    await vi.advanceTimersByTimeAsync(12_000); expect(fetchResource).toHaveBeenCalledTimes(4);
  });

  it('invalidates the scope synchronously and bounds logout waiting when storage is stuck', async () => {
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    const existing = [...storage.keys()];
    let completeKeys!: (names: string[]) => void;
    const keys = vi.spyOn(caches, 'keys').mockImplementationOnce(() => new Promise(resolve => { completeKeys = resolve; }));
    const clearing = manager.clearAllClassroomResourceCaches();
    expect(manager.isClassroomResourceCacheActive(manifest.assets[0].url, handle.scope)).toBe(false);
    await vi.advanceTimersByTimeAsync(300); await expect(clearing).resolves.toBeUndefined();
    completeKeys(existing); await vi.advanceTimersByTimeAsync(0);
    expect(storage.size).toBe(0); keys.mockRestore();
  });

  it('receives cross-tab course invalidation without rebroadcasting or touching unrelated caches', async () => {
    class Channel extends EventTarget {
      static instances: Channel[] = [];
      postMessage = vi.fn();
      constructor() { super(); Channel.instances.push(this); }
    }
    vi.stubGlobal('BroadcastChannel', Channel);
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(12_000);
    storage.set('learning-outbox', new MemoryCache());
    const peer = Channel.instances[0];
    peer.dispatchEvent(new MessageEvent('message', { data: { kind: 'course', courseId: 'course', studentId: 'student' } }));
    expect(manager.isClassroomResourceCacheActive(manifest.assets[0].url, handle.scope)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect([...storage.keys()]).toEqual(['learning-outbox']); expect(peer.postMessage).not.toHaveBeenCalled();
  });

  it('broadcasts logout before any classroom activation and closes its temporary channel', async () => {
    const sent: unknown[] = [];
    const closed = vi.fn();
    class Channel {
      postMessage(message: unknown) { sent.push(message); }
      close = closed;
    }
    vi.stubGlobal('BroadcastChannel', Channel);
    const clearing = manager.clearAllClassroomResourceCaches();
    expect(sent).toEqual([{ kind: 'all' }]);
    expect(closed).toHaveBeenCalledOnce();
    await clearing;
    // Disable the stub before afterEach invokes cleanup a second time.
    vi.stubGlobal('BroadcastChannel', undefined);
  });

  it('resumes Range downloads with If-Range and rejects a representation that changes halfway through', async () => {
    const normalFetch = fetchResource.getMockImplementation()!;
    fetchResource.mockImplementation(async (url: string, init: RequestInit) => {
      const response = await normalFetch(url, init) as Response;
      const headers = new Headers(init.headers);
      if (headers.get('Range') === 'bytes=0-65535') expect(headers.has('If-Range')).toBe(false);
      else if (headers.has('Range')) {
        expect(headers.get('If-Range')).toBe('"audio-v1"');
        response.headers.set('ETag', '"changed-bytes"');
      }
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(requests.filter(request => request.range === 'bytes=65536-131071')).toHaveLength(1);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
  });

  it('cannot commit a delayed foreground response after its scope has been cleared', async () => {
    const handle = manager.activateClassroomResourceCache(manifest);
    let send!: (bytes: Uint8Array) => void;
    let finish!: () => void;
    const bodyStream = new ReadableStream<Uint8Array>({ start(controller) {
      send = bytes => controller.enqueue(bytes); finish = () => controller.close();
    } });
    const storing = manager.retainCachedClassroomResource(manifest.classroom.url, new Response(bodyStream, { headers: {
      ETag: manifest.classroom.etag, 'Content-Type': 'application/json',
    } }), handle.scope);
    await vi.advanceTimersByTimeAsync(0);
    await manager.clearAllClassroomResourceCaches();
    send(new TextEncoder().encode(json)); finish(); await storing;
    expect(storage.size).toBe(0);
    expect(await manager.readCachedClassroomResource(manifest.classroom.url, { scope: handle.scope })).toBeUndefined();
  });

  it('serializes namespace changes with Web Locks and preserves a course active in another tab', async () => {
    const prefix = 'openpbl-classroom-resources-v1:';
    const names = ['peer-course', 'old-a', 'old-b', 'old-c'].map(course => prefix + JSON.stringify(['student', course, 'classroom', 'old']));
    for (const name of names) {
      const cache = new MemoryCache();
      await cache.put('https://classroom.example/__openpbl_local_classroom_metadata__', new Response(JSON.stringify({ expiresAt: Date.now() + CLASSROOM_RESOURCE_CACHE_TTL_MS })));
      storage.set(name, cache);
    }
    let namespaceTail = Promise.resolve<unknown>(undefined);
    let namespaceDepth = 0;
    type Callback = (lock: { name: string; mode: string } | null) => unknown;
    const request = vi.fn((name: string, optionsOrCallback: { mode?: string; ifAvailable?: boolean } | Callback, callback?: Callback): Promise<unknown> => {
      const work = typeof optionsOrCallback === 'function' ? optionsOrCallback : callback!;
      const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
      if (name === `${prefix}namespace`) {
        const next = namespaceTail.then(async () => {
          namespaceDepth++; expect(namespaceDepth).toBe(1);
          try { return await work({ name, mode: 'exclusive' }); } finally { namespaceDepth--; }
        });
        namespaceTail = next.catch(() => undefined); return next;
      }
      return Promise.resolve(work(options.ifAvailable && name === `${prefix}active:${names[0]}` ? null : { name, mode: options.mode ?? 'exclusive' }));
    });
    vi.stubGlobal('navigator', { connection, locks: { request } });
    const deleted = vi.spyOn(caches, 'delete').mockImplementation(async name => {
      expect(namespaceDepth).toBe(1); return storage.delete(name);
    });
    const handle = manager.activateClassroomResourceCache(manifest);
    const secondManifest = { ...manifest, courseId: 'second-course', classroom: { ...manifest.classroom, url: '/api/openmaic/classroom?id=classroom&courseId=second-course' } };
    const second = manager.activateClassroomResourceCache(secondManifest);
    await Promise.all([
      manager.readCachedClassroomResource(manifest.classroom.url, { scope: handle.scope }),
      manager.readCachedClassroomResource(secondManifest.classroom.url, { scope: second.scope }),
    ]);
    expect(storage.has(names[0])).toBe(true);
    expect(deleted).toHaveBeenCalledWith(names[1]);
    expect(storage.size).toBe(4);
    expect(request).toHaveBeenCalledWith(`${prefix}active:${names[0]}`, { ifAvailable: true }, expect.any(Function));
    expect(request).toHaveBeenCalledWith(`${prefix}active:${prefix}${JSON.stringify(['student', 'course', 'classroom', 'lesson-v1'])}`, { mode: 'shared' }, expect.any(Function));
    expect(deleted).toHaveBeenCalledWith(names[2]);
    await handle.dispose(); await second.dispose();
  });

  function rollingManifest() {
    manifest.assets = Array.from({ length: 5 }, (_, index) => ({ ...manifest.assets[0],
      url: `/api/openmaic/classroom-media/classroom/audio/page-${index + 1}.mp3` }));
    manifest.sceneResources = manifest.assets.map((asset, index) => ({ sceneId: `page-${index + 1}`, urls: [asset.url] }));
  }

  it('warms only the current and next scene, advances one scene, and retains completed local resources for review', async () => {
    rollingManifest();
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect([...new Set(requests.filter(item => item.range).map(item => item.url))]).toEqual(manifest.assets.slice(0, 2).map(asset => new URL(asset.url, location.href).href));
    expect(requests.some(item => item.url.endsWith('/page-3.mp3'))).toBe(false);
    manager.setClassroomResourceWindow(handle.scope, 'page-2');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(requests.filter(item => item.url.endsWith('/page-3.mp3'))).toHaveLength(3);
    expect(requests.some(item => /page-[45]\.mp3$/.test(item.url))).toBe(false);
    const count = requests.length;
    manager.setClassroomResourceWindow(handle.scope, 'page-1');
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(requests).toHaveLength(count);
  });

  it('cancels an old in-flight block when jumping pages and downloads only the new two-scene window', async () => {
    rollingManifest();
    const normalFetch = fetchResource.getMockImplementation()!;
    let pending!: AbortSignal;
    fetchResource.mockImplementation(async (url, init) => {
      if (url.endsWith('/page-1.mp3')) {
        pending = init.signal!;
        requests.push({ url, range: new Headers(init.headers).get('Range'), signal: pending });
        return new Promise<Response>((_resolve, reject) => pending.addEventListener('abort', () => reject(pending.reason), { once: true }));
      }
      return normalFetch(url, init);
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(600);
    expect(pending.aborted).toBe(false);
    manager.setClassroomResourceWindow(handle.scope, 'page-4');
    expect(pending.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests.some(item => /page-[23]\.mp3$/.test(item.url))).toBe(false);
    expect((await manager.readCachedClassroomResource(manifest.assets[3].url, { scope: handle.scope }))?.size).toBe(body.length);
    expect((await manager.readCachedClassroomResource(manifest.assets[4].url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it.each(['page-1', 'page-2'])('keeps an overlapping next-page Range when the player moves to %s', async scene => {
    rollingManifest();
    const normalFetch = fetchResource.getMockImplementation()!;
    let pending!: AbortSignal;
    let finish!: () => void;
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normalFetch(url, init);
      if (url.endsWith('/page-2.mp3') && new Headers(init.headers).get('Range') === 'bytes=0-65535') {
        pending = init.signal!;
        return new Promise<Response>((resolve, reject) => {
          finish = () => resolve(response);
          pending.addEventListener('abort', () => reject(pending.reason), { once: true });
        });
      }
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(pending.aborted).toBe(false);
    const count = requests.length;
    manager.setClassroomResourceWindow(handle.scope, scene);
    expect(pending.aborted).toBe(false);
    expect(requests).toHaveLength(count);
    finish(); await vi.advanceTimersByTimeAsync(15_000);
    expect(requests.filter(item => item.url.endsWith('/page-2.mp3')).map(item => item.range)).toEqual([
      'bytes=0-65535', 'bytes=65536-131071', 'bytes=131072-196607',
    ]);
    expect((await manager.readCachedClassroomResource(manifest.assets[1].url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it.each(['adaptive-not-in-manifest', null])('never expands an unknown or inactive window %s to the whole course', async sceneId => {
    rollingManifest();
    const handle = manager.activateClassroomResourceCache(manifest);
    manager.setClassroomResourceWindow(handle.scope, sceneId); handle.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(1); expect(requests[0].range).toBeNull();
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    manager.setClassroomResourceWindow(handle.scope, 'page-4');
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[3].url, { scope: handle.scope }))?.size).toBe(body.length);
    expect(requests.some(item => /page-[123]\.mp3$/.test(item.url))).toBe(false);
  });

  it('keeps legacy manifests without scene grouping to the lesson JSON instead of preloading all media', async () => {
    rollingManifest(); delete manifest.sceneResources;
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(30_000);
    manager.setClassroomResourceWindow(handle.scope, 'page-1');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(1);
  });

  it('prioritizes the current scene over shuffled asset order and ignores URLs not in the authorized asset list', async () => {
    rollingManifest();
    const groups = manifest.sceneResources!;
    groups[2].urls.push('/api/openmaic/progress', '/api/openmaic/classroom-media/classroom/audio/not-authorized.mp3');
    manifest.assets.reverse();
    const handle = manager.activateClassroomResourceCache(manifest);
    manager.setClassroomResourceWindow(handle.scope, 'page-3'); handle.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect([...new Set(requests.filter(item => item.range).map(item => item.url))]).toEqual(groups.slice(2, 4).map(group => new URL(group.urls[0], location.href).href));
    expect(requests.some(item => item.url.includes('not-authorized') || item.url.includes('/progress'))).toBe(false);
  });

  it('resumes the same final Range automatically after a two-second connection outage', async () => {
    const normalFetch = fetchResource.getMockImplementation()!;
    let unavailableUntil = 0;
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normalFetch(url, init);
      if (new Headers(init.headers).get('Range') === 'bytes=131072-196607') {
        unavailableUntil ||= Date.now() + 2_000;
        if (Date.now() < unavailableUntil) throw new TypeError('Failed to fetch: ERR_CONNECTION_CLOSED');
        expect(new Headers(init.headers).get('If-Range')).toBe('"audio-v1"');
      }
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(requests.filter(item => item.range === 'bytes=131072-196607')).toHaveLength(3);
    expect(requests.filter(item => item.range === 'bytes=0-65535')).toHaveLength(1);
    const blob = await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope });
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(body);
  });

  it.each([408, 429, 500, 502, 503, 504, 'stream failure'])('keeps retrying transient %s beyond the former two-attempt limit', async status => {
    const normalFetch = fetchResource.getMockImplementation()!;
    let failures = 0;
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normalFetch(url, init);
      if (new Headers(init.headers).get('Range') === 'bytes=131072-196607' && failures++ < 3) {
        if (typeof status === 'number') return new Response(null, { status });
        return new Response(new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(new Uint8Array([12])); controller.error(new TypeError('Network stream interrupted'));
        } }), { status: 206, headers: response.headers });
      }
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(requests.filter(item => item.range === 'bytes=131072-196607')).toHaveLength(4);
    const blob = await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope });
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(body);
  });

  it('lets another classroom prepare during a throttled classroom’s cooldown and keeps one shared bandwidth budget', async () => {
    fetchResource.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '12' } }));
    const blocked = manager.activateClassroomResourceCache(manifest);
    const second = manager.activateClassroomResourceCache({ ...manifest, courseId: 'second',
      classroom: { ...manifest.classroom, url: '/api/openmaic/classroom?id=classroom&courseId=second' } });
    blocked.start(); second.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(fetchResource).toHaveBeenCalledTimes(2);
    expect(requests[0].url).toContain('courseId=second');
    await vi.advanceTimersByTimeAsync(600);
    expect(requests[1].range).toBe('bytes=0-65535');
    const third = manager.activateClassroomResourceCache({ ...manifest, courseId: 'third',
      classroom: { ...manifest.classroom, url: '/api/openmaic/classroom?id=classroom&courseId=third' } });
    third.start();
    await vi.advanceTimersByTimeAsync(3_500);
    expect(fetchResource).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(7_800);
    expect(requests.some(item => item.url.endsWith('courseId=course'))).toBe(false);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requests.some(item => item.url.endsWith('courseId=course'))).toBe(true);
  });

  it.each(['2', 'date', '120'])('honors bounded Retry-After %s instead of retrying immediately', async retryHeader => {
    const normalFetch = fetchResource.getMockImplementation()!;
    const times: number[] = [];
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normalFetch(url, init);
      if (new Headers(init.headers).get('Range') === 'bytes=131072-196607') {
        times.push(Date.now());
        if (times.length === 1) return new Response(null, { status: 429, headers: {
          'Retry-After': retryHeader === 'date' ? new Date(Date.now() + 3_000).toUTCString() : retryHeader,
        } });
      }
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(retryHeader === '120' ? 15_000 : 2_000);
    expect(times[1] - times[0]).toBeLessThanOrEqual(15_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it('bounds persistent outage retries, retains its partial blocks, and resumes before later resources', async () => {
    const next = { ...manifest.assets[0], url: '/api/openmaic/classroom-media/classroom/audio/next.mp3' };
    manifest.assets.push(next); manifest.sceneResources![0].urls.push(next.url);
    const normalFetch = fetchResource.getMockImplementation()!;
    const attempts: number[] = [];
    let unavailable = true;
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normalFetch(url, init);
      if (!url.endsWith('/next.mp3') && new Headers(init.headers).get('Range') === 'bytes=131072-196607') {
        attempts.push(Date.now());
        if (unavailable) throw new TypeError('Connection closed');
      }
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(attempts.length).toBeGreaterThan(4); expect(attempts.length).toBeLessThan(12);
    expect(requests.some(item => item.url.endsWith('/next.mp3'))).toBe(false);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    unavailable = false; await vi.advanceTimersByTimeAsync(30_000);
    expect(attempts.slice(1).every((at, index) => at - attempts[index] >= 750 && at - attempts[index] <= 15_000)).toBe(true);
    expect(requests.filter(item => item.range === 'bytes=0-65535' && !item.url.endsWith('/next.mp3'))).toHaveLength(1);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
    expect((await manager.readCachedClassroomResource(next.url, { scope: handle.scope }))?.size).toBe(body.length);
  });

  it.each([401, 403, 404, 409])('does not keep retrying permanent HTTP %s with the same manifest', async status => {
    const normalFetch = fetchResource.getMockImplementation()!;
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normalFetch(url, init);
      return new Headers(init.headers).has('Range') ? new Response(null, { status }) : response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests.filter(item => item.range)).toHaveLength(1);
    expect(await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope })).toBeUndefined();
    expect(manager.isClassroomResourcePreparationActive(manifest.assets[0].url, handle.scope)).toBe(false);
  });

  it('pauses transient retry work while offline and wakes after connectivity returns', async () => {
    const online = { connection, onLine: true };
    vi.stubGlobal('navigator', online);
    const normalFetch = fetchResource.getMockImplementation()!;
    let failed = false;
    fetchResource.mockImplementation(async (url, init) => {
      const response = await normalFetch(url, init);
      if (new Headers(init.headers).has('Range') && !failed) { failed = true; throw new TypeError('Offline'); }
      return response;
    });
    const handle = manager.activateClassroomResourceCache(manifest); handle.start();
    await vi.advanceTimersByTimeAsync(600);
    online.onLine = false; window.dispatchEvent(new Event('offline'));
    const count = requests.length;
    await vi.advanceTimersByTimeAsync(60_000); expect(requests).toHaveLength(count);
    online.onLine = true; window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await manager.readCachedClassroomResource(manifest.assets[0].url, { scope: handle.scope }))?.size).toBe(body.length);
  });
});
