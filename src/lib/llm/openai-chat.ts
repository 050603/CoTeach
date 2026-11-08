/** Keep the Chat Completions contract independent of the SDK's model catalog. */
export function isOpenAIReasoningChatModel(modelId: string): boolean {
  if (/^o(?:1|3|4-mini)(?:-|$)/u.test(modelId)) return true;
  const generation = /^gpt-(\d+)(?:[.-]|$)/u.exec(modelId);
  return Boolean(generation && Number(generation[1]) >= 5 && !/-chat(?:-|$)/u.test(modelId));
}

/** Keep native SDK, legacy calls and settings previews on the same API contract. */
export function shouldUseOpenAIResponsesApi(
  providerId: string | undefined,
  modelId: string,
  baseUrl?: string,
): boolean {
  if (providerId && providerId !== 'openai') return false;
  if (baseUrl) {
    try {
      // A configured compatibility gateway may expose Chat Completions only.
      if (new URL(baseUrl).hostname !== 'api.openai.com') return false;
    } catch { return false; }
  } else if (providerId !== 'openai') return false;
  return /^gpt-6(?:[.-]|$)/u.test(modelId)
    || /^gpt-5\.\d+-pro(?:-|$)/u.test(modelId)
    || /^gpt-5\.[56](?:-|$)/u.test(modelId)
    || /^gpt-5\.[3-9]-codex(?:-|$)/u.test(modelId);
}
