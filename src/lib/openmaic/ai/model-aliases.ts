const MODEL_ID_ALIASES: ReadonlyMap<string, string> = new Map([
  ['openai:gpt-5.6', 'gpt-5.6-sol'],
  // V4.1 Flash is the release name; DeepSeek's public API uses `deepseek-flash`.
  ['deepseek:deepseek-v4.1-flash', 'deepseek-flash'],
]);

export function getCanonicalModelId(providerId: string, modelId: string): string {
  return MODEL_ID_ALIASES.get(`${providerId}:${modelId}`) ?? modelId;
}

export function getDeepSeekApiModelId(modelId: string, baseUrl?: string): string {
  try {
    if (new URL(baseUrl || 'https://api.deepseek.com').hostname !== 'api.deepseek.com') return modelId;
  } catch { return modelId; }
  return modelId === 'deepseek-v4.1-flash-1017' ? 'deepseek-flash' : getCanonicalModelId('deepseek', modelId);
}

export function modelIdsMatch(providerId: string, left: string, right: string): boolean {
  return getCanonicalModelId(providerId, left) === getCanonicalModelId(providerId, right);
}

export function findModelById<T extends { id: string }>(
  providerId: string,
  models: readonly T[] | undefined,
  modelId: string,
): T | undefined {
  const canonicalModelId = getCanonicalModelId(providerId, modelId);
  return (
    models?.find((model) => model.id === canonicalModelId) ??
    models?.find((model) => modelIdsMatch(providerId, model.id, modelId))
  );
}
