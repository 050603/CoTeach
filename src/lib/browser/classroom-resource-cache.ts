import {
  CLASSROOM_ASSET_VERSION_HEADER,
  CLASSROOM_RESOURCE_CACHE_MAX_BYTES,
  CLASSROOM_RESOURCE_CACHE_TTL_MS,
  CLASSROOM_RESOURCE_PREPARE_HEADER,
  type ClassroomResourceManifest,
} from './classroom-resource-contract';
import { browserAppPathname, browserAppUrl, campusGatewayPrefix } from './campus-path';

export type ClassroomResourceCacheScope = Pick<ClassroomResourceManifest, 'studentId' | 'courseId' | 'classroomId' | 'version'>;
export type { ClassroomResourceManifest } from './classroom-resource-contract';

const PREFIX = 'openpbl-classroom-resources-v1:';
const META_PATH = '/__openpbl_local_classroom_metadata__';
const CHUNK_BYTES = 64 * 1024;
const BYTES_PER_SECOND = 16 * 1024;
// Web Locks coordinate four bounded lesson caches across supported tabs.
// Browsers without locks retain a conservative best-effort per-tab limit.
const MAX_CACHE_COUNT = 4;
const GATEWAY_LESSON_BYTES = 16 * 1024 * 1024;
const STORED_AT = 'X-OpenPBL-Cached-At';
const MAX_RETRY_DELAY_MS = 15_000;
const STORAGE_TIMEOUT_MS = 1_000;
class TransientResourceError extends Error {
  constructor(readonly retryAfterMs = 0) { super('Classroom cache transport temporarily unavailable'); }
}
async function transport<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    return await Promise.race([operation(), new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    })]);
  }
  catch (error) {
    if (!signal.aborted && (error instanceof TypeError
      || error instanceof Error && error.name === 'NetworkError')) throw new TransientResourceError();
    throw error;
  }
  finally { if (abort) signal.removeEventListener('abort', abort); }
}
function retryAfter(response: Response): number {
  const value = response.headers.get('Retry-After');
  if (!value) return 0;
  const seconds = Number(value);
  const delay = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, Math.min(MAX_RETRY_DELAY_MS, delay)) : 0;
}
type Resource = { url: string; version: string; bytes: number | null; classroom?: boolean };
type PartialResource = { chunks: Blob[]; offset: number; total?: number; etag?: string };
type CacheRead = { result: Promise<Blob | undefined>; timedOut: boolean };
type ResourceCache = {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
  delete(url: string): Promise<boolean>;
};
type State = {
  scope: ClassroomResourceCacheScope; manifest: ClassroomResourceManifest; name: string;
  resources: Map<string, Resource>; classroom?: Resource; reads: Map<string, CacheRead>;
  queue: Resource[]; references: number; started: boolean; disabled: boolean; expiresAt: number;
  ready: Promise<ResourceCache | undefined>; used: number; byteLimit: number; index: number; partial?: PartialResource;
  controller?: AbortController; notBefore: number; failures: number;
  unavailable: Set<string>;
  releaseStorage?: () => void;
};
const states = new Map<string, State>();
let running: State | undefined;
let bandwidthAvailableAt = 0;
const foreground = new Set<symbol>();
let pumpTimer: ReturnType<typeof setTimeout> | undefined;
let listening = false;
let pageLoaded = false;
let fontsLoaded = false;
type ClearMessage = { kind: 'all' } | { kind: 'scope'; scope: ClassroomResourceCacheScope }
  | { kind: 'course'; courseId: string; studentId?: string };
let channel: BroadcastChannel | undefined;

function disableStorage(state: State) {
  state.disabled = true;
  state.partial = undefined;
  state.controller?.abort();
  state.releaseStorage?.();
}

/** CacheStorage/Web Locks are optional and may never settle in restricted or
 * broken browser profiles. Retire only this learner's optimization on failure. */
async function storageWork<T>(state: State, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Classroom cache storage timeout')), STORAGE_TIMEOUT_MS);
    })]);
  } catch (error) { disableStorage(state); throw error; }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

function cacheName(scope: ClassroomResourceCacheScope) {
  return PREFIX + JSON.stringify([scope.studentId, scope.courseId, scope.classroomId, scope.version]);
}
function scopeFromName(name: string): ClassroomResourceCacheScope | undefined {
  if (!name.startsWith(PREFIX)) return undefined;
  try {
    const values: unknown = JSON.parse(name.slice(PREFIX.length));
    if (!Array.isArray(values) || values.length !== 4 || values.some(value => typeof value !== 'string' || !value)) return undefined;
    const [studentId, courseId, classroomId, version] = values as string[];
    return { studentId, courseId, classroomId, version };
  } catch { return undefined; }
}
function localUrl(value: string): string | undefined {
  try {
    const url = new URL(value, location.href);
    if (url.origin !== location.origin || url.username || url.password) return undefined;
    url.hash = '';
    return browserAppUrl(url.href);
  } catch { return undefined; }
}
function metadataUrl() { return new URL(META_PATH, location.origin).href; }
function classroomResourceUrl(manifest: ClassroomResourceManifest) {
  if (!/^[a-zA-Z0-9_-]+$/.test(manifest.classroomId)) return undefined;
  const value = localUrl(manifest.classroom.url);
  if (!value) return undefined;
  const url = new URL(value);
  return browserAppPathname(url.pathname) === '/api/openmaic/classroom' && url.searchParams.get('id') === manifest.classroomId
    && (!url.searchParams.has('courseId') || url.searchParams.get('courseId') === manifest.courseId) ? value : undefined;
}
function manifestAssetUrl(asset: ClassroomResourceManifest['assets'][number]) {
  const canonical = localUrl(asset.url);
  if (!canonical) return undefined;
  const url = new URL(canonical);
  const match = /^\/api\/openmaic\/classroom-media\/([a-zA-Z0-9_-]+)\/(.+)$/.exec(browserAppPathname(url.pathname));
  if (!match) return undefined;
  try {
    if (!match[2].split('/').every(part => {
      const decoded = decodeURIComponent(part);
      return decoded && !decoded.startsWith('.') && !/[\\/]/.test(decoded);
    })) return undefined;
  } catch { return undefined; }
  return canonical;
}
function announce(message: ClearMessage) {
  let sender: BroadcastChannel | undefined;
  try {
    // Logout may run in a document that has never prepared a classroom.
    sender = channel ?? (typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('openpbl-classroom-resources-v1'));
    sender?.postMessage(message);
  } catch { /* Local cache cleanup still proceeds. */ }
  finally { if (sender && sender !== channel) sender.close(); }
}
function paused() {
  const connection = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  return !pageLoaded || !fontsLoaded || typeof navigator !== 'undefined' && navigator.onLine === false
    || foreground.size > 0
    || typeof document !== 'undefined' && (document.hidden || document.fonts?.status === 'loading')
    || Boolean(connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? ''));
}
function schedule(delay = 0) {
  if (pumpTimer !== undefined) clearTimeout(pumpTimer);
  if (!states.size) { pumpTimer = undefined; return; }
  pumpTimer = setTimeout(() => { pumpTimer = undefined; void pump(); }, delay);
}
function abortBackground() { running?.controller?.abort(); }
function attachListeners() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  const loaded = () => {
    pageLoaded = true;
    const fonts = document.fonts?.ready;
    fontsLoaded = !fonts;
    if (fonts) void fonts.then(() => { fontsLoaded = true; schedule(); }, () => { fontsLoaded = true; schedule(); });
    else schedule();
  };
  if (document.readyState === 'complete') loaded();
  else window.addEventListener('load', loaded, { once: true });
  const wake = () => { if (paused()) abortBackground(); else schedule(); };
  document.addEventListener('visibilitychange', wake);
  document.fonts?.addEventListener?.('loading', wake);
  document.fonts?.addEventListener?.('loadingdone', wake);
  document.fonts?.addEventListener?.('loadingerror', wake);
  window.addEventListener('online', wake);
  window.addEventListener('offline', wake);
  (navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener?.('change', wake);
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel('openpbl-classroom-resources-v1');
      channel.addEventListener('message', event => {
        const message = event.data as ClearMessage | undefined;
        if (message?.kind === 'all') void clearMatching(() => true);
        else if (message?.kind === 'course' && typeof message.courseId === 'string') {
          void clearMatching(scope => scope.courseId === message.courseId && (!message.studentId || scope.studentId === message.studentId));
        } else if (message?.kind === 'scope' && message.scope && scopeFromName(cacheName(message.scope))) {
          void clearMatching(scope => cacheName(scope) === cacheName(message.scope));
        }
      });
    } catch { /* Persistence remains optional on restricted browser profiles. */ }
  }
}

async function withNamespaceLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? await locks.request(`${PREFIX}namespace`, work) : work();
}
async function holdScopeLock(state: State) {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return;
  let announceReady!: () => void;
  const ready = new Promise<void>(resolve => { announceReady = resolve; });
  const held = new Promise<void>(resolve => { state.releaseStorage = resolve; });
  void locks.request(`${PREFIX}active:${state.name}`, { mode: 'shared' }, async () => {
    announceReady(); await held;
  }).catch(() => { announceReady(); });
  await ready;
}
async function evictInactive(name: string, expired = false): Promise<boolean> {
  if (states.has(name)) return false;
  const remove = async () => { await caches.delete(name); return true; };
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  // Without cross-tab locks, retain unexpired entries rather than deleting a
  // course another tab could still be using; new preparation falls back to HTTP.
  if (!locks) return expired ? remove() : false;
  return locks.request(`${PREFIX}active:${name}`, { ifAvailable: true }, lock => lock ? remove() : false);
}
async function cacheExpiry(metadata: Response): Promise<number> {
  const data = await metadata.json().catch(() => undefined) as { expiresAt?: unknown } | undefined;
  return typeof data?.expiresAt === 'number' && Number.isFinite(data.expiresAt) ? data.expiresAt : 0;
}
async function initialize(state: State): Promise<ResourceCache | undefined> {
  // Different applications behind a path-based gateway can share one browser
  // origin. Keep authorized lessons in this page only, never its CacheStorage.
  if (campusGatewayPrefix()) {
    if (state.disabled || states.size > MAX_CACHE_COUNT) { state.disabled = true; return undefined; }
    const entries = new Map<string, { body: Blob; headers: Headers }>();
    state.releaseStorage = () => entries.clear();
    return {
      async match(url) {
        const entry = entries.get(url);
        return entry && new Response(entry.body, { headers: entry.headers });
      },
      async put(url, response) {
        const body = await response.blob();
        if (!state.disabled && states.get(state.name) === state) entries.set(url, { body, headers: response.headers });
      },
      async delete(url) { return entries.delete(url); },
    };
  }
  await holdScopeLock(state);
  if (states.get(state.name) !== state) return undefined;
  // A caller timeout alone would leave the exclusive Web Lock held forever
  // if CacheStorage stalled. Bound the work inside the lock as well.
  return withNamespaceLock(() => storageWork(state, initializeUnlocked(state))).catch(() => { disableStorage(state); return undefined; });
}
async function initializeUnlocked(state: State): Promise<Cache | undefined> {
  const retired = () => state.disabled || states.get(state.name) !== state;
  if (retired()) return undefined;
  if (typeof caches === 'undefined') { state.disabled = true; return undefined; }
  try {
    for (const name of await caches.keys()) {
      if (retired()) return;
      const scope = scopeFromName(name);
      if (!scope || name === state.name || states.has(name)) continue;
      const old = await caches.open(name);
      const metadata = await old.match(metadataUrl());
      const expiresAt = metadata ? await cacheExpiry(metadata) : 0;
      if (retired()) return;
      if (!expiresAt || expiresAt <= Date.now()
        || scope.studentId === state.scope.studentId && scope.courseId === state.scope.courseId) {
        await evictInactive(name, !expiresAt || expiresAt <= Date.now());
      }
    }
    const names = (await caches.keys()).filter(name => scopeFromName(name));
    if (!names.includes(state.name) && names.length >= MAX_CACHE_COUNT) {
      const removable = names.filter(name => !states.has(name));
      while (names.length >= MAX_CACHE_COUNT && removable.length) {
        if (retired()) return;
        const name = removable.shift()!;
        if (await evictInactive(name)) names.splice(names.indexOf(name), 1);
      }
      if (names.length >= MAX_CACHE_COUNT) { state.disabled = true; return undefined; }
    }
    if (retired()) return;
    let cache = await caches.open(state.name);
    const previous = await cache.match(metadataUrl());
    if (previous) {
      const expiresAt = await cacheExpiry(previous);
      if (retired()) return;
      if (expiresAt <= Date.now()) {
        await caches.delete(state.name);
        if (retired()) return;
        cache = await caches.open(state.name);
      } else state.expiresAt = expiresAt;
    }
    const keys = await cache.keys();
    const metadata = metadataUrl();
    let cursor = 0;
    // Count only headers, with bounded parallelism for long narrated courses.
    await Promise.all(Array.from({ length: Math.min(4, keys.length) }, async () => {
      while (cursor < keys.length && !retired()) {
        const request = keys[cursor++];
        if (request.url === metadata) continue;
        const response = await cache.match(request);
        state.used += Number(response?.headers.get('Content-Length')) || 0;
      }
    }));
    if (retired()) return;
    if (state.used > CLASSROOM_RESOURCE_CACHE_MAX_BYTES) {
      await caches.delete(state.name);
      if (retired()) return;
      cache = await caches.open(state.name); state.used = 0;
    }
    if (retired()) return;
    await cache.put(metadata, new Response(JSON.stringify({ scope: state.scope, expiresAt: state.expiresAt }), {
      headers: { 'Content-Type': 'application/json' },
    }));
    return cache;
  } catch { state.disabled = true; return undefined; }
}

function resourceWindow(state: State, sceneId?: string | null): Resource[] {
  const groups = state.manifest.sceneResources ?? [];
  const index = sceneId === undefined ? 0 : sceneId === null ? -1 : groups.findIndex(group => group.sceneId === sceneId);
  const queue = state.classroom ? [state.classroom] : [];
  const seen = new Set(queue.map(resource => resource.url));
  // Membership in sceneResources alone never authorizes a URL. All reads and
  // downloads continue using the validated, versioned resource allowlist.
  for (const group of index < 0 ? [] : groups.slice(index, index + 2)) {
    for (const value of group.urls) {
      const canonical = localUrl(value);
      const resource = canonical && state.resources.get(canonical);
      if (resource && !seen.has(resource.url)) { queue.push(resource); seen.add(resource.url); }
    }
  }
  return queue;
}
function responseMatches(response: Response, resource: Resource) {
  return response.headers.get(resource.classroom ? 'ETag' : CLASSROOM_ASSET_VERSION_HEADER) === resource.version
    && Number(response.headers.get(STORED_AT)) + CLASSROOM_RESOURCE_CACHE_TTL_MS > Date.now();
}

export function activateClassroomResourceCache(manifest: ClassroomResourceManifest) {
  const scope: ClassroomResourceCacheScope = {
    studentId: manifest.studentId, courseId: manifest.courseId, classroomId: manifest.classroomId, version: manifest.version,
  };
  const name = cacheName(scope);
  let state = states.get(name);
  if (!state) {
    const classroomUrl = classroomResourceUrl(manifest);
    const resources = new Map<string, Resource>();
    const classroom = classroomUrl ? { url: classroomUrl, version: manifest.classroom.etag, bytes: manifest.classroom.bytes, classroom: true } : undefined;
    if (classroom) resources.set(classroom.url, classroom);
    // Only manifest.assets grants access. Normalize each entry once, even if
    // the gateway has already rewritten some URLs in a long narration.
    for (const asset of manifest.assets) {
      const url = manifestAssetUrl(asset);
      if (!url || resources.has(url)) continue;
      resources.set(url, { url, version: asset.version, bytes: asset.bytes });
    }
    state = { scope, manifest, name, resources, classroom, reads: new Map(), queue: [], references: 0, started: false, disabled: !classroomUrl,
      byteLimit: campusGatewayPrefix() ? GATEWAY_LESSON_BYTES : CLASSROOM_RESOURCE_CACHE_MAX_BYTES,
      expiresAt: Date.now() + CLASSROOM_RESOURCE_CACHE_TTL_MS, ready: Promise.resolve(undefined), used: 0,
      index: 0, notBefore: Date.now() + Math.floor(Math.random() * 5_000), failures: 0, unavailable: new Set() };
    state.queue = resourceWindow(state);
    states.set(name, state);
    state.ready = storageWork(state, initialize(state)).catch(() => undefined);
  }
  const current = state;
  current.references++;
  let disposed = false;
  attachListeners();
  return {
    scope,
    start() { if (!disposed) { current.started = true; schedule(); } },
    async dispose(options: { clear?: boolean } = {}) {
      if (disposed) return;
      disposed = true;
      current.references--;
      if (!current.references) {
        current.started = false; current.controller?.abort(); current.releaseStorage?.(); current.partial = undefined;
        if (states.get(name) === current) states.delete(name);
        schedule();
      }
      if (options.clear) await clearClassroomResourceCache(scope);
    },
  };
}

/** Advance preparation without awaiting any storage or network work. Unknown
 * adaptive scenes retain HTTP playback and never expand to the full lesson. */
export function setClassroomResourceWindow(scope: ClassroomResourceCacheScope, sceneId: string | null): void {
  const state = states.get(cacheName(scope));
  if (!state || !state.references || state.expiresAt <= Date.now()) return;
  const queue = resourceWindow(state, sceneId);
  if (queue.length === state.queue.length && queue.every((resource, index) => resource.url === state.queue[index].url)) return;
  // When the prefetched next page becomes current, keep its in-flight Range
  // and validated blocks, but never jump ahead of newly visible resources.
  const nextIndex = queue.indexOf(state.queue[state.index]);
  if (nextIndex >= 0 && queue.slice(0, nextIndex).every(resource => {
    const priorIndex = state.queue.indexOf(resource);
    return priorIndex >= 0 && priorIndex < state.index;
  })) {
    state.queue = queue; state.index = nextIndex;
    schedule();
    return;
  }
  state.controller?.abort();
  state.queue = queue; state.index = 0; state.partial = undefined; state.failures = 0;
  schedule();
}

export function isClassroomResourceCacheActive(url: string, scope?: ClassroomResourceCacheScope) {
  if (!scope) return false;
  const state = states.get(cacheName(scope));
  const canonical = localUrl(url);
  return Boolean(state && state.references > 0 && state.expiresAt > Date.now() && canonical && state.resources.has(canonical));
}

export function isClassroomResourceCacheUsable(url: string, scope?: ClassroomResourceCacheScope) {
  if (!isClassroomResourceCacheActive(url, scope)) return false;
  const state = states.get(cacheName(scope!))!;
  return !state.disabled && !state.unavailable.has(localUrl(url)!);
}

/** Authorization alone does not mean preparation can serve this resource.
 * Keep native next-clip buffering available when optional storage fails, the
 * resource was rejected, or adaptive playback is outside the prepared window. */
export function isClassroomResourcePreparationActive(url: string, scope?: ClassroomResourceCacheScope) {
  if (!isClassroomResourceCacheUsable(url, scope)) return false;
  const state = states.get(cacheName(scope!))!;
  const canonical = localUrl(url)!;
  return state.started && state.failures === 0 && !state.reads.get(canonical)?.timedOut
    && state.queue.some(resource => resource.url === canonical);
}

/** A decoder/parser can reject otherwise length/version-valid stored bytes.
 * Stop reusing that URL immediately; ordinary authorized HTTP stays available. */
export function invalidateClassroomResource(url: string, scope?: ClassroomResourceCacheScope): void {
  if (!scope) return;
  const state = states.get(cacheName(scope));
  const canonical = localUrl(url);
  if (!state || !canonical || !state.resources.has(canonical)) return;
  state.unavailable.add(canonical);
  if (state.queue[state.index]?.url === canonical) state.controller?.abort();
  void state.ready.then(async cache => {
    if (cache) await storageWork(state, cache.delete(canonical));
  }).catch(() => undefined);
}

export function matchesClassroomResourceVersion(scope: ClassroomResourceCacheScope, url: string, etag: string): boolean {
  if (!isClassroomResourceCacheActive(url, scope)) return false;
  const state = states.get(cacheName(scope))!;
  const canonical = localUrl(url);
  const resource = canonical && state.resources.get(canonical);
  return Boolean(resource && resource.classroom && resource.version === etag);
}

async function readStoredBlob(state: State, resource: Resource) {
  const cache = await state.ready;
  if (!cache || state.disabled || states.get(state.name) !== state || state.expiresAt <= Date.now()) return;
  const response = await storageWork(state, cache.match(resource.url));
  if (!response || !responseMatches(response, resource)) return;
  const blob = await storageWork(state, response.blob());
  if (states.get(state.name) !== state || state.disabled || state.unavailable.has(resource.url) || state.expiresAt <= Date.now()) return;
  if (blob.size !== Number(response.headers.get('Content-Length')) || resource.classroom && blob.size !== resource.bytes) {
    invalidateClassroomResource(resource.url, state.scope);
    return;
  }
  return blob;
}

export async function readCachedClassroomResource(url: string, options: {
  scope: ClassroomResourceCacheScope; signal?: AbortSignal; timeoutMs?: number;
}): Promise<Blob | undefined> {
  if (options.signal?.aborted || !isClassroomResourceCacheActive(url, options.scope)) return undefined;
  const state = states.get(cacheName(options.scope))!;
  const canonical = localUrl(url)!;
  if (state.disabled || state.unavailable.has(canonical)) return undefined;
  // One immutable blob per live authorization and URL, never across a clear or
  // remount. A caller's deadline affects only that caller, not storage health.
  let read = state.reads.get(canonical);
  if (!read) {
    const result = readStoredBlob(state, state.resources.get(canonical)!)
      .catch(() => undefined).finally(() => state.reads.delete(canonical));
    read = { result, timedOut: false };
    state.reads.set(canonical, read);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const result = await Promise.race([read.result, new Promise<undefined>(resolve => {
      timer = setTimeout(() => { read.timedOut = true; resolve(undefined); }, Math.max(0, Math.min(options.timeoutMs ?? 200, STORAGE_TIMEOUT_MS)));
      abort = () => resolve(undefined);
      options.signal?.addEventListener('abort', abort, { once: true });
    })]);
    if (options.signal?.aborted || state.disabled || states.get(state.name) !== state
      || state.unavailable.has(canonical) || state.expiresAt <= Date.now()) return undefined;
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abort) options.signal?.removeEventListener('abort', abort);
  }
}

/** Held until the visible resource is buffered; background work never competes. */
export function acquireClassroomForeground(url: string, scope?: ClassroomResourceCacheScope) {
  const canonical = localUrl(url);
  // Playback may start before the optional manifest arrives. This is only a
  // scheduling reservation, never permission to read or cache a resource.
  const classroomMedia = canonical && /^\/api\/openmaic\/classroom-media\/[a-zA-Z0-9_-]+\//.test(browserAppPathname(new URL(canonical).pathname));
  if (!classroomMedia && !isClassroomResourceCacheActive(url, scope)) return () => {};
  const token = Symbol();
  foreground.add(token);
  abortBackground();
  let released = false;
  return () => {
    if (!released) {
      released = true;
      foreground.delete(token);
      schedule();
    }
  };
}

/** Retain the already authorized, decompressed foreground lesson response. */
export async function retainCachedClassroomResource(url: string, response: Response, scope: ClassroomResourceCacheScope): Promise<void> {
  if (!isClassroomResourceCacheActive(url, scope)) return;
  const state = states.get(cacheName(scope))!;
  const canonical = localUrl(url)!;
  const resource = state.resources.get(canonical);
  if (state.disabled || state.unavailable.has(canonical)) return;
  if (!resource?.classroom || response.status !== 200 || response.headers.get('ETag') !== resource.version
    || !/^application\/json\b/i.test(response.headers.get('Content-Type') ?? '')) return;
  try {
    const cache = await state.ready;
    if (!cache || states.get(state.name) !== state) return;
    const previous = await storageWork(state, cache.match(canonical));
    if (previous && responseMatches(previous, resource)) return;
    const blob = await readBody(response.clone(), state.byteLimit);
    const previousBytes = Number(previous?.headers.get('Content-Length')) || 0;
    if (blob.size !== resource.bytes || state.used - previousBytes + blob.size > state.byteLimit
      || state.disabled || states.get(state.name) !== state || state.expiresAt <= Date.now()) return;
    await storageWork(state, cache.put(canonical, new Response(blob, { headers: {
      'Content-Type': 'application/json', 'Content-Length': String(blob.size), ETag: resource.version, [STORED_AT]: String(Date.now()),
    } })));
    state.used = state.used - previousBytes + blob.size;
  } catch { /* The visible HTTP lesson is already usable; caching is optional. */ }
}

async function readBody(response: Response, maxBytes: number): Promise<Blob> {
  if (!response.body) return new Blob([], { type: response.headers.get('Content-Type') ?? '' });
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('Classroom cache resource exceeds its limit');
      chunks.push(new Uint8Array(value));
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  return new Blob(chunks, { type: response.headers.get('Content-Type') ?? '' });
}

function rejectBlock(response: Response, reason: string): never {
  // A gateway may have replaced a requested block with a complete large file.
  void response.body?.cancel().catch(() => {});
  throw new Error(reason);
}

async function downloadBlock(state: State, resource: Resource, cache: ResourceCache, signal: AbortSignal) {
  if (state.unavailable.has(resource.url)) { state.index++; state.partial = undefined; return 0; }
  const cached = await storageWork(state, cache.match(resource.url));
  if (signal.aborted) throw signal.reason;
  if (cached && responseMatches(cached, resource)) { state.index++; state.partial = undefined; return 0; }
  if (resource.bytes !== null && (resource.bytes <= 0 || state.used + resource.bytes > state.byteLimit)) {
    state.unavailable.add(resource.url);
    state.index++; state.partial = undefined; return 0;
  }
  const partial = state.partial ??= { chunks: [], offset: 0 };
  const headers = new Headers();
  if (!resource.classroom) {
    headers.set(CLASSROOM_RESOURCE_PREPARE_HEADER, '1');
    headers.set('Range', `bytes=${partial.offset}-${partial.offset + CHUNK_BYTES - 1}`);
    if (partial.etag) headers.set('If-Range', partial.etag);
  }
  const response = await transport(() => fetch(resource.url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers, signal }), signal);
  if (response.status === 408 || response.status === 429 || response.status >= 500) {
    void response.body?.cancel().catch(() => {});
    throw new TransientResourceError(retryAfter(response));
  }
  const contentType = response.headers.get('Content-Type') ?? '';
  if (!response.ok || response.headers.get(resource.classroom ? 'ETag' : CLASSROOM_ASSET_VERSION_HEADER) !== resource.version
    || (resource.classroom ? response.status !== 200 || !/^application\/json\b/i.test(contentType)
      : /^(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType))) {
    rejectBlock(response, 'Classroom cache resource version changed or unavailable');
  }
  let total = resource.bytes;
  let expectedBlock: number | undefined;
  if (!resource.classroom) {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
    if (response.status === 206 && range) {
      total = Number(range[3]);
      expectedBlock = Number(range[2]) - partial.offset + 1;
      if (Number(range[1]) !== partial.offset || expectedBlock <= 0 || expectedBlock > CHUNK_BYTES
        || Number(range[2]) >= total) rejectBlock(response, 'Invalid classroom cache byte range');
      // The representation returned by this versioned response is authoritative;
      // manifest byte counts are sizing hints, not byte-integrity proofs.
      if (partial.total !== undefined && total !== partial.total) rejectBlock(response, 'Classroom cache size changed');
    } else if (response.status !== 200 || response.headers.has('Content-Range') || partial.offset || resource.bytes === null || resource.bytes > CHUNK_BYTES) {
      rejectBlock(response, 'Classroom cache requires bounded range responses');
    }
    const etag = response.headers.get('ETag');
    if (!etag || etag.startsWith('W/') || partial.etag && partial.etag !== etag) rejectBlock(response, 'Classroom cache requires a stable strong validator');
    partial.etag = etag;
  }
  if (!total || total < 0 || total + state.used > state.byteLimit) rejectBlock(response, 'Classroom cache quota exceeded');
  partial.total = total;
  const block = await transport(() => readBody(response, resource.classroom ? total : Math.min(CHUNK_BYTES, total - partial.offset)), signal);
  if (signal.aborted) throw signal.reason;
  if (!block.size || block.size !== (expectedBlock ?? total)) throw new Error('Invalid classroom cache body size');
  partial.chunks.push(block); partial.offset += block.size;
  if (partial.offset === total) {
    const blob = new Blob(partial.chunks, { type: block.type });
    if (!state.references || states.get(state.name) !== state || signal.aborted) throw new Error('Classroom cache scope ended');
    await storageWork(state, cache.put(resource.url, new Response(blob, { headers: {
      'Content-Type': blob.type || 'application/octet-stream', 'Content-Length': String(blob.size),
      [resource.classroom ? 'ETag' : CLASSROOM_ASSET_VERSION_HEADER]: resource.version, [STORED_AT]: String(Date.now()),
    } })));
    state.used += blob.size;
    if (signal.aborted) throw signal.reason;
    state.index++; state.partial = undefined;
  }
  return block.size;
}

async function pump() {
  if (running || paused()) return;
  const now = Date.now();
  const candidates = [...states.values()].filter(state => state.started && state.references && !state.disabled && state.expiresAt > now && state.index < state.queue.length);
  if (!candidates.length) return;
  const state = candidates.find(candidate => candidate.notBefore <= now);
  if (!state || bandwidthAvailableAt > now) {
    const earliest = Math.min(...candidates.map(candidate => candidate.notBefore));
    schedule(Math.max(earliest, bandwidthAvailableAt) - now);
    return;
  }
  running = state;
  const controller = new AbortController(); state.controller = controller;
  const timeout = setTimeout(() => controller.abort(new Error('Classroom cache fetch timeout')), 15_000);
  let transferred = 0;
  let retryDelay = 0;
  try {
    const cache = await state.ready;
    if (!cache || controller.signal.aborted || paused()) return;
    transferred = await downloadBlock(state, state.queue[state.index], cache, controller.signal);
    state.failures = 0;
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'QuotaExceededError') {
      state.disabled = true; state.partial = undefined;
    }
    const timedOut = controller.signal.aborted && controller.signal.reason?.message === 'Classroom cache fetch timeout';
    if (!controller.signal.aborted || timedOut) {
      if (error instanceof TransientResourceError || timedOut) {
        // Keep the active window's current partial resource until transport
        // recovers. Completed blocks retain their strong ETag/asset version.
        state.failures = Math.min(state.failures + 1, 8);
        const backoff = Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** (state.failures - 1));
        retryDelay = Math.max(error instanceof TransientResourceError ? error.retryAfterMs : 0,
          Math.ceil(backoff * (0.75 + Math.random() * 0.25)));
      } else {
        // Permission, missing data and validator conflicts require normal HTTP
        // fallback or a fresh manifest; retrying the same version cannot fix them.
        const resource = state.queue[state.index];
        if (resource) state.unavailable.add(resource.url);
        state.index++; state.partial = undefined; state.failures = 0;
      }
    }
  } finally {
    clearTimeout(timeout); state.controller = undefined; running = undefined;
    if (states.get(state.name) === state) { states.delete(state.name); states.set(state.name, state); }
    // Retry-After belongs to this classroom. All classrooms still share a
    // single bandwidth budget, including ones activated between two blocks.
    const next = Date.now() + Math.max(500, transferred / BYTES_PER_SECOND * 1_000) + Math.floor(Math.random() * 500);
    if (transferred) bandwidthAvailableAt = next;
    state.notBefore = Math.max(next, Date.now() + retryDelay);
    schedule();
  }
}

async function clearMatching(match: (scope: ClassroomResourceCacheScope) => boolean) {
  const removed = [...states.values()].filter(state => match(state.scope));
  const persistent = !campusGatewayPrefix() && typeof caches !== 'undefined';
  const priorNames = persistent ? caches.keys().catch(() => []) : Promise.resolve([]);
  for (const state of removed) {
    state.started = false; state.controller?.abort(); state.releaseStorage?.(); state.partial = undefined; states.delete(state.name);
  }
  schedule();
  await Promise.allSettled(removed.map(state => state.ready));
  if (!persistent) return;
  const names = new Set([...await priorNames, ...removed.map(state => state.name)]);
  try { await withNamespaceLock(async () => {
    const pending: Promise<boolean>[] = [];
    for (const name of names) {
      const scope = scopeFromName(name);
      if (scope && match(scope)) pending.push(caches.delete(name));
    }
    // A stuck deletion must not prevent other names from being cleared or
    // leave the shared namespace locked for the next lesson.
    await boundedClear(Promise.allSettled(pending));
  }); } catch { /* Local storage failure must never block leaving a lesson. */ }
}
async function boundedClear(work: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, 300); })]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
export function clearClassroomResourceCache(scope: ClassroomResourceCacheScope) {
  announce({ kind: 'scope', scope });
  return boundedClear(clearMatching(candidate => cacheName(candidate) === cacheName(scope)));
}
export function clearClassroomResourcesForCourse(courseId: string, studentId?: string) {
  announce({ kind: 'course', courseId, studentId });
  return boundedClear(clearMatching(scope => scope.courseId === courseId && (!studentId || scope.studentId === studentId)));
}
export function clearAllClassroomResourceCaches() {
  announce({ kind: 'all' });
  return boundedClear(clearMatching(() => true));
}
