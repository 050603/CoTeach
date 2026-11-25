import { z } from 'zod';

const ruleSchema = z.object({
  kind: z.enum(['llm', 'tts', 'image', 'video']),
  modelId: z.string().trim().min(1).max(240),
  windowMs: z.number().int().min(100).max(60_000),
  requests: z.number().int().min(1).max(100_000).optional(),
  maxInFlight: z.number().int().min(1).max(1024).optional(),
  tokens: z.number().int().min(1).max(100_000_000).optional(),
  outputTokensPerSecond: z.number().int().min(1).max(100_000).optional(),
}).strict().refine(rule => (rule.requests !== undefined || rule.tokens !== undefined || rule.maxInFlight !== undefined)
  && (rule.tokens === undefined
    ? rule.outputTokensPerSecond === undefined
    : rule.kind === 'llm' && rule.outputTokensPerSecond !== undefined
      && Math.ceil(rule.outputTokensPerSecond * rule.windowMs / 1_000) < rule.tokens),
'A pacing rule needs a live concurrency limit, request budget, or text token budget with an output rate.');

type Rule = z.infer<typeof ruleSchema>;
const key = (kind: Rule['kind'], modelId: string) => JSON.stringify([kind, modelId]);
let loadedSource: string | undefined;
let loadedRules = new Map<string, Rule>();

/** Host-only pacing applies to a model across aliases in the same quota
 * account. The persisted account limits and their independent hard token
 * reservation still apply. */
export function providerShortWindow(kind: Rule['kind'], modelId?: string): Rule | undefined {
  const source = process.env.COURSE_GENERATION_PROVIDER_SHORT_WINDOWS?.trim();
  if (source !== loadedSource) {
    const rules = new Map<string, Rule>();
    const parsed = source ? z.array(ruleSchema).max(64).parse(JSON.parse(source)) : [];
    for (const rule of parsed) {
      const identity = key(rule.kind, rule.modelId);
      if (rules.has(identity)) throw new Error('Duplicate model in COURSE_GENERATION_PROVIDER_SHORT_WINDOWS');
      rules.set(identity, rule);
    }
    loadedSource = source;
    loadedRules = rules;
  }
  return modelId ? loadedRules.get(key(kind, modelId)) : undefined;
}

/** Estimate ordinary SDK messages without serializing image bytes. Unknown
 * shapes get the single-request admission path. */
export function estimateProviderPacingInput(prompt: unknown): number | undefined {
  if (!Array.isArray(prompt)) return undefined;
  let bytes = 0;
  let imageTokens = 0;
  for (const message of prompt) {
    const content = message?.content;
    if (typeof content === 'string') bytes += Buffer.byteLength(content);
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'text' && typeof part.text === 'string') bytes += Buffer.byteLength(part.text);
        else if (part?.type === 'file' && typeof part.mediaType === 'string' && part.mediaType.startsWith('image/')) imageTokens += 8_192;
        else return undefined;
      }
    } else return undefined;
  }
  return Math.ceil(bytes / 2) + imageTokens + 256 + prompt.length * 8;
}
