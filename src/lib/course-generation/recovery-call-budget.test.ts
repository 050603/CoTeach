import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithGenerationExecution } from './execution-context';
const mocks = vi.hoisted(() => ({ rows: [] as Array<{ jobId: string; step: string; state: unknown }>,
  executionId: 'execution', chain: Promise.resolve(), creates: 0 }));
vi.mock('@/lib/db/client', () => ({ prisma: {} }));
vi.mock('@/lib/db/transaction-retry', () => ({ runMutationTransaction: (work: (tx: unknown) => Promise<unknown>) => {
  const result = mocks.chain.then(() => work({
    $queryRaw: vi.fn(), generationJob: { findUnique: async () => ({ status: 'RUNNING', trace: { state: { executionId: mocks.executionId } } }) },
    generationCheckpoint: {
      findMany: async () => mocks.rows.map(({ step }) => ({ step })),
      create: async ({ data }: { data: (typeof mocks.rows)[number] }) => { mocks.creates++; mocks.rows.push(data); return data; },
    },
  }));
  mocks.chain = result.then(() => undefined, () => undefined); return result;
} }));
import { reserveRecoveryContentCall } from './recovery-call-budget';

function execution(work: () => Promise<unknown>) {
  return runWithGenerationExecution({ jobId: 'job', courseId: 'course', executionId: 'execution', recovery: {
    cycleId: 'cycle', requestId: 'recover-1', strategy: 'targeted-repair', artifactId: 'page', stage: 'content',
    originalJobVersion: 3, failureDetail: 'invalid diagram', automatic: false,
  } }, work);
}

describe('paid local recovery call budget', () => {
  beforeEach(() => { mocks.rows = []; mocks.creates = 0; mocks.executionId = 'execution'; mocks.chain = Promise.resolve(); });
  it('atomically permits two new requests under concurrent source/page/repair authoring', async () => {
    const result = await execution(() => Promise.allSettled([0, 1, 2].map((index) => reserveRecoveryContentCall('scene-content',
      { pageId: 'page', purpose: String(index), requestFingerprint: String(index) }, 'system', 'original source', 1))));
    expect((result as PromiseSettledResult<void>[]).filter((row) => row.status === 'fulfilled')).toHaveLength(2);
    expect(mocks.rows).toHaveLength(2);
    expect((result as PromiseRejectedResult[]).find((row) => row.status === 'rejected')?.reason.code).toBe('GENERATION_RECOVERY_BUDGET_EXHAUSTED');
  });
  it('refuses an unknown started request after restart but preserves the explicit refusal transport allowance', async () => {
    const reserve = (attempt: number) => execution(() => reserveRecoveryContentCall('scene-content', { pageId: 'page', requestFingerprint: 'same' }, 'system', 'source', attempt));
    await reserve(1);
    await expect(reserve(1)).rejects.toMatchObject({ code: 'LLM_RETRY_BUDGET_EXHAUSTED' });
    await reserve(2);
    expect(mocks.creates).toBe(1);
  });
  it('cannot reserve after execution ownership changes', async () => {
    mocks.executionId = 'new-owner';
    await expect(execution(() => reserveRecoveryContentCall('scene-content', { pageId: 'page' }, 'system', 'source', 1)))
      .rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect(mocks.creates).toBe(0);
  });
  it('does not charge unrelated fresh work or ordinary generation against recovery', async () => {
    await reserveRecoveryContentCall('scene-content', { pageId: 'page' }, 'system', 'source', 1);
    await execution(() => reserveRecoveryContentCall('scene-content', { pageId: 'healthy-page' }, 'system', 'source', 1));
    expect(mocks.creates).toBe(0);
  });
});
