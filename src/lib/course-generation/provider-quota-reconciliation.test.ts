// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createProviderQuotaReconciliation, RETIRED_COURSE_QUOTA_GRACE_MS, type ProviderQuotaRecoveryPlan } from './provider-quota-reconciliation';
import { isProviderQuotaAdmissionReleased, sameProviderQuotaReceipt, type ProviderQuotaAdmissionRelease } from './provider-quota-admission';
import type { ProviderQuotaLeaseReceipt } from './shared-provider-quota';

const receipt: ProviderQuotaLeaseReceipt = { schemaVersion: 1, account: 'a'.repeat(64), model: 'b'.repeat(64),
  leaseId: 'unknown-paid-request', epoch: 'epoch-a', kind: 'tts' };
function fixture() {
  const certificates = new Map<string, ProviderQuotaAdmissionRelease>();
  const authority = { epoch: 'epoch-a', settingsFingerprint: 'initial', bindingFingerprint: 'binding-a' };
  let target: ProviderQuotaRecoveryPlan['targets'][number] = { receipt, checkpoint: { id: 'checkpoint-a', jobId: 'job-a', executionId: 'execution-a', stateFingerprint: 'original' },
    job: { status: 'CANCELLED', executionId: null as string | null, version: 7 } };
  let locked = false;
  const record = vi.fn(async (release: ProviderQuotaAdmissionRelease) => { certificates.set(release.receipt.leaseId, structuredClone(release)); });
  const release = vi.fn(async (value: ProviderQuotaLeaseReceipt) => {
    expect(locked).toBe(true);
    if (target.lifecycle?.outcome !== 'response') expect(isProviderQuotaAdmissionReleased(certificates.get(value.leaseId), value)).toBe(true);
  });
  const reconciler = createProviderQuotaReconciliation({
    async withLock(work) {
      expect(locked).toBe(false); locked = true;
      const before = new Map(certificates);
      try { return await work({ authority: async () => structuredClone(authority),
        inspect: async value => ({ ...structuredClone(target), receipt: value }),
        certificate: async value => certificates.get(value.leaseId), record }); }
      catch (error) { certificates.clear(); before.forEach((value, key) => certificates.set(key, value)); throw error; }
      finally { locked = false; }
    }, release,
  });
  return { reconciler, authority, certificates, record, release,
    change: (patch: Partial<typeof target>) => { target = { ...target, ...patch }; },
  };
}
const confirmed = { confirmedStopped: true as const, reason: 'Operator verified this exact request stopped' };

describe('explicit stopped-provider admission reconciliation', () => {
  it('defaults to a read-only exact plan and rejects duplicates/another epoch', async () => {
    const state = fixture(); const plan = await state.reconciler.prepare([receipt]);
    expect(plan.targets[0]?.checkpoint?.executionId).toBe('execution-a');
    expect(state.record).not.toHaveBeenCalled(); expect(state.release).not.toHaveBeenCalled();
    await expect(state.reconciler.prepare([receipt, receipt])).rejects.toThrow('distinct');
    await expect(state.reconciler.prepare([{ ...receipt, leaseId: undefined } as unknown as ProviderQuotaLeaseReceipt])).rejects.toThrow('exact provider quota receipts');
    await expect(state.reconciler.prepare([{ ...receipt, epoch: 'other' }])).rejects.toThrow('another quota epoch');
  });
  it('persists independent evidence before releasing only selected IDs', async () => {
    const state = fixture();
    const plan = await state.reconciler.prepare([receipt]);
    const result = await state.reconciler.execute(plan, confirmed);
    expect(result).toEqual({ released: [receipt.leaseId], paidOutcomesChanged: false, retryAuthorized: false });
    expect(state.release).toHaveBeenCalledExactlyOnceWith(receipt, plan.authority);
    expect(state.record.mock.invocationCallOrder[0]).toBeLessThan(state.release.mock.invocationCallOrder[0]!);
  });
  it('does not infer stopped remote work from an unknown outcome, local cancellation or age', async () => {
    const state = fixture(); const plan = await state.reconciler.prepare([receipt]);
    await expect(state.reconciler.execute(plan, { ...confirmed, confirmedStopped: false } as unknown as typeof confirmed)).rejects.toThrow('explicit');
    await expect(state.reconciler.execute(plan, { ...confirmed, reason: ' ' })).rejects.toThrow('explicit');
    expect(state.release).not.toHaveBeenCalled();
  });
  it('records an immutable certificate for an explicitly selected untracked receipt, even when already removed from Redis', async () => {
    const state = fixture(); state.change({ checkpoint: null, job: null });
    const plan = await state.reconciler.prepare([receipt]);
    await state.reconciler.execute(plan, confirmed);
    await state.reconciler.execute(plan, confirmed);
    expect(state.certificates.get(receipt.leaseId)?.checkpoint).toBeNull();
    expect(state.record).toHaveBeenCalledOnce();
    expect(state.release).toHaveBeenCalledTimes(2);
  });
  it.each(['epoch', 'settingsFingerprint', 'bindingFingerprint'] as const)('fences changed %s without altering caps or marking outcomes', async key => {
    const state = fixture(); const plan = await state.reconciler.prepare([receipt]);
    state.authority[key] = 'changed';
    await expect(state.reconciler.execute(plan, confirmed)).rejects.toThrow('configuration changed');
    expect(state.record).not.toHaveBeenCalled(); expect(state.release).not.toHaveBeenCalled();
  });
  it('rejects a running owner and a changed historical checkpoint or execution', async () => {
    const state = fixture(); const plan = await state.reconciler.prepare([receipt]);
    state.change({ job: { status: 'RUNNING', executionId: 'live-execution', version: 8 } });
    await expect(state.reconciler.execute(plan, confirmed)).rejects.toThrow('execution changed');
    const running = await state.reconciler.prepare([receipt]);
    await expect(state.reconciler.execute(running, confirmed)).rejects.toThrow('owning job is running');
    expect(state.release).not.toHaveBeenCalled();
  });
  it('does not delete occupancy if certificate persistence fails', async () => {
    const state = fixture(); const plan = await state.reconciler.prepare([receipt]);
    state.record.mockRejectedValueOnce(new Error('DB unavailable'));
    await expect(state.reconciler.execute(plan, confirmed)).rejects.toThrow('DB unavailable');
    expect(state.release).not.toHaveBeenCalled(); expect(state.certificates.size).toBe(0);
  });
  it('retries a crash after certificate commit idempotently, including a late outcome settlement', async () => {
    const state = fixture(); const plan = await state.reconciler.prepare([receipt]);
    state.release.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(state.reconciler.execute(plan, confirmed)).rejects.toThrow('Redis unavailable');
    const certificate = structuredClone(state.certificates.get(receipt.leaseId));
    state.change({ checkpoint: { ...plan.targets[0]!.checkpoint!, stateFingerprint: 'late-response' } });
    await state.reconciler.execute(plan, confirmed);
    await state.reconciler.execute(plan, confirmed);
    expect(state.record).toHaveBeenCalledOnce();
    expect(state.certificates.get(receipt.leaseId)).toEqual(certificate);
    expect(state.release).toHaveBeenCalledTimes(3);
  });
  it('never treats an omitted legacy epoch or kind as a wildcard certificate', async () => {
    const state = fixture(); const plan = await state.reconciler.prepare([receipt]);
    await state.reconciler.execute(plan, confirmed);
    const evidence = state.certificates.get(receipt.leaseId);
    for (const field of ['epoch', 'kind', 'model', 'account', 'leaseId'] as const) {
      const changed = { ...receipt, [field]: field === 'epoch' || field === 'kind' ? undefined : 'different' };
      expect(sameProviderQuotaReceipt(receipt, changed)).toBe(false);
      expect(isProviderQuotaAdmissionReleased(evidence, changed)).toBe(false);
    }
  });
});

describe('worker reconciliation of unowned course admissions', () => {
  const now = Date.UTC(2026, 10, 19, 10);
  const orphan = { observedAt: now - 4 * 60 * 60_000, heartbeatAt: now - 4 * 60 * 60_000,
    templateStatus: 'ARCHIVED', outcome: 'reserved' };
  it.each(['ARCHIVED', 'DELETED', 'ACTIVE', null])('releases old local occupancy for a drained or replaced execution with template status %s', async templateStatus => {
    const state = fixture();
    state.change({ lifecycle: { ...orphan, templateStatus }, job: { status: 'RUNNING', executionId: 'different-owner', version: 9 } });
    await expect(state.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(1);
    expect(state.release).toHaveBeenCalledExactlyOnceWith(receipt, { ...state.authority, requireUnowned: true });
    expect(state.certificates.get(receipt.leaseId)).toMatchObject({
      confirmation: { kind: 'inactive-course-execution' }, checkpoint: { executionId: 'execution-a', stateFingerprint: 'original' },
    });
  });
  it('holds a live owner and a recent unknown request, and requires a matching durable course receipt', async () => {
    const state = fixture();
    state.change({ lifecycle: { ...orphan, heartbeatAt: now }, job: { status: 'RUNNING', executionId: 'execution-a', version: 9 } });
    await expect(state.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(0);
    state.change({ lifecycle: { ...orphan, observedAt: now }, job: { status: 'CANCELLED', executionId: null, version: 10 } });
    await expect(state.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(0);
    state.change({ lifecycle: { ...orphan }, checkpoint: null, job: null });
    await expect(state.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(0);
    expect(state.record).not.toHaveBeenCalled();
    expect(state.release).not.toHaveBeenCalled();
  });
  it.each(['ARCHIVED', 'DELETED', 'ACTIVE'])('starts the shorter grace at exact retirement for a %s template', async templateStatus => {
    const state = fixture();
    const retiredAt = now - RETIRED_COURSE_QUOTA_GRACE_MS;
    state.change({ lifecycle: { ...orphan, templateStatus, retiredAt, observedAt: now - 1, outcome: 'unknown' } });
    await expect(state.reconciler.reconcileUnowned([receipt], now - 1)).resolves.toBe(0);
    expect(state.record).not.toHaveBeenCalled();
    await expect(state.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(1);
    expect(state.certificates.get(receipt.leaseId)?.confirmation.reason).toContain('Course removal');
  });
  it('does not use the shorter grace for an execution that still owns the job', async () => {
    const state = fixture();
    state.change({ lifecycle: { ...orphan, heartbeatAt: now - 120_001, retiredAt: now - RETIRED_COURSE_QUOTA_GRACE_MS,
      observedAt: now - RETIRED_COURSE_QUOTA_GRACE_MS, outcome: 'unknown' },
      job: { status: 'RUNNING', executionId: 'execution-a', version: 9 } });
    await expect(state.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(0);
    expect(state.record).not.toHaveBeenCalled();
  });
  it('retries after durable expiry commit and releases known completed requests immediately', async () => {
    const state = fixture();
    state.change({ lifecycle: { ...orphan, outcome: 'unknown' } });
    state.release.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(state.reconciler.reconcileUnowned([receipt], now)).rejects.toThrow('Redis unavailable');
    await expect(state.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(1);
    expect(state.record).toHaveBeenCalledOnce();
    const finished = fixture();
    finished.change({ lifecycle: { ...orphan, observedAt: now, outcome: 'response' } });
    await expect(finished.reconciler.reconcileUnowned([receipt], now)).resolves.toBe(1);
    expect(finished.record).not.toHaveBeenCalled();
  });
});
