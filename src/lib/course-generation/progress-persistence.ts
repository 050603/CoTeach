/** Presentation snapshots only. Paid request, response, lease, cancellation
 * and node checkpoints must continue using their immediate durable writers. */
export function createGenerationProgressWriter<T extends { step: string }>(persist: (value: T) => Promise<void>, intervalMs = 500) {
  let pending: T | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tail = Promise.resolve();
  let failure: unknown;
  let closed = false;
  let lastStep: string | undefined;
  let lastWrite = Number.NEGATIVE_INFINITY;
  const flush = async () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (failure !== undefined) throw failure;
    if (pending) {
      const value = pending; pending = undefined; lastWrite = Date.now();
      tail = tail.then(() => persist(value)).catch(error => { failure = error; throw error; });
    }
    await tail;
  };
  return {
    async push(value: T) {
      if (closed) return;
      if (failure !== undefined) throw failure;
      pending = value;
      const changedStep = lastStep !== value.step; lastStep = value.step;
      if (changedStep || Date.now() - lastWrite >= intervalMs) return flush();
      timer ??= setTimeout(() => { timer = undefined; void flush().catch(() => { /* Observed by the next push/flush. */ }); },
        Math.max(0, intervalMs - (Date.now() - lastWrite)));
      timer.unref?.();
    },
    flush,
    close() { closed = true; if (timer) clearTimeout(timer); pending = undefined; },
  };
}
