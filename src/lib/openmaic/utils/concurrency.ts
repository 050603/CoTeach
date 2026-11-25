/** A FIFO counting semaphore: at most `size` `run()` callbacks execute at once. */
function createSemaphore(size: number, readyCapacity?: (active: number) => number) {
  const max = Math.max(1, Math.floor(size));
  let active = 0;
  const queue: Array<() => void> = [];

  let wake: ReturnType<typeof setTimeout> | undefined;
  const pump = () => {
    if (wake) clearTimeout(wake);
    wake = undefined;
    if (!queue.length) return;
    const target = readyCapacity ? Math.min(max, Math.max(1, readyCapacity(active))) : max;
    while (active < target && queue.length > 0) {
      active += 1;
      const start = queue.shift()!;
      start();
    }
    // Pressure may clear while every already-running page is awaiting a long response.
    if (readyCapacity && queue.length && active < max) wake = setTimeout(pump, 250);
  };

  return {
    run<R>(fn: () => Promise<R>): Promise<R> {
      return new Promise<R>((resolve, reject) => {
        queue.push(() => {
          fn()
            .then(resolve, reject)
            .finally(() => {
              active -= 1;
              pump();
            });
        });
        pump();
      });
    },
  };
}

/**
 * Start `fn` over every item with at most `limit` calls in flight at once, and
 * return one promise per item **immediately**, in input order — without awaiting
 * them. Each item acquires a `limit`-sized semaphore slot before `fn` runs, so
 * all the promises exist up front but only `limit` execute concurrently.
 *
 * This is the no-barrier primitive: the caller can `await` the promises in any
 * order (e.g. sequentially) and each resolves as soon as *its* work is done,
 * while later items keep running in the background. `shouldContinue` is checked
 * when an item reaches the front of the queue; once it returns false, the
 * remaining items resolve to `undefined` without running `fn`.
 *
 * `limit` is clamped to `[1, items.length]`, so a raw/too-large concurrency is
 * safe to pass.
 */
export function lazyBoundedMap<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  options?: { shouldContinue?: () => boolean; readyCapacity?: (active: number) => number },
): Array<Promise<R | undefined>> {
  const shouldContinue = options?.shouldContinue ?? (() => true);
  const semaphore = createSemaphore(Math.min(Math.floor(limit), items.length || 1), options?.readyCapacity);
  return items.map((item, index) =>
    semaphore.run(async () => (shouldContinue() ? fn(item, index) : undefined)),
  );
}

/**
 * Run `fn` over `items` with at most `limit` calls in flight at once and await
 * them all (a barrier). Results are returned in input order; a slot is
 * `undefined` if its item was skipped because `shouldContinue` turned false.
 *
 * Prefer {@link lazyBoundedMap} when you can consume results incrementally —
 * this wrapper waits for every item before returning.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  options?: { shouldContinue?: () => boolean; readyCapacity?: (active: number) => number },
): Promise<Array<R | undefined>> {
  return Promise.all(lazyBoundedMap(items, limit, fn, options));
}

/**
 * Stop dispatching queued items after the first worker error, but wait for all
 * workers that were already in flight to settle before rejecting. This avoids
 * the Promise.all fail-fast trap where callers publish a terminal state while
 * sibling work is still mutating durable checkpoints in the background.
 */
export async function mapWithConcurrencySettledOnError<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  options?: { shouldContinue?: () => boolean; readyCapacity?: (active: number) => number },
): Promise<Array<R | undefined>> {
  let failed = false;
  let firstError: unknown;
  const results = await mapWithConcurrency(
    items,
    limit,
    async (item, index) => {
      try {
        return await fn(item, index);
      } catch (error) {
        if (!failed) firstError = error;
        failed = true;
        return undefined;
      }
    },
    {
      readyCapacity: options?.readyCapacity,
      shouldContinue: () => !failed && (options?.shouldContinue?.() ?? true),
    },
  );
  if (failed) throw firstError;
  return results;
}
