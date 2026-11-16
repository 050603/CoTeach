import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { isProviderQuotaAdmissionReleased, providerQuotaAdmissionReleaseName, sameProviderQuotaReceipt,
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
} | null };
export type ProviderQuotaRecoveryPlan = { schemaVersion: 1; createdAt: string; authority: Authority; targets: Target[] };
type LockedStore = {
  authority(): Promise<Authority>;
  inspect(receipt: ProviderQuotaLeaseReceipt): Promise<Target>;
  certificate(receipt: ProviderQuotaLeaseReceipt): Promise<unknown>;
  record(release: ProviderQuotaAdmissionRelease): Promise<void>;
};
type Dependencies = {
  withLock<T>(work: (store: LockedStore) => Promise<T>): Promise<T>;
  release(receipt: ProviderQuotaLeaseReceipt, authority: Authority): Promise<void>;
};
function receipts(values: readonly ProviderQuotaLeaseReceipt[]) {
  if (!values.length || values.length > 100 || values.some(value => !validProviderQuotaReceipt(value))
    || new Set(values.map(value => value.leaseId)).size !== values.length) throw new Error('Provide 1–100 distinct exact provider quota receipts');
}
function assertAuthority(actual: Authority, expected: Authority) {
  if (fingerprint(actual) !== fingerprint(expected)) throw new Error('Quota epoch or scheduling configuration changed; prepare a new read-only plan');
}

/** Explicit operator confirmation is the authority for UNKNOWN remote work.
 * Neither local promise settlement, expired leases nor elapsed time qualify.
 * The original paid outcome/attempt/raw response is never changed here. */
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
  };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const selector = { ownerId: null, provider: 'scheduler' } as const;

/** Production operator entry: never called by authoring or automatic retry. */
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
        async inspect(receipt) {
          const step = `provider-quota:v1:${receipt.leaseId}`;
          const found = await tx.generationCheckpoint.findMany({ where: { step }, select: { id: true, jobId: true } });
          if (found.length > 1) throw new Error('Duplicate receipt ledger identity');
          if (!found.length) return { receipt, checkpoint: null, job: null };
          const row = found[0]!;
          // Follow ordinary checkpoint writers' job-before-checkpoint lock order.
          await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${row.jobId} FOR UPDATE`;
          const locked = await tx.$queryRaw<Array<{ state: Prisma.JsonValue }>>`SELECT state FROM "GenerationCheckpoint" WHERE id = ${row.id} FOR UPDATE`;
          const state = object(locked[0]?.state);
          if (!validProviderQuotaReceipt(state.receipt) || !sameProviderQuotaReceipt(state.receipt, receipt)
            || typeof state.executionId !== 'string') throw new Error('Receipt or historical execution identity does not match checkpoint');
          const job = await tx.generationJob.findUniqueOrThrow({ where: { id: row.jobId }, select: { status: true, trace: true } });
          const execution = object(object(job.trace).state);
          return { receipt, checkpoint: { id: row.id, jobId: row.jobId, executionId: state.executionId, stateFingerprint: fingerprint(state) },
            job: { status: job.status, executionId: typeof execution.executionId === 'string' ? execution.executionId : null,
              version: typeof execution.version === 'number' ? execution.version : null } };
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
