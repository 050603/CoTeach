// A student occupies at most one place, including a waiting place. Other
// students move in arrival order. A timed-out waiter must never start later.
export function createRunnerPool({ concurrency = 4, maxWaiting = 16, waitMs = 1_000 } = {}) {
  const owners = new Set();
  const waiting = [];
  let active = 0;
  let closed = false;

  function admit(owner, signal) {
    if (closed || signal.aborted || owners.has(owner) || waiting.length >= maxWaiting && active >= concurrency) {
      return Promise.resolve(null);
    }
    owners.add(owner);
    return new Promise(resolve => {
      const finish = (granted) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        const index = waiting.indexOf(entry);
        if (index >= 0) waiting.splice(index, 1);
        if (!granted) {
          owners.delete(owner);
          resolve(null);
          return;
        }
        active++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          active--;
          owners.delete(owner);
          if (!closed) waiting[0]?.start();
        });
      };
      const cancel = () => finish(false);
      const entry = { cancel, start: () => finish(true) };
      const timer = setTimeout(cancel, waitMs);
      if (active < concurrency) entry.start();
      else {
        waiting.push(entry);
        signal.addEventListener("abort", cancel, { once: true });
      }
    });
  }

  return {
    admit,
    stats: () => ({ active, waiting: waiting.length, concurrency, maxWaiting }),
    close() {
      closed = true;
      for (const entry of [...waiting]) entry.cancel();
    },
  };
}
