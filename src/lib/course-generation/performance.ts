import { AsyncLocalStorage } from 'node:async_hooks';

export type GenerationTimingPhase = 'resource-queue' | 'model' | 'compile' | 'browser' | 'image' | 'video' | 'tts' | 'alignment' | 'static-guidance' | 'download' | 'persist';
export type GenerationPerformanceSnapshot = {
  schemaVersion: 1; executionId: string; queuedAt: number; startedAt: number; updatedAt: number;
  /** Sum of concurrent work is not course wall time. */
  phases: Partial<Record<GenerationTimingPhase, { count: number; totalMs: number; maxMs: number }>>;
  milestones: Partial<Record<'first-resource' | 'core-prepared' | 'core-complete' | 'all-complete', number>>;
  courseQueueMs: number; wallMs: number; settled: boolean;
};
type Store = { snapshot: GenerationPerformanceSnapshot; now: () => number };
const performanceContext = new AsyncLocalStorage<Store>();

export function recordGenerationTiming(phase: GenerationTimingPhase, durationMs: number): void {
  const store = performanceContext.getStore();
  if (!store || !Number.isFinite(durationMs) || durationMs < 0) return;
  const aggregate = store.snapshot.phases[phase] ??= { count: 0, totalMs: 0, maxMs: 0 };
  aggregate.count++; aggregate.totalMs += durationMs; aggregate.maxMs = Math.max(aggregate.maxMs, durationMs);
}

export function markGenerationMilestone(milestone: keyof GenerationPerformanceSnapshot['milestones'],
  options: { requires?: keyof GenerationPerformanceSnapshot['milestones'] } = {}): void {
  const store = performanceContext.getStore();
  if (store && (!options.requires || store.snapshot.milestones[options.requires] !== undefined)) {
    store.snapshot.milestones[milestone] ??= store.now();
  }
}

export async function measureGenerationPhase<T>(phase: GenerationTimingPhase, operation: () => T | Promise<T>): Promise<T> {
  const started = performance.now();
  try { return await operation(); }
  finally { recordGenerationTiming(phase, performance.now() - started); }
}

/** Telemetry is separate from recovery and quality acceptance. Writes are
 * coalesced, serialized, and use an execution-specific existing checkpoint. */
export async function runWithGenerationPerformance<T>(operation: () => Promise<T>, options: {
  executionId: string; queuedAt: number; onSnapshot: (value: GenerationPerformanceSnapshot) => Promise<void>;
  onWriteError?: (error: unknown) => void; now?: () => number; intervalMs?: number;
}): Promise<T> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const store: Store = { now, snapshot: { schemaVersion: 1, executionId: options.executionId,
    queuedAt: options.queuedAt, startedAt, updatedAt: startedAt, phases: {}, milestones: {},
    courseQueueMs: Math.max(0, startedAt - options.queuedAt), wallMs: 0, settled: false } };
  let writes = Promise.resolve();
  const flush = () => {
    store.snapshot.updatedAt = now(); store.snapshot.wallMs = Math.max(0, now() - startedAt);
    const value = structuredClone(store.snapshot);
    writes = writes.then(() => options.onSnapshot(value)).catch(error => {
      try { options.onWriteError?.(error); } catch { /* Diagnostics cannot change generation. */ }
    });
    return writes;
  };
  return performanceContext.run(store, async () => {
    void flush();
    const timer = setInterval(() => { void flush(); }, options.intervalMs ?? 10_000);
    timer.unref?.();
    try { return await operation(); }
    finally {
      clearInterval(timer); store.snapshot.settled = true;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([flush(), new Promise<void>(resolve => {
          deadline = setTimeout(resolve, 2_500); deadline.unref?.();
        })]);
      } finally { if (deadline) clearTimeout(deadline); }
    }
  });
}
