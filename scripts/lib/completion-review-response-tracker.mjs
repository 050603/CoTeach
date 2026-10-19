export function isCompletionResponseCleanupCancellation(metadata, error, windows, atMs) {
  return metadata.receivedHttpStatus >= 200 && metadata.receivedHttpStatus < 400
    && /Target (?:page, context or browser has been closed|closed)/.test(error.message)
    && windows.some(window => window.client === metadata.client && window.reason === 'context-close'
      && atMs >= window.startedAtMs && atMs <= (window.finishedAtMs ?? atMs) + 1500);
}

export function isCompletionConsoleNavigationCancellation(entry, windows, traffic) {
  if (typeof entry.console !== 'string') return false;
  let matchesPath;
  if (/Learning event synchronization failed: TypeError: Failed to fetch/.test(entry.console)) matchesPath = path => path === '/api/learning-events';
  else if (/Course synchronization failed: TypeError: Failed to fetch/.test(entry.console)) matchesPath = path => /^\/api\/courses(?:\/[^/]+\/(?:state|events|projection))?$/.test(path);
  else if (/\[presence\] synchronization failed TypeError: Failed to fetch/.test(entry.console)) matchesPath = path => /^\/api\/courses\/[^/]+\/presence$/.test(path);
  else return false;
  return windows.some(window => window.client === entry.client && entry.at >= window.startedAtMs && entry.at <= (window.finishedAtMs ?? Infinity) + 1500)
    && traffic.some(row => row.client === entry.client && matchesPath(row.path)
      && row.status === 0 && row.networkFailure === 'net::ERR_ABORTED' && Math.abs(row.finishedAtMs - entry.at) < 2000);
}

/** Playwright may leave response.finished() unresolved after native navigation
 * cancellation. Settle only the same Request; unrelated or genuinely pending
 * responses retain their diagnostic deadline. */
export function createCompletionResponseTracker({ completed, failed }) {
  const pending = new Map();
  const aborted = new WeakSet();
  const abortWaiters = new WeakMap();
  return {
    pending,
    requestFailed(request) {
      aborted.add(request);
      abortWaiters.get(request)?.({ aborted: true });
    },
    response(response, metadata) {
      const request = response.request();
      if (aborted.has(request)) return;
      const cancellation = new Promise(resolve => abortWaiters.set(request, resolve));
      const completion = Promise.resolve().then(() => response.finished()).then(error => ({ error }));
      const job = Promise.race([completion, cancellation]).then(result => {
        if (result.aborted || aborted.has(request)) return;
        if (result.error) failed(metadata, result.error);
        else return completed(response);
      }).catch(error => failed(metadata, error)).finally(() => {
        pending.delete(job); abortWaiters.delete(request);
      });
      pending.set(job, metadata);
    },
    async drain(timeoutMs) {
      let deadline;
      try {
        await Promise.race([Promise.allSettled([...pending.keys()]), new Promise((resolve, reject) => {
          void resolve;
          deadline = setTimeout(() => reject(new Error(`API responses did not finish: ${JSON.stringify([...pending.values()])}`)), timeoutMs);
        })]);
      } finally { clearTimeout(deadline); }
    },
  };
}
