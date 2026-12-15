import { currentGenerationExecution } from './execution-context';
import type { GenerationResourceKind } from './scheduling-config';
import { AsyncLocalStorage } from 'node:async_hooks';

export type GenerationTimingPhase = 'resource-queue' | 'model' | 'quota-store' | 'compile' | 'browser' | 'image' | 'video' | 'tts' | 'alignment' | 'static-guidance' | 'model-guidance' | 'preparation' | `wait-${import('./scheduling-config').GenerationResourceKind}` | 'download' | 'persist';
export type GenerationCallTiming = {
  callId: string; source: string; pageId?: string; sectionId?: string; queuedAt: number;
  admittedAt?: number; startedAt?: number; firstOutputAt?: number; finishedAt?: number; savedAt?: number;
  outcome?: 'response' | 'quota-store' | 'model-queue' | 'provider-429' | 'failed';
};
export type GenerationPerformanceSnapshot = {
  schemaVersion: 1; executionId: string; queuedAt: number; startedAt: number; updatedAt: number;
  designHandoffId?: string;
  /** Sum of concurrent work is not course wall time. */
  phases: Partial<Record<GenerationTimingPhase, { count: number; totalMs: number; maxMs: number }>>;
  waiting?: Partial<Record<GenerationResourceKind, number>>;
  pages?: Array<{ pageId: string; phases: GenerationPerformanceSnapshot['phases'] }>;
  calls?: GenerationCallTiming[];
  milestones: Partial<Record<'first-preview' | 'first-resource' | 'core-prepared' | 'core-complete' | 'all-complete', number>>;
  courseQueueMs: number; wallMs: number; settled: boolean;
};
type Store = { snapshot: GenerationPerformanceSnapshot; now: () => number };
const performanceContext = new AsyncLocalStorage<Store>();

export function trackGenerationCall(call: GenerationCallTiming): GenerationCallTiming {
  const snapshot = performanceContext.getStore()?.snapshot;
  if (snapshot) {
    const calls = snapshot.calls ??= [];
    if (calls.length >= 80) {
      const settled = calls.findIndex(item => item.finishedAt !== undefined);
      if (settled >= 0) calls.splice(settled, 1);
    }
    calls.push(call);
  }
  return call;
}

export function trackResourceWait(kind: GenerationResourceKind) {
  const snapshot = performanceContext.getStore()?.snapshot;
  if (!snapshot) return () => {};
  const waiting = snapshot.waiting ??= {};
  waiting[kind] = (waiting[kind] ?? 0) + 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const remaining = (waiting[kind] ?? 1) - 1;
    if (remaining) waiting[kind] = remaining;
    else delete waiting[kind];
  };
}

export function recordGenerationTiming(phase: GenerationTimingPhase, durationMs: number): void {
  const store = performanceContext.getStore();
  if (!store || !Number.isFinite(durationMs) || durationMs < 0) return;
  const add = (phases: GenerationPerformanceSnapshot['phases']) => {
    const aggregate = phases[phase] ??= { count: 0, totalMs: 0, maxMs: 0 };
    aggregate.count++; aggregate.totalMs += durationMs; aggregate.maxMs = Math.max(aggregate.maxMs, durationMs);
  };
  add(store.snapshot.phases);
  const pageId = currentGenerationExecution()?.pageId;
  if (!pageId) return;
  const pages = store.snapshot.pages ??= [];
  let page = pages.find(value => value.pageId === pageId);
  if (!page) { page = { pageId, phases: {} }; pages.push(page); }
  add(page.phases);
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
  const handoff = currentGenerationExecution()?.designHandoffId;
  const store: Store = { now, snapshot: { schemaVersion: 1, executionId: options.executionId,
    ...(handoff ? { designHandoffId: handoff } : {}),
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
