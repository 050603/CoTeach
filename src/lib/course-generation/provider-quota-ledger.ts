import { assertGenerationCourseActive, currentGenerationExecution } from './execution-context';
import type { ProviderQuotaLeaseReceipt, ProviderQuotaRequest } from './shared-provider-quota';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isProviderQuotaAdmissionReleased, providerQuotaAdmissionReleaseName, validProviderQuotaReceipt } from './provider-quota-admission';

type QuotaIdentity = { source: string; requestFingerprint?: string };
type QuotaObserver = (event: QuotaIdentity & { receipt: ProviderQuotaLeaseReceipt; outcome: string }) => Promise<void> | void;
const observer = new AsyncLocalStorage<QuotaObserver>();

/** Isolated acceptance adapters can persist receipts without inventing a
 * production execution or writing to a classroom database. */
export function runWithGenerationProviderQuotaObserver<T>(observe: QuotaObserver, work: () => T): T {
  return observer.run(observe, work);
}

/** Account permits are durable request evidence, independent of progress. */
export function generationProviderQuotaLedger(identity: QuotaIdentity):
  Pick<ProviderQuotaRequest, 'onLease' | 'onSettled' | 'durableLedger'> {
  const execution = currentGenerationExecution();
  const observe = observer.getStore();
  if (!execution && !observe) return {};
  const save = async (receipt: ProviderQuotaLeaseReceipt, outcome: string) => {
    await observe?.({ ...identity, receipt, outcome });
    if (!execution) return;
    const state = {
      schemaVersion: 1, ...identity, receipt, outcome, executionId: execution.executionId,
      at: new Date().toISOString(),
    };
    const step = `provider-quota:v1:${receipt.leaseId}`;
    if (outcome === 'reserved') {
      await assertGenerationCourseActive(execution.courseId);
      const { saveGenerationCheckpoint } = await import('./checkpoint-storage');
      await saveGenerationCheckpoint(execution.jobId, step, state, { executionId: execution.executionId });
      return;
    }
    // Ending this exact paid receipt does not authorize new generation. A
    // cancelled/replaced job must still be able to record the vendor's result.
    const { prisma } = await import('@/lib/db/client');
    const updated = await prisma.generationCheckpoint.updateMany({
      where: { jobId: execution.jobId, step, AND: [
        { state: { path: ['executionId'], equals: execution.executionId } },
        { state: { path: ['receipt', 'leaseId'], equals: receipt.leaseId } },
        { state: { path: ['receipt', 'account'], equals: receipt.account } },
        { state: { path: ['receipt', 'model'], equals: receipt.model } },
        { OR: [...new Set(['reserved', 'unknown', outcome])].map(value => ({ state: { path: ['outcome'], equals: value } })) },
      ] },
      data: { state },
    });
    if (!updated.count && outcome === 'unknown') {
      const previous = await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: execution.jobId, step } }, select: { state: true } });
      const record = previous?.state && typeof previous.state === 'object' && !Array.isArray(previous.state) ? previous.state : undefined;
      const saved = record?.receipt && typeof record.receipt === 'object' && !Array.isArray(record.receipt) ? record.receipt : undefined;
      if (record?.executionId === execution.executionId && saved?.leaseId === receipt.leaseId
        && saved.account === receipt.account && saved.model === receipt.model
        && ['response', 'rejected', 'not-sent'].includes(String(record.outcome))) return;
    }
    if (!updated.count && outcome !== 'not-sent') {
      throw new Error('Provider permit settlement identity does not match its durable receipt');
    }
  };
  return { ...(execution ? { durableLedger: 'postgres' as const } : {}),
    onLease: receipt => save(receipt, 'reserved'), onSettled: (receipt, outcome) => save(receipt, outcome) };
}

/** A stale process/lease alone never proves the vendor stopped executing. */
export async function reconcileKnownGenerationProviderQuota(jobId: string): Promise<void> {
  const { prisma } = await import('@/lib/db/client');
  const { releaseProviderQuotaReceipt } = await import('./shared-provider-quota');
  const rows = await prisma.generationCheckpoint.findMany({
    where: { jobId, step: { startsWith: 'provider-quota:v1:' } }, select: { state: true },
  });
  const receipts = rows.flatMap(row => {
    const state = row.state;
    return state && typeof state === 'object' && !Array.isArray(state) && validProviderQuotaReceipt(state.receipt) ? [state.receipt] : [];
  });
  const releases = receipts.length ? await prisma.providerCredential.findMany({
    where: { ownerId: null, provider: 'scheduler', name: { in: receipts.map(providerQuotaAdmissionReleaseName) } },
    select: { name: true, config: true },
  }) : [];
  const byName = new Map(releases.map(row => [row.name, row.config]));
  for (const row of rows) {
    const state = row.state;
    if (!state || typeof state !== 'object' || Array.isArray(state)) continue;
    const receipt = state.receipt;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
      || receipt.schemaVersion !== 1 || typeof receipt.account !== 'string'
      || typeof receipt.model !== 'string' || typeof receipt.leaseId !== 'string') continue;
    if (!['response', 'rejected', 'not-sent'].includes(String(state.outcome))
      && !isProviderQuotaAdmissionReleased(byName.get(providerQuotaAdmissionReleaseName(receipt as ProviderQuotaLeaseReceipt)), receipt as ProviderQuotaLeaseReceipt)) continue;
    await releaseProviderQuotaReceipt(receipt as ProviderQuotaLeaseReceipt);
  }
}
