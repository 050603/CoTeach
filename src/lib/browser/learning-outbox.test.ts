import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { drainLearningWriteBatches, drainLearningWrites, enqueueLearningWrite, readLearningWrites } from './learning-outbox';

beforeEach(() => localStorage.clear());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('rejects non-progressing batches and drains v1 snapshots with alternate JSON whitespace', async () => {
  const key = 'openpbl.learning-outbox.v1:legacy:old';
  localStorage.setItem(key, JSON.stringify({ id: 'old', createdAt: 1, value: 'kept' }, null, 2));
  const send = vi.fn(async () => undefined);
  await expect(drainLearningWriteBatches('legacy', send, 0)).rejects.toThrow(RangeError);
  expect(send).not.toHaveBeenCalled();
  await drainLearningWriteBatches('legacy', send);
  expect(send).toHaveBeenCalledWith(['kept'], ['old']);
  expect(localStorage.getItem(key)).toBeNull();
});

it('appends and drains a backlog without enumerating storage for every item or batch', async () => {
  const keys = vi.spyOn(Storage.prototype, 'key');
  for (let index = 0; index < 100; index++) enqueueLearningWrite('backlog', index, String(index));
  expect(keys).not.toHaveBeenCalled();
  const sent: number[] = [];
  await drainLearningWrites<number>('backlog', async value => { sent.push(value); });
  expect(sent).toEqual(Array.from({ length: 100 }, (_, index) => index));
  expect(keys.mock.calls.length).toBeLessThanOrEqual(100);
});

it('re-seeds the scope clock after another tab persists a later event', () => {
  vi.spyOn(Date, 'now').mockReturnValue(100);
  enqueueLearningWrite('foreign-write', 1, 'first');
  const key = 'openpbl.learning-outbox.v1:foreign-write:second';
  const newValue = JSON.stringify({ id: 'second', createdAt: 300, value: 2 });
  localStorage.setItem(key, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  expect(enqueueLearningWrite('foreign-write', 3, 'third').createdAt).toBe(301);
});

it('retains a failed write across a new reader and removes it only after acknowledgement', async () => {
  enqueueLearningWrite('student-a:course-a', { completed: ['scene-1'] }, 'stable-id');
  await expect(drainLearningWrites('student-a:course-a', async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  expect(readLearningWrites('student-a:course-a')).toMatchObject([{ id: 'stable-id', value: { completed: ['scene-1'] } }]);
  const send = vi.fn(async () => undefined);
  await drainLearningWrites('student-a:course-a', send);
  expect(send).toHaveBeenCalledWith({ completed: ['scene-1'] }, 'stable-id');
  expect(readLearningWrites('student-a:course-a')).toEqual([]);
});

it('serializes writes made during a pending acknowledgement without deleting the new item', async () => {
  enqueueLearningWrite('queue', 1, 'z');
  let release!: () => void;
  const sent: number[] = [];
  const drain = drainLearningWrites<number>('queue', async (value) => {
    sent.push(value);
    if (value === 1) await new Promise<void>((resolve) => { release = resolve; });
  });
  enqueueLearningWrite('queue', 2, 'a');
  expect(drainLearningWrites('queue', vi.fn())).toBe(drain);
  await Promise.resolve();
  release();
  await drain;
  expect(sent).toEqual([1, 2]);
});

it('does not delete a newer snapshot under the sent identity when the earlier ACK arrives', async () => {
  enqueueLearningWrite('queue', 1, 'same-id');
  let release!: () => void;
  const send = vi.fn(async (value: number) => {
    if (value === 1) await new Promise<void>(resolve => { release = resolve; });
    else throw new Error('newer value not acknowledged');
  });
  const drain = drainLearningWrites('queue', send);
  await Promise.resolve();
  enqueueLearningWrite('queue', 2, 'same-id');
  release();
  await expect(drain).rejects.toThrow('newer value not acknowledged');
  expect(send.mock.calls).toEqual([[1, 'same-id'], [2, 'same-id']]);
  expect(readLearningWrites('queue')).toMatchObject([{ id: 'same-id', value: 2 }]);
});

it('shares a flight with synchronous send reentry and drains a completion-time append', async () => {
  enqueueLearningWrite('queue', 1, 'first');
  let reentered!: Promise<void>;
  const duplicate = vi.fn();
  const send = vi.fn(async () => { reentered = drainLearningWrites('queue', duplicate); });
  const first = drainLearningWrites('queue', send);
  await first;
  expect(reentered).toBe(first);
  expect(send).toHaveBeenCalledTimes(1);
  expect(duplicate).not.toHaveBeenCalled();
  const next = first.then(async () => {
    enqueueLearningWrite('queue', 2, 'second');
    await drainLearningWrites('queue', duplicate);
  });
  await next;
  expect(duplicate).toHaveBeenCalledWith(2, 'second');
  expect(readLearningWrites('queue')).toEqual([]);
});

it('isolates learners and courses and surfaces storage failures', () => {
  enqueueLearningWrite('student-a:course-a', 1);
  enqueueLearningWrite('student-b:course-a', 2);
  enqueueLearningWrite('student-a:course-b', 3);
  expect(readLearningWrites('student-a:course-a').map((item) => item.value)).toEqual([1]);
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  expect(() => enqueueLearningWrite('student-a:course-a', 4)).toThrow('quota');
  storage.mockRestore();
});

it('passes the same durable identity to old queue payloads after a lost acknowledgement', async () => {
  enqueueLearningWrite('legacy-progress', { completedScenes: ['a'] }, 'old-persisted-id');
  const requests: unknown[] = [];
  await expect(drainLearningWrites('legacy-progress', async (body, id) => { requests.push({ body, requestId: id }); throw new Error('lost ACK'); })).rejects.toThrow('lost ACK');
  await drainLearningWrites('legacy-progress', async (body, id) => { requests.push({ body, requestId: id }); });
  expect(requests[1]).toEqual(requests[0]);
});


it.each([401, 403, 409])('wakes a retained offline-hint write and stops permanently after HTTP %i', async status => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(1);
  let online = false;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  enqueueLearningWrite('offline-progress', { currentSceneIndex: 2 }, 'persisted-request');
  const send = vi.fn().mockRejectedValueOnce(new TypeError('offline'))
    .mockRejectedValueOnce(Object.assign(new Error('authorization revoked'), { status, retryable: true }))
    .mockResolvedValue(undefined);
  await expect(drainLearningWrites('offline-progress', send)).rejects.toThrow('offline');
  await vi.advanceTimersByTimeAsync(19_999);
  expect(send).toHaveBeenCalledTimes(1);
  online = true; window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(send.mock.calls).toEqual(Array(2).fill([{ currentSceneIndex: 2 }, 'persisted-request']));
  expect(readLearningWrites('offline-progress')).toHaveLength(1);
  window.dispatchEvent(new Event('pagehide')); window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledTimes(2);
  await drainLearningWrites('offline-progress', send);
  expect(readLearningWrites('offline-progress')).toEqual([]);
});

it('automatically acknowledges a campus write while the browser continuously reports offline', async () => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  enqueueLearningWrite('campus-progress', { currentSceneIndex: 3 }, 'campus-request');
  const send = vi.fn().mockRejectedValueOnce(new TypeError('server restarting')).mockResolvedValue(undefined);
  await expect(drainLearningWrites('campus-progress', send)).rejects.toThrow('server restarting');
  await vi.advanceTimersByTimeAsync(14_999);
  expect(send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(send.mock.calls).toEqual(Array(2).fill([{ currentSceneIndex: 3 }, 'campus-request']));
  expect(readLearningWrites('campus-progress')).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('uses bounded low-frequency retries during real network failures without a busy loop', async () => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(1);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  enqueueLearningWrite('unreachable-campus', 1, 'stable');
  const send = vi.fn().mockRejectedValue(new TypeError('network unreachable'));
  await expect(drainLearningWrites('unreachable-campus', send)).rejects.toThrow('network unreachable');
  await vi.advanceTimersByTimeAsync(59_999);
  expect(send).toHaveBeenCalledTimes(3);
  expect(readLearningWrites('unreachable-campus')).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(1);
  send.mockResolvedValue(undefined);
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(4);
  expect(readLearningWrites('unreachable-campus')).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('honors a longer Retry-After even when offline-hint queues receive wake events', async () => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(1);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  enqueueLearningWrite('campus-overload', 1, 'stable');
  const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 503, retryAfterMs: 45_000 }))
    .mockResolvedValue(undefined);
  await expect(drainLearningWrites('campus-overload', send)).rejects.toThrow('busy');
  await vi.advanceTimersByTimeAsync(20_000);
  window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('pagehide'));
  await vi.advanceTimersByTimeAsync(24_999);
  expect(send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(readLearningWrites('campus-overload')).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects active flushes during Retry-After without cancelling recovery or changing retained writes', async () => {
  vi.useFakeTimers();
  enqueueLearningWrite('active-cooldown', { answer: 'original' }, 'stable');
  const original = readLearningWrites('active-cooldown');
  const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 429, retryAfterMs: 30_000 }))
    .mockResolvedValue(undefined);
  await expect(drainLearningWrites('active-cooldown', send)).rejects.toThrow('busy');
  for (let index = 0; index < 5; index++) {
    await vi.advanceTimersByTimeAsync(5_000);
    window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('pagehide'));
    await expect(drainLearningWrites('active-cooldown', send)).rejects.toMatchObject({ status: 429, retryable: true });
    expect(send).toHaveBeenCalledOnce();
    expect(readLearningWrites('active-cooldown')).toEqual(original);
  }
  await vi.advanceTimersByTimeAsync(5_000);
  expect(send.mock.calls).toEqual(Array(2).fill([{ answer: 'original' }, 'stable']));
  expect(readLearningWrites('active-cooldown')).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});
