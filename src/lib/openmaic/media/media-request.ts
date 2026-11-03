import { proxyFetch } from '@openmaic/lib/server/proxy-fetch';
import { generationRetryAfterMs, isAbortError, withGenerationRetry } from '../generation/generation-retry';

/** A completed media operation must never be retried by its enclosing page/job. */
export function mediaGenerationFailure(message: string, cause?: unknown): Error {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { isRetryable: false });
}

/** Only the failed HTTP request retries. A failed poll never restarts task submission. */
export async function fetchMediaRequest(
  input: string | URL,
  init: RequestInit = {},
  options: { timeoutMs?: number; rateLimitFallbackMs?: number; phase?: 'submission' } = {},
): Promise<Response> {
  let uncertainAttempt = false;
  try {
    return await withGenerationRetry(async () => {
      const timeout = AbortSignal.timeout(options.timeoutMs ?? 120_000);
      const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      let response: Response;
      try { response = await proxyFetch(input, { ...init, signal }); }
      catch (error) {
        uncertainAttempt = true;
        if (!init.signal?.aborted && timeout.aborted) throw new DOMException('Media HTTP request timed out', 'TimeoutError');
        throw error;
      }
      if (!response.ok) {
        const rejected = [400, 401, 402, 403, 404, 422, 429].includes(response.status);
        if (!rejected) uncertainAttempt = true;
        const body = await response.text().catch(() => response.statusText);
        const error = Object.assign(new Error(`Media provider request failed (${response.status}): ${body}`), {
          statusCode: response.status, responseHeaders: response.headers,
          ...(options.phase === 'submission' && !uncertainAttempt && rejected
            ? { mediaSubmissionRejected: true } : {}),
          ...([408, 429, 500, 502, 503, 504].includes(response.status) ? {} : { isRetryable: false }),
        });
        const retryAfterMs = generationRetryAfterMs(error)
          ?? (response.status === 429 ? options.rateLimitFallbackMs : undefined);
        throw Object.assign(error, retryAfterMs === undefined ? {} : { retryAfterMs });
      }
      return response;
    }, {
      label: 'media HTTP request', signal: init.signal ?? undefined, maxRetries: 2,
      // A lost submission response may already have purchased a resource.
      // Retry only definite refusals; polling still follows its original task.
      shouldRetryError: () => options.phase !== 'submission' || !uncertainAttempt,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    // Preserve transport evidence for logs/API headers, but signal that this
    // request has exhausted its own budget. No caller may repeat the whole job.
    if (error instanceof Error) throw Object.assign(error, { isRetryable: false });
    throw mediaGenerationFailure(String(error), error);
  }
}
