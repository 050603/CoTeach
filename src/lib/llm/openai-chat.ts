/** Keep the Chat Completions contract independent of the SDK's model catalog. */
export function isOpenAIReasoningChatModel(modelId: string): boolean {
  if (/^o(?:1|3|4-mini)(?:-|$)/u.test(modelId)) return true;
  const generation = /^gpt-(\d+)(?:[.-]|$)/u.exec(modelId);
  return Boolean(generation && Number(generation[1]) >= 5 && !/-chat(?:-|$)/u.test(modelId));
}
