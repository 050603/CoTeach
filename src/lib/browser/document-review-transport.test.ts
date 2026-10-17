import { beforeEach, expect, it, vi } from 'vitest';
import { sendOrPollDocumentReview } from './document-review-transport';
import type { PendingDocumentReview } from './document-review';
const fetch = vi.hoisted(() => vi.fn());
vi.mock('./bounded-fetch', () => ({ boundedFetch: fetch }));
const row: PendingDocumentReview = { key: 'outbox', scope: 'course:student:make:document', createdAt: 1, requestId: 'review-1',
  body: JSON.stringify({ action: 'proactive-document-comments', requestId: 'review-1', courseId: 'course', studentId: 'student', stageKey: 'make', workspaceKind: 'document', documentHtml: '<p>完整原文</p>', paragraphs: [] }) };
beforeEach(() => fetch.mockReset());
it('sends a fresh durable request exactly once with its original body and identity', async () => {
  fetch.mockResolvedValue(Response.json({ status: 'processing' }, { status: 202 }));
  expect((await sendOrPollDocumentReview(row, true)).status).toBe(202);
  expect(fetch).toHaveBeenCalledOnce(); expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', body: row.body, headers: { 'X-Request-Id': row.requestId } });
});
it.each(['processing', 'completed', 'failed'])('reads a persisted %s request without issuing another POST', async status => {
  fetch.mockResolvedValue(Response.json({ status, retryable: false }));
  await sendOrPollDocumentReview(row, false);
  expect(fetch).toHaveBeenCalledOnce(); expect(fetch.mock.calls[0][0]).toContain('requestId=review-1'); expect(fetch.mock.calls[0][1].method).toBeUndefined();
});
it('resends original bytes only after an authenticated 404 proves no accepted task', async () => {
  fetch.mockResolvedValueOnce(Response.json({ error: 'REQUEST_NOT_FOUND' }, { status: 404 })).mockResolvedValueOnce(Response.json({ status: 'processing' }, { status: 202 }));
  expect((await sendOrPollDocumentReview(row, false)).status).toBe(202);
  expect(fetch).toHaveBeenCalledTimes(2); expect(fetch.mock.calls[1][1].body).toBe(row.body);
});
it.each([401, 403, 409, 503])('preserves polling HTTP %s instead of reissuing model work', async status => {
  fetch.mockResolvedValue(Response.json({ error: 'unavailable' }, { status }));
  expect((await sendOrPollDocumentReview(row, false)).status).toBe(status); expect(fetch).toHaveBeenCalledOnce();
});
it('adopts only an explicitly retryable old synchronous receipt with its original input', async () => {
  fetch.mockResolvedValueOnce(Response.json({ status: 'failed', retryable: true })).mockResolvedValueOnce(Response.json({ status: 'processing' }, { status: 202 }));
  expect((await sendOrPollDocumentReview(row, false)).status).toBe(202); expect(fetch.mock.calls[1][1].body).toBe(row.body);
});

it.each([404, 200])('notification reads never issue POST even for HTTP %s or an old failed receipt', async status => {
  fetch.mockResolvedValue(Response.json({ status: 'failed', retryable: true }, { status }));
  expect((await sendOrPollDocumentReview(row, false, true)).status).toBe(status);
  expect(fetch).toHaveBeenCalledOnce(); expect(fetch.mock.calls[0][1].method).toBeUndefined();
});
