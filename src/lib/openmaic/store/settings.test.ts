import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const emptyCapabilities = { providers: {}, tts: {}, asr: {}, pdf: {}, image: {}, video: {}, webSearch: {} };
const managedCapabilities = {
  ...emptyCapabilities,
  organizationManaged: true,
  providers: { openai: { defaultModel: 'organization-model', models: ['organization-model'] } },
  speechSpeed: 1.8,
};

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

  it.each([[2, 1.5], [1.5, 1.5], [1.25, 1.25]])(
    'restores a saved AI lecture playback speed of %s as %s', async (saved, expected) => {
      localStorage.setItem(
        'settings-storage',
        JSON.stringify({ version: 5, state: { playbackSpeed: saved } }),
      );
      const { useSettingsStore } = await import('./settings');

      await useSettingsStore.persist.rehydrate();

      expect(useSettingsStore.getState().playbackSpeed).toBe(expected);
    },
  );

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

  it('keeps organization settings in memory and restores personal preferences when membership changes', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(managedCapabilities))
      .mockResolvedValueOnce(Response.json(emptyCapabilities)));
    const { useSettingsStore } = await import('./settings');
    useSettingsStore.setState({ asrEnabled: true, ttsSpeed: 1.25 });

    await useSettingsStore.getState().fetchServerProviders('teacher');
    expect(useSettingsStore.getState()).toMatchObject({
      organizationManaged: true, modelId: 'organization-model', asrEnabled: false, ttsSpeed: 1.8,
    });
    const persisted = JSON.parse(localStorage.getItem('settings-storage')!).state;
    expect(persisted).toMatchObject({ asrEnabled: true, ttsSpeed: 1.25 });
    expect(persisted.organizationManaged).toBeUndefined();
    expect(persisted.providersConfig.openai.models).not.toContainEqual(expect.objectContaining({ id: 'organization-model' }));

    await useSettingsStore.getState().fetchServerProviders('teacher');
    expect(useSettingsStore.getState()).toMatchObject({ organizationManaged: false, asrEnabled: true, ttsSpeed: 1.25 });
  });

  it('discards earlier teacher responses when opening a student view', async () => {
    let resolveTeacher!: (value: Response) => void;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(managedCapabilities))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveTeacher = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const { useSettingsStore } = await import('./settings');
    useSettingsStore.setState({ asrEnabled: true });
    await useSettingsStore.getState().fetchServerProviders('teacher');
    const previous = useSettingsStore.getState().fetchServerProviders('teacher');
    await useSettingsStore.getState().fetchServerProviders('student');
    resolveTeacher(Response.json(managedCapabilities));
    await previous;
    expect(useSettingsStore.getState()).toMatchObject({ organizationManaged: false, asrEnabled: true });
    expect(fetchMock).toHaveBeenLastCalledWith('/api/server-providers', { headers: { 'X-OpenPBL-Role': 'student' } });
  });
});
