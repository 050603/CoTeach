import { readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { cpus, freemem, totalmem, hostname } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createFifoConcurrencyLimiter, courseGenerationSchedulingKey, setCourseGenerationLlmConcurrency, type FifoConcurrencyLimiter } from './llm-concurrency';
import { recordGenerationTiming } from './performance';
import type { ProviderQuotaRuntimeSnapshot } from './shared-provider-quota';
import { defaultGenerationSchedulingConfig, GENERATION_RESOURCE_KINDS, GENERATION_PRESSURE_SAMPLING_MS,
  GENERATION_SETTINGS_REFRESH_MS, schedulingDeploymentCaps,
  type GenerationResourceKind, type GenerationSchedulingConfig, type ProviderResourceKind } from './scheduling-config';

export type PressureSample = { cpu: number; memoryAvailable: number; eventLoopP95Ms: number; databaseWaitP95Ms?: number };
type Completion = { at: number; durationMs: number };
export type RuntimeCapacitySnapshot = {
  schemaVersion: 1; revision: number; mode: GenerationSchedulingConfig['mode']; timestamp: number;
  processId: number; instanceId?: string; pressure?: PressureSample; configurationError?: string;
  providerQuotas?: ProviderQuotaRuntimeSnapshot[]; providerQuotaError?: string;
  llmDispatch?: ReturnType<FifoConcurrencyLimiter['prioritySnapshot']>;
  deploymentCaps?: Record<GenerationResourceKind, number>;
  pools: Record<GenerationResourceKind, { active: number; queued: number; limit: number; max: number;
    reason: string; pausedUntil: number; completed: number; serviceP95Ms: number }>;
};

type State = { limiter: FifoConcurrencyLimiter; reason: string; changedAt: number; healthySince?: number;
  overloadSince?: number; pausedUntil: number; completions: Completion[];
  probe?: { changedAt: number; throughput: number; serviceMs: number; previous: number } };
const p95 = (values: number[]) => values.length ? [...values].sort((a,b) => a-b)[Math.ceil(values.length * .95) - 1]! : 0;

/** Deterministic controller: pressure only changes new dispatch, never existing
 * promises. Completion samples are required before increasing concurrency. */
export function createGenerationSchedulingController(initial = defaultGenerationSchedulingConfig(), now = Date.now) {
  let config = initial;
  let lastPressure: PressureSample | undefined;
  const deploymentCaps = schedulingDeploymentCaps();
  const states = Object.fromEntries(GENERATION_RESOURCE_KINDS.map(kind => [kind, {
    limiter: createFifoConcurrencyLimiter(Math.min(initial.pools[kind].initial, deploymentCaps[kind]), true,
      kind === 'llm' ? initial.llmCoreReserved : 0), reason: 'initial', changedAt: now(),
    pausedUntil: 0, completions: [],
  }])) as unknown as Record<GenerationResourceKind, State>;
  const maximum = (kind: GenerationResourceKind) => Math.min(config.pools[kind].max, deploymentCaps[kind]);
  const set = (kind: GenerationResourceKind, value: number, reason: string, at = now()) => {
    const state = states[kind];
    state.limiter.setLimit(Math.max(0, Math.min(maximum(kind), value)), kind === 'llm' ? config.llmCoreReserved : 0);
    state.reason = reason; state.changedAt = at; state.healthySince = undefined;
  };
  const stats = (state: State, at: number) => {
    state.completions = state.completions.filter(sample => sample.at >= at - 60_000);
    return { completed: state.completions.length, throughput: state.completions.length / 60,
      serviceMs: p95(state.completions.map(sample => sample.durationMs)) };
  };
  return {
    configure(next: GenerationSchedulingConfig, options: { initialLoad?: boolean } = {}) {
      if (!options.initialLoad && next.revision === config.revision && next.mode === config.mode) return;
      config = next;
      for (const kind of GENERATION_RESOURCE_KINDS) {
        const state = states[kind]; const current = state.limiter.snapshot().limit;
        const target = options.initialLoad || config.mode === 'fixed' ? config.pools[kind].initial
          : Math.max(config.pools[kind].min, Math.min(current, maximum(kind)));
        const limit = state.pausedUntil > now() ? 0 : target;
        // A new process adopts its persisted initial target. Later automatic
        // refreshes preserve pressure/backoff history when capacity is unchanged.
        if (options.initialLoad || config.mode === 'fixed' || current !== limit) {
          set(kind, limit, 'configuration-updated');
          state.probe = undefined;
        } else if (kind === 'llm') state.limiter.setCoreReserved(config.llmCoreReserved);
      }
    },
    sample(sample: PressureSample, at = now()) {
      lastPressure = sample;
      const valid = [sample.cpu, sample.memoryAvailable, sample.eventLoopP95Ms].every(Number.isFinite);
      for (const kind of GENERATION_RESOURCE_KINDS) {
        const state = states[kind]; const summary = stats(state, at);
        if (state.pausedUntil > at) continue;
        if (state.limiter.snapshot().limit === 0) set(kind, config.pools[kind].min, 'provider-cooldown-finished', at);
        if (config.mode === 'fixed') continue;
        if (!valid) { state.healthySince = undefined; continue; }
        const cpuHigh = sample.cpu > config.pressure.cpu;
        if (cpuHigh) state.overloadSince ??= at; else state.overloadSince = undefined;
        const overloaded = (state.overloadSince !== undefined && at - state.overloadSince >= config.pressure.overloadMs)
          || sample.memoryAvailable < config.pressure.memoryAvailable || sample.eventLoopP95Ms > config.pressure.eventLoopP95Ms
          || (sample.databaseWaitP95Ms !== undefined && sample.databaseWaitP95Ms > config.pressure.databaseWaitP95Ms);
        const current = state.limiter.snapshot();
        if (overloaded) {
          state.healthySince = undefined;
          if (at - state.changedAt >= GENERATION_PRESSURE_SAMPLING_MS && current.limit > config.pools[kind].min) {
            set(kind, Math.max(config.pools[kind].min, Math.floor(current.limit / 2)), 'system-pressure', at);
            state.probe = undefined;
          }
          continue;
        }
        // An absent database metric is not evidence that the database is healthy.
        if (sample.databaseWaitP95Ms === undefined || !Number.isFinite(sample.databaseWaitP95Ms)) {
          state.healthySince = undefined; continue;
        }
        state.healthySince ??= at;
        if (state.probe && at - state.probe.changedAt >= config.pressure.healthyMs) {
          if (summary.throughput <= state.probe.throughput && summary.serviceMs > state.probe.serviceMs * 1.1) {
            set(kind, state.probe.previous, 'throughput-regressed', at); state.probe = undefined; continue;
          }
          state.probe = undefined;
        }
        if (at - state.healthySince < config.pressure.healthyMs || at - state.changedAt < config.pressure.healthyMs
          || summary.completed < 3 || !current.queued || current.limit >= maximum(kind)) continue;
        // Upward provider expansion additionally requires verified account quota.
        if ((kind === 'llm' || kind === 'tts' || kind === 'image' || kind === 'video')
          && !config.providerQuotas.some(group => group.verified && group.kinds.includes(kind) && group.concurrency > current.limit)) continue;
        state.probe = { changedAt: at, throughput: summary.throughput, serviceMs: summary.serviceMs, previous: current.limit };
        set(kind, current.limit + 1, 'healthy-backlog', at);
      }
    },
    providerFailure(kind: GenerationResourceKind, status: number, retryAfterMs?: number, at = now()) {
      if (status !== 429 && status !== 503) return;
      const state = states[kind];
      state.pausedUntil = Math.max(state.pausedUntil, at + (retryAfterMs ?? (status === 429 ? 30_000 : 5_000)));
      state.probe = undefined; set(kind, 0, `provider-${status}-backoff`, at);
    },
    async run<T>(kind: GenerationResourceKind, work: () => Promise<T>, options: { signal?: AbortSignal; key?: string; llmClass?: 'core' | 'animation'; recordCompletion?: boolean; recordQueue?: boolean } = {}): Promise<T> {
      const queuedAt = now();
      return states[kind].limiter.run(async () => {
        const started = now();
        if (options.recordQueue !== false) recordGenerationTiming('resource-queue', Math.max(0, started - queuedAt));
        let succeeded = false;
        try { const result = await work(); succeeded = true; return result; }
        finally {
          const durationMs = Math.max(0, now() - started);
          if (options.recordCompletion !== false) {
            if (succeeded) { states[kind].completions.push({ at: now(), durationMs }); stats(states[kind], now()); }
            // Download transfer timing is recorded at the actual transport boundary.
            if (kind !== 'preparation' && kind !== 'download') recordGenerationTiming(kind === 'llm' ? 'model' : kind, durationMs);
          }
        }
      }, options);
    },
    recordCompletion(kind: GenerationResourceKind, durationMs: number) {
      if (!Number.isFinite(durationMs) || durationMs < 0) return;
      states[kind].completions.push({ at: now(), durationMs }); stats(states[kind], now());
    },
    snapshot(): RuntimeCapacitySnapshot {
      const at = now();
      return { schemaVersion: 1, revision: config.revision, mode: config.mode, timestamp: at, processId: process.pid, instanceId: `${hostname()}:${process.pid}`,
        pressure: lastPressure, llmDispatch: states.llm.limiter.prioritySnapshot(), deploymentCaps: { ...deploymentCaps },
        pools: Object.fromEntries(GENERATION_RESOURCE_KINDS.map(kind => {
          const state = states[kind]; const summary = stats(state, at);
          return [kind, { ...state.limiter.snapshot(), max: maximum(kind), reason: state.reason,
            pausedUntil: state.pausedUntil, completed: summary.completed, serviceP95Ms: summary.serviceMs }];
        })) as RuntimeCapacitySnapshot['pools'] };
    },
  };
}

let settings = defaultGenerationSchedulingConfig();
const controller = createGenerationSchedulingController(settings);
let refreshedAt = 0;
let configurationLoaded = false;
let refreshing: Promise<void> | undefined;
let configurationError: string | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let sampling: Promise<void> | undefined;
let samplingStopped = false;
let initialized = false;
let eventLoop: ReturnType<typeof monitorEventLoopDelay> | undefined;
let previousCpu: { idle: number; total: number } | undefined;
let previousContainerCpu: { usageMicros: number; at: number } | undefined;
const databaseWaits: number[] = [];

/** Call at measured DB acquisition/transaction boundaries; no synthetic zero. */
export function reportGenerationDatabaseWait(durationMs: number) {
  if (Number.isFinite(durationMs) && durationMs >= 0) databaseWaits.push(durationMs);
  if (databaseWaits.length > 1_000) databaseWaits.splice(0, databaseWaits.length - 1_000);
}
export function readContainerGenerationResources(read: (path: string) => string = path => readFileSync(path, 'utf8')) {
  const optional = (path: string) => { try { return read(path).trim(); } catch { return undefined; } };
  const positive = (raw?: string) => { const value = Number(raw); return Number.isFinite(value) && value > 0 ? value : undefined; };
  const maximum = optional('/sys/fs/cgroup/cpu.max');
  let cpuCores: number | undefined;
  let cpuUsageMicros: number | undefined;
  if (maximum) {
    const [quota, period] = maximum.split(/\s+/u);
    const parsedQuota = positive(quota), parsedPeriod = positive(period);
    if (parsedQuota && parsedPeriod) cpuCores = parsedQuota / parsedPeriod;
    const raw = optional('/sys/fs/cgroup/cpu.stat')?.match(/^usage_usec\s+(\d+)/mu)?.[1];
    if (raw !== undefined) cpuUsageMicros = Number(raw);
  } else {
    const quota = positive(optional('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'));
    const period = positive(optional('/sys/fs/cgroup/cpu/cpu.cfs_period_us'));
    if (quota && period) cpuCores = quota / period;
    const raw = optional('/sys/fs/cgroup/cpuacct/cpuacct.usage');
    if (raw !== undefined && Number.isFinite(Number(raw))) cpuUsageMicros = Number(raw) / 1_000;
  }
  const memoryLimit = positive(optional('/sys/fs/cgroup/memory.max')) ?? positive(optional('/sys/fs/cgroup/memory/memory.limit_in_bytes'));
  const memoryRaw = optional('/sys/fs/cgroup/memory.current') ?? optional('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  const memoryUsed = memoryRaw !== undefined && Number.isFinite(Number(memoryRaw)) ? Number(memoryRaw) : undefined;
  return { cpuCores, cpuUsageMicros, memoryLimit, memoryUsed };
}
export function readHostAvailableMemory(read: () => string = () => readFileSync('/proc/meminfo', 'utf8')): number {
  try {
    const available = read().match(/^MemAvailable:\s+(\d+)\s+kB\s*$/m)?.[1];
    if (available !== undefined) return Number(available) * 1024;
  } catch { /* /proc is unavailable on non-Linux hosts. */ }
  return freemem();
}
function readPressure(): PressureSample {
  const aggregate = cpus().reduce((value, cpu) => ({ idle: value.idle + cpu.times.idle,
    total: value.total + Object.values(cpu.times).reduce((sum, count) => sum + count, 0) }), { idle: 0, total: 0 });
  const deltaTotal = previousCpu ? aggregate.total - previousCpu.total : 0;
  let usage = previousCpu && deltaTotal > 0 ? 1 - (aggregate.idle - previousCpu.idle) / deltaTotal : Number.NaN;
  previousCpu = aggregate;
  const container = readContainerGenerationResources();
  const sampledAt = performance.now();
  if (container.cpuCores !== undefined) {
    usage = container.cpuUsageMicros !== undefined && previousContainerCpu && sampledAt > previousContainerCpu.at
      ? Math.max(0, (container.cpuUsageMicros - previousContainerCpu.usageMicros) / ((sampledAt - previousContainerCpu.at) * 1_000 * container.cpuCores)) : Number.NaN;
  }
  previousContainerCpu = container.cpuUsageMicros === undefined ? undefined : { usageMicros: container.cpuUsageMicros, at: sampledAt };
  const hostMemoryAvailable = readHostAvailableMemory() / totalmem();
  const memoryAvailable = container.memoryLimit !== undefined && container.memoryLimit < totalmem()
    ? container.memoryUsed === undefined ? Number.NaN : Math.max(0, 1 - container.memoryUsed / container.memoryLimit)
    : hostMemoryAvailable;
  const delay = eventLoop && eventLoop.count > 0 ? eventLoop.percentile(95) / 1e6 : Number.NaN;
  eventLoop?.reset();
  const waits = databaseWaits.splice(0);
  return { cpu: usage, memoryAvailable, eventLoopP95Ms: delay,
    ...(waits.length ? { databaseWaitP95Ms: p95(waits) } : {}) };
}
function startSampling() {
  if (samplingStopped || timer || process.env.NODE_ENV === 'test') return;
  eventLoop = monitorEventLoopDelay({ resolution: 20 }); eventLoop.enable();
  timer = setInterval(() => {
    if (!samplingStopped) void sampleAndPublish().catch(() => { /* Stored in the runtime diagnostic; retry on the next tick. */ });
  }, GENERATION_PRESSURE_SAMPLING_MS);
  timer.unref();
}
function sampleAndPublish(): Promise<void> {
  if (sampling) return sampling;
  sampling = (async () => {
    await refreshGenerationScheduling(true);
    if (samplingStopped) return;
    controller.sample(readPressure());
    setCourseGenerationLlmConcurrency(controller.snapshot().pools.llm.limit, settings.llmCoreReserved);
    await publishGenerationCapacitySnapshot();
    if (!samplingStopped) initialized = true;
  })().catch(error => {
    configurationError = error instanceof Error ? error.message : '调度配置或共享容量服务不可用';
    throw error;
  }).finally(() => { sampling = undefined; });
  return sampling;
}
/** Explicit runtime entry, never an import side effect: idle workers must
 * refresh settings and publish capacity before their first paid task. */
export async function initializeGenerationScheduling(): Promise<void> {
  samplingStopped = false;
  startSampling();
  if (!initialized) await sampleAndPublish();
}
/** Drain an already running tick before DB/Redis clients are closed. */
export async function stopGenerationScheduling(): Promise<void> {
  samplingStopped = true;
  if (timer) { clearInterval(timer); timer = undefined; }
  eventLoop?.disable(); eventLoop = undefined;
  await sampling?.catch(() => {});
  initialized = false;
}

export async function refreshGenerationScheduling(force = false): Promise<void> {
  if (!force && configurationLoaded && Date.now() - refreshedAt < GENERATION_SETTINGS_REFRESH_MS) return;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const { getGenerationSchedulingSettings } = await import('./scheduling-settings');
    const loaded = await getGenerationSchedulingSettings();
    controller.configure(loaded, { initialLoad: !configurationLoaded });
    settings = loaded; refreshedAt = Date.now(); configurationLoaded = true; configurationError = undefined;
    const { courseWorkerScheduler } = await import('./worker-scheduler');
    courseWorkerScheduler.setLimit(loaded.participatingCourses);
    setCourseGenerationLlmConcurrency(controller.snapshot().pools.llm.limit, settings.llmCoreReserved);
    startSampling();
  })().finally(() => { refreshing = undefined; });
  return refreshing;
}
export function currentGenerationSchedulingConfig() { return settings; }
const resourceContext = new AsyncLocalStorage<ReadonlySet<GenerationResourceKind>>();
export async function withGenerationResource<T>(kind: GenerationResourceKind, work: () => Promise<T>, options: { signal?: AbortSignal; key?: string; llmClass?: 'core' | 'animation'; recordCompletion?: boolean; recordQueue?: boolean } = {}) {
  if (resourceContext.getStore()?.has(kind)) return work();
  await refreshGenerationScheduling();
  return controller.run(kind, () => resourceContext.run(new Set([...(resourceContext.getStore() ?? []), kind]), work), {
    ...options, key: options.key ?? courseGenerationSchedulingKey(),
  });
}
export function reportGenerationResourceCompletion(kind: GenerationResourceKind, durationMs: number) { controller.recordCompletion(kind, durationMs); }
export function reportSchedulingProviderFailure(kind: GenerationResourceKind, status: number, retryAfterMs?: number) {
  controller.providerFailure(kind, status, retryAfterMs);
  if (kind === 'llm') setCourseGenerationLlmConcurrency(controller.snapshot().pools.llm.limit, settings.llmCoreReserved);
}
export function generationCapacitySnapshot(): RuntimeCapacitySnapshot { return { ...controller.snapshot(), configurationError }; }

const SNAPSHOTS_KEY = 'openpbl:generation:capacity:v1';
async function capacityRedisOperation<T>(operation: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('共享容量 Redis 操作超时，尚未确认调度初始化')), 2_500);
    })]);
  } finally { if (timeout) clearTimeout(timeout); }
}
async function publishGenerationCapacitySnapshot() {
  const { getRedisClient } = await import('@/lib/redis/client');
  const redis = await capacityRedisOperation(getRedisClient());
  if (!redis) throw new Error('共享容量 Redis 不可用，尚未确认调度初始化');
  await capacityRedisOperation(redis.hSet(SNAPSHOTS_KEY, `${hostname()}:${process.pid}`, JSON.stringify(generationCapacitySnapshot())));
  await capacityRedisOperation(redis.expire(SNAPSHOTS_KEY, 60));
}
export async function readGenerationCapacitySnapshots(): Promise<RuntimeCapacitySnapshot[]> {
  // The first administrator GET must start Web sampling too; displaying
  // process capacity must not depend on first saving settings or buying work.
  await initializeGenerationScheduling().catch(() => {});
  const { getRedisClient } = await import('@/lib/redis/client');
  let records: Record<string, string> = {};
  try {
    const redis = await capacityRedisOperation(getRedisClient());
    if (redis) records = await capacityRedisOperation(redis.hGetAll(SNAPSHOTS_KEY));
  } catch (error) { configurationError = error instanceof Error ? error.message : '共享容量服务不可用'; }
  const snapshots: RuntimeCapacitySnapshot[] = Object.values(records).flatMap(raw => {
    try { const parsed = JSON.parse(raw) as RuntimeCapacitySnapshot; return parsed.schemaVersion === 1 && parsed.timestamp > Date.now() - 30_000 ? [parsed] : []; }
    catch { return []; }
  });
  const local = generationCapacitySnapshot();
  try {
    const { readSharedProviderQuotaSnapshots } = await import('./shared-provider-quota');
    local.providerQuotas = await readSharedProviderQuotaSnapshots();
  } catch (error) { local.providerQuotaError = error instanceof Error ? error.message : '共享额度服务不可用'; }
  return [...snapshots.filter(snapshot => (snapshot.instanceId ?? String(snapshot.processId)) !== local.instanceId), local];
}

/** Ready operations may borrow a verified account's capacity; unverified
 * providers retain their established metadata/environment limit. */
export function generationProviderReadyConcurrency(kind: ProviderResourceKind, providerId: string, fallback: number): number {
  const group = settings.providerQuotas.find(value => value.verified && value.kinds.includes(kind) && value.providerIds.includes(providerId));
  return Math.max(1, Math.min(group?.concurrency ?? fallback, settings.pools[kind].max, schedulingDeploymentCaps()[kind]));
}
