import { browserRandomUUID } from './random-uuid';

const PREFIX = 'openpbl.learning-outbox.v1:';
export interface OutboxEntry<T> { id: string; createdAt: number; value: T }
const drains = new Map<string, Promise<void>>();

type RetryState = {
  attempt: number; serverRetryAt: number; timer?: ReturnType<typeof setTimeout>;
  wake: () => void; retry: () => Promise<void>;
};
const retries = new Map<string, RetryState>();

/** Active producers share the server's cooldown with the background retry.
 * Reject without cancelling its timer or acknowledging any queued record. */
export function learningWriteRetryError(scope: string): Error | undefined {
  const remaining = (retries.get(scope)?.serverRetryAt ?? 0) - Date.now();
  if (remaining <= 0) return;
  return Object.assign(new Error('服务器要求稍后同步，原记录已保留等待重试。'), {
    status: 429, retryable: true, retryAfterMs: remaining,
  });
}

export function pauseLearningWriteRetry(scope: string): void {
  const state = retries.get(scope);
  if (state) { clearTimeout(state.timer); state.timer = undefined; }
}

export function clearLearningWriteRetry(scope: string): void {
  const state = retries.get(scope);
  if (!state) return;
  clearTimeout(state.timer);
  window.removeEventListener('online', state.wake);
  window.removeEventListener('pagehide', state.wake);
  retries.delete(scope);
}

/** Recovery belongs to the durable queue, so a failed leave-page flush still
 * retries after its component unmounts. Permanent errors retain the records. */
export function scheduleLearningWriteRetry(scope: string, error: unknown, retry: () => Promise<void>): void {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  const transient = Boolean(error && typeof error === 'object' && 'retryable' in error && error.retryable === true)
    || error instanceof TypeError || error instanceof Error && error.name === 'NetworkError'
    || typeof status === 'number' && [408, 425, 429, 500, 502, 503, 504].includes(status);
  if (!transient || typeof status === 'number' && [401, 403, 409].includes(status)
    || typeof window === 'undefined') { clearLearningWriteRetry(scope); return; }
  const retryAfter = error && typeof error === 'object' && 'retryAfterMs' in error && typeof error.retryAfterMs === 'number'
    && Number.isFinite(error.retryAfterMs) ? Math.max(0, error.retryAfterMs) : 0;
  let state = retries.get(scope);
  if (!state) {
    const created: RetryState = {
      attempt: 0, serverRetryAt: 0, retry,
      wake: () => {
        const remaining = created.serverRetryAt - Date.now();
        if (remaining > 0) {
          clearTimeout(created.timer);
          created.timer = setTimeout(created.wake, Math.min(remaining, 2_147_483_647));
          return;
        }
        void created.retry().catch(() => undefined);
      },
    };
    state = created;
    retries.set(scope, state);
    window.addEventListener('online', state.wake);
    window.addEventListener('pagehide', state.wake);
  }
  state.retry = retry;
  state.serverRetryAt = Date.now() + retryAfter;
  const ceiling = Math.min(1_000 * 2 ** state.attempt, 15_000);
  state.attempt = Math.min(state.attempt + 1, 4);
  // An offline hint does not establish that the campus server is unreachable.
  // Keep durable writes moving with sparse real sends; online/pagehide can
  // accelerate recovery, but neither can bypass the server's Retry-After.
  const backoff = navigator.onLine === false ? 15_000 + Math.random() * 5_000
    : ceiling * (0.75 + Math.random() * 0.25);
  const delay = Math.max(retryAfter, backoff);
  clearTimeout(state.timer);
  state.timer = setTimeout(state.wake, Math.min(delay, 2_147_483_647));
}

function prefix(scope: string): string { return `${PREFIX}${encodeURIComponent(scope)}:`; }

/** Discover legacy scopes without moving or deleting their durable entries. */
export function learningWriteScopes(): string[] {
  const scopes = new Set<string>();
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(PREFIX)) continue;
    const end = key.indexOf(':', PREFIX.length);
    if (end < 0) continue;
    try { scopes.add(decodeURIComponent(key.slice(PREFIX.length, end))); }
    catch { /* An unrelated malformed key is retained, never sent or deleted. */ }
  }
  return [...scopes];
}

/** An ACK owns only the exact persisted snapshot that was sent. */
export function acknowledgeLearningWrites<T>(scope: string, entries: OutboxEntry<T>[]): void {
  for (const entry of entries) {
    const key = `${prefix(scope)}${entry.id}`;
    if (localStorage.getItem(key) === JSON.stringify(entry)) localStorage.removeItem(key);
  }
}

/** Each item has its own key, so another tab cannot overwrite the queue. */
export function enqueueLearningWrite<T>(scope: string, value: T, id = browserRandomUUID()): OutboxEntry<T> {
  const latest = readLearningWrites<T>(scope).at(-1)?.createdAt ?? 0;
  const entry = { id, createdAt: Math.max(Date.now(), latest + 1), value };
  localStorage.setItem(`${prefix(scope)}${id}`, JSON.stringify(entry));
  return entry;
}

export function readLearningWrites<T>(scope: string): OutboxEntry<T>[] {
  const entries: OutboxEntry<T>[] = [];
  const start = prefix(scope);
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(start)) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    const entry = JSON.parse(raw) as OutboxEntry<T>;
    if (!entry.id || !Number.isFinite(entry.createdAt) || !('value' in entry)) {
      throw new Error('本地学习记录无法读取，请保留此浏览器并联系教师。');
    }
    entries.push(entry);
  }
  return entries.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/** Remove only acknowledged items. Failed/unmounted/reloaded requests remain durable. */
export function drainLearningWrites<T>(scope: string, send: (value: T, id: string) => Promise<void>): Promise<void> {
  return drainLearningWriteBatches<T>(scope, async (values, ids) => send(values[0], ids[0]), 1);
}

export function drainLearningWriteBatches<T>(scope: string, send: (values: T[], ids: string[]) => Promise<void>, batchSize = 20): Promise<void> {
  const cooldown = learningWriteRetryError(scope);
  if (cooldown) return Promise.reject(cooldown);
  pauseLearningWriteRetry(scope);
  const existing = drains.get(scope);
  if (existing) return existing;
  let drain!: Promise<void>;
  // eslint-disable-next-line prefer-const -- The deferred finally callback references this initialized flight.
  drain = (async () => {
    // Register the flight before calling user code, including synchronous
    // send callbacks that enqueue or request another drain.
    await Promise.resolve();
    try {
      // Re-read after every acknowledgement to include writes made during send.
      for (;;) {
        const entries = readLearningWrites<T>(scope).slice(0, batchSize);
        if (!entries.length) { clearLearningWriteRetry(scope); return; }
        await send(entries.map((entry) => entry.value), entries.map((entry) => entry.id));
        acknowledgeLearningWrites(scope, entries);
      }
    } catch (error) {
      scheduleLearningWriteRetry(scope, error, () => drainLearningWriteBatches(scope, send, batchSize));
      throw error;
    } finally {
      // An enqueue in a completion callback must start a fresh flight rather
      // than join a completed promise waiting for an external finally handler.
      if (drains.get(scope) === drain) drains.delete(scope);
    }
  })();
  drains.set(scope, drain);
  return drain;
}
