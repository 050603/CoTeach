// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const runtime=vi.hoisted(()=>({load:vi.fn(),redis:vi.fn(),hSet:vi.fn(),expire:vi.fn(),hGetAll:vi.fn(),setLimit:vi.fn(),providerSnapshots:vi.fn()}));
vi.mock('./scheduling-settings',()=>({getGenerationSchedulingSettings:runtime.load}));
vi.mock('./worker-scheduler',()=>({courseWorkerScheduler:{setLimit:runtime.setLimit}}));
vi.mock('@/lib/redis/client',()=>({getRedisClient:runtime.redis}));
vi.mock('./shared-provider-quota',()=>({readSharedProviderQuotaSnapshots:runtime.providerSnapshots}));
import { createGenerationSchedulingController, readContainerGenerationResources, initializeGenerationScheduling,
  stopGenerationScheduling, readGenerationCapacitySnapshots, generationCapacitySnapshot, readHostAvailableMemory } from './scheduling-controller';
import { defaultGenerationSchedulingConfig, generationSchedulingConstraints, generationSchedulingConfigSchema,
  GENERATION_PRESSURE_SAMPLING_MS, GENERATION_SETTINGS_REFRESH_MS, schedulingDeploymentCaps,
  validateGenerationSchedulingConfig } from './scheduling-config';
const gate = () => { let release!: () => void; return { promise: new Promise<void>(done => { release = done; }), release: () => release() }; };
const flush = async () => { for (let i=0;i<8;i++) await Promise.resolve(); };
const healthy = { cpu: .1, memoryAvailable: .8, eventLoopP95Ms: 10, databaseWaitP95Ms: 5 };
beforeEach(()=>{
  vi.resetAllMocks();runtime.load.mockResolvedValue({...defaultGenerationSchedulingConfig(),revision:1});
  runtime.redis.mockResolvedValue({hSet:runtime.hSet,expire:runtime.expire,hGetAll:runtime.hGetAll});
  runtime.hSet.mockResolvedValue(1);runtime.expire.mockResolvedValue(1);runtime.hGetAll.mockResolvedValue({});runtime.providerSnapshots.mockResolvedValue([]);
});
afterEach(async()=>{await stopGenerationScheduling();vi.useRealTimers();vi.unstubAllEnvs();});

describe('generation adaptive capacity', () => {
  it('includes reclaimable host page cache in measured available memory', () => {
    expect(readHostAvailableMemory(() => 'MemFree: 4096 kB\nMemAvailable: 1048576 kB\n')).toBe(1024 ** 3);
  });
  it('reports effective deployment constraints and their actual environment or default source without exposing environment contents', () => {
    const env = { COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: '24', COURSE_GENERATION_BROWSER_VERIFIED_MAX_CONCURRENCY: '100',
      COURSE_GENERATION_IMAGE_VERIFIED_MAX_CONCURRENCY: 'invalid', COURSE_GENERATION_VIDEO_VERIFIED_MAX_CONCURRENCY: '0',
      COURSE_GENERATION_TTS_VERIFIED_MAX_CONCURRENCY: '-1', COURSE_GENERATION_ACTIVE_COURSES: '1', API_KEY: 'must-not-leak' };
    const constraints = generationSchedulingConstraints(env);
    expect(constraints).toEqual({ schemaVersion: 1,
      deploymentCaps: { llm: 24, browser: 64, image: 1, video: 1, tts: 2, download: 4, preparation: 4 },
      deploymentSources: { llm: 'environment', browser: 'environment', image: 'default', video: 'default', tts: 'default', download: 'default', preparation: 'default' },
      resourceConcurrencyMaximum: 64, participatingCoursesMaximum: 20, settingsRefreshMs: 10_000, pressureSamplingMs: 10_000 });
    expect(schedulingDeploymentCaps(env)).toEqual(constraints.deploymentCaps);
    expect(JSON.stringify(constraints)).not.toContain('must-not-leak');
    expect(generationSchedulingConstraints({}).deploymentCaps).toEqual(
      Object.fromEntries(Object.entries(defaultGenerationSchedulingConfig().pools).map(([kind, pool]) => [kind, pool.max])));
    const config = defaultGenerationSchedulingConfig(); config.pools.llm = { min: 1, initial: 64, max: 64 };
    expect(validateGenerationSchedulingConfig(config, { COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: '100' }).participatingCourses)
      .toBe(constraints.participatingCoursesMaximum);
    expect(generationSchedulingConfigSchema.safeParse({ ...config, participatingCourses: constraints.participatingCoursesMaximum + 1 }).success).toBe(false);
    expect(generationSchedulingConfigSchema.safeParse({ ...config, pools: { ...config.pools, llm: { min: 1, initial: 64, max: constraints.resourceConcurrencyMaximum + 1 } } }).success).toBe(false);
  });
  it('captures each process deployment caps independently and keeps snapshots from mutating the execution ceiling', () => {
    vi.stubEnv('COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY', '6');
    const web = createGenerationSchedulingController();
    vi.stubEnv('COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY', '24');
    const worker = createGenerationSchedulingController();
    const config = defaultGenerationSchedulingConfig(); config.pools.llm = { min: 1, initial: 24, max: 24 };
    web.configure(config, { initialLoad: true }); worker.configure(config, { initialLoad: true });
    expect(web.snapshot()).toMatchObject({ deploymentCaps: { llm: 6 }, pools: { llm: { limit: 6, max: 6 } } });
    expect(worker.snapshot()).toMatchObject({ deploymentCaps: { llm: 24 }, pools: { llm: { limit: 24, max: 24 } } });
    web.snapshot().deploymentCaps!.llm = 64;
    expect(web.snapshot()).toMatchObject({ deploymentCaps: { llm: 6 }, pools: { llm: { max: 6 } } });
  });
  it('keeps the verified default at four and validates caps and distinct account groups', () => {
    expect(defaultGenerationSchedulingConfig().pools.llm).toEqual({ min: 1, initial: 4, max: 4 });
    const config = defaultGenerationSchedulingConfig(); config.pools.llm.max = 6;
    expect(() => validateGenerationSchedulingConfig(config, {})).toThrow('部署保护上限');
    expect(validateGenerationSchedulingConfig(config, { COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: '6' }).pools.llm.max).toBe(6);
    config.pools.llm.max = 4;
    config.providerQuotas = ['a','b'].map(id => ({ id, providerIds:['same'], kinds:['llm'], concurrency:4, verified:true, models:{} }));
    expect(() => validateGenerationSchedulingConfig(config)).toThrow('只能绑定一个');
    config.providerQuotas = [{ id: 'one', providerIds: ['one'], kinds: ['llm'], concurrency: 4, requestsPerMinute: 600, verified: true, models: {} }];
    expect(validateGenerationSchedulingConfig(config).providerQuotas[0]?.requestsPerMinute).toBe(600);
  });
  it('reduces dispatch under pressure without interrupting paid requests', async () => {
    let now=0; const controller=createGenerationSchedulingController(undefined,()=>now);
    const releases=Array.from({length:5},gate); const started:number[]=[];
    const work=releases.map((release,i)=>controller.run('llm',async()=>{started.push(i);await release.promise;},{key:String(i)}));
    await flush(); expect(started).toHaveLength(4);
    now=10_000; controller.sample({...healthy,memoryAvailable:.1});
    expect(controller.snapshot().pools.llm).toMatchObject({active:4,queued:1,limit:2,reason:'system-pressure'});
    releases[0]!.release(); releases[1]!.release(); await flush(); expect(started).toHaveLength(4);
    releases[2]!.release(); await flush(); expect(started).toHaveLength(5);
    releases.forEach(release=>release.release()); await Promise.all(work);
  });
  it('requires sustained CPU pressure and does not guess health when a metric is absent', async () => {
    let now=10_000; const controller=createGenerationSchedulingController(undefined,()=>now);
    controller.sample({...healthy,cpu:.9}); now+=20_000; controller.sample({...healthy,cpu:.9});
    expect(controller.snapshot().pools.llm.limit).toBe(4);
    now+=10_000; controller.sample({...healthy,cpu:.9}); expect(controller.snapshot().pools.llm.limit).toBe(2);
    now+=20_000; controller.sample({...healthy,cpu:.9}); expect(controller.snapshot().pools.llm.limit).toBe(2);
    const withoutDb={cpu:.1,memoryAvailable:.8,eventLoopP95Ms:10};
    now+=120_000; controller.sample(withoutDb); now+=120_000; controller.sample(withoutDb);
    expect(controller.snapshot().pools.llm.limit).toBe(2);
  });
  it('holds capacity across a single slow database sample and reduces it under persistent latency', () => {
    let now = 10_000;
    const controller = createGenerationSchedulingController(undefined, () => now);
    const high = { ...healthy, databaseWaitP95Ms: 1_000 };
    controller.sample(high);
    now += 10_000; controller.sample(healthy);
    expect(controller.snapshot().pools.llm.limit).toBe(4);
    now += 10_000; controller.sample(high);
    now += 30_000; controller.sample(high);
    expect(controller.snapshot().pools.llm.limit).toBe(2);
  });

  it('gradually restores the prior baseline for ten teachers after local pressure and successful long calls', async () => {
    let now = 0;
    const controller = createGenerationSchedulingController(undefined, () => now);
    now = 10_000;
    controller.sample({ ...healthy, memoryAvailable: 0.1 });
    now = 20_000;
    controller.sample({ ...healthy, memoryAvailable: 0.1 });
    expect(controller.snapshot().pools.llm.limit).toBe(1);

    const gates = Array.from({ length: 10 }, gate);
    const work = gates.map((item, index) => controller.run('llm', () => item.promise, { key: String(index) }));
    try {
      controller.sample(healthy);
      for (const expected of [2, 3, 4]) {
        now += 10_000;
        controller.sample(healthy);
        expect(controller.snapshot().pools.llm.limit).toBe(expected);
        now += 10_000;
        controller.sample(healthy);
      }
    } finally { gates.forEach(item => item.release()); await Promise.all(work); }
  });

  it('recovers on two healthy samples with ready courses still in the admission queue', async () => {
    let now = 10_000;
    const controller = createGenerationSchedulingController(undefined, () => now);
    const held = gate();
    controller.sample({ ...healthy, memoryAvailable: 0.1 });
    const calls = [controller.run('llm', () => held.promise), controller.run('llm', () => held.promise)];
    try {
      expect(controller.snapshot().pools.llm).toMatchObject({ limit: 2, queued: 0, active: 2 });
      now += 10_000; controller.noteReady('llm'); controller.sample(healthy);
      now += 10_000; controller.noteReady('llm'); controller.sample(healthy);
      expect(controller.snapshot().pools.llm.limit).toBe(3);
    } finally { held.release(); await Promise.all(calls); }
  });
  it('discards the host recovery allowance when the provider reports throttling', async () => {
    let now = 0;
    const controller = createGenerationSchedulingController(undefined, () => now);
    now = 10_000;
    controller.sample({ ...healthy, memoryAvailable: 0.1 });
    controller.providerFailure('llm', 429, 30_000);
    now += 30_000;
    controller.sample(healthy);
    const held = gate();
    const work = Array.from({ length: 3 }, () => controller.run('llm', () => held.promise));
    try {
      now += 65_000;
      for (let i = 0; i < 3; i++) controller.recordCompletion('llm', 60_000);
      controller.sample(healthy);
      expect(controller.snapshot().pools.llm.limit).toBe(1);
    } finally { held.release(); await Promise.all(work); }
  });
  it('uses a cooldown for 429 and resumes only new dispatch after it expires', async () => {
    let now=0; const controller=createGenerationSchedulingController(undefined,()=>now);
    controller.providerFailure('llm',429,30_000);
    const work=controller.run('llm',async()=>42);
    await flush(); expect(controller.snapshot().pools.llm).toMatchObject({active:0,queued:1,limit:0});
    now=29_000; controller.sample(healthy); expect(controller.snapshot().pools.llm.limit).toBe(0);
    now=30_000; controller.sample(healthy); await expect(work).resolves.toBe(42);
  });
  it('borrows idle capacity and restores queue attribution across all resource kinds', async () => {
    const controller=createGenerationSchedulingController(); const held=gate(); const order:string[]=[];
    const a=controller.run('video',async()=>{order.push('a');await held.promise;},{key:'a'});
    const waiting=controller.run('video',async()=>{order.push('a-queued');},{key:'a'});
    const b=controller.run('video',async()=>{order.push('b');},{key:'b'});
    await flush(); held.release(); await Promise.all([a,waiting,b]); expect(order).toEqual(['a','b','a-queued']);
  });
  it('signals a returned slot after success or error and a raised limit, but not an aborted waiter', async () => {
    const initial = defaultGenerationSchedulingConfig();
    initial.pools.llm.initial = 1;
    const available = vi.fn((kind: string): {kind: string; active: number} => ({ kind, active: controller.snapshot().pools.llm.active }));
    const controller = createGenerationSchedulingController(initial, Date.now, available);
    const held = gate();
    const active = controller.run('llm', () => held.promise);
    const abort = new AbortController();
    const queued = controller.run('llm', async () => {}, { signal: abort.signal });
    abort.abort(new Error('cancelled'));
    await expect(queued).rejects.toThrow('cancelled');
    expect(available).not.toHaveBeenCalled();
    held.release();
    await active;
    await expect(controller.run('llm', async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    controller.configure({ ...initial, revision: initial.revision + 1,
      pools: { ...initial.pools, llm: { ...initial.pools.llm, initial: 2 } } });
    expect(available.mock.results.map(result => result.value)).toEqual(Array(3).fill({ kind: 'llm', active: 0 }));
  });
  it('increases browser capacity only with healthy backlog and actual completed samples', async () => {
    let now=0; const controller=createGenerationSchedulingController(undefined,()=>now);
    for(let i=0;i<3;i++) await controller.run('browser',async()=>{});
    const held=gate(); const active=controller.run('browser',()=>held.promise); const waiting=controller.run('browser',async()=>{});
    controller.sample(healthy); now=60_000; controller.sample(healthy);
    expect(controller.snapshot().pools.browser.limit).toBe(2);
    held.release(); await Promise.all([active,waiting]);
  });
  it('does not raise provider capacity from CPU headroom without a verified vendor quota', async () => {
    let now=0; const config=defaultGenerationSchedulingConfig(); config.pools.llm.initial=2;
    const controller=createGenerationSchedulingController(config,()=>now);
    for(let i=0;i<3;i++) await controller.run('llm',async()=>{});
    const held=gate(); const active=[controller.run('llm',()=>held.promise),controller.run('llm',()=>held.promise)];
    const waiting=controller.run('llm',async()=>{});
    controller.sample(healthy);now=60_000;controller.sample(healthy);expect(controller.snapshot().pools.llm.limit).toBe(2);
    held.release();await Promise.all([...active,waiting]);
  });
  it('applies an edited initial capacity live and preserves later pressure reductions and in-flight work',async()=>{
    vi.stubEnv('COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY','6');
    let now=0;const controller=createGenerationSchedulingController(undefined,()=>now),config=defaultGenerationSchedulingConfig();
    config.pools.llm={min:1,initial:6,max:6};config.revision=1;
    controller.configure(config);expect(controller.snapshot().pools.llm.limit).toBe(6);
    controller.configure(config,{initialLoad:true});expect(controller.snapshot().pools.llm.limit).toBe(6);
    const releases=Array.from({length:7},gate),started:number[]=[];
    const work=releases.map((release,index)=>controller.run('llm',async()=>{started.push(index);await release.promise;}));
    await flush();expect(started).toHaveLength(6);
    now=10_000;controller.sample({...healthy,memoryAvailable:.1});
    expect(controller.snapshot().pools.llm).toMatchObject({active:6,queued:1,limit:3,reason:'system-pressure'});
    now=15_000;controller.configure({...config,revision:2});
    expect(controller.snapshot().pools.llm).toMatchObject({active:6,queued:1,limit:3,reason:'system-pressure'});
    now=20_000;controller.configure({...config,revision:3});controller.sample({...healthy,memoryAvailable:.1});
    expect(controller.snapshot().pools.llm).toMatchObject({active:6,queued:1,limit:1,reason:'system-pressure'});
    expect(started).toHaveLength(6);releases.forEach(release=>release.release());await Promise.all(work);
  });
  it('keeps an existing provider cooldown across automatic configuration revisions',()=>{
    vi.stubEnv('COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY','6');
    let now=0;const controller=createGenerationSchedulingController(undefined,()=>now),config=defaultGenerationSchedulingConfig();
    config.pools.llm={min:1,initial:6,max:6};controller.configure(config,{initialLoad:true});
    now=5_000;controller.providerFailure('llm',429,30_000);
    const paused=controller.snapshot().pools.llm.pausedUntil;
    now=10_000;controller.configure({...config,revision:1});
    expect(controller.snapshot().pools.llm).toMatchObject({limit:0,pausedUntil:paused,reason:'provider-429-backoff'});
    now=34_999;controller.sample(healthy);expect(controller.snapshot().pools.llm.limit).toBe(0);
  });
});

it('reads cgroup v2 CPU/memory ceilings instead of treating host headroom as container headroom', () => {
  const files: Record<string,string> = { '/sys/fs/cgroup/cpu.max': '200000 100000',
    '/sys/fs/cgroup/cpu.stat': 'usage_usec 4500000\nuser_usec 3000000',
    '/sys/fs/cgroup/memory.max': '1073741824', '/sys/fs/cgroup/memory.current': '900000000' };
  expect(readContainerGenerationResources(path => { if (!(path in files)) throw new Error('absent'); return files[path]!; }))
    .toEqual({ cpuCores: 2, cpuUsageMicros: 4500000, memoryLimit: 1073741824, memoryUsed: 900000000 });
  expect(readContainerGenerationResources(() => { throw new Error('bare host'); })).toEqual({ cpuCores: undefined, cpuUsageMicros: undefined, memoryLimit: undefined, memoryUsed: undefined });
});

describe('idle runtime scheduling lifecycle',()=>{
  it('uses stored automatic initial six on a fresh runtime and does not infer first load from a zero timestamp',async()=>{
    vi.useFakeTimers();vi.setSystemTime(0);vi.stubEnv('COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY','6');
    vi.resetModules();const fresh=await import('./scheduling-controller');
    const config=defaultGenerationSchedulingConfig();config.pools.llm={min:1,initial:6,max:6};config.revision=4;
    runtime.load.mockResolvedValue(config);
    try {
      await fresh.initializeGenerationScheduling();expect(fresh.generationCapacitySnapshot()).toMatchObject({revision:4,pools:{llm:{limit:6,max:6}}});
      await fresh.refreshGenerationScheduling();expect(runtime.load).toHaveBeenCalledOnce();
      fresh.reportSchedulingProviderFailure('llm',429,30_000);
      runtime.load.mockResolvedValue({...config,revision:5});await fresh.refreshGenerationScheduling(true);
      expect(fresh.generationCapacitySnapshot()).toMatchObject({revision:5,pools:{llm:{limit:0,pausedUntil:30_000}}});
    } finally {await fresh.stopGenerationScheduling();}
  });
  it('publishes immediately and accepts new configuration on the next 10-second tick without any tasks',async()=>{
    vi.useFakeTimers();vi.stubEnv('NODE_ENV','production');
    await initializeGenerationScheduling();
    expect(runtime.hSet).toHaveBeenCalledOnce();expect(JSON.parse(runtime.hSet.mock.calls[0]![2])).toMatchObject({revision:1,processId:process.pid});
    runtime.load.mockResolvedValue({...defaultGenerationSchedulingConfig(),revision:2});
    await vi.advanceTimersByTimeAsync(GENERATION_PRESSURE_SAMPLING_MS);
    expect(runtime.load).toHaveBeenCalledTimes(2);expect(runtime.hSet).toHaveBeenCalledTimes(2);
    expect(JSON.parse(runtime.hSet.mock.calls[1]![2])).toMatchObject({revision:2});expect(runtime.setLimit).toHaveBeenLastCalledWith(20);
    await stopGenerationScheduling();await vi.advanceTimersByTimeAsync(30_000);
    expect(runtime.load).toHaveBeenCalledTimes(2);expect(runtime.hSet).toHaveBeenCalledTimes(2);
  });
  it('refreshes cached settings at the same interval disclosed to administrators', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    vi.resetModules(); const fresh = await import('./scheduling-controller');
    try {
      await fresh.refreshGenerationScheduling(); expect(runtime.load).toHaveBeenCalledOnce();
      vi.setSystemTime(GENERATION_SETTINGS_REFRESH_MS - 1);
      await fresh.refreshGenerationScheduling(); expect(runtime.load).toHaveBeenCalledOnce();
      vi.setSystemTime(GENERATION_SETTINGS_REFRESH_MS);
      await fresh.refreshGenerationScheduling(); expect(runtime.load).toHaveBeenCalledTimes(2);
      expect(generationSchedulingConstraints().settingsRefreshMs).toBe(GENERATION_SETTINGS_REFRESH_MS);
    } finally { await fresh.stopGenerationScheduling(); }
  });
  it('starts Web sampling on the first capacity read without a preceding settings save',async()=>{
    vi.useFakeTimers();vi.stubEnv('NODE_ENV','production');
    const snapshots=await readGenerationCapacitySnapshots();
    expect(runtime.load).toHaveBeenCalledOnce();expect(runtime.hSet).toHaveBeenCalledOnce();
    expect(snapshots).toEqual([expect.objectContaining({revision:1,processId:process.pid})]);
    await readGenerationCapacitySnapshots();expect(runtime.load).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);expect(runtime.hSet).toHaveBeenCalledTimes(2);
  });
  it('drains an in-flight refresh on stop and cannot rearm the timer after its clients close',async()=>{
    vi.useFakeTimers();vi.stubEnv('NODE_ENV','production');await initializeGenerationScheduling();
    let complete!: (value:ReturnType<typeof defaultGenerationSchedulingConfig>)=>void;
    runtime.load.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
    await vi.advanceTimersByTimeAsync(10_000);expect(runtime.load).toHaveBeenCalledTimes(2);
    const stopping=stopGenerationScheduling();complete({...defaultGenerationSchedulingConfig(),revision:3});await stopping;
    // The stopped tick loaded configuration but did not publish/reconnect.
    expect(runtime.hSet).toHaveBeenCalledOnce();await vi.advanceTimersByTimeAsync(30_000);expect(runtime.load).toHaveBeenCalledTimes(2);
  });
  it('fails startup closed on configuration or Redis failure while keeping a diagnostic and a retry path',async()=>{
    vi.useFakeTimers();vi.stubEnv('NODE_ENV','production');runtime.load.mockRejectedValueOnce(new Error('config unavailable'));
    await expect(initializeGenerationScheduling()).rejects.toThrow('config unavailable');expect(runtime.hSet).not.toHaveBeenCalled();
    expect(generationCapacitySnapshot().configurationError).toContain('config unavailable');
    runtime.redis.mockResolvedValueOnce(null);
    await expect(initializeGenerationScheduling()).rejects.toThrow('Redis 不可用');
    expect(generationCapacitySnapshot().configurationError).toContain('Redis');
    await vi.advanceTimersByTimeAsync(10_000);expect(runtime.hSet).toHaveBeenCalledOnce();
    expect(generationCapacitySnapshot().configurationError).toBeUndefined();
  });
});

it('hot-reloads core reservation without restarting the pool or cancelling animation work', async () => {
  const config = defaultGenerationSchedulingConfig(), controller = createGenerationSchedulingController(config), held = gate();
  const started: string[] = [];
  const animations = Array.from({ length: 4 }, (_, index) => controller.run('llm', async () => {
    started.push(`animation-${index}`); await held.promise;
  }, { key: 'teacher-a', llmClass: 'animation' }));
  await flush(); expect(started).toHaveLength(3);
  const core = controller.run('llm', async () => { started.push('core'); await held.promise; }, { key: 'teacher-b', llmClass: 'core' });
  await flush(); expect(started).toContain('core');
  expect(controller.snapshot().llmDispatch).toMatchObject({ coreReserved: 1, activeCore: 1, activeAnimation: 3, queuedAnimation: 1 });
  controller.configure({ ...config, revision: 1, llmCoreReserved: 0 });
  expect(controller.snapshot().llmDispatch).toMatchObject({ coreReserved: 0, activeCore: 1, activeAnimation: 3 });
  held.release(); await Promise.all([...animations, core]);
});
