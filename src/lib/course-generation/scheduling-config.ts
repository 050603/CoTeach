import { z } from 'zod';

export const GENERATION_RESOURCE_KINDS = ['llm', 'browser', 'image', 'video', 'tts', 'download', 'preparation'] as const;
export type GenerationResourceKind = typeof GENERATION_RESOURCE_KINDS[number];
export type ProviderResourceKind = Extract<GenerationResourceKind, 'llm' | 'image' | 'video' | 'tts'>;
export const GENERATION_RESOURCE_CONCURRENCY_MAXIMUM = 64;
export const GENERATION_PARTICIPATING_COURSES_MAXIMUM = 20;
export const GENERATION_SETTINGS_REFRESH_MS = 10_000;
export const GENERATION_PRESSURE_SAMPLING_MS = 10_000;
const count = z.number().int().min(1).max(GENERATION_RESOURCE_CONCURRENCY_MAXIMUM);
const pool = z.object({ min: count, initial: count, max: count }).strict()
  .refine(value => value.min <= value.initial && value.initial <= value.max, '并发范围必须满足最小值 ≤ 初始值 ≤ 最大值');
const quotaLimits = z.object({ concurrency: count, requestsPerMinute: z.number().int().min(1).max(100_000).optional(),
  tokensPerMinute: z.number().int().min(1).max(100_000_000).optional() }).strict();
const providerQuota = quotaLimits.extend({
  id: z.string().trim().min(1).max(120),
  /** A single vendor account may expose multiple provider aliases and models. */
  providerIds: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
  kinds: z.array(z.enum(['llm', 'image', 'video', 'tts'])).min(1),
  verified: z.boolean(),
  models: z.record(z.string().max(240), quotaLimits).default({}),
}).strict();

export const generationSchedulingConfigSchema = z.object({
  schemaVersion: z.literal(1), revision: z.number().int().min(0),
  mode: z.enum(['fixed', 'automatic']),
  participatingCourses: z.number().int().min(1).max(GENERATION_PARTICIPATING_COURSES_MAXIMUM),
  llmCoreReserved: z.number().int().min(0).max(GENERATION_RESOURCE_CONCURRENCY_MAXIMUM - 1).default(1),
  pools: z.object({ llm: pool, browser: pool, image: pool, video: pool, tts: pool, download: pool, preparation: pool }).strict(),
  pressure: z.object({ cpu: z.number().min(0.1).max(1), memoryAvailable: z.number().min(0.05).max(0.9),
    eventLoopP95Ms: z.number().min(10).max(5_000), databaseWaitP95Ms: z.number().min(10).max(30_000),
    overloadMs: z.number().int().min(10_000).max(120_000), healthyMs: z.number().int().min(60_000).max(600_000) }).strict(),
  providerQuotas: z.array(providerQuota).max(100),
}).strict().superRefine((value, ctx) => {
  if (value.llmCoreReserved > value.pools.llm.max) {
    ctx.addIssue({ code: 'custom', message: '核心任务预留不可超过模型最大并发', path: ['llmCoreReserved'] });
  }
  const bindings = new Set<string>(); const ids = new Set<string>();
  value.providerQuotas.forEach((group, index) => {
    if (ids.has(group.id)) ctx.addIssue({ code: 'custom', message: '额度组标识不可重复', path: ['providerQuotas', index, 'id'] });
    ids.add(group.id);
    for (const provider of group.providerIds) for (const kind of group.kinds) {
      const key = `${kind}:${provider}`;
      if (bindings.has(key)) ctx.addIssue({ code: 'custom', message: '同一服务商只能绑定一个相同类型额度组', path: ['providerQuotas', index, 'providerIds'] });
      bindings.add(key);
    }
  });
});
export type GenerationSchedulingConfig = z.infer<typeof generationSchedulingConfigSchema>;
export type ProviderQuotaGroup = GenerationSchedulingConfig['providerQuotas'][number];

export function defaultGenerationSchedulingConfig(): GenerationSchedulingConfig {
  return { schemaVersion: 1, revision: 0, mode: 'automatic', participatingCourses: GENERATION_PARTICIPATING_COURSES_MAXIMUM, llmCoreReserved: 1,
    pools: { llm: { min: 1, initial: 4, max: 4 }, browser: { min: 1, initial: 1, max: 2 },
      image: { min: 1, initial: 1, max: 1 }, video: { min: 1, initial: 1, max: 1 },
      tts: { min: 1, initial: 2, max: 2 }, download: { min: 1, initial: 4, max: 4 }, preparation: { min: 1, initial: 4, max: 4 } },
    pressure: { cpu: 0.8, memoryAvailable: 0.2, eventLoopP95Ms: 100, databaseWaitP95Ms: 250,
      overloadMs: 30_000, healthyMs: 60_000 }, providerQuotas: [] };
}

/** Environment values are deployment protection ceilings, never inferred quotas. */
export function schedulingDeploymentCaps(env: Partial<NodeJS.ProcessEnv> = process.env): Record<GenerationResourceKind, number> {
  return generationSchedulingConstraints(env).deploymentCaps;
}

export type GenerationSchedulingConstraints = {
  schemaVersion: 1;
  deploymentCaps: Record<GenerationResourceKind, number>;
  deploymentSources: Record<GenerationResourceKind, 'environment' | 'default'>;
  resourceConcurrencyMaximum: number;
  participatingCoursesMaximum: number;
  settingsRefreshMs: number;
  pressureSamplingMs: number;
};

/** Public numeric constraints only: never expose environment values or credentials. */
export function generationSchedulingConstraints(env: Partial<NodeJS.ProcessEnv> = process.env): GenerationSchedulingConstraints {
  const defaults = defaultGenerationSchedulingConfig().pools;
  const resolved = GENERATION_RESOURCE_KINDS.map(kind => {
    const raw = Number.parseInt(env[`COURSE_GENERATION_${kind.toUpperCase()}_VERIFIED_MAX_CONCURRENCY`] ?? '', 10);
    const configured = Number.isFinite(raw) && raw > 0;
    return { kind, cap: configured ? Math.min(GENERATION_RESOURCE_CONCURRENCY_MAXIMUM, raw) : defaults[kind].max,
      source: configured ? 'environment' as const : 'default' as const };
  });
  return { schemaVersion: 1,
    deploymentCaps: Object.fromEntries(resolved.map(({ kind, cap }) => [kind, cap])) as Record<GenerationResourceKind, number>,
    deploymentSources: Object.fromEntries(resolved.map(({ kind, source }) => [kind, source])) as GenerationSchedulingConstraints['deploymentSources'],
    resourceConcurrencyMaximum: GENERATION_RESOURCE_CONCURRENCY_MAXIMUM,
    participatingCoursesMaximum: GENERATION_PARTICIPATING_COURSES_MAXIMUM,
    settingsRefreshMs: GENERATION_SETTINGS_REFRESH_MS,
    pressureSamplingMs: GENERATION_PRESSURE_SAMPLING_MS };
}

export function validateGenerationSchedulingConfig(input: unknown, env: Partial<NodeJS.ProcessEnv> = process.env): GenerationSchedulingConfig {
  const result = generationSchedulingConfigSchema.parse(input);
  const caps = schedulingDeploymentCaps(env);
  for (const kind of GENERATION_RESOURCE_KINDS) {
    if (result.pools[kind].max > caps[kind]) throw new Error(`${kind} 最大并发超过部署保护上限 ${caps[kind]}`);
  }
  return result;
}
