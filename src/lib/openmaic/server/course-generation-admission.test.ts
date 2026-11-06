import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
const mocks = vi.hoisted(() => ({ call: vi.fn(), admission: vi.fn() }));
vi.mock('@openmaic/lib/ai/llm', () => ({ callLLM: mocks.call, callStreamingLLMText: mocks.call }));
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({ withScheduledProviderCall: mocks.admission }));
import { createCourseGenerationAiCall, withCourseGenerationAiCallContext } from './course-generation-ai-call';
import { registerModelProviderIdentity } from '../ai/model-provider-identity';

const resolvedModel = (outputTokenCeiling?: number) => registerModelProviderIdentity({ provider: 'real-provider', modelId: 'same-model' },
  { providerId: 'real-provider', modelId: 'same-model', apiKey: 'private', outputTokenCeiling, contextTokenCeiling: 262144 }) as unknown as LanguageModel;
beforeEach(() => { vi.resetAllMocks(); mocks.call.mockResolvedValue({ text: 'complete draft' }); });
afterEach(() => vi.useRealTimers());

describe('provider queue before durable authoring', () => {
  it('reserves the model output ceiling without adding a transport output limit', async () => {
    mocks.admission.mockImplementation((_request, work) => work());
    const call = createCourseGenerationAiCall({ model: resolvedModel(32768), source: 'page', vision: false });
    await expect(call('完整合同', '完整来源')).resolves.toBe('complete draft');
    expect(mocks.admission.mock.calls[0][0].estimatedTokens).toBe(262144);
    expect(mocks.call.mock.calls[0][0].maxOutputTokens).toBeUndefined();
  });
  it('keeps an unknown output allowance unknown so configured TPM cannot reserve only input', async () => {
    mocks.admission.mockImplementation((_request, work) => work());
    await createCourseGenerationAiCall({ model: resolvedModel(), source: 'page', vision: false })('contract', 'source');
    expect(mocks.admission.mock.calls[0][0].estimatedTokens).toBeUndefined();
  });
  it('does not spend execution time or an attempt while awaiting account admission', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    mocks.admission.mockImplementation(async (_request, work) => { await gate; return work(); });
    const onAttemptStarting = vi.fn(), onStarted = vi.fn();
    const call = withCourseGenerationAiCallContext(createCourseGenerationAiCall({ model: resolvedModel(),
      source: 'animation', vision: false, timeoutMs: 1000, maxOutputTokens: 108544, maxRetries: 0 }),
    { onAttemptStarting, onStarted });
    const result = call('full contract', 'unaltered source');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.call).not.toHaveBeenCalled(); expect(onAttemptStarting).not.toHaveBeenCalled();
    expect(onStarted).not.toHaveBeenCalled();
    release();
    await expect(result).resolves.toBe('complete draft');
    expect(onAttemptStarting).toHaveBeenCalledWith(expect.objectContaining({ totalAttempt: 1, queueMs: 60_000 }));
    expect(mocks.call).toHaveBeenCalledOnce();
    expect(mocks.call.mock.calls[0][0]).toMatchObject({ maxOutputTokens: 108544, messages: [{ role: 'user', content: 'unaltered source' }] });
  });
  it('cancels an unadmitted request without consuming its saved creation allowance', async () => {
    mocks.admission.mockImplementation((request) => new Promise((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
    }));
    const controller = new AbortController();
    const onAttemptStarting = vi.fn();
    const call = withCourseGenerationAiCallContext(createCourseGenerationAiCall({ model: resolvedModel(),
      source: 'page', vision: false, signal: controller.signal }), { onAttemptStarting });
    const result = call('contract', 'source');
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(mocks.admission).toHaveBeenCalledOnce());
    controller.abort(new Error('teacher cancelled')); await assertion;
    expect(onAttemptStarting).not.toHaveBeenCalled(); expect(mocks.call).not.toHaveBeenCalled();
  });
});
