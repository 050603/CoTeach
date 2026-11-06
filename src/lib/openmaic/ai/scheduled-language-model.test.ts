import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';

const quota = vi.hoisted(() => ({ run: vi.fn(), outcomes: [] as string[] }));
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({ withScheduledProviderCall: quota.run }));
import { registerModelProviderIdentity, modelProviderIdentity } from './model-provider-identity';
import { scheduledLanguageModel } from './scheduled-language-model';

beforeEach(() => {
  quota.outcomes.length = 0;
  quota.run.mockReset().mockImplementation(async (_request, work) => {
    try { const result = await work(); quota.outcomes.push('response'); return result; }
    catch (error) { quota.outcomes.push('unknown'); throw error; }
  });
});

function modelWithStream(stream: ReadableStream<unknown>) {
  const model = { specificationVersion: 'v3', doStream: vi.fn(async (_options: unknown = {}) => ({ stream, response: { id: 'provider-request' } })),
    doGenerate: vi.fn(async (_options: unknown = {}) => ({ content: [{ type: 'text', text: '完整正文' }] })) };
  registerModelProviderIdentity(model, { providerId: 'actual-provider', modelId: 'unchanged-model', apiKey: 'private-secret', baseUrl: 'https://provider.invalid/v1/' });
  return model;
}

describe('actual provider transport admission', () => {
  it('holds the shared permit until a stream finishes and is fully consumed', async () => {
    let controller!: ReadableStreamDefaultController<unknown>;
    const model = modelWithStream(new ReadableStream({ start(value) { controller = value; } }));
    const scheduled = scheduledLanguageModel(model as unknown as LanguageModel) as unknown as typeof model;
    const result = await scheduled.doStream({});
    expect(result.response).toEqual({ id: 'provider-request' });
    expect(quota.outcomes).toEqual([]);
    const reader = result.stream.getReader();
    controller.enqueue({ type: 'text-delta', delta: '全部教学内容' });
    expect((await reader.read()).value).toEqual({ type: 'text-delta', delta: '全部教学内容' });
    expect(quota.outcomes).toEqual([]);
    controller.enqueue({ type: 'finish', finishReason: 'stop' });
    await reader.read();
    controller.close();
    expect((await reader.read()).done).toBe(true);
    await vi.waitFor(() => expect(quota.outcomes).toEqual(['response']));
    expect(quota.run).toHaveBeenCalledOnce();
  });

  it('retains an unknown outcome when a stream ends without its finish receipt', async () => {
    const stream = new ReadableStream({ start(controller) { controller.enqueue({ type: 'text-delta', delta: '部分' }); controller.close(); } });
    const scheduled = scheduledLanguageModel(modelWithStream(stream) as unknown as LanguageModel) as unknown as ReturnType<typeof modelWithStream>;
    const reader = (await scheduled.doStream({})).stream.getReader();
    while (!(await reader.read()).done) { /* consume the received draft */ }
    await vi.waitFor(() => expect(quota.outcomes).toEqual(['unknown']));
  });

  it('propagates stream failure and cancellation without releasing an unknown paid request', async () => {
    const cancel = vi.fn();
    const scheduled = scheduledLanguageModel(modelWithStream(new ReadableStream({ cancel })) as unknown as LanguageModel) as unknown as ReturnType<typeof modelWithStream>;
    const reader = (await scheduled.doStream({})).stream.getReader();
    await reader.cancel('teacher cancelled');
    await vi.waitFor(() => expect(quota.outcomes).toEqual(['unknown']));
    expect(cancel).toHaveBeenCalledExactlyOnceWith('teacher cancelled');
    const failed = scheduledLanguageModel(modelWithStream(new ReadableStream({ start(controller) { controller.error(new Error('network lost')); } })) as unknown as LanguageModel) as unknown as ReturnType<typeof modelWithStream>;
    await expect((await failed.doStream({})).stream.getReader().read()).rejects.toThrow('network lost');
    await vi.waitFor(() => expect(quota.outcomes).toEqual(['unknown', 'unknown']));
  });

  it('preserves the actual model, output allowance and abort signal', async () => {
    const model = modelWithStream(new ReadableStream());
    const scheduled = scheduledLanguageModel(model as unknown as LanguageModel) as unknown as { doGenerate(options: unknown): Promise<unknown> };
    const abort = new AbortController();
    const options = { abortSignal: abort.signal, maxOutputTokens: 108544, prompt: [{ role: 'user', content: '原始来源' }] };
    await scheduled.doGenerate(options);
    expect(model.doGenerate).toHaveBeenCalledExactlyOnceWith(options);
    expect(quota.run.mock.calls[0][0]).toMatchObject({ providerId: 'actual-provider', modelId: 'unchanged-model', signal: abort.signal });
    expect(JSON.stringify(model)).not.toContain('private-secret');
    expect(modelProviderIdentity(model)?.accountKey).toBe('["https://provider.invalid/v1","private-secret"]');
  });

  it('leaves synthetic unregistered adapters unchanged', () => {
    const synthetic = { doGenerate: vi.fn() } as unknown as LanguageModel;
    expect(scheduledLanguageModel(synthetic)).toBe(synthetic);
    expect(quota.run).not.toHaveBeenCalled();
  });
  it('reserves the known output ceiling without changing an unspecified provider output setting', async () => {
    const model = modelWithStream(new ReadableStream());
    registerModelProviderIdentity(model, { providerId: 'actual-provider', modelId: 'same-model', outputTokenCeiling: 131072, contextTokenCeiling: 262144 });
    const scheduled = scheduledLanguageModel(model as unknown as LanguageModel) as unknown as { doGenerate(options: unknown): Promise<unknown> };
    await scheduled.doGenerate({ prompt: 'source' });
    expect(quota.run.mock.calls[0][0].estimatedTokens).toBe(262144);
    expect(model.doGenerate).toHaveBeenCalledWith({ prompt: 'source' });
    const custom = modelWithStream(new ReadableStream());
    await (scheduledLanguageModel(custom as unknown as LanguageModel) as unknown as { doGenerate(options: unknown): Promise<unknown> }).doGenerate({ prompt: 'source' });
    expect(quota.run.mock.calls[1][0].estimatedTokens).toBeUndefined();
  });
  it('cannot enforce TPM from an output allowance alone when total text/image capacity is unknown', async () => {
    const model = modelWithStream(new ReadableStream());
    registerModelProviderIdentity(model, { providerId: 'actual-provider', modelId: 'same-model', outputTokenCeiling: 131072 });
    const options = { maxOutputTokens: 64000, prompt: [{ role: 'user', content: [{ type: 'image', image: 'https://source.invalid/image' }] }] };
    await (scheduledLanguageModel(model as unknown as LanguageModel) as unknown as { doGenerate(options: unknown): Promise<unknown> }).doGenerate(options);
    expect(quota.run.mock.calls[0][0].estimatedTokens).toBeUndefined();
    expect(model.doGenerate).toHaveBeenCalledExactlyOnceWith(options);
  });
});
