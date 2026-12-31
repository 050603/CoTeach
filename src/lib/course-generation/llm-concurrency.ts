import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { currentGenerationExecution } from './execution-context';
import { randomUUID } from "node:crypto";

export type CourseGenerationCallUsage = {
  callId: string;
  source: string;
  designHandoffId?: string;
  recoveryRequestId?: string;
  modelId?: string;
  provider?: string;
  requestFingerprint?: string;
  pageId?: string;
  sectionId?: string;
  purpose?: string;
  attempt: number;
  transportRetry: boolean;
  outcome: "response" | "failed" | "aborted";
  totalTokens: number;
  queuedAt?: number;
  startedAt?: number;
  queueMs?: number;
  durationMs?: number;
  firstOutputMs?: number;
  lastOutputMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Cache and reasoning counts are subsets, never added to totalTokens. */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  usageSource: "provider" | "estimated";
};

export type CourseGenerationTokenUsageDetails = Partial<CourseGenerationCallUsage> & {
  inputCharacters?: number;
  outputCharacters?: number;
  reasoningCharacters?: number;
};

type CallMetadata = Pick<CourseGenerationCallUsage,
  "callId" | "source" | "modelId" | "provider" | "attempt" | "transportRetry" | "recoveryRequestId"
  | "requestFingerprint" | "pageId" | "sectionId" | "purpose" | "queuedAt" | "startedAt" | "queueMs">;

type CourseGenerationLlmContext = {
  workload: "course-generation";
  courseId?: string;
  teacherId?: string;
  onTokenUsage?: (
    totalTokens: number,
    source: "provider" | "estimated",
  ) => Promise<void> | void;
  onCallUsage?: (usage: CourseGenerationCallUsage) => Promise<void> | void;
  call?: Partial<CallMetadata>;
};

export function estimateCourseGenerationTokens(characterCount: number): number {
  if (!Number.isFinite(characterCount) || characterCount <= 0) return 0;
  // Course prompts mix Chinese prose, JSON and English identifiers. A token
  // per 2.5 characters is intentionally a simple UI estimate for providers
  // that do not return usage metadata.
  return Math.ceil(characterCount / 2.5);
}

export async function reportCourseGenerationTokenUsage(
  reportedTotal: number | null | undefined,
  fallbackCharacterCount = 0,
  details: CourseGenerationTokenUsageDetails = {},
): Promise<void> {
  const store = context.getStore();
  if (!store?.onTokenUsage && !store?.onCallUsage) return;
  const tokens = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.round(value)) : undefined;
  const reported = tokens(reportedTotal);
  const inputTokens = tokens(details.inputTokens);
  const outputTokens = tokens(details.outputTokens);
  const derivedTotal = inputTokens !== undefined && outputTokens !== undefined
    ? inputTokens + outputTokens : undefined;
  const providerTotal = reported ?? derivedTotal;
  const totalTokens = providerTotal ?? estimateCourseGenerationTokens(fallbackCharacterCount);
  const usageSource = details.usageSource ?? (providerTotal !== undefined ? "provider" : "estimated");
  const metadata = { ...details, ...store?.call };
  const handoff = currentGenerationExecution()?.designHandoffId;
  const usage: CourseGenerationCallUsage = {
    callId: metadata.callId ?? randomUUID(),
    ...(handoff ? { designHandoffId: handoff } : {}),
    ...(metadata.recoveryRequestId ? { recoveryRequestId: metadata.recoveryRequestId } : {}),
    source: metadata.source ?? "unknown",
    ...(metadata.provider ? { provider: metadata.provider } : {}),
    ...(metadata.modelId ? { modelId: metadata.modelId } : {}),
    ...(metadata.requestFingerprint ? { requestFingerprint: metadata.requestFingerprint } : {}),
    ...(metadata.pageId ? { pageId: metadata.pageId } : {}),
    ...(metadata.sectionId ? { sectionId: metadata.sectionId } : {}),
    ...(metadata.purpose ? { purpose: metadata.purpose } : {}),
    attempt: metadata.attempt ?? 1,
    transportRetry: metadata.transportRetry ?? false,
    outcome: details.outcome ?? "response",
    totalTokens,
    usageSource,
    ...Object.fromEntries((["queuedAt", "startedAt", "queueMs", "durationMs", "firstOutputMs", "lastOutputMs"] as const)
      .flatMap(key => typeof metadata[key] === "number" && Number.isFinite(metadata[key]) && metadata[key]! >= 0 ? [[key, metadata[key]]] : [])),
    inputTokens: inputTokens ?? (providerTotal === undefined && details.inputCharacters !== undefined
      ? estimateCourseGenerationTokens(details.inputCharacters) : undefined),
    outputTokens: outputTokens ?? (providerTotal === undefined && details.outputCharacters !== undefined
      ? estimateCourseGenerationTokens(details.outputCharacters + (details.reasoningCharacters ?? 0)) : undefined),
    cacheReadTokens: tokens(details.cacheReadTokens),
    cacheWriteTokens: tokens(details.cacheWriteTokens),
    reasoningTokens: tokens(details.reasoningTokens) ?? (providerTotal === undefined && details.reasoningCharacters !== undefined
      ? estimateCourseGenerationTokens(details.reasoningCharacters) : undefined),
  };
  let callbackFailure: unknown;
  let callbackFailed = false;
  try {
    // Record a zero-token refusal as a call too, so retry costs remain visible.
    await store?.onCallUsage?.(usage);
  } catch (error) {
    callbackFailure = error;
    callbackFailed = true;
  }
  try {
    if (totalTokens > 0) await store?.onTokenUsage?.(totalTokens, usageSource);
  } catch (error) {
    callbackFailure ??= error;
    callbackFailed = true;
  }
  if (callbackFailed) {
    throw Object.assign(new Error("Could not persist course model usage", { cause: callbackFailure }), {
      code: "COURSE_TOKEN_USAGE_PERSISTENCE_FAILED", isRetryable: false,
    });
  }
}

type QueuedTask<T> = {
  fn: () => Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
  signal?: AbortSignal;
  key: string;
  llmClass?: 'core' | 'animation';
  ticket?: number | null;
  pagePriority: number;
  removeAbortListener?: () => void;
};

export type FifoConcurrencyLimiter = {
  run<T>(fn: () => Promise<T>, options?: { signal?: AbortSignal; key?: string; llmClass?: 'core' | 'animation' }): Promise<T>;
  activeForTicket(ticket: number): number;
  snapshot(): { active: number; queued: number; limit: number };
  prioritySnapshot(): { coreReserved: number; effectiveCoreReserved: number; activeCore: number; activeAnimation: number; queuedCore: number; queuedAnimation: number };
  /** A lower target drains in-flight requests; zero pauses new dispatch. */
  setLimit(limit: number, coreReserved?: number): void;
  setCoreReserved(coreReserved: number): void;
};

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Course generation LLM request aborted while queued");
}

export function createFifoConcurrencyLimiter(rawLimit: number, fair = false, initialCoreReserved = 0): FifoConcurrencyLimiter {
  let limit = Number.isFinite(rawLimit) ? Math.max(0, Math.floor(rawLimit)) : 1;
  let coreReserved = Number.isFinite(initialCoreReserved) ? Math.max(0, Math.floor(initialCoreReserved)) : 0;
  let active = 0;
  let activeAnimation = 0;
  const queue: Array<QueuedTask<unknown>> = [];
  const activeByTeacher = new Map<string, number>();
  const activeByTicket = new Map<number, number>();
  const lastScheduled = new Map<string, number>();
  let scheduleSequence = 0;
  const effectiveCoreReserved = () => Math.min(coreReserved, Math.max(0, limit - 1));
  // A teacher preparing the next page may briefly own no requests. Keep
  // their turn across that gap, bounded like the shared Redis history.
  const trimTeacherTurns = () => {
    if (!active && !queue.length) { lastScheduled.clear(); scheduleSequence = 0; return; }
    if (lastScheduled.size <= 1024) return;
    const waiting = new Set(queue.map(task => task.key));
    for (const key of lastScheduled.keys()) {
      if (!activeByTeacher.has(key) && !waiting.has(key)) lastScheduled.delete(key);
      if (lastScheduled.size <= 1024) break;
    }
  };
  const precedes = (candidate: QueuedTask<unknown>, selected: QueuedTask<unknown>) => {
    // Admission is FIFO. Once participating, multiple courses owned by one
    // teacher share a turn. Tickets still order that teacher's runnable work.
    if (fair && candidate.key !== selected.key) {
      const key = candidate.key, other = selected.key;
      const difference = (activeByTeacher.get(key) ?? 0) - (activeByTeacher.get(other) ?? 0)
        || (lastScheduled.get(key) ?? -1) - (lastScheduled.get(other) ?? -1);
      if (difference) return difference < 0;
    }
    return candidate.ticket != null && selected.ticket != null && (candidate.ticket < selected.ticket
      || candidate.ticket === selected.ticket && candidate.pagePriority < selected.pagePriority);
  };

  const pump = () => {
    while (active < limit && queue.length > 0) {
      let next = -1;
      for (let index = 0; index < queue.length; index += 1) {
        if (queue[index]!.llmClass === 'animation' && activeAnimation >= limit - effectiveCoreReserved()) continue;
        if (next < 0 || precedes(queue[index]!, queue[next]!)) next = index;
      }
      if (next < 0) break;
      const task = queue.splice(next, 1)[0]!;
      task.removeAbortListener?.();
      if (task.signal?.aborted) {
        task.reject(abortReason(task.signal));
        continue;
      }
      active += 1;
      if (task.llmClass === 'animation') activeAnimation += 1;
      const key = task.key;
      lastScheduled.delete(key);
      lastScheduled.set(key, scheduleSequence++);
      activeByTeacher.set(key, (activeByTeacher.get(key) ?? 0) + 1);
      const ticket = task.ticket;
      if (ticket != null) activeByTicket.set(ticket, (activeByTicket.get(ticket) ?? 0) + 1);
      // Promise.resolve also catches a synchronous provider callback failure.
      void Promise.resolve().then(() => {
        if (task.signal?.aborted) throw abortReason(task.signal);
        return task.fn();
      })
        .then(task.resolve, task.reject)
        .finally(() => {
          active -= 1;
          if (task.llmClass === 'animation') activeAnimation -= 1;
          const remaining = (activeByTeacher.get(key) ?? 1) - 1;
          if (remaining) activeByTeacher.set(key, remaining); else activeByTeacher.delete(key);
          if (ticket != null) {
            const count = (activeByTicket.get(ticket) ?? 1) - 1;
            if (count) activeByTicket.set(ticket, count); else activeByTicket.delete(ticket);
          }
          pump();
          trimTeacherTurns();
        });
    }
  };

  return {
    run<T>(fn: () => Promise<T>, options?: { signal?: AbortSignal; key?: string; llmClass?: 'core' | 'animation' }): Promise<T> {
      const signal = options?.signal;
      if (signal?.aborted) return Promise.reject(abortReason(signal));
      return new Promise<T>((resolve, reject) => {
        // Pump may run when another teacher releases a slot. Bind all async
        // stores now, including execution/recovery identity and usage callbacks.
        const execution = currentGenerationExecution();
        const ticket = execution?.queueTicketId;
        const key = options?.key ?? courseGenerationSchedulingKey() ?? (ticket != null ? `ticket:${ticket}` : '');
        const task: QueuedTask<T> = { fn: AsyncResource.bind(fn), resolve, reject, signal, ticket, key,
          pagePriority: execution?.pagePriority ?? 2, llmClass: options?.llmClass };
        if (signal) {
          const onAbort = () => {
            const index = queue.indexOf(task as QueuedTask<unknown>);
            if (index < 0) return;
            queue.splice(index, 1);
            trimTeacherTurns();
            reject(abortReason(signal));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          task.removeAbortListener = () => signal.removeEventListener("abort", onAbort);
        }
        queue.push(task as QueuedTask<unknown>);
        pump();
      });
    },
    activeForTicket: ticket => activeByTicket.get(ticket) ?? 0,
    snapshot: () => ({ active, queued: queue.length, limit }),
    prioritySnapshot: () => ({ coreReserved, effectiveCoreReserved: effectiveCoreReserved(), activeCore: active - activeAnimation,
      activeAnimation, queuedCore: queue.filter(task => task.llmClass !== 'animation').length,
      queuedAnimation: queue.filter(task => task.llmClass === 'animation').length }),
    setLimit(value, reserved) {
      if (!Number.isFinite(value)) return;
      limit = Math.max(0, Math.floor(value));
      if (reserved !== undefined && Number.isFinite(reserved)) coreReserved = Math.max(0, Math.floor(reserved));
      pump();
    },
    setCoreReserved(value) {
      if (!Number.isFinite(value)) return;
      coreReserved = Math.max(0, Math.floor(value));
      pump();
    },
  };
}

export function resolveCourseGenerationLlmConcurrency(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number.parseInt(
    env.COURSE_GENERATION_LLM_CONCURRENCY ?? env.PARALLEL_SCENE_CONCURRENCY ?? "",
    10,
  );
  const requested = Number.isFinite(configured) && configured > 0 ? configured : 4;
  const verified = Number.parseInt(env.COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY ?? "4", 10);
  const cap = Number.isFinite(verified) && verified > 0 ? verified : 4;
  return Math.min(cap, Math.max(1, requested));
}

declare global {
  var __openPblCourseGenerationLlmContext: AsyncLocalStorage<CourseGenerationLlmContext> | undefined;
  var __openPblCourseGenerationLlmLimiter: FifoConcurrencyLimiter | undefined;
}

const context = globalThis.__openPblCourseGenerationLlmContext
  ?? new AsyncLocalStorage<CourseGenerationLlmContext>();
globalThis.__openPblCourseGenerationLlmContext = context;

const limiter = globalThis.__openPblCourseGenerationLlmLimiter
  ?? createFifoConcurrencyLimiter(resolveCourseGenerationLlmConcurrency(), true);
globalThis.__openPblCourseGenerationLlmLimiter = limiter;

export function isCourseGenerationLlmContext(): boolean {
  return context.getStore()?.workload === "course-generation";
}

export function runWithCourseGenerationLlmContext<T>(
  fn: () => T,
  options: Pick<CourseGenerationLlmContext, "courseId" | "teacherId" | "onTokenUsage" | "onCallUsage"> = {},
): T {
  return context.run({ workload: "course-generation", ...options }, fn);
}

/** Attribute usage to one provider request without replacing the job callbacks. */
export function runWithCourseGenerationLlmCallContext<T>(
  fn: () => T,
  metadata: Partial<CallMetadata>,
): T {
  const store = context.getStore();
  return store ? context.run({ ...store, call: { ...store.call, ...metadata } }, fn) : fn();
}

export function withCourseGenerationLlmSlot<T>(
  fn: () => Promise<T>,
  options?: { signal?: AbortSignal; key?: string; llmClass?: 'core' | 'animation' },
): Promise<T> {
  return isCourseGenerationLlmContext()
    ? limiter.run(fn, { ...options, key: options?.key ?? courseGenerationSchedulingKey() })
    : fn();
}

/** Read-only diagnostics used by worker capacity and real-provider acceptance. */
export function courseGenerationLlmConcurrencySnapshot() { return limiter.snapshot(); }

/** Shared fair key across model, browser and media pools. */
export function courseGenerationSchedulingKey(): string | undefined {
  const store = context.getStore();
  return store?.teacherId ?? store?.courseId;
}

export function setCourseGenerationLlmConcurrency(limit: number, coreReserved?: number): void { limiter.setLimit(limit, coreReserved); }

/** Starts service timing only after all provider/local queue admission. */
export function markCourseGenerationLlmStarted(at: number, queueMs: number): void {
  const store = context.getStore();
  if (store && Number.isFinite(at) && at >= 0 && Number.isFinite(queueMs) && queueMs >= 0) {
    store.call = { ...store.call, startedAt: at, queueMs };
  }
}
