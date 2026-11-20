import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ active: vi.fn(), execution: vi.fn(), save: vi.fn(), find: vi.fn(), findOne: vi.fn(), update: vi.fn(), release: vi.fn(), certificates: vi.fn() }));
vi.mock('./execution-context', () => ({ assertGenerationCourseActive: mocks.active, currentGenerationExecution: mocks.execution }));
vi.mock('./checkpoint-storage', () => ({ saveGenerationCheckpoint: mocks.save }));
vi.mock('./shared-provider-quota', () => ({ releaseProviderQuotaReceipt: mocks.release }));
vi.mock('@/lib/db/client', () => ({ prisma: { generationCheckpoint: { findMany: mocks.find, findUnique: mocks.findOne, updateMany: mocks.update }, providerCredential: { findMany: mocks.certificates } } }));
import { generationProviderQuotaLedger, reconcileKnownGenerationProviderQuota, runWithGenerationProviderQuotaObserver } from './provider-quota-ledger';
const receipt = { schemaVersion: 1 as const, account: 'account-hash', model: 'model-hash', leaseId: 'paid-identity' };
beforeEach(() => { vi.resetAllMocks(); mocks.save.mockResolvedValue(undefined); mocks.update.mockResolvedValue({ count: 1 }); mocks.certificates.mockResolvedValue([]); });

describe('durable provider permit evidence', () => {
  it('persists the exact execution receipt before send and its real outcome', async () => {
    mocks.execution.mockReturnValue({ jobId: 'job-a', courseId: 'course-a', executionId: 'execution-a' });
    const ledger = generationProviderQuotaLedger({ source: 'animation', requestFingerprint: 'source-version-a' });
    expect(ledger.durableLedger).toBe('postgres');
    await ledger.onLease?.(receipt); await ledger.onSettled?.(receipt, 'unknown');
    expect(mocks.save).toHaveBeenNthCalledWith(1, 'job-a', 'provider-quota:v1:paid-identity', expect.objectContaining({
      receipt, executionId: 'execution-a', outcome: 'reserved', requestFingerprint: 'source-version-a',
    }), { executionId: 'execution-a' });
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ where: {
      jobId: 'job-a', step: 'provider-quota:v1:paid-identity', AND: expect.arrayContaining([
        { state: { path: ['executionId'], equals: 'execution-a' } },
        { state: { path: ['receipt', 'leaseId'], equals: 'paid-identity' } },
      ]),
    }, data: { state: expect.objectContaining({ outcome: 'unknown', executionId: 'execution-a' }) } }));
  });
  it('rejects settlement of another receipt, while an unsent failed reservation needs no paid row', async () => {
    mocks.execution.mockReturnValue({ jobId: 'job-a', executionId: 'old-execution' });
    mocks.update.mockResolvedValue({ count: 0 });
    const ledger = generationProviderQuotaLedger({ source: 'page' });
    await expect(ledger.onSettled?.(receipt, 'response')).rejects.toThrow('identity');
    await expect(ledger.onSettled?.(receipt, 'not-sent')).resolves.toBeUndefined();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('rejects a newly admitted call for an inactive course before recording a provider attempt', async () => {
    mocks.execution.mockReturnValue({ jobId: 'job-a', courseId: 'course-a', executionId: 'old-execution' });
    mocks.active.mockRejectedValueOnce(new Error('Course archived'));
    await expect(generationProviderQuotaLedger({ source: 'page' }).onLease?.(receipt)).rejects.toThrow('Course archived');
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('does not call an external acceptance observer a PostgreSQL recovery ledger', async () => {
    const observed = vi.fn();
    await runWithGenerationProviderQuotaObserver(observed, async () => {
      const ledger = generationProviderQuotaLedger({ source: 'isolated-acceptance' });
      expect(ledger.durableLedger).toBeUndefined();
      await ledger.onLease?.(receipt);
    });
    expect(observed).toHaveBeenCalledWith(expect.objectContaining({ receipt, outcome: 'reserved' }));
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('cannot downgrade a provider result already published before a failed download', async () => {
    mocks.execution.mockReturnValue({ jobId: 'job-a', executionId: 'old-execution' });
    mocks.update.mockResolvedValue({ count: 0 });
    mocks.findOne.mockResolvedValue({ state: { receipt, executionId: 'old-execution', outcome: 'response' } });
    const ledger = generationProviderQuotaLedger({ source: 'tts' });
    await expect(ledger.onSettled?.(receipt, 'unknown')).resolves.toBeUndefined();
    expect(mocks.update.mock.calls[0][0].where.AND).toContainEqual({ OR: [
      { state: { path: ['outcome'], equals: 'reserved' } }, { state: { path: ['outcome'], equals: 'unknown' } },
    ] });
  });
  it('releases only affirmative completed or unsent receipts, never expired unknown work', async () => {
    mocks.find.mockResolvedValue(['response', 'not-sent', 'rejected', 'reserved', 'unknown'].map((outcome, index) => ({
      state: { outcome, receipt: { ...receipt, leaseId: `attempt-${index}` } },
    })));
    await reconcileKnownGenerationProviderQuota('job-a');
    expect(mocks.release.mock.calls.map(([value]) => value.leaseId)).toEqual(['attempt-0', 'attempt-1', 'attempt-2']);
  });
  it('reconciles certified stopped unknown occupancy without rewriting its paid outcome', async () => {
    const exact = { ...receipt, account: 'a'.repeat(64), model: 'b'.repeat(64), epoch: 'epoch', kind: 'tts' as const };
    const original = { outcome: 'unknown', receipt: exact, executionId: 'old-execution', rawResponse: 'partial' };
    mocks.find.mockResolvedValue([{ state: original }]);
    mocks.certificates.mockResolvedValue([{ name: `course-generation-quota-admission-release:${exact.leaseId}`, config: {
      schemaVersion: 1, disposition: 'released-concurrency', receipt: exact, checkpoint: null,
      confirmation: { kind: 'operator-confirmed-stopped', at: '2026-11-15T00:00:00Z', reason: 'Verified stopped' }, authorityFingerprint: 'c'.repeat(64),
    } }]);
    await reconcileKnownGenerationProviderQuota('job-a');
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(exact);
    expect(original.outcome).toBe('unknown'); expect(mocks.update).not.toHaveBeenCalled();
    mocks.release.mockClear();
    mocks.find.mockResolvedValue([{ state: { ...original, receipt: { ...exact, kind: undefined } } }]);
    await reconcileKnownGenerationProviderQuota('job-a');
    expect(mocks.release).not.toHaveBeenCalled();
  });
});
