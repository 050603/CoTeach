import { beforeEach, expect, it, vi } from 'vitest';
import { readClaimedGeneration, settleExpiredCancellations } from './claim-cancellation';
const mocks = vi.hoisted(() => ({ query: vi.fn(), design: vi.fn(), content: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { $queryRaw: mocks.query } }));
vi.mock('./job-storage', () => ({ designGenerationJobs: { updateMany: mocks.design }, contentGenerationJobs: { updateMany: mocks.content } }));
beforeEach(() => vi.clearAllMocks());

it.each(['original', 'replacement'])('settles a cancellation during claim readback only for the %s execution', async executionId => {
  const current = { status: 'running', executionId };
  const jobs = { findUnique: vi.fn(async () => { current.status = 'cancelling'; return null; }),
    updateMany: vi.fn(async ({ where, data }) => {
      if (where.status !== current.status || where.executionId !== current.executionId) return { count: 0 };
      current.status = data.status;
      return { count: 1 };
    }) };
  expect(await readClaimedGeneration(jobs, 'job', 'original')).toBeNull();
  expect(current.status).toBe(executionId === 'original' ? 'cancelled' : 'cancelling');
  expect(jobs.updateMany).toHaveBeenCalledOnce();
});
it('guards the periodic cancellation sweep by execution and lease at write time', async () => {
  const now = new Date();
  mocks.query.mockResolvedValue([{ id: 'a', kind: 'COURSE_DESIGN', executionId: 'old' },
    { id: 'b', kind: 'COURSE_CONTENT', executionId: null }]);
  await settleExpiredCancellations(['busy'], now);
  expect(mocks.query.mock.calls[0][1]).toEqual(['busy']);
  for (const [write, id, executionId] of [[mocks.design, 'a', 'old'], [mocks.content, 'b', null]] as const) {
    expect(write).toHaveBeenCalledExactlyOnceWith({
      where: { id, executionId, status: 'cancelling', OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
      data: expect.objectContaining({ status: 'cancelled', executionId: null }),
    });
  }
});
