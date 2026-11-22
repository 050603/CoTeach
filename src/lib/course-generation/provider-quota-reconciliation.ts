import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { resolveCourseExecutionBudgetOptions } from '@openmaic/lib/generation/course-output-budget';
import { isProviderQuotaAdmissionReleased, providerQuotaAdmissionReleaseName, PROVIDER_QUOTA_RETIREMENT_STEP_PREFIX, sameProviderQuotaReceipt,
  validProviderQuotaReceipt, type ProviderQuotaAdmissionRelease } from './provider-quota-admission';
import type { ProviderQuotaLeaseReceipt } from './shared-provider-quota';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)]));
  return value;
}
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
type Authority = { epoch: string; settingsFingerprint: string; bindingFingerprint: string };
type Checkpoint = NonNullable<ProviderQuotaAdmissionRelease['checkpoint']>;
type Target = { receipt: ProviderQuotaLeaseReceipt; checkpoint: Checkpoint | null; job: {
  status: string; executionId: string | null; version: number | null;
} | null; lifecycle?: { observedAt: number; outcome: string; heartbeatAt: number; retiredAt?: number; templateStatus: string | null } };
const OWNER_STALE_MS = 120_000;
const ABANDONED_QUOTA_GRACE_MS = 3 * 60 * 60_000;
export const RETIRED_COURSE_QUOTA_GRACE_MS = 90_000;
const ACTIVE_JOB_STATUSES = ['RUNNING', 'REVIEW_AVAILABLE', 'PAUSED', 'CANCELLING'];
const TERMINAL_OUTCOMES = ['response', 'rejected', 'not-sent'];
class ProviderQuotaLedgerMismatchError extends Error {}
export type ProviderQuotaRecoveryPlan = { schemaVersion: 1; createdAt: string; authority: Authority; targets: Target[] };
type LockedStore = {
  authority(): Promise<Authority>;
  inspect(receipt: ProviderQuotaLeaseReceipt, includeLifecycle?: boolean): Promise<Target>;
  certificate(receipt: ProviderQuotaLeaseReceipt): Promise<unknown>;
  record(release: ProviderQuotaAdmissionRelease): Promise<void>;
};
type Dependencies = {
  withLock<T>(work: (store: LockedStore) => Promise<T>): Promise<T>;
  release(receipt: ProviderQuotaLeaseReceipt, authority: Authority & { requireUnowned?: boolean }): Promise<void>;
};
function receipts(values: readonly ProviderQuotaLeaseReceipt[]) {
  if (!values.length || values.length > 100 || values.some(value => !validProviderQuotaReceipt(value))
    || new Set(values.map(value => value.leaseId)).size !== values.length) throw new Error('Provide 1–100 distinct exact provider quota receipts');
}
function assertAuthority(actual: Authority, expected: Authority) {
  if (fingerprint(actual) !== fingerprint(expected)) throw new Error('Quota epoch or scheduling configuration changed; prepare a new read-only plan');
}

/** Admission certificates change local capacity. The original paid
 * outcome, attempt count and raw response are independent evidence. */
export function createProviderQuotaReconciliation(dependencies: Dependencies) {
  return {
    async prepare(input: readonly ProviderQuotaLeaseReceipt[]): Promise<ProviderQuotaRecoveryPlan> {
      receipts(input);
      return dependencies.withLock(async store => {
        const authority = await store.authority();
        const targets: Target[] = [];
        for (const receipt of input) {
          if (receipt.epoch !== undefined && receipt.epoch !== authority.epoch) throw new Error('Receipt belongs to another quota epoch');
          targets.push(await store.inspect(receipt));
        }
        return { schemaVersion: 1, createdAt: new Date().toISOString(), authority, targets };
      });
    },
    async execute(plan: ProviderQuotaRecoveryPlan, confirmation: { confirmedStopped: true; reason: string }) {
      if (plan.schemaVersion !== 1 || confirmation.confirmedStopped !== true || !confirmation.reason.trim()) {
        throw new Error('An exact plan and explicit stopped-request confirmation are required');
      }
      receipts(plan.targets.map(target => target.receipt));
      // Commit immutable certificates before deleting occupancy. A crash in
      // between is safely repeatable and cannot resurrect work during bootstrap.
      await dependencies.withLock(async store => {
        assertAuthority(await store.authority(), plan.authority);
        for (const target of plan.targets) {
          const existing = await store.certificate(target.receipt);
          if (existing !== null && existing !== undefined) {
            if (!isProviderQuotaAdmissionReleased(existing, target.receipt)) throw new Error('Conflicting admission release certificate');
            continue;
          }
          const current = await store.inspect(target.receipt);
          if (fingerprint(current) !== fingerprint(target)) throw new Error('Quota checkpoint or job execution changed; no release authorized');
          if (current.job?.status === 'RUNNING') throw new Error('The owning job is running; stop and drain it before confirming release');
          await store.record({ schemaVersion: 1, disposition: 'released-concurrency', receipt: target.receipt,
            checkpoint: target.checkpoint, confirmation: { kind: 'operator-confirmed-stopped',
              at: new Date().toISOString(), reason: confirmation.reason.trim() }, authorityFingerprint: fingerprint(plan.authority) });
        }
      });
      // Serialize each deletion with bootstrap's global epoch lock as well.
      // Bootstrap either precedes the certificate commit or sees the evidence.
      for (const target of plan.targets) await dependencies.withLock(async store => {
        assertAuthority(await store.authority(), plan.authority);
        if (!isProviderQuotaAdmissionReleased(await store.certificate(target.receipt), target.receipt)) throw new Error('Durable release evidence missing');
        await dependencies.release(target.receipt, plan.authority);
      });
      return { released: plan.targets.map(target => target.receipt.leaseId), paidOutcomesChanged: false, retryAuthorized: false };
    },
    async reconcileUnowned(input: readonly ProviderQuotaLeaseReceipt[], now = Date.now()) {
      receipts(input);
      const graceMs = Math.max(ABANDONED_QUOTA_GRACE_MS, resolveCourseExecutionBudgetOptions().maxDurationMs + 60 * 60_000);
      const { authority, releases } = await dependencies.withLock(async store => {
        const authority = await store.authority();
        const releases: ProviderQuotaLeaseReceipt[] = [];
        for (const receipt of input) {
          if (receipt.epoch !== undefined && receipt.epoch !== authority.epoch) continue;
          const existing = await store.certificate(receipt);
          if (isProviderQuotaAdmissionReleased(existing, receipt)) { releases.push(receipt); continue; }
          if (existing != null) continue;
          let target: Target;
          try { target = await store.inspect(receipt, true); }
          catch (error) {
            if (!(error instanceof ProviderQuotaLedgerMismatchError)) throw error;
            console.warn('[generation-quota] Skipped a conflicting course admission ledger entry');
            continue;
          }
          const { checkpoint, job, lifecycle } = target;
          if (!checkpoint || !job || !lifecycle) continue;
          if (TERMINAL_OUTCOMES.includes(lifecycle.outcome)) { releases.push(receipt); continue; }
          if (!['reserved', 'unknown'].includes(lifecycle.outcome)) continue;
          const sameExecution = job.executionId === checkpoint.executionId && ACTIVE_JOB_STATUSES.includes(job.status);
          if (sameExecution && lifecycle.heartbeatAt > now - OWNER_STALE_MS) continue;
          // Explicit course removal has its own durable clock. A late unknown
          // settlement or a later restore must not restart the grace period.
          const retiredAt = sameExecution ? undefined : lifecycle.retiredAt;
          const eligibleAt = retiredAt === undefined ? lifecycle.observedAt + graceMs : retiredAt + RETIRED_COURSE_QUOTA_GRACE_MS;
          if (!(eligibleAt <= now)) continue;
          const reason = retiredAt === undefined ? 'Owning course execution ended, was replaced or lost its lease'
            : 'Course removal retired this execution and its unowned admission grace elapsed';
          await store.record({ schemaVersion: 1, disposition: 'released-concurrency', receipt, checkpoint,
            confirmation: { kind: 'inactive-course-execution', at: new Date(now).toISOString(), reason },
            authorityFingerprint: fingerprint(authority) });
          releases.push(receipt);
        }
        return { authority, releases };
      });
      if (!releases.length) return 0;
      // A separate transaction first commits the certificate so a crash or a
      // Redis restore cannot resurrect the expired admission.
      await dependencies.withLock(async store => {
        assertAuthority(await store.authority(), authority);
        for (const receipt of releases) await dependencies.release(receipt, { ...authority, requireUnowned: true });
      });
      return releases.length;
    },
  };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const selector = { ownerId: null, provider: 'scheduler' } as const;

/** Used by the worker's admission sweep and the explicit operator tool. */
export const providerQuotaReconciliation = createProviderQuotaReconciliation({
  async withLock(work) {
    const { runMutationTransaction } = await import('@/lib/db/transaction-retry');
    return runMutationTransaction(async tx => {
      // Same order as settings activation: settings before epoch/bootstrap.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'provider:course-generation-scheduling:scheduler'}, 0))::text`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'provider:course-generation-quota-epoch:scheduler'}, 0))::text`;
      return work({
        async authority() {
          const epochRow = await tx.providerCredential.findFirst({ where: { ...selector, name: 'course-generation-quota-epoch' }, select: { config: true } });
          const marker = object(epochRow?.config);
          if (marker.schemaVersion !== 1 || typeof marker.epoch !== 'string') throw new Error('Existing quota epoch required');
          const settingsRow = await tx.providerCredential.findFirst({ where: { ...selector, name: 'course-generation-scheduling' }, select: { config: true } });
          const { defaultGenerationSchedulingConfig, generationSchedulingConfigSchema } = await import('./scheduling-config');
          const settings = settingsRow ? generationSchedulingConfigSchema.parse(settingsRow.config) : defaultGenerationSchedulingConfig();
          const { schedulingAccountBindingFingerprint } = await import('./shared-provider-quota');
          const { getRedisClient } = await import('@/lib/redis/client');
          const redis = await getRedisClient();
          if (!redis) throw new Error('Shared quota Redis unavailable');
          const { boundedQuotaEval, PROVIDER_QUOTA_EPOCH_KEY } = await import('./provider-quota-bootstrap');
          const bindingFingerprint = schedulingAccountBindingFingerprint(settings);
          const matches = await boundedQuotaEval(redis, `return redis.call('GET', KEYS[1]) == ARGV[1]
            and redis.call('GET', KEYS[2]) == ARGV[2] and redis.call('EXISTS', KEYS[3]) == 0 and 1 or 0`, {
            keys: [PROVIDER_QUOTA_EPOCH_KEY, 'openpbl:provider-quota:v1:binding-version', 'openpbl:provider-quota:v1:binding-migration'],
            arguments: [marker.epoch, bindingFingerprint],
          });
          if (Number(matches) !== 1) throw new Error('Quota authority unavailable or binding migration pending');
          return { epoch: marker.epoch, settingsFingerprint: fingerprint({ settings, marker }), bindingFingerprint };
        },
        async inspect(receipt, includeLifecycle) {
          const step = `provider-quota:v1:${receipt.leaseId}`;
          const found = await tx.generationCheckpoint.findMany({ where: { step }, select: { id: true, jobId: true } });
          if (found.length > 1) throw new ProviderQuotaLedgerMismatchError('Duplicate receipt ledger identity');
          if (!found.length) return { receipt, checkpoint: null, job: null };
          const row = found[0]!;
          // Follow ordinary checkpoint writers' job-before-checkpoint lock order.
          await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${row.jobId} FOR UPDATE`;
          const locked = await tx.$queryRaw<Array<{ state: Prisma.JsonValue; createdAt: Date }>>`
            SELECT state, "createdAt" FROM "GenerationCheckpoint" WHERE id = ${row.id} FOR UPDATE`;
          const state = object(locked[0]?.state);
          if (!validProviderQuotaReceipt(state.receipt) || !sameProviderQuotaReceipt(state.receipt, receipt)
            || typeof state.executionId !== 'string') throw new ProviderQuotaLedgerMismatchError('Receipt or historical execution identity does not match checkpoint');
          const job = await tx.generationJob.findUniqueOrThrow({ where: { id: row.jobId },
            select: { status: true, trace: true, targetType: true, targetId: true, heartbeatAt: true } });
          const execution = object(object(job.trace).state);
          let lifecycle: Target['lifecycle'];
          if (includeLifecycle && job.targetType === 'CLASSROOM_TEMPLATE') {
            const createdAt = locked[0]!.createdAt.getTime();
            const observedAt = typeof state.at === 'string' ? Date.parse(state.at) : createdAt;
            const outcome = String(state.outcome);
            const template = await tx.classroomTemplate.findUnique({ where: { id: job.targetId }, select: { status: true, updatedAt: true } });
            const templateStatus = template?.status.toUpperCase() ?? null;
            lifecycle = { observedAt: Math.max(createdAt, observedAt || 0), outcome,
              heartbeatAt: job.heartbeatAt?.getTime() ?? 0, templateStatus };
            if (outcome === 'reserved' || outcome === 'unknown') {
              const retirement = await tx.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: row.jobId,
                step: PROVIDER_QUOTA_RETIREMENT_STEP_PREFIX + state.executionId } }, select: { state: true } });
              const explicitAt = object(retirement?.state).retiredAt;
              const retiredAt = typeof explicitAt === 'string' ? Date.parse(explicitAt)
                : templateStatus === 'ARCHIVED' || templateStatus === 'DELETED' ? template?.updatedAt.getTime() : undefined;
              if (retiredAt !== undefined && Number.isFinite(retiredAt) && retiredAt >= createdAt) lifecycle.retiredAt = retiredAt;
            }
          }
          return { receipt, checkpoint: { id: row.id, jobId: row.jobId, executionId: state.executionId, stateFingerprint: fingerprint(state) },
            job: { status: job.status, executionId: typeof execution.executionId === 'string' ? execution.executionId : null,
              version: typeof execution.version === 'number' ? execution.version : null },
            ...(lifecycle ? { lifecycle } : {}) };
        },
        async certificate(receipt) {
          const row = await tx.providerCredential.findFirst({ where: { ...selector, name: providerQuotaAdmissionReleaseName(receipt) }, select: { config: true } });
          return row?.config ?? null;
        },
        async record(release) {
          await tx.providerCredential.create({ data: { ...selector, name: providerQuotaAdmissionReleaseName(release.receipt),
            status: 'INTERNAL', secret: '', config: release as unknown as Prisma.InputJsonValue } });
        },
      });
    });
  },
  async release(receipt, authority) {
    const { releaseProviderQuotaReceipt } = await import('./shared-provider-quota');
    await releaseProviderQuotaReceipt(receipt, authority);
  },
});

/** Bound database work to IDs that currently hold capacity in Redis. */
export async function sweepAbandonedCourseProviderQuota(now = Date.now()): Promise<number> {
  const { readUnownedProviderQuotaAdmissions } = await import('./shared-provider-quota');
  const unowned = await readUnownedProviderQuotaAdmissions();
  if (!unowned.length) return 0;
  const { prisma } = await import('@/lib/db/client');
  let released = 0;
  for (let index = 0; index < unowned.length; index += 100) {
    const byStep = new Map(unowned.slice(index, index + 100).map(({ account, leaseId }) => [`provider-quota:v1:${leaseId}`, account]));
    const rows = await prisma.generationCheckpoint.findMany({ where: { step: { in: [...byStep.keys()] },
      job: { targetType: 'CLASSROOM_TEMPLATE' } }, select: { state: true, step: true } });
    const exact = new Map<string, ProviderQuotaLeaseReceipt>();
    for (const row of rows) {
      const { receipt } = object(row.state);
      if (validProviderQuotaReceipt(receipt) && row.step === `provider-quota:v1:${receipt.leaseId}`
        && byStep.get(row.step) === receipt.account) exact.set(receipt.leaseId, receipt);
    }
    if (exact.size) released += await providerQuotaReconciliation.reconcileUnowned([...exact.values()], now);
  }
  return released;
}
