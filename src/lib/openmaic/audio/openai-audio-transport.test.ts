// @vitest-environment node
import { once } from 'node:events';
import { WebSocketServer, type WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateTTS } from './tts-providers';
import { transcribeAudio } from './asr-providers';
import { ASR_PROVIDERS, TTS_PROVIDERS } from './constants';
import { getOpenAITtsVoiceModelIds, resolveOpenAITtsModel, resolveOpenAIAsrModel, getOpenAIRealtimeTtsUrl } from './openai-audio-catalog';

const mocks = vi.hoisted(() => ({ proxyFetch: vi.fn() }));
vi.mock('@openmaic/lib/server/proxy-fetch', () => ({ proxyFetch: mocks.proxyFetch }));
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({
  withScheduledProviderCall: (_request: unknown, work: () => Promise<unknown>) => work(),
  publishCurrentProviderResult: async () => {},
}));
vi.mock('@/lib/course-generation/scheduling-controller', async original => ({
  ...await original<typeof import('@/lib/course-generation/scheduling-controller')>(),
  withGenerationResource: <T>(_kind: unknown, work: () => Promise<T>) => work(),
}));
afterEach(() => mocks.proxyFetch.mockReset());

async function realtimeServer(onEvent: (socket: WebSocket, event: Record<string, unknown>) => void) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP server');
  const events: Record<string, unknown>[] = [];
  const connections: Array<{ url?: string; authorization?: string }> = [];
  server.on('connection', (socket, request) => {
    connections.push({ url: request.url, authorization: request.headers.authorization });
    socket.on('message', data => {
      const event = JSON.parse(String(data));
      events.push(event);
      onEvent(socket, event);
    });
  });
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`, events, connections,
    close: async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

describe('OpenAI audio workflows', () => {
  it('uses authenticated Realtime events and returns playable WAV from PCM deltas', async () => {
    const pcm = Buffer.from([1, 0, 2, 0]);
    const server = await realtimeServer((socket, event) => {
      if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
      if (event.type === 'response.create') {
        socket.send(JSON.stringify({ type: 'response.output_audio.delta', delta: pcm.subarray(0, 2).toString('base64') }));
        socket.send(JSON.stringify({ type: 'response.output_audio.delta', delta: pcm.subarray(2).toString('base64') }));
        socket.send(JSON.stringify({ type: 'response.done', response: { status: 'completed' } }));
      }
    });
    try {
      const result = await generateTTS({ providerId: 'openai-tts', apiKey: 'test-key', baseUrl: server.baseUrl, modelId: 'gpt-realtime-2.1-mini', voice: 'nova', speed: 2, instruction: 'Calm delivery.' }, '保持原文，不要改写。');
      expect(server.connections).toEqual([{ url: '/v1/realtime?model=gpt-realtime-2.1-mini', authorization: 'Bearer test-key' }]);
      expect(server.events.map(event => event.type)).toEqual(['session.update', 'conversation.item.create', 'response.create']);
      expect(server.events[0]).toMatchObject({ session: { output_modalities: ['audio'], audio: { input: { turn_detection: null }, output: { voice: 'marin', speed: 1.5, format: { type: 'audio/pcm', rate: 24000 } } }, instructions: expect.stringContaining('Calm delivery.') } });
      expect(server.events[1]).toMatchObject({ item: { content: [{ type: 'input_text', text: '保持原文，不要改写。' }] } });
      expect(result.format).toBe('wav');
      expect(Buffer.from(result.audio).subarray(0, 4).toString()).toBe('RIFF');
      expect(result.audio.subarray(44)).toEqual(new Uint8Array(pcm));
      expect(new DataView(result.audio.buffer).getUint32(24, true)).toBe(24000);
      expect(mocks.proxyFetch).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });

  it.each(['closed', 'failed', 'empty'] as const)('rejects %s realtime output without returning partial audio or retrying', async kind => {
    const server = await realtimeServer((socket, event) => {
      if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
      if (event.type === 'response.create') {
        if (kind !== 'empty') socket.send(JSON.stringify({ type: 'response.output_audio.delta', delta: 'AQACAA==' }));
        if (kind === 'closed') socket.close();
        else socket.send(JSON.stringify({ type: 'response.done', response: { status: kind === 'failed' ? 'failed' : 'completed' } }));
      }
    });
    try {
      await expect(generateTTS({ providerId: 'openai-tts', apiKey: 'test-key', baseUrl: server.baseUrl, modelId: 'gpt-realtime-2.1-mini', voice: 'marin' }, '原文')).rejects.toThrow(/OpenAI realtime TTS/);
      expect(server.connections).toHaveLength(1);
      expect(mocks.proxyFetch).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });

  it('cancels a realtime response after generation starts without retrying', async () => {
    const controller = new AbortController();
    const server = await realtimeServer((socket, event) => {
      if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
      if (event.type === 'response.create') controller.abort();
    });
    try {
      await expect(generateTTS({ providerId: 'openai-tts', apiKey: 'key', baseUrl: server.baseUrl, modelId: 'gpt-realtime-2.1-mini', voice: 'alloy', signal: controller.signal }, '原文')).rejects.toMatchObject({ name: 'AbortError' });
      expect(server.connections).toHaveLength(1);
    } finally { await server.close(); }
  });

  it('retains Speech API models and forwards supported delivery instructions and format', async () => {
    mocks.proxyFetch.mockResolvedValue(new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'audio/mpeg' } }));
    await generateTTS({ providerId: 'openai-tts', modelId: 'gpt-4o-mini-tts-2025-12-15', apiKey: 'key', voice: 'nova', instruction: 'Speak gently.', format: 'mp3', baseUrl: 'https://audio.example/v1/' }, '原文');
    expect(mocks.proxyFetch.mock.calls[0][0]).toBe('https://audio.example/v1/audio/speech');
    expect(JSON.parse(mocks.proxyFetch.mock.calls[0][1].body)).toMatchObject({ model: 'gpt-4o-mini-tts-2025-12-15', voice: 'nova', instructions: 'Speak gently.', response_format: 'mp3' });
  });

  it('wraps explicitly requested Speech API PCM as WAV when the response is octet-stream', async () => {
    const pcm = new Uint8Array([1, 0, 2, 0]);
    mocks.proxyFetch.mockResolvedValue(new Response(pcm, { headers: { 'content-type': 'application/octet-stream' } }));
    const result = await generateTTS({ providerId: 'openai-tts', modelId: 'tts-1', apiKey: 'key', voice: 'alloy', format: 'pcm' }, '原文');
    expect(result.format).toBe('wav');
    expect(result.audio.subarray(44)).toEqual(pcm);
    expect(new DataView(result.audio.buffer).getUint32(40, true)).toBe(4);
  });

  it('keeps custom gateway TTS models and voices on the existing Speech API', async () => {
    mocks.proxyFetch.mockResolvedValue(new Response(new Uint8Array([1, 2])));
    await generateTTS({ providerId: 'custom-tts-local', modelId: 'gpt-realtime-custom', baseUrl: 'http://localhost/v1', voice: 'custom-voice' }, '原文');
    expect(mocks.proxyFetch.mock.calls[0][0]).toBe('http://localhost/v1/audio/speech');
    expect(JSON.parse(mocks.proxyFetch.mock.calls[0][1].body)).toMatchObject({ model: 'gpt-realtime-custom', voice: 'custom-voice' });
  });

  it('preserves custom models and voices configured through the built-in gateway slot', async () => {
    mocks.proxyFetch.mockResolvedValue(new Response(new Uint8Array([1, 2])));
    await generateTTS({ providerId: 'openai-tts', modelId: 'custom-voice-model', baseUrl: 'https://gateway.example/v1', apiKey: 'key', voice: 'custom-voice' }, '原文');
    expect(mocks.proxyFetch.mock.calls[0][0]).toBe('https://gateway.example/v1/audio/speech');
    expect(JSON.parse(mocks.proxyFetch.mock.calls[0][1].body)).toMatchObject({ model: 'custom-voice-model', voice: 'custom-voice' });
  });

  it.each(['zh', 'auto'])('uploads GPT-Transcribe recordings with current language schema: %s', async language => {
    mocks.proxyFetch.mockResolvedValue(Response.json({ text: '课堂发言', languages: [{ code: 'zh' }] }));
    const result = await transcribeAudio({ providerId: 'openai-whisper', apiKey: 'key', baseUrl: 'https://audio.example/v1/', modelId: 'gpt-transcribe', language }, new Blob(['RIFFxxxxWAVEaudio'], { type: 'audio/wav' }));
    expect(result).toEqual({ text: '课堂发言' });
    const [url, init] = mocks.proxyFetch.mock.calls[0];
    expect(url).toBe('https://audio.example/v1/audio/transcriptions');
    expect(init.headers).toEqual({ Authorization: 'Bearer key' });
    expect(init.body.get('model')).toBe('gpt-transcribe');
    expect(init.body.get('file').name).toBe('audio.wav');
    expect(init.body.has('language')).toBe(false);
    expect(init.body.getAll('languages[]')).toEqual(language === 'auto' ? [] : ['zh']);
  });

  it.each([
    [Buffer.from('ID3audio'), 'audio.mp3'],
    [Buffer.from('RIFFxxxxWAVEaudio'), 'audio.wav'],
  ])('retains the input container when uploading an untyped recording', async (audio, fileName) => {
    mocks.proxyFetch.mockResolvedValue(Response.json({ text: 'transcript' }));
    await transcribeAudio({ providerId: 'openai-whisper', apiKey: 'key', modelId: 'gpt-transcribe' }, audio);
    expect(mocks.proxyFetch.mock.calls[0][1].body.get('file').name).toBe(fileName);
  });

  it('preserves diarization model support with bounded chunking', async () => {
    mocks.proxyFetch.mockResolvedValue(Response.json({ text: '课堂发言' }));
    await transcribeAudio({ providerId: 'openai-whisper', apiKey: 'key', modelId: 'gpt-4o-transcribe-diarize', language: 'zh' }, new Blob(['audio']));
    const body = mocks.proxyFetch.mock.calls[0][1].body;
    expect(body.get('chunking_strategy')).toBe('auto');
    expect(body.get('language')).toBe('zh');
  });

  it('preserves missing-model gateway defaults while selecting current native defaults', () => {
    expect(resolveOpenAITtsModel(undefined, 'https://gateway.example/v1')).toBe('gpt-4o-mini-tts');
    expect(resolveOpenAIAsrModel(undefined, 'https://gateway.example/v1')).toBe('gpt-4o-mini-transcribe');
    expect(resolveOpenAITtsModel(undefined, 'https://api.openai.com/v1')).toBe('gpt-realtime-2.1-mini');
    expect(resolveOpenAIAsrModel(undefined, 'https://api.openai.com/v1')).toBe('gpt-transcribe');
    expect(resolveOpenAITtsModel('gateway-model', 'https://gateway.example/v1')).toBe('gateway-model');
    expect(getOpenAIRealtimeTtsUrl('h', 'gpt-realtime-2.1-mini')).toBe('');
    expect(getOpenAIRealtimeTtsUrl('ftp://example.com', 'gpt-realtime-2.1-mini')).toBe('');
  });

  it('advertises current defaults and only compatible voices for each audio workflow', () => {
    expect(TTS_PROVIDERS['openai-tts'].defaultModelId).toBe('gpt-realtime-2.1-mini');
    expect(ASR_PROVIDERS['openai-whisper'].defaultModelId).toBe('gpt-transcribe');
    expect(getOpenAITtsVoiceModelIds('nova')).not.toContain('gpt-realtime-2.1-mini');
    expect(getOpenAITtsVoiceModelIds('verse')).toContain('gpt-realtime-2.1-mini');
    expect(getOpenAITtsVoiceModelIds('verse')).not.toContain('gpt-4o-mini-tts');
    expect(getOpenAITtsVoiceModelIds('marin')).not.toContain('tts-1');
  });
});
