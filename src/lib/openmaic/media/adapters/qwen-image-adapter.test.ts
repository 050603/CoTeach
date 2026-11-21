import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateWithQwenImage, testQwenImageConnectivity } from './qwen-image-adapter';

describe('Qwen image throttling metadata', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('preserves 429 status and Retry-After for the shared retry policy', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(
      JSON.stringify({ code: 'Throttling.RateQuota', message: 'rate limit exceeded' }),
      { status: 429, headers: { 'Retry-After': '30' } },
    )));

    const pending = expect(generateWithQwenImage(
      { providerId: 'qwen-image', apiKey: 'test-key' },
      { prompt: 'classroom illustration' },
    )).rejects.toMatchObject({ statusCode: 429, retryAfterMs: 30_000, isRetryable: false });
    await vi.runAllTimersAsync();
    await pending;
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    { model: 'qwen-image-3.0-pro', nativeNegativePrompt: true },
    { model: 'qwen-image-2.1-pro', nativeNegativePrompt: false },
    { model: 'qwen-image-2.1-turbo', nativeNegativePrompt: false },
  ])('forwards cover controls and cancellation to $model', async ({ model, nativeNegativePrompt }) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      output: {
        choices: [{ message: { content: [{ image: 'https://cdn.example.test/cover.png' }] } }],
      },
    })));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    await generateWithQwenImage(
      { providerId: 'qwen-image', apiKey: 'test-key', model },
      {
        prompt: 'specific course scene',
        negativePrompt: 'watermarks',
        width: 2688,
        height: 1536,
        promptExtend: false,
        seed: 1_234_567,
        signal: controller.signal,
      },
    );

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(request.signal?.aborted).toBe(false);
    controller.abort();
    expect(request.signal?.aborted).toBe(true);
    const body = JSON.parse(String(request.body));
    expect(body).toMatchObject({
      model,
      parameters: { prompt_extend: false, seed: 1_234_567, size: '2688*1536' },
    });
    if (nativeNegativePrompt) {
      expect(body.parameters.negative_prompt).toBe('watermarks');
      expect(body.input.messages[0].content[0].text).toBe('specific course scene');
    } else {
      expect(body.parameters).not.toHaveProperty('negative_prompt');
      expect(body.input.messages[0].content[0].text).toContain('watermarks');
    }
  });
});

describe('Qwen image connectivity security', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('does not automatically follow redirects during the credential probe', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 302 }));
    vi.stubGlobal('fetch', fetchMock);

    await testQwenImageConnectivity({ providerId: 'qwen-image', apiKey: 'test-key' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ redirect: 'manual' }),
    );
  });
});
