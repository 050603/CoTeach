import type { ProviderQuotaLeaseReceipt } from './shared-provider-quota';

export const PROVIDER_QUOTA_ADMISSION_RELEASE_PREFIX = 'course-generation-quota-admission-release:';
export const PROVIDER_QUOTA_RETIREMENT_STEP_PREFIX = 'provider-quota:v1:retired:';
export const providerQuotaAdmissionReleaseName = (receipt: ProviderQuotaLeaseReceipt) =>
  `${PROVIDER_QUOTA_ADMISSION_RELEASE_PREFIX}${receipt.leaseId}`;

export type ProviderQuotaAdmissionRelease = {
  schemaVersion: 1;
  disposition: 'released-concurrency';
  receipt: ProviderQuotaLeaseReceipt;
  confirmation: { kind: 'operator-confirmed-stopped' | 'inactive-course-execution'; at: string; reason: string };
  /** An immutable audit fact, separate from the original unknown paid outcome. */
  checkpoint: { id: string; jobId: string; executionId: string; stateFingerprint: string } | null;
  authorityFingerprint: string;
};

export function validProviderQuotaReceipt(value: unknown): value is ProviderQuotaLeaseReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as ProviderQuotaLeaseReceipt;
  return receipt.schemaVersion === 1 && typeof receipt.account === 'string' && /^[a-f0-9]{64}$/u.test(receipt.account)
    && typeof receipt.model === 'string' && /^[a-f0-9]{64}$/u.test(receipt.model)
    && typeof receipt.leaseId === 'string' && /^[a-zA-Z0-9_-]{1,120}$/u.test(receipt.leaseId)
    && (receipt.epoch === undefined || typeof receipt.epoch === 'string' && receipt.epoch.length > 0)
    && (receipt.kind === undefined || ['llm', 'tts', 'image', 'video'].includes(receipt.kind));
}

/** Missing legacy epoch/kind is an exact identity, never a wildcard. */
export function sameProviderQuotaReceipt(left: ProviderQuotaLeaseReceipt, right: ProviderQuotaLeaseReceipt): boolean {
  return ['schemaVersion', 'account', 'model', 'leaseId', 'epoch', 'kind'].every(key =>
    left[key as keyof ProviderQuotaLeaseReceipt] === right[key as keyof ProviderQuotaLeaseReceipt]);
}

export function isProviderQuotaAdmissionReleased(value: unknown, receipt: ProviderQuotaLeaseReceipt): value is ProviderQuotaAdmissionRelease {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const release = value as ProviderQuotaAdmissionRelease;
  return release.schemaVersion === 1 && release.disposition === 'released-concurrency'
    && validProviderQuotaReceipt(release.receipt) && sameProviderQuotaReceipt(release.receipt, receipt)
    && (release.confirmation?.kind === 'operator-confirmed-stopped'
      || release.confirmation?.kind === 'inactive-course-execution' && !!release.checkpoint)
    && typeof release.confirmation.reason === 'string' && release.confirmation.reason.trim().length > 0
    && typeof release.confirmation.at === 'string' && Number.isFinite(Date.parse(release.confirmation.at))
    && typeof release.authorityFingerprint === 'string' && /^[a-f0-9]{64}$/u.test(release.authorityFingerprint);
}
