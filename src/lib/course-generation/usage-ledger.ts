import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { createLogger } from '@/lib/openmaic/logger';
import type { CourseGenerationCallUsage } from './llm-concurrency';

const log = createLogger('CourseUsageLedger');
const PREFIX = 'model-usage:';
export const COURSE_USAGE_STATUS_STEP = `${PREFIX}status`;
type Entry = CourseGenerationCallUsage & { executionId: string };
export type CourseUsageStatus = {
  schemaVersion: 1;
  complete: boolean;
  scope: 'job-cumulative';
  pendingCalls: Entry[];
  conflictingCallIds: string[];
  invalidLedgerSteps: string[];
  legacyUnattributedTokens?: number;
  legacyUnattributedCalls?: number;
  lastError?: string;
};
type Buffer = { pending: Map<string, Entry>; conflicts: Set<string>; tail: Promise<void>; incomplete: boolean };
const key = Symbol.for('openpbl.course-usage-ledger.v1');
const shared = globalThis as typeof globalThis & { [key]?: Map<string, Buffer> };
const buffers = shared[key] ??= new Map<string, Buffer>();
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
const validUsage = (value: unknown): value is CourseGenerationCallUsage => {
  const entry = object(value);
  return typeof entry.callId === 'string' && Boolean(entry.callId) && entry.callId !== 'status'
    && typeof entry.source === 'string' && typeof entry.totalTokens === 'number'
    && Number.isFinite(entry.totalTokens) && entry.totalTokens >= 0;
};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, item]) => [name, canonical(item)]));
  return value;
}
function equalUsage(stored: unknown, entry: Entry): boolean {
  const previous = object(stored);
  // Old ledger rows predate execution attribution; retain them when the usage
  // itself matches. New rows keep their original execution identity too.
  const next = previous.executionId === undefined ? { ...entry, executionId: undefined } : entry;
  return JSON.stringify(canonical(previous)) === JSON.stringify(canonical(next));
}
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const stringList = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Job storage takes this kind lock exclusively before reading progress. Usage
 * writers can share it because they lock their individual job row before
 * reading trace. This preserves lock order and prevents stale envelope writes. */
async function transact<T>(jobId: string, operation: (tx: Prisma.TransactionClient, trace: Record<string, unknown>) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '250ms'`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('generation-jobs:' || "jobType"::text, 0))
      FROM "GenerationJob" WHERE id = ${jobId}`;
    await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${jobId} FOR UPDATE`;
    const job = await tx.generationJob.findUnique({ where: { id: jobId }, select: { trace: true } });
    if (!job) throw new Error('Usage ledger job no longer exists');
    return operation(tx, object(job.trace));
  }, { maxWait: 500, timeout: 2_000 });
}

/** Usage is a job-cumulative accounting fact, including late responses from
 * an older execution. It never changes execution/status/version/course data. */
export function createCourseGenerationUsageRecorder(options: {
  jobId: string;
  executionId: string;
  onIncomplete?: (status: CourseUsageStatus) => Promise<void> | void;
}) {
  let buffer = buffers.get(options.jobId) ?? { pending: new Map<string, Entry>(), conflicts: new Set<string>(),
    tail: Promise.resolve(), incomplete: false };
  buffers.set(options.jobId, buffer);
  const notifyIncomplete = async (status: CourseUsageStatus) => {
    buffer.incomplete = true;
    log.warn('Course usage statistics incomplete', { jobId: options.jobId,
      pendingCallIds: status.pendingCalls.map((entry) => entry.callId), conflictingCallIds: status.conflictingCallIds,
      invalidLedgerSteps: status.invalidLedgerSteps, reason: status.lastError });
    try { await options.onIncomplete?.(status); }
    catch (error) { log.warn('Usage incomplete observer failed', error); }
  };
  const persist = async (): Promise<CourseUsageStatus> => transact(options.jobId, async (tx, trace) => {
    const rows = await tx.generationCheckpoint.findMany({ where: { jobId: options.jobId, step: { startsWith: PREFIX } } });
    const previous = object(rows.find((row) => row.step === COURSE_USAGE_STATUS_STEP)?.state);
    const ledger = new Map(rows.filter((row) => row.step !== COURSE_USAGE_STATUS_STEP).map((row) => [row.step, row.state]));
    const historical = [...ledger.values()].flatMap((value) => validUsage(value) ? [value] : []);
    const state = object(trace.state);
    const legacyUnattributedTokens = previous.legacyUnattributedTokens === undefined
      ? Math.max(0, count(state.tokenUsage) - historical.reduce((sum, entry) => sum + entry.totalTokens, 0))
      : count(previous.legacyUnattributedTokens);
    const legacyUnattributedCalls = previous.legacyUnattributedCalls === undefined
      ? Math.max(0, count(state.tokenUsageCalls) - historical.length) : count(previous.legacyUnattributedCalls);
    const conflicts = new Set([...stringList(previous.conflictingCallIds), ...buffer.conflicts]);
    const pending = [...(Array.isArray(previous.pendingCalls) ? previous.pendingCalls.filter(validUsage) : []), ...buffer.pending.values()];
    for (const entry of pending) {
      const step = `${PREFIX}${entry.callId}`;
      const stored = ledger.get(step);
      if (stored !== undefined) {
        if (!equalUsage(stored, entry as Entry)) conflicts.add(entry.callId);
        continue;
      }
      const row = await tx.generationCheckpoint.upsert({ where: { jobId_step: { jobId: options.jobId, step } },
        create: { jobId: options.jobId, step, state: json(entry) }, update: {} });
      ledger.set(step, row.state);
      if (!equalUsage(row.state, entry as Entry)) conflicts.add(entry.callId);
    }
    const valid = [...ledger].flatMap(([step, value]) => validUsage(value) && step === `${PREFIX}${value.callId}` ? [value] : []);
    const validSteps = new Set(valid.map((entry) => `${PREFIX}${entry.callId}`));
    const invalidLedgerSteps = [...ledger.keys()].filter((step) => !validSteps.has(step));
    // Do not add an unexplained old aggregate delta: a late missing ledger
    // entry might represent that same cost. Keep the gap visible separately.
    const totalTokens = valid.reduce((sum, entry) => sum + entry.totalTokens, 0);
    const status: CourseUsageStatus = { schemaVersion: 1, scope: 'job-cumulative', pendingCalls: [],
      complete: !conflicts.size && !invalidLedgerSteps.length && !legacyUnattributedTokens && !legacyUnattributedCalls,
      conflictingCallIds: [...conflicts], invalidLedgerSteps, legacyUnattributedTokens, legacyUnattributedCalls };
    await tx.generationCheckpoint.upsert({ where: { jobId_step: { jobId: options.jobId, step: COURSE_USAGE_STATUS_STEP } },
      create: { jobId: options.jobId, step: COURSE_USAGE_STATUS_STEP, state: json(status) }, update: { state: json(status) } });
    await tx.generationJob.update({ where: { id: options.jobId }, data: {
      trace: json({ ...trace, state: { ...state, tokenUsage: totalTokens, tokenUsageCalls: valid.length,
        tokenUsageIncomplete: !status.complete } }),
    } });
    return status;
  });
  const flushPending = async () => {
    let failure: unknown;
    // Three DB attempts, with no nested mutation-retry or provider retry loop.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const status = await persist();
        buffer.pending.clear();
        buffer.conflicts.clear();
        buffer.incomplete = !status.complete;
        if (!status.complete) await notifyIncomplete(status);
        return;
      } catch (error) { failure = error; }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt ? 150 : 50));
    }
    const status: CourseUsageStatus = { schemaVersion: 1, scope: 'job-cumulative', complete: false,
      pendingCalls: [...buffer.pending.values()], conflictingCallIds: [...buffer.conflicts], invalidLedgerSteps: [],
      lastError: failure instanceof Error ? failure.message : String(failure) };
    // Best effort durable outbox. If the whole DB is unavailable, keep the
    // memory buffer for the next callback/flush and explicitly report the gap.
    try {
      await transact(options.jobId, async (tx, trace) => {
        const row = await tx.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: options.jobId, step: COURSE_USAGE_STATUS_STEP } } });
        const previous = object(row?.state);
        const pending = new Map<string, Entry>();
        const conflicts = new Set([...stringList(previous.conflictingCallIds), ...status.conflictingCallIds]);
        for (const entry of [...(Array.isArray(previous.pendingCalls) ? previous.pendingCalls.filter(validUsage) : []), ...status.pendingCalls]) {
          const existing = pending.get(entry.callId);
          if (existing && !equalUsage(existing, entry as Entry)) conflicts.add(entry.callId);
          else if (!existing) pending.set(entry.callId, entry as Entry);
        }
        const value = json({ ...previous, ...status, pendingCalls: [...pending.values()],
          conflictingCallIds: [...conflicts],
          invalidLedgerSteps: stringList(previous.invalidLedgerSteps) });
        await tx.generationCheckpoint.upsert({ where: { jobId_step: { jobId: options.jobId, step: COURSE_USAGE_STATUS_STEP } },
          create: { jobId: options.jobId, step: COURSE_USAGE_STATUS_STEP, state: value }, update: { state: value } });
        await tx.generationJob.update({ where: { id: options.jobId }, data: {
          trace: json({ ...trace, state: { ...object(trace.state), tokenUsageIncomplete: true } }),
        } });
      });
    } catch (error) { log.warn('Could not persist incomplete usage marker; retaining memory buffer', { jobId: options.jobId, error }); }
    await notifyIncomplete(status);
  };
  const enqueue = (operation: () => Promise<void>) => {
    // Completed jobs do not accumulate forever in the process registry. A
    // later callback joins any recorder currently flushing that same job.
    buffer = buffers.get(options.jobId) ?? buffer;
    buffers.set(options.jobId, buffer);
    const activeBuffer = buffer;
    const next = buffer.tail.then(operation);
    buffer.tail = next.catch((error) => { buffer.incomplete = true; log.warn('Usage recorder failed without interrupting model output', error); });
    const settled = buffer.tail;
    void settled.then(() => {
      if (activeBuffer.tail === settled && !activeBuffer.pending.size && !activeBuffer.conflicts.size
        && buffers.get(options.jobId) === activeBuffer) buffers.delete(options.jobId);
    });
    return buffer.tail;
  };
  return {
    onCallUsage: (usage: CourseGenerationCallUsage): Promise<void> => enqueue(async () => {
      const entry: Entry = { ...usage, executionId: options.executionId };
      const previous = buffer.pending.get(entry.callId);
      if (!validUsage(entry) || previous && !equalUsage(previous, entry)) buffer.conflicts.add(entry.callId);
      else if (!previous) buffer.pending.set(entry.callId, entry);
      await flushPending();
    }),
    flush: (): Promise<void> => enqueue(flushPending),
    isIncomplete: () => buffer.incomplete,
  };
}
