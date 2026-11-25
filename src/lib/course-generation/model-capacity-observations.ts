type Interval = { from: number; to: number; low: number; high: number; completed: number };
export function createModelCapacityObservations() {
  let active = 0, peak = 0, low = 0, high = 0, completed = 0, failed = false;
  let last: { at: number; healthy: boolean; revision: number } | undefined;
  let best: (Interval & { revision: number }) | null = null;
  const intervals: Interval[] = [];
  return {
    start() {
      active++; high = Math.max(high, active); peak = Math.max(peak, active);
      let open = true;
      return (success: boolean) => {
        if (!open) return;
        open = false; active--; low = Math.min(low, active);
        if (success) completed++; else failed = true;
      };
    },
    sample(at: number, healthy: boolean, revision: number) {
      if (healthy && last?.healthy && last.revision === revision && at > last.at && at - last.at <= 15_000 && low > 0 && !failed) {
        intervals.push({ from: last.at, to: at, low, high, completed });
        while (intervals.length > 1 && at - intervals[1]!.from >= 60_000) intervals.shift();
        if (at - intervals[0]!.from >= 60_000) {
          const floor = Math.min(...intervals.map(i => i.low));
          const responses = intervals.reduce((sum, i) => sum + i.completed, 0);
          if (responses > 0 && (!best || floor > best.low)) {
            best = { from: intervals[0]!.from, to: at, low: floor, high: Math.max(...intervals.map(i => i.high)), completed: responses, revision };
            console.info('[generation-sustained-capacity]', best);
          }
        }
      } else intervals.length = 0;
      last = { at, healthy, revision };
      low = active; high = active; completed = 0; failed = false;
    },
    snapshot() { return { active, peak, sustained: best }; },
  };
}
export const observedModelCapacity = createModelCapacityObservations();
