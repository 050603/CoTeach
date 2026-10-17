import { boundedFetch } from './bounded-fetch';
import { COLLABORATION_BROWSER_TIMEOUT_MS } from '@/lib/ai-collaboration/request-budget';
import type { DocumentReviewBody, PendingDocumentReview } from './document-review';

/** Persisted outboxes recover by reading their receipt first. A lost POST
 * response must never turn a running server task into another execution. */
export async function sendOrPollDocumentReview(review: PendingDocumentReview, fresh: boolean, readOnly = false): Promise<Response> {
  const body = JSON.parse(review.body) as DocumentReviewBody;
  const post = () => boundedFetch('/api/ai-collaboration/document', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-OpenPBL-Role': 'student', 'X-Request-Id': review.requestId },
    body: review.body }, COLLABORATION_BROWSER_TIMEOUT_MS);
  if (fresh && !readOnly) return post();
  const query = new URLSearchParams({ courseId: body.courseId, studentId: body.studentId,
    stageKey: body.stageKey, workspaceKind: body.workspaceKind, requestId: review.requestId });
  const response = await boundedFetch(`/api/ai-collaboration/document?${query}`, {
    headers: { 'X-OpenPBL-Role': 'student', 'X-Request-Id': review.requestId },
  }, 15_000);
  if (readOnly) return response;
  if (response.status === 404) return post();
  // Old synchronous FAILED receipts have no durable executor/input snapshot.
  // Only those explicitly retryable legacy states need their original POST.
  if (response.ok) {
    const state = await response.clone().json().catch(() => null) as { status?: string; retryable?: boolean } | null;
    if (state?.status === 'failed' && state.retryable === true) return post();
  }
  return response;
}
