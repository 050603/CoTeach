/** Connection identity stays in memory; it is never an enumerable model field
 * or part of a public response. The server quota layer hashes it before use. */
export type ModelProviderIdentity = { providerId: string; modelId: string; wireModelId?: string; accountKey: string; outputTokenCeiling?: number; contextTokenCeiling?: number };
const identities = new WeakMap<object, ModelProviderIdentity>();

export function registerModelProviderIdentity<T>(model: T, config: {
  providerId: string; modelId: string; wireModelId?: string; apiKey?: string; baseUrl?: string; outputTokenCeiling?: number; contextTokenCeiling?: number;
}): T {
  if (model && typeof model === 'object') identities.set(model, {
    providerId: config.providerId, modelId: config.modelId,
    ...(config.wireModelId && config.modelId !== config.wireModelId ? { wireModelId: config.wireModelId } : {}),
    accountKey: JSON.stringify([config.baseUrl?.replace(/\/+$/u, '') ?? config.providerId, config.apiKey ?? '']),
    ...(Number.isFinite(config.outputTokenCeiling) && config.outputTokenCeiling! > 0
      ? { outputTokenCeiling: config.outputTokenCeiling } : {}),
    ...(Number.isFinite(config.contextTokenCeiling) && config.contextTokenCeiling! > 0
      ? { contextTokenCeiling: config.contextTokenCeiling } : {}),
  });
  return model;
}

/** Until a vendor-specific tokenizer/image upper bound is available, reserve
 * the configured model's entire context. Prompt estimates are useful for
 * planning, but cannot enforce an account's hard TPM limit. Unknown capacity
 * fails closed only when TPM is configured; transport budgets stay untouched. */
export function modelProviderTokenReservation(identity: ModelProviderIdentity | undefined, maxOutputTokens?: number): number | undefined {
  const output = maxOutputTokens ?? identity?.outputTokenCeiling;
  const context = identity?.contextTokenCeiling;
  return Number.isFinite(output) && output! > 0 && Number.isFinite(context) && context! > 0
    ? Math.max(context!, output!) : undefined;
}

export function modelProviderIdentity(model: unknown): ModelProviderIdentity | undefined {
  return model && typeof model === 'object' ? identities.get(model) : undefined;
}
