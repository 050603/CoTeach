import type { Metadata } from 'next';
import { TeachingAnimationAuditClient } from './teaching-animation-audit-client';

export const metadata: Metadata = { title: 'Teaching animation audit', robots: { index: false, follow: false } };
/** Empty until the loopback Chromium auditor supplies an in-memory resource. */
export default function TeachingAnimationAuditPage() {
  return <TeachingAnimationAuditClient />;
}
