import { describe, expect, it } from 'vitest';
import {
  QWEN_AUDIO_TTS_FLASH_MODEL_ID,
  QWEN_AUDIO_TTS_MODELS,
  QWEN_AUDIO_TTS_PLUS_MODEL_ID,
  QWEN_AUDIO_TTS_VOICES,
  normalizeQwenAudioTtsSelection,
} from './audio/qwen-audio-tts-catalog';
import { QWEN_IMAGE_MODELS } from './media/qwen-image-catalog';
import { normalizeManagedProviderCatalog } from './provider-catalog-policy';

describe('managed OpenAI provider catalogs', () => {
  it('refreshes saved text models while preserving the selected model and transport', () => {
    const entry = normalizeManagedProviderCatalog('providers', 'openai', {
      apiKey: 'secret', models: ['gpt-5.4-mini'], priority: 2,
    });
    expect(entry.models).toEqual(expect.arrayContaining(['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-luna']));
    expect(entry).toMatchObject({ apiKey: 'secret', defaultModel: 'gpt-5.4-mini', priority: 2 });
  });

  it('removes retired official image choices and repairs their default', () => {
    expect(normalizeManagedProviderCatalog('image', 'openai-image', {
      models: ['gpt-image-1', 'gpt-image-1.5'], defaultModel: 'gpt-image-1',
    })).toMatchObject({ defaultModel: 'gpt-image-2.6-flare' });
    expect(normalizeManagedProviderCatalog('image', 'openai-image', {
      models: ['gpt-image-1'],
    }).models).not.toContain('gpt-image-1');
  });

  it('keeps gateway model lists and default voices intact', () => {
    const entry = { baseUrl: 'https://gateway.example/v1', models: ['gpt-image-1'], defaultModel: 'gpt-image-1' };
    expect(normalizeManagedProviderCatalog('image', 'openai-image', entry)).toEqual(entry);
    const custom = { models: ['custom-voice-model'], defaultVoice: 'custom-voice' };
    expect(normalizeManagedProviderCatalog('tts', 'openai-tts', custom)).toEqual(custom);
  });

  it('uses the canonical Sol ID for native saved aliases while preserving gateway aliases', () => {
    const entry = { models: ['gpt-5.6'], defaultModel: 'gpt-5.6' };
    const native = normalizeManagedProviderCatalog('providers', 'openai', entry);
    expect(native.defaultModel).toBe('gpt-5.6-sol');
    expect(native.models).toContain('gpt-5.6-sol');
    expect(native.models).not.toContain('gpt-5.6');
    const gateway = { ...entry, baseUrl: 'https://gateway.example/v1' };
    expect(normalizeManagedProviderCatalog('providers', 'openai', gateway)).toEqual(gateway);
  });

  it('offers Realtime synthesis without changing still-callable Speech selections', () => {
    const entry = normalizeManagedProviderCatalog('tts', 'openai-tts', {
      models: ['gpt-4o-mini-tts'], defaultVoice: 'nova',
    });
    expect(entry.models).toContain('gpt-realtime-2.1-mini');
    expect(entry.defaultModel).toBe('gpt-4o-mini-tts');
    expect(entry.defaultVoice).toBe('nova');
    expect(entry.scenarioConfigs?.['course-generation']).toEqual({ modelId: 'gpt-4o-mini-tts', voiceId: 'nova' });
    expect(normalizeManagedProviderCatalog('tts', 'openai-tts', {})).toMatchObject({
      defaultModel: 'gpt-realtime-2.1-mini', defaultVoice: 'marin',
    });
  });

  it('exposes supported file transcription and native embeddings defaults', () => {
    const asr = normalizeManagedProviderCatalog('asr', 'openai-whisper', {});
    expect(asr.defaultModel).toBe('gpt-transcribe');
    expect(asr.models).not.toContain('gpt-live-transcribe');
    expect(normalizeManagedProviderCatalog('embedding', 'openai-embedding', {}))
      .toMatchObject({ baseUrl: 'https://api.openai.com/v1', defaultModel: 'text-embedding-3-small' });
  });
});

describe('managed Qwen provider catalogs', () => {
  it('keeps each Audio 3.0 voice attached to its supported model', () => {
    const legacyModels: readonly string[] = [QWEN_AUDIO_TTS_PLUS_MODEL_ID, QWEN_AUDIO_TTS_FLASH_MODEL_ID];
    expect(QWEN_AUDIO_TTS_VOICES.filter((voice) =>
      voice.compatibleModels?.some((model) => legacyModels.includes(model)),
    )).toHaveLength(14);
    expect(normalizeQwenAudioTtsSelection(QWEN_AUDIO_TTS_PLUS_MODEL_ID, 'longanlingxin'))
      .toEqual({ modelId: QWEN_AUDIO_TTS_PLUS_MODEL_ID, voiceId: 'longanlingxin' });
    expect(normalizeQwenAudioTtsSelection(QWEN_AUDIO_TTS_FLASH_MODEL_ID, 'longanlingxin'))
      .toEqual({ modelId: QWEN_AUDIO_TTS_FLASH_MODEL_ID, voiceId: 'longanfengyue' });
  });

  it('refreshes stale shared TTS metadata and keeps the 3.0 defaults', () => {
    expect(normalizeManagedProviderCatalog('tts', 'qwen-tts', {
      apiKey: 'secret',
      models: ['qwen3-tts-flash'],
      defaultModel: 'qwen3-tts-flash',
      defaultVoice: 'Cherry',
      timingCalibrations: [
        { modelId: 'qwen3-tts-flash', voiceId: 'Cherry' },
        { modelId: QWEN_AUDIO_TTS_FLASH_MODEL_ID, voiceId: 'longanfengyue' },
      ],
    })).toEqual({
      apiKey: 'secret',
      models: QWEN_AUDIO_TTS_MODELS.map((model) => model.id),
      defaultModel: QWEN_AUDIO_TTS_FLASH_MODEL_ID,
      defaultVoice: 'longanfengyue',
      scenarioConfigs: {
        'course-generation': {
          modelId: QWEN_AUDIO_TTS_PLUS_MODEL_ID,
          voiceId: 'longanlingxin',
        },
        'realtime-interaction': {
          modelId: QWEN_AUDIO_TTS_FLASH_MODEL_ID,
          voiceId: 'longanfengyue',
        },
      },
      timingCalibrations: [
        { modelId: QWEN_AUDIO_TTS_FLASH_MODEL_ID, voiceId: 'longanfengyue' },
      ],
    });
  });

  it('repairs each saved Qwen TTS scenario independently', () => {
    expect(normalizeManagedProviderCatalog('tts', 'qwen-tts', {
      scenarioConfigs: {
        'course-generation': {
          modelId: QWEN_AUDIO_TTS_PLUS_MODEL_ID,
          voiceId: 'longanfengyue',
        },
        'realtime-interaction': {
          modelId: QWEN_AUDIO_TTS_FLASH_MODEL_ID,
          voiceId: 'longanlingxin',
        },
      },
    }).scenarioConfigs).toEqual({
      'course-generation': {
        modelId: QWEN_AUDIO_TTS_PLUS_MODEL_ID,
        voiceId: 'longanlingxin',
      },
      'realtime-interaction': {
        modelId: QWEN_AUDIO_TTS_FLASH_MODEL_ID,
        voiceId: 'longanfengyue',
      },
    });
  });

  it('exposes compatible Qwen Image models and migrates stale defaults to 3.0 Pro', () => {
    const models = [
      'qwen-image-3.0-pro',
      'qwen-image-3.0',
      'qwen-image-2.1-pro',
      'qwen-image-2.1-turbo',
    ];
    expect(QWEN_IMAGE_MODELS.map((model) => model.id)).toEqual(models);
    expect(normalizeManagedProviderCatalog('image', 'qwen-image', {
      models: ['qwen-image-max'],
      defaultModel: 'qwen-image-max',
    })).toEqual({
      models,
      defaultModel: 'qwen-image-3.0-pro',
    });
  });
});
