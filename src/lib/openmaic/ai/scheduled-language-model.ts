import type { LanguageModel } from 'ai';
import { recordCurrentProviderUsage, withScheduledProviderCall } from '@/lib/course-generation/shared-provider-quota';
import { estimateProviderPacingInput, providerShortWindow } from '@/lib/course-generation/provider-short-windows';
import { modelProviderIdentity, modelProviderTokenReservation } from './model-provider-identity';

function recordUsage(receipt: unknown) {
  if (!receipt || typeof receipt !== 'object' || !('usage' in receipt)
    || !receipt.usage || typeof receipt.usage !== 'object') return;
  const { inputTokens, outputTokens } = receipt.usage as Record<string, unknown>;
  const total = (value: unknown) => value && typeof value === 'object' && 'total' in value ? value.total : value;
  const input = total(inputTokens);
  const output = total(outputTokens);
  recordCurrentProviderUsage({
    inputTokens: typeof input === 'number' ? input : undefined,
    outputTokens: typeof output === 'number' ? output : undefined,
  });
}

/** Wrap the actual transport so streaming chat and course calls share account
 * admission without changing the synchronous streamLLM public interface. */
export function scheduledLanguageModel<T extends LanguageModel>(model: T): T {
  if (!model || typeof model !== 'object') return model;
  const identity = modelProviderIdentity(model);
  if (!identity) return model;
  return new Proxy(model, {
    get(target, property, receiver) {
      const original = Reflect.get(target, property, receiver);
      if ((property !== 'doGenerate' && property !== 'doStream') || typeof original !== 'function') return original;
      return async (options: { abortSignal?: AbortSignal; maxOutputTokens?: number; prompt?: unknown }) => {
        const paced = providerShortWindow('llm', identity.modelId)?.tokens !== undefined;
        const request = { ...identity, kind: 'llm' as const, signal: options.abortSignal,
          estimatedTokens: modelProviderTokenReservation(identity, options.maxOutputTokens),
          pacingInputTokens: paced ? estimateProviderPacingInput(options.prompt) : undefined };
        if (property === 'doGenerate') return withScheduledProviderCall(request, async () => {
          const result = await original.call(target, options);
          if (paced) recordUsage(result);
          return result;
        });
        let deliver!: (value: unknown) => void;
        let rejectDelivery!: (error: unknown) => void;
        const ready = new Promise<unknown>((resolve, reject) => { deliver = resolve; rejectDelivery = reject; });
        // Keep the admission callback pending until the caller consumes the
        // provider's complete stream, rather than just its response headers.
        void withScheduledProviderCall(request, async () => {
          const result = await original.call(target, options) as { stream: ReadableStream<unknown> };
          const reader = result.stream.getReader();
          let finish!: () => void;
          let fail!: (error: unknown) => void;
          let observedFinish = false;
          const consumed = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
          const stream = new ReadableStream<unknown>({
            async pull(controller) {
              try {
                const next = await reader.read();
                if (next.done) {
                  controller.close();
                  if (observedFinish) finish();
                  else fail(Object.assign(new Error('Provider stream ended without a finish receipt'), { code: 'LLM_STREAM_TRUNCATED' }));
                  return;
                }
                if (next.value && typeof next.value === 'object' && 'type' in next.value
                  && next.value.type === 'finish') {
                  observedFinish = true;
                  if (paced) recordUsage(next.value);
                }
                controller.enqueue(next.value);
              } catch (error) { controller.error(error); fail(error); }
            },
            async cancel(reason) {
              fail(reason instanceof Error ? reason : new DOMException('Provider stream cancelled', 'AbortError'));
              await reader.cancel(reason);
            },
          });
          deliver({ ...result, stream });
          await consumed;
        }).catch(rejectDelivery);
        return ready;
      };
    },
  });
}
