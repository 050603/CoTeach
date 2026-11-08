import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('playback settings', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('enables continuous AI lecture playback by default', async () => {
    const { useSettingsStore } = await import('./settings');

    expect(useSettingsStore.getInitialState().autoPlayLecture).toBe(true);
  });

  it.each([
    ['', 'gpt-image-2.6-flare'],
    ['https://gateway.example/v1', 'gpt-image-1'],
  ])('rehydrates retired image selection for endpoint %s', async (baseUrl, expected) => {
    localStorage.setItem('settings-storage', JSON.stringify({ version: 5, state: {
      imageProviderId: 'openai-image', imageModelId: 'gpt-image-1',
      imageProvidersConfig: { 'openai-image': { apiKey: 'test', baseUrl, enabled: true } },
    } }));
    const { useSettingsStore } = await import('./settings');
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().imageModelId).toBe(expected);
  });

  it('rehydrates current audio defaults with a compatible Realtime voice', async () => {
    localStorage.setItem('settings-storage', JSON.stringify({ version: 5, state: {
      ttsProviderId: 'openai-tts', ttsVoice: 'nova',
      ttsProvidersConfig: { 'openai-tts': { apiKey: 'test', baseUrl: '', enabled: true } },
    } }));
    const { useSettingsStore } = await import('./settings');
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().ttsProvidersConfig['openai-tts'].modelId).toBe('gpt-realtime-2.1-mini');
    expect(useSettingsStore.getState().ttsVoice).toBe('marin');
  });

  it('retains the legacy Speech default for a custom gateway without a saved model', async () => {
    localStorage.setItem('settings-storage', JSON.stringify({ version: 5, state: {
      ttsProviderId: 'openai-tts', ttsVoice: 'nova',
      ttsProvidersConfig: { 'openai-tts': { apiKey: 'test', baseUrl: 'https://gateway.example/v1', enabled: true } },
    } }));
    const { useSettingsStore } = await import('./settings');
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().ttsProvidersConfig['openai-tts'].modelId).toBe('gpt-4o-mini-tts');
    expect(useSettingsStore.getState().ttsVoice).toBe('nova');
  });

  it('applies the new default once to existing browser settings', async () => {
    localStorage.setItem(
      'settings-storage',
      JSON.stringify({ state: { autoPlayLecture: false }, version: 4 }),
    );
    const { useSettingsStore } = await import('./settings');

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().autoPlayLecture).toBe(true);
  });

  it('switches a student from browser ASR to a managed ASR provider after sync', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        providers: {},
        tts: {},
        asr: {
          'qwen-asr': {
            models: ['qwen-audio-3.0-asr-flash', 'qwen3-asr-flash'],
            defaultModel: 'qwen-audio-3.0-asr-flash',
          },
        },
        pdf: {},
        image: {},
        video: {},
        webSearch: {},
        generation: {},
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { useSettingsStore } = await import('./settings');
    useSettingsStore.setState({
      autoConfigApplied: true,
      asrProviderId: 'browser-native',
    });

    await useSettingsStore.getState().fetchServerProviders();

    expect(fetchMock).toHaveBeenCalledWith('/api/server-providers');
    expect(useSettingsStore.getState().asrProviderId).toBe('qwen-asr');
    expect(useSettingsStore.getState().asrProvidersConfig['qwen-asr'].isServerConfigured).toBe(
      true,
    );
    expect(useSettingsStore.getState().asrProvidersConfig['qwen-asr']).toMatchObject({
      modelId: 'qwen-audio-3.0-asr-flash',
      serverModels: ['qwen-audio-3.0-asr-flash', 'qwen3-asr-flash'],
    });
  });
});
