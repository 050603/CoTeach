import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ proxyFetch: vi.fn() }));
vi.mock('@openmaic/lib/server/proxy-fetch', () => ({ proxyFetch: mocks.proxyFetch }));

import {
  generateTTS,
  qwenSpeechLanguage,
  resolveQwenAudioTtsEndpoint,
  throwIfTtsRateLimited,
} from './tts-providers';
import { TEACHING_TTS_INSTRUCTION, teachingTtsDelivery } from './teaching-tts';

afterEach(() => mocks.proxyFetch.mockReset());

describe('TTS provider first-pass requests', () => {
  it.each([
    { modelId: 'qwen-audio-3.0-tts-plus', voice: 'longanlingxin' },
    { modelId: 'qwen-audio-3.1-tts-plus', voice: 'longanlingxin_v3.1' },
    { modelId: 'qwen-audio-3.1-tts-flash', voice: 'longanfengyue_v3.1' },
  ])('sends exact narration, voice and speed for $modelId', async ({ modelId, voice }) => {
    mocks.proxyFetch.mockResolvedValue(new Response(
      'data: {"output":{"audio":{"data":"AAAAAA=="},"finish_reason":"stop"}}\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    ));
    const text = '它指基于感知信息与认知结果作出选择。这个定义里有几个不能丢的条件。';
    const delivery = teachingTtsDelivery('qwen-tts');
    const result = await generateTTS({ providerId: 'qwen-tts', apiKey: 'test',
      modelId, voice, speed: 0.95,
      ...delivery }, text);
    expect(result.format).toBe('wav');
    expect(mocks.proxyFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.proxyFetch.mock.calls[0][1].body)).toMatchObject({
      model: modelId,
      input: { text, voice, rate: 0.95, instruction: TEACHING_TTS_INSTRUCTION },
    });
    expect(JSON.parse(mocks.proxyFetch.mock.calls[0][1].body).input).not.toHaveProperty('enable_ssml');
  });

  it('marks an empty Qwen stream for the bounded caller retry without issuing a second request itself', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('data: {"output":{}}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }));
    mocks.proxyFetch.mockImplementation(fetchMock);
    await expect(generateTTS({ providerId: 'qwen-tts', voice: 'loongmary', language: 'en-US', apiKey: 'test' }, 'Observe this leaf.'))
      .rejects.toMatchObject({ isRetryable: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer',
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      model: 'qwen-audio-3.0-tts-flash',
      input: {
        voice: 'loongmary',
        format: 'wav',
        sample_rate: 24000,
        rate: 1,
        language_hints: ['en'],
      },
    });
  });

  it('preserves temporary HTTP failure and Retry-After metadata', () => {
    expect(() => throwIfTtsRateLimited('Qwen', 503, new Headers({ 'Retry-After': '12' })))
      .toThrow(expect.objectContaining({ statusCode: 503, retryAfterMs: 12_000 }));
    expect(() => throwIfTtsRateLimited('Qwen', 429, new Headers({ 'Retry-After': '3' })))
      .toThrow(expect.objectContaining({ statusCode: 429, retryAfterMs: 3_000 }));
    expect(() => throwIfTtsRateLimited('Qwen', 401)).not.toThrow();
  });

  it('uses supported ISO language hints and normalizes compatible-mode URLs', () => {
    expect(qwenSpeechLanguage('zh-CN')).toBe('zh');
    expect(qwenSpeechLanguage('en-US')).toBe('en');
    expect(qwenSpeechLanguage('mixed')).toBeUndefined();
    expect(resolveQwenAudioTtsEndpoint('https://example.test/compatible-mode/v1')).toBe(
      'https://example.test/api/v1/services/audio/tts/SpeechSynthesizer',
    );
  });

  it('retains real Qwen throttling identity and Retry-After without retaining a credential or endpoint', async () => {
    mocks.proxyFetch.mockResolvedValue(new Response(JSON.stringify({code:'Throttling.RateQuota',request_id:'upstream-123',
      message:'Requests rate limit exceeded synthetic-secret https://provider.test/private'}), {status:429,headers:{'Retry-After':'7'}}));
    await expect(generateTTS({providerId:'qwen-tts',voice:'longanfengyue',apiKey:'synthetic-secret'},'sample'))
      .rejects.toMatchObject({name:'TTSRateLimitError',statusCode:429,retryAfterMs:7000,
        upstreamCode:'Throttling.RateQuota',upstreamRequestId:'upstream-123',
        message:'Qwen TTS API error (HTTP 429) Throttling.RateQuota (request_id=upstream-123): Requests rate limit exceeded [key] [url]'});
    expect(mocks.proxyFetch).toHaveBeenCalledTimes(1);
  });

  it('retains terminal quota errors instead of converting them into transient 429', async () => {
    mocks.proxyFetch.mockResolvedValue(new Response(JSON.stringify({code:'QuotaExhausted',message:'Free quota exhausted'}),{status:403}));
    await expect(generateTTS({providerId:'qwen-tts',voice:'longanfengyue',apiKey:'synthetic'},'sample'))
      .rejects.toMatchObject({statusCode:403,isRetryable:false,upstreamCode:'QuotaExhausted'});
  });
});

// These provider payload/transport tests isolate the independently verified shared quota scheduler.
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({
  withScheduledProviderCall: (_request: unknown, work: () => Promise<unknown>) => work(),
  publishCurrentProviderResult: async () => {},
}));

vi.mock('@/lib/course-generation/scheduling-controller', async original => ({
  ...await original<typeof import('@/lib/course-generation/scheduling-controller')>(),
  withGenerationResource: <T>(_kind: unknown, work: () => Promise<T>) => work(),
}));
