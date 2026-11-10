import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushAiInteractionEvents, queueAiInteractionEvent } from './ai-event-outbox';
import { readLearningWrites } from './learning-outbox';

beforeEach(() => localStorage.clear());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('replays a decision with the same request id after response loss without losing another learner’s pending event', async () => {
  queueAiInteractionEvent('course:student-a', { courseId: 'course', studentId: 'student-a', eventType: 'decision' });
  queueAiInteractionEvent('course:student-b', { courseId: 'course', studentId: 'student-b', eventType: 'undo' });
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('response lost')).mockImplementation(async (_url, init) => Response.json({ ok: true, event: { ...JSON.parse(init.body), id: 'saved-id' } }));
  vi.stubGlobal('fetch', fetcher);
  await expect(flushAiInteractionEvents('course:student-a')).rejects.toThrow('response lost');
  expect(readLearningWrites('ai-interactions:course:student-a')).toHaveLength(1);
  await flushAiInteractionEvents('course:student-a');
  const requests = fetcher.mock.calls.map(([, init]) => JSON.parse(init.body));
  expect(requests[0].requestId).toBeTruthy();
  expect(Number.isFinite(Date.parse(requests[0].createdAt))).toBe(true);
  expect(requests[1]).toEqual(requests[0]);
  expect(readLearningWrites('ai-interactions:course:student-a')).toEqual([]);
  expect(readLearningWrites('ai-interactions:course:student-b')).toHaveLength(1);
});


it('recovers unavailable and incomplete responses after unmount without clearing an unacknowledged interaction', async () => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(1);
  queueAiInteractionEvent('retry', { courseId: 'course', studentId: 'student', eventType: 'decision' });
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('busy', { status: 503, headers: { 'Retry-After': '2' } }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockImplementation(async (_url, init) => Response.json({ ok: true, event: { ...JSON.parse(init.body), id: 'saved-id' } }));
  vi.stubGlobal('fetch', fetcher);
  await expect(flushAiInteractionEvents('retry')).rejects.toThrow('尚未同步');
  await vi.advanceTimersByTimeAsync(1_999);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(readLearningWrites('ai-interactions:retry')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls.map(([, init]) => init.body)).toEqual(Array(3).fill(fetcher.mock.calls[0][1].body));
  expect(readLearningWrites('ai-interactions:retry')).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});
