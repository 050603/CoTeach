import { afterEach, describe, expect, it, vi } from 'vitest';
import { getModel } from './providers';
import { callLLM, streamLLM } from './llm';
import { thinkingConfigFromPreset } from './thinking-scenarios';

// Wire tests exercise the real SDK without requiring the quota database.
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({
  withScheduledProviderCall: (_request: unknown, run: () => unknown) => run(),
}));

afterEach(() => vi.unstubAllGlobals());

describe('Gemini scenario thinking levels', () => {
  it.each([
    ['baseline', undefined], ['minimal', 'minimal'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'],
    ['none', 'minimal'], ['max', 'medium'], ['explicit-level', 'low'],
  ] as const)('sends the effective %s setting through the real Google SDK', async (preset, expectedLevel) => {
    const requests: Record<string, unknown>[] = [];
    const { model } = getModel({ providerId: 'google', modelId: 'gemini-3.6-flash', apiKey: 'test-key',
      fetchImpl: async (url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        const response = { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'OK' }] },
          finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 } };
        return String(url).includes('streamGenerateContent')
          ? new Response(`data: ${JSON.stringify(response)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
          : Response.json(response);
      } });
    const thinking = preset === 'explicit-level'
      ? { mode: 'enabled' as const, level: 'low' as const, effort: 'high' as const }
      : thinkingConfigFromPreset(preset);
    const params = { model, prompt: 'Say OK', maxOutputTokens: 1024, maxRetries: 0 };
    expect((await callLLM(params, 'scene-content', undefined, thinking)).text).toBe('OK');
    expect(await streamLLM(params, 'scene-content', thinking).text).toBe('OK');
    expect(requests).toHaveLength(2);
    for (const body of requests) {
      if (expectedLevel === undefined) expect(body).not.toHaveProperty('generationConfig.thinkingConfig');
      else expect(body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: expectedLevel } } });
    }
  });
});

function openAIResponse(body: Record<string, unknown>): Response {
  if ('input' in body) {
    const message = { id: 'msg_test', type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'OK', annotations: [] }] };
    const response = { id: 'resp_test', object: 'response', created_at: 1, model: body.model,
      status: 'completed', output: [message], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
    if (!body.stream) return Response.json(response);
    const events = [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
      { type: 'response.output_text.delta', item_id: message.id, output_index: 0, content_index: 0, delta: 'OK' },
      { type: 'response.output_item.done', output_index: 0, item: message },
      { type: 'response.completed', response },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } });
  }
  const completion = { id: 'test', object: 'chat.completion', created: 1, model: body.model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } };
  if (!body.stream) return Response.json(completion);
  return new Response(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  { headers: { 'content-type': 'text/event-stream' } });
}

describe('OpenAI reasoning request compatibility', () => {
  it.each(['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna', 'o3', 'gpt-5.4-mini'])(
    'sends the supported completion limit for configured model %s', async (modelId) => {
      const requests: Record<string, unknown>[] = [];
      const { model } = getModel({ providerId: 'openai', modelId, apiKey: 'test-key',
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body));
          requests.push(body);
          return openAIResponse(body);
        } });
      const params = { model, system: 'Be concise.', prompt: 'Say OK', temperature: 0.5, maxRetries: 0,
        providerOptions: { openai: { reasoningEffort: 'high' } } };
      expect((await callLLM({ ...params, maxOutputTokens: 64 }, 'verify-model')).text).toBe('OK');
      expect(await streamLLM({ ...params, maxOutputTokens: 131072 }, 'wire-test').text).toBe('OK');
      const responsesApi = modelId.startsWith('gpt-6');
      expect(requests.map((body) => body[responsesApi ? 'max_output_tokens' : 'max_completion_tokens']))
        .toEqual([64, 131072]);
      for (const body of requests) {
        expect(body).toMatchObject({ model: modelId,
          ...(responsesApi ? { reasoning: { effort: 'high' } } : { reasoning_effort: 'high' }) });
        expect(body[responsesApi ? 'input' : 'messages'])
          .toEqual(expect.arrayContaining([expect.objectContaining({ role: 'developer', content: 'Be concise.' })]));
        expect(body).not.toHaveProperty('max_tokens');
        expect(body).not.toHaveProperty('temperature');
      }
    },
  );

  it.each(
    ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra'].flatMap((modelId) =>
      (['baseline', 'none', 'low', 'medium', 'high', 'xhigh', 'max'] as const)
        .map((preset) => ({ modelId, preset })),
    ),
  )(
    'sends the $preset scenario preset for $modelId through the real SDK', async ({ modelId, preset }) => {
      const requests: Record<string, unknown>[] = [];
      const { model } = getModel({ providerId: 'openai', modelId, apiKey: 'test-key',
        fetchImpl: async (url, init) => {
          expect(new URL(String(url)).pathname).toBe('/v1/responses');
          const body = JSON.parse(String(init?.body));
          requests.push(body);
          return openAIResponse(body);
        } });
      const params = { model, prompt: 'Say OK', maxOutputTokens: 1024, maxRetries: 0 };
      const thinking = thinkingConfigFromPreset(preset);
      expect((await callLLM(params, 'scene-content', undefined, thinking)).text).toBe('OK');
      expect(await streamLLM(params, 'scene-content', thinking).text).toBe('OK');
      expect(requests).toHaveLength(2);
      for (const body of requests) {
        expect(body).toMatchObject({ model: modelId });
        if (preset === 'baseline') expect(body).not.toHaveProperty('reasoning');
        else expect(body).toMatchObject({ reasoning: { effort: preset === 'none' ? 'low' : preset } });
      }
    },
  );

  it('uses completion tokens for GPT-6 behind a Chat Completions gateway', async () => {
    let body: Record<string, unknown> = {};
    const { model } = getModel({ providerId: 'custom-gateway', providerType: 'openai',
      modelId: 'gpt-6.1-sol', apiKey: 'test-key', fetchImpl: async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return openAIResponse(body);
      } });
    await callLLM({ model, prompt: 'Say OK', maxOutputTokens: 1024, maxRetries: 0 }, 'verify-model');
    expect(body).toMatchObject({ max_completion_tokens: 1024 });
    expect(body).not.toHaveProperty('max_tokens');
  });
});

describe('streamed Alibaba thinking request', () => {
  it.each([
    'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-1017',
    'deepseek-v4-pro-0813',
    'deepseek-v4-flash-0731',
  ])('carries concurrent %s request preferences through the SDK to the HTTP body', async (modelId) => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const chunk = { id: 'test', object: 'chat.completion.chunk', created: 1, model: modelId,
        choices: [{ index: 0, delta: { content: '{}' }, finish_reason: 'stop' }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }));
    const { model } = getModel({ providerId: 'deepseek', modelId,
      apiKey: 'test-key', baseUrl: 'https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' });
    await Promise.all((['none', 'low', 'high', 'max', 'baseline'] as const).map(async (preset) => {
      const result = streamLLM({ model, prompt: preset, maxOutputTokens: 24000, maxRetries: 0 },
        'wire-test', thinkingConfigFromPreset(preset));
      expect(await result.text).toBe('{}');
    }));
    const find = (preset: string) => bodies.find((body) => JSON.stringify(body.messages).includes(preset));
    expect(find('none')).toMatchObject({ enable_thinking: false, max_tokens: 24000 });
    expect(find('low')).toMatchObject({ enable_thinking: true, reasoning_effort: 'low' });
    expect(find('high')).toMatchObject({ enable_thinking: true, reasoning_effort: 'high' });
    expect(find('max')).toMatchObject({ enable_thinking: true, reasoning_effort: 'max' });
    expect(find('baseline')).not.toHaveProperty('enable_thinking');
    expect(bodies.every((body) => body.model === modelId)).toBe(true);
    expect(bodies.every((body) => !('thinking_budget' in body))).toBe(true);
  });
});
