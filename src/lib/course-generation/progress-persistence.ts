import { Prisma } from '@prisma/client';
import { isRetryableTransactionError } from '@/lib/db/transaction-retry';

function retryableProgressFailure(error: unknown): boolean {
  // Retry only a database-confirmed rollback. Identity loss, infrastructure
  // failures and uncertain outcomes still reach the caller with their evidence.
  return isRetryableTransactionError(error) || error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === 'P2028' && /Transaction already closed:.*expired transaction/i.test(error.message);
}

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
      tail = tail.then(async () => {
        for (let attempt = 1; ; attempt++) {
          try { await persist(value); return; }
          catch (error) {
            if (attempt >= 3 || !retryableProgressFailure(error)) throw error;
            await new Promise(resolve => setTimeout(resolve, 100 * attempt));
          }
        }
      }).catch(error => { failure = error; throw error; });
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
