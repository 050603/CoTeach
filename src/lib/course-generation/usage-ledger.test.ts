import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerationJob, Prisma } from '@prisma/client';
import type { CourseGenerationCallUsage } from './llm-concurrency';

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), update: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock('@/lib/openmaic/logger', () => ({ createLogger: () => ({ warn: mocks.warn }) }));
import { createCourseGenerationUsageRecorder, COURSE_USAGE_STATUS_STEP } from './usage-ledger';
import { contentGenerationJobs, designGenerationJobs } from './job-storage';

let jobId: string, sequence = 0;
let trace: { entries: string[]; state: Record<string, Prisma.JsonValue>; extra: string };
let checkpoints: Map<string, unknown>;
const usage = (callId: string, totalTokens = 100): CourseGenerationCallUsage => ({
  callId, source: 'scene-content', requestFingerprint: `request-${callId}`, pageId: 'page', purpose: 'initial',
  modelId: 'selected-model', provider: 'provider', attempt: 1, transportRetry: false, outcome: 'response',
  totalTokens, usageSource: 'provider', inputTokens: totalTokens / 2, outputTokens: totalTokens / 2,
});
const recorder = (executionId = 'execution', onIncomplete = vi.fn()) =>
  createCourseGenerationUsageRecorder({ jobId, executionId, onIncomplete });
const status = () => checkpoints.get(COURSE_USAGE_STATUS_STEP);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Read-committed snapshots, implicit UPDATE row locks and transaction-scoped
 * advisory locks. The domain read/merge/write still runs in real job-storage. */
function interleavedDatabase(kind: 'COURSE_CONTENT' | 'COURSE_DESIGN', first: 'progress' | 'usage') {
  const now = new Date('2026-11-04T00:00:00Z');
  let row: GenerationJob = { queueTicketId: null, id: jobId, jobType: kind, targetType: 'CLASSROOM_TEMPLATE', targetId: 'synthetic-template',
    status: 'RUNNING', step: 'content', progress: 12, attempt: 0, trace: structuredClone(trace), request: {},
    result: null, qualityReport: null, error: null, startedAt: now, completedAt: null, heartbeatAt: now,
    retryAt: null, createdAt: now, updatedAt: now };
  const firstRead = deferred<void>(), continueFirst = deferred<void>(), contenderReached = deferred<void>();
  const locks = new Map<string, { owner: number; waiting: Array<() => void> }>();
  let nextId = 0;
  mocks.transaction.mockImplementation(async (operation, options) => {
    const owner = ++nextId, actor = options?.timeout === 2_000 ? 'usage' : 'progress';
    const held = new Set<string>(), receipts = new Map<string, unknown>();
    let written: Partial<GenerationJob> = {};
    const acquire = async (key: string) => {
      if (held.has(key)) return;
      const current = locks.get(key);
      if (current) {
        if (actor !== first) contenderReached.resolve();
        await new Promise<void>((done) => current.waiting.push(() => { current.owner = owner; done(); }));
      } else locks.set(key, { owner, waiting: [] });
      held.add(key);
    };
    const read = async () => {
      const snapshot = structuredClone({ ...row, ...written });
      if (actor === first) { firstRead.resolve(); await continueFirst.promise; }
      else contenderReached.resolve();
      return snapshot;
    };
    const receipt = (step: string) => receipts.has(step) ? receipts.get(step) : checkpoints.get(step);
    try {
      const result = await operation({
        $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
          const sql = parts.join('?');
          if (!sql.includes('pg_advisory_xact_lock')) return 0;
          // Evaluate the two production lock forms against this stored row.
          const key = sql.includes('"jobType"') ? `generation-jobs:${row.jobType}` : values[0];
          if (typeof key !== 'string') throw new Error('Unsupported advisory key');
          await acquire(key); return 1;
        },
        $queryRaw: async () => { await acquire(`row:${row.id}`); return [{ id: row.id }]; },
        generationJob: {
          findUnique: read,
          findMany: async ({ where }: { where: { jobType: string } }) => where.jobType === row.jobType ? [await read()] : [],
          update: async ({ data }: { data: Partial<GenerationJob> }) => {
            await acquire(`row:${row.id}`); written = { ...written, ...structuredClone(data) };
            return structuredClone({ ...row, ...written });
          },
        },
        generationCheckpoint: {
          findMany: async () => [...new Map([...checkpoints, ...receipts])].map(([step, state]) => ({ step, state })),
          findUnique: async ({ where }: { where: { jobId_step: { step: string } } }) => {
            const state = receipt(where.jobId_step.step); return state === undefined ? null : { state };
          },
          upsert: async ({ create, update }: { create: { step: string; state: unknown }; update: { state?: unknown } }) => {
            const previous = receipt(create.step);
            const state = previous === undefined ? create.state : update.state === undefined ? previous : update.state;
            receipts.set(create.step, state); return { step: create.step, state };
          },
        },
      });
      row = { ...row, ...written };
      for (const [step, state] of receipts) checkpoints.set(step, state);
      return result;
    } finally {
      for (const key of [...held].reverse()) {
        const lock = locks.get(key)!;
        const next = lock.waiting.shift();
        if (next) next(); else locks.delete(key);
      }
    }
  });
  return { now, firstRead, continueFirst, contenderReached, row: () => row };
}

beforeEach(() => {
  vi.resetAllMocks();
  jobId = `usage-job-${++sequence}`;
  trace = { entries: ['existing-progress'], extra: 'preserved', state: {
    executionId: 'current-execution', version: 7, tokenUsage: 0, tokenUsageCalls: 0, message: '正在生成',
  } };
  checkpoints = new Map();
  mocks.update.mockImplementation(async ({ data }) => { trace = data.trace; return { id: jobId, trace }; });
  mocks.transaction.mockImplementation(async (operation) => {
    const originalCheckpoints = structuredClone(checkpoints), originalTrace = structuredClone(trace);
    try {
      return await operation({
        $executeRaw: vi.fn(), $queryRaw: vi.fn(),
        generationJob: { findUnique: async () => ({ id: jobId, trace }), update: mocks.update },
        generationCheckpoint: {
          findMany: async () => [...checkpoints].map(([step, state]) => ({ step, state })),
          findUnique: async ({ where }: { where: { jobId_step: { step: string } } }) => {
            const state = checkpoints.get(where.jobId_step.step); return state === undefined ? null : { state };
          },
          upsert: async ({ create, update }: { create: { step: string; state: unknown }; update: { state?: unknown } }) => {
            if (!checkpoints.has(create.step)) checkpoints.set(create.step, create.state);
            else if (update.state !== undefined) checkpoints.set(create.step, update.state);
            return { step: create.step, state: checkpoints.get(create.step) };
          },
        },
      });
    } catch (error) { checkpoints = originalCheckpoints; trace = originalTrace; throw error; }
  });
});

describe('durable course usage ledger', () => {
  it.each([
    ['COURSE_CONTENT', 'progress'], ['COURSE_CONTENT', 'usage'],
    ['COURSE_DESIGN', 'progress'], ['COURSE_DESIGN', 'usage'],
  ] as const)('preserves both heartbeat progress and usage when %s starts with %s', async (kind, first) => {
    const db = interleavedDatabase(kind, first);
    const jobs = kind === 'COURSE_CONTENT' ? contentGenerationJobs : designGenerationJobs;
    const progress = () => jobs.update({ where: { id: jobId }, data: { progress: 73, message: '已完成本页',
      lastHeartbeatAt: new Date(db.now.getTime() + 1_000), currentCall: { stage: 'content', status: 'complete' }, trace: ['new-progress'] } });
    const accounting = () => recorder('late-execution').onCallUsage(usage('interleaved', 240));
    const leading = first === 'progress' ? progress() : accounting();
    await db.firstRead.promise;
    const following = first === 'progress' ? accounting() : progress();
    try { await db.contenderReached.promise; }
    finally { db.continueFirst.resolve(); }
    await Promise.all([leading, following]);
    expect(db.row()).toMatchObject({ progress: 73, heartbeatAt: new Date(db.now.getTime() + 1_000),
      trace: { entries: ['new-progress'], state: { message: '已完成本页', tokenUsage: 240, tokenUsageCalls: 1,
        tokenUsageIncomplete: false, currentCall: { stage: 'content', status: 'complete' }, executionId: 'current-execution', version: 7 } } });
    expect(checkpoints.get('model-usage:interleaved')).toMatchObject({ executionId: 'late-execution', totalTokens: 240 });
    expect(status()).toMatchObject({ complete: true });
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent callbacks and includes zero-token refusals as calls', async () => {
    const first = recorder(), second = recorder();
    await Promise.all([first.onCallUsage(usage('a')), second.onCallUsage(usage('a')),
      first.onCallUsage({ ...usage('refusal', 0), outcome: 'failed' })]);
    expect(trace.state).toMatchObject({ tokenUsage: 100, tokenUsageCalls: 2, tokenUsageIncomplete: false });
    expect(checkpoints.get('model-usage:a')).toMatchObject({ requestFingerprint: 'request-a', pageId: 'page',
      purpose: 'initial', executionId: 'execution' });
    expect(status()).toMatchObject({ complete: true, scope: 'job-cumulative', pendingCalls: [] });
  });
  it('accounts for a late old execution without replacing current execution or teaching progress', async () => {
    const original = structuredClone(trace);
    await recorder('old-execution').onCallUsage(usage('late', 240));
    expect(trace).toEqual({ ...original, state: { ...original.state, tokenUsage: 240, tokenUsageCalls: 1, tokenUsageIncomplete: false } });
    expect(mocks.update.mock.calls[0]![0].data).toEqual({ trace });
    expect(checkpoints.get('model-usage:late')).toMatchObject({ executionId: 'old-execution' });
  });
  it('retries a transient DB failure and transaction rollback without double counting', async () => {
    mocks.transaction.mockRejectedValueOnce(new Error('temporary connection loss'));
    mocks.update.mockRejectedValueOnce(new Error('commit unavailable'));
    const current = recorder();
    await expect(current.onCallUsage(usage('a'))).resolves.toBeUndefined();
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
    expect(trace.state).toMatchObject({ tokenUsage: 100, tokenUsageCalls: 1 });
    expect(current.isIncomplete()).toBe(false);
  });
  it('is idempotent when the commit succeeded but its acknowledgement was lost', async () => {
    const operation = mocks.transaction.getMockImplementation()!;
    mocks.transaction.mockImplementationOnce(async (...args) => {
      await operation(...args);
      throw new Error('connection lost after commit');
    });
    await recorder().onCallUsage(usage('committed', 80));
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(trace.state).toMatchObject({ tokenUsage: 80, tokenUsageCalls: 1 });
    expect(status()).toMatchObject({ complete: true });
  });
  it('keeps memory and reports a complete DB outage, then flushes it on a later recorder callback', async () => {
    const operation = mocks.transaction.getMockImplementation()!;
    mocks.transaction.mockRejectedValue(new Error('database offline'));
    const onIncomplete = vi.fn(), current = recorder('old-execution', onIncomplete);
    await expect(current.onCallUsage(usage('unpersisted', 300))).resolves.toBeUndefined();
    expect(mocks.transaction).toHaveBeenCalledTimes(4); // Three bounded attempts plus one status attempt.
    expect(checkpoints.size).toBe(0);
    expect(current.isIncomplete()).toBe(true);
    expect(onIncomplete).toHaveBeenCalledWith(expect.objectContaining({ complete: false,
      pendingCalls: [expect.objectContaining({ callId: 'unpersisted', totalTokens: 300 })] }));
    expect(mocks.warn).toHaveBeenCalled();
    mocks.transaction.mockImplementation(operation);
    await recorder('new-execution').onCallUsage(usage('new', 70));
    expect(trace.state).toMatchObject({ tokenUsage: 370, tokenUsageCalls: 2 });
    expect(checkpoints.get('model-usage:unpersisted')).toMatchObject({ executionId: 'old-execution' });
    expect(status()).toMatchObject({ complete: true, pendingCalls: [] });
  });
  it('persists an incomplete outbox when accounting fails and replays it after memory loss', async () => {
    const onIncomplete = vi.fn();
    for (let attempt = 0; attempt < 3; attempt++) mocks.update.mockRejectedValueOnce(new Error('aggregate unavailable'));
    await recorder('execution', onIncomplete).onCallUsage(usage('pending'));
    expect(checkpoints.has('model-usage:pending')).toBe(false);
    expect(status()).toMatchObject({ complete: false, pendingCalls: [expect.objectContaining({ callId: 'pending' })] });
    expect(trace.state.tokenUsageIncomplete).toBe(true);
    const persisted = structuredClone(status());
    // A distinct job buffer models restarting with only the durable outbox.
    jobId = `restarted-${++sequence}`;
    checkpoints = new Map([[COURSE_USAGE_STATUS_STEP, persisted]]);
    mocks.update.mockImplementation(async ({ data }) => { trace = data.trace; });
    await recorder().flush();
    expect(trace.state).toMatchObject({ tokenUsage: 100, tokenUsageCalls: 1, tokenUsageIncomplete: false });
    expect(status()).toMatchObject({ complete: true, pendingCalls: [] });
  });
  it('rejects conflicting payloads for a stored callId, preserves the first and marks incomplete', async () => {
    const onIncomplete = vi.fn().mockRejectedValue(new Error('observer failed'));
    const current = recorder('execution', onIncomplete);
    await current.onCallUsage(usage('same', 100));
    await expect(current.onCallUsage({ ...usage('same', 800), purpose: 'repair' })).resolves.toBeUndefined();
    expect(checkpoints.get('model-usage:same')).toMatchObject({ totalTokens: 100, purpose: 'initial' });
    expect(trace.state).toMatchObject({ tokenUsage: 100, tokenUsageCalls: 1 });
    expect(status()).toMatchObject({ complete: false, conflictingCallIds: ['same'] });
    expect(trace.state.tokenUsageIncomplete).toBe(true);
    expect(current.isIncomplete()).toBe(true);
    expect(onIncomplete).toHaveBeenCalledOnce();
  });
  it('also rejects conflicts while the first call remains in memory', async () => {
    const operation = mocks.transaction.getMockImplementation()!;
    mocks.transaction.mockRejectedValue(new Error('database offline'));
    const current = recorder();
    await current.onCallUsage(usage('same', 100));
    mocks.transaction.mockImplementation(operation);
    await current.onCallUsage(usage('same', 900));
    expect(checkpoints.get('model-usage:same')).toMatchObject({ totalTokens: 100 });
    expect(status()).toMatchObject({ complete: false, conflictingCallIds: ['same'] });
  });
  it('reuses legacy call rows, rebuilds cumulative totals after requeue, and preserves unexplained gaps as incomplete', async () => {
    checkpoints.set('model-usage:old', usage('old', 250));
    await recorder().onCallUsage(usage('old', 250));
    expect(trace.state).toMatchObject({ tokenUsage: 250, tokenUsageCalls: 1 });
    expect(status()).toMatchObject({ complete: true });
    checkpoints.delete(COURSE_USAGE_STATUS_STEP);
    trace.state.tokenUsage = 500;
    trace.state.tokenUsageCalls = 3;
    await recorder().onCallUsage(usage('new', 40));
    expect(trace.state).toMatchObject({ tokenUsage: 290, tokenUsageCalls: 2 });
    expect(status()).toMatchObject({ complete: false, legacyUnattributedTokens: 250, legacyUnattributedCalls: 2 });
  });
});
