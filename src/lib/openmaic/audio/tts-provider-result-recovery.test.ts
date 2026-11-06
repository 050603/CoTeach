// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TTSProviderAudioResult } from './types';
const mocks = vi.hoisted(() => ({ proxyFetch: vi.fn() }));
vi.mock('@openmaic/lib/server/proxy-fetch', () => ({ proxyFetch: mocks.proxyFetch }));
import { downloadTTSProviderAudioResult, generateTTS } from './tts-providers';
function wav() {
  const result = new Uint8Array(48), view = new DataView(result.buffer);
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']] as const) {
    for (let index = 0; index < text.length; index++) result[offset + index] = text.charCodeAt(index);
  }
  view.setUint32(4, 40, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 24_000, true); view.setUint32(28, 48_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); view.setUint32(40, 4, true);
  return result;
}
const config = { providerId: 'qwen-tts' as const, apiKey: 'test-secret', voice: 'longanfengyue' };
const url = 'https://audio.example.test/result.wav?signature=unchanged';
function response(stream: boolean) {
  const data = { request_id: 'paid-request', output: { finish_reason: 'stop', audio: { url } } };
  return stream ? new Response(`data: ${JSON.stringify(data)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }) : Response.json(data);
}
afterEach(() => mocks.proxyFetch.mockReset());
describe('successful provider audio URL durability', () => {
  it.each([true, false])('awaits persistence before download for stream=%s', async stream => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const persist = vi.fn(async () => gate);
    mocks.proxyFetch.mockResolvedValueOnce(response(stream)).mockResolvedValueOnce(new Response(wav().buffer));
    const work = generateTTS({ ...config, onProviderAudioResult: persist }, 'Original narration');
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    expect(persist).toHaveBeenCalledWith({ url, format: 'wav', requestId: 'paid-request' });
    expect(mocks.proxyFetch).toHaveBeenCalledOnce(); release();
    expect((await work).audio).toEqual(wav()); expect(mocks.proxyFetch).toHaveBeenCalledTimes(2);
  });
  it('resumes a failed download from the saved exact URL with zero new syntheses', async () => {
    let saved: TTSProviderAudioResult | undefined;
    mocks.proxyFetch.mockResolvedValueOnce(response(true)).mockRejectedValueOnce(Object.assign(new Error('download interrupted'), { isRetryable: false }));
    await expect(generateTTS({ ...config, onProviderAudioResult: result => { saved = structuredClone(result); } }, 'Original narration')).rejects.toMatchObject({ isRetryable: false });
    expect(saved).toEqual({ url, format: 'wav', requestId: 'paid-request' });
    mocks.proxyFetch.mockResolvedValueOnce(new Response(wav().buffer));
    expect(await downloadTTSProviderAudioResult(saved!)).toEqual({ audio: wav(), format: 'wav' });
    expect(mocks.proxyFetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(mocks.proxyFetch.mock.calls[2][0]).toBe(url);
  });
  it('a persistence failure does not download or reclassify the paid result as retryable', async () => {
    mocks.proxyFetch.mockResolvedValue(response(false));
    const failure = Object.assign(new Error('durable storage unavailable'), { code: 'CLASSROOM_TTS_PERSISTENCE_FAILED' });
    await expect(generateTTS({ ...config, onProviderAudioResult: async () => { throw failure; } }, 'Original narration'))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_PERSISTENCE_FAILED', isRetryable: false });
    expect(mocks.proxyFetch).toHaveBeenCalledOnce();
  });
  it('does not resume malformed results, credential-bearing URLs, unsupported formats or cancelled work', async () => {
    for (const saved of [{ url: 'file:///tmp/audio.wav', format: 'wav' }, { url: 'https://user:secret@audio.example.test/a.wav', format: 'wav' }, { url, format: 'mp3' }]) {
      await expect(downloadTTSProviderAudioResult(saved)).rejects.toMatchObject({ isRetryable: false });
    }
    const controller = new AbortController(); controller.abort();
    await expect(downloadTTSProviderAudioResult({ url, format: 'wav' }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.proxyFetch).not.toHaveBeenCalled();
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
