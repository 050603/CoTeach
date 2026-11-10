import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAssessmentActionTransport } from './platform-action-events';
import { clearLearningWriteRetry, learningWriteScopes, readLearningWrites } from './learning-outbox';

const scope = { enrollmentId: 'enrollment-a', classroomInstanceId: 'class-a', phase: 'pretest' as const };
const saved = () => learningWriteScopes().flatMap(queue => readLearningWrites(queue));

beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); vi.stubGlobal('fetch', vi.fn()); });
afterEach(() => {
  for (const queue of learningWriteScopes()) clearLearningWriteRetry(queue);
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it('persists before sending and validates the platform idempotency-key receipt', async () => {
  const transport = createAssessmentActionTransport(scope);
  transport.record({ action: 'input', characterCount: 8 });
  expect(saved()).toHaveLength(1);
  const stored = saved()[0];
  expect(stored.value).toMatchObject({ enrollmentId: 'enrollment-a', classroomInstanceId: 'class-a', idempotencyKey: stored.id,
    type: 'assessment-ui-action', metadata: { action: 'input', characterCount: 8, phase: 'pretest' } });
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    const { events } = JSON.parse(String(init?.body));
    expect(_url).toBe('/api/platform/events');
    expect(events[0]).not.toHaveProperty('activityId');
    return Response.json({ acceptedIds: events.map((event: { idempotencyKey: string }) => event.idempotencyKey) });
  });
  await transport.flush();
  expect(saved()).toEqual([]);
});

it('keeps an immutable failed event for replay and isolates a different enrollment', async () => {
  const transport = createAssessmentActionTransport(scope);
  transport.record({ action: 'click' });
  const original = saved();
  vi.mocked(fetch).mockResolvedValue(Response.json({ message: 'forbidden' }, { status: 403 }));
  await expect(transport.flush()).rejects.toMatchObject({ status: 403 });
  expect(saved()).toEqual(original);
  await createAssessmentActionTransport({ ...scope, enrollmentId: 'enrollment-b' }).flush();
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    expect(JSON.parse(String(init?.body)).events).toEqual(original.map(entry => entry.value));
    return Response.json({ acceptedIds: original.map(entry => entry.id) });
  });
  await createAssessmentActionTransport(scope).flush();
  expect(saved()).toEqual([]);
});

it.each([{ acceptedIds: [] }, { acceptedIds: ['wrong'] }, { acceptedIds: ['wrong', 'wrong'] }])('retains records for an inexact receipt %j', async ({ acceptedIds }) => {
  const transport = createAssessmentActionTransport(scope);
  transport.record({ action: 'click' });
  vi.mocked(fetch).mockResolvedValue(Response.json({ acceptedIds }));
  await expect(transport.flush()).rejects.toThrow('回执不完整');
  expect(saved()).toHaveLength(1);
});

it('batches independent posttest actions without a classroom and preserves their phase', async () => {
  const transport = createAssessmentActionTransport({ enrollmentId: 'enrollment-a', activityId: 'activity-a', phase: 'posttest' });
  for (let index = 0; index < 21; index++) transport.record({ action: 'input', characterCount: index });
  const sizes: number[] = [];
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    const { events } = JSON.parse(String(init?.body));
    sizes.push(events.length);
    expect(events[0]).toMatchObject({ activityId: 'activity-a', enrollmentId: 'enrollment-a', metadata: { phase: 'posttest' } });
    expect(events[0]).not.toHaveProperty('classroomInstanceId');
    return Response.json({ acceptedIds: events.map((event: { idempotencyKey: string }) => event.idempotencyKey) });
  });
  await transport.flush();
  expect(sizes).toEqual([20, 1]);
  expect(saved()).toEqual([]);
});

it('preserves Retry-After and the durable original on service failure', async () => {
  const transport = createAssessmentActionTransport(scope);
  transport.record({ action: 'page-leave' });
  vi.mocked(fetch).mockResolvedValue(Response.json({}, { status: 429, headers: { 'Retry-After': '30' } }));
  await expect(transport.flush()).rejects.toMatchObject({ status: 429, retryAfterMs: 30_000 });
  expect(saved()).toHaveLength(1);
});

it('retains an unpersisted event in memory across observer replacement until storage recovers', async () => {
  const transport = createAssessmentActionTransport(scope);
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
  expect(() => transport.record({ action: 'input', characterCount: 3 })).toThrow('请保持页面打开');
  await expect(transport.flush()).rejects.toThrow('请保持页面打开');
  expect(fetch).not.toHaveBeenCalled();
  storage.mockRestore();
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    const { events } = JSON.parse(String(init?.body));
    expect(events).toHaveLength(1);
    expect(events[0].metadata.characterCount).toBe(3);
    return Response.json({ acceptedIds: events.map((event: { idempotencyKey: string }) => event.idempotencyKey) });
  });
  await createAssessmentActionTransport(scope).flush();
  expect(saved()).toEqual([]);
});
