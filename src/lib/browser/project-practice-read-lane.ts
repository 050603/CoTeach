/** Throttle starts without postponing the queued read when more notifications arrive. */
export function createProjectPracticeReadLane(read: (signal: AbortSignal) => Promise<void>, intervalMs: number) {
  const controller = new AbortController();
  let running = false;
  let pending = false;
  let urgent = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStarted = -Infinity;

  const schedule = () => {
    if (controller.signal.aborted || running || !pending) return;
    if (timer !== undefined) {
      if (!urgent) return;
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      if (controller.signal.aborted) return;
      pending = false;
      urgent = false;
      running = true;
      lastStarted = Date.now();
      void Promise.resolve().then(() => read(controller.signal)).catch(() => {
        // The read owns its error state; a failed transport must release the lane.
      }).finally(() => {
        running = false;
        schedule();
      });
    }, urgent ? 0 : Math.max(0, intervalMs - (Date.now() - lastStarted)));
  };

  return {
    request(immediate = false) {
      pending = true;
      urgent ||= immediate;
      schedule();
    },
    dispose() {
      controller.abort();
      pending = false;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
