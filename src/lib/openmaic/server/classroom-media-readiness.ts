import { DEFAULT_TTS_VOICES, DEFAULT_TTS_MODELS, TTS_PROVIDERS } from '@openmaic/lib/audio/constants';
import type { TtsScenarioId } from '@openmaic/lib/audio/tts-scenarios';
import { VOXCPM_AUTO_VOICE_ID, VOXCPM_TTS_PROVIDER_ID } from '@openmaic/lib/audio/voxcpm';
import { isCustomTTSProvider, type TTSProviderId } from '@openmaic/lib/audio/types';
import { createLogger } from '@openmaic/lib/logger';
import { IMAGE_PROVIDERS } from '@openmaic/lib/media/image-providers';
import { VIDEO_PROVIDERS } from '@openmaic/lib/media/video-providers';
import type { ImageProviderId, VideoProviderId } from '@openmaic/lib/media/types';
import {
  getServerImageProviders,
  getServerVideoProviders,
  getServerTTSProviders,
  resolveTTSApiKey, resolveTTSBaseUrl, resolveTTSModel, resolveTTSVoice,
  resolveImageApiKey,
  resolveVideoApiKey,
} from '@openmaic/lib/server/provider-config';

const log = createLogger('ClassroomMedia');

export type ServerTTSRuntime = {
  providerId: TTSProviderId;
  apiKey: string;
  baseUrl?: string;
  modelId: string;
  voice: string;
  format: string;
};

export function resolveServerTTSRuntimes(
  providerIds: string[],
  scenario: TtsScenarioId = 'course-generation',
): ServerTTSRuntime[] {
  return providerIds.flatMap((id) => {
    const providerId = id as TTSProviderId;
    const ttsProvider = TTS_PROVIDERS[providerId as keyof typeof TTS_PROVIDERS];
    if (!ttsProvider && !isCustomTTSProvider(providerId)) return [];
    const apiKey = resolveTTSApiKey(providerId);
    if (ttsProvider?.requiresApiKey && !apiKey) {
      log.warn(`No API key for TTS provider "${providerId}", skipping provider`);
      return [];
    }

    const voice = resolveTTSVoice(
      providerId,
      DEFAULT_TTS_VOICES[providerId as keyof typeof DEFAULT_TTS_VOICES] || 'default',
      scenario,
    ) || 'default';
    if (providerId === VOXCPM_TTS_PROVIDER_ID && voice === VOXCPM_AUTO_VOICE_ID) {
      log.warn('VoxCPM Auto Voice requires agent context; skipping server-side provider');
      return [];
    }

    const defaultModel = DEFAULT_TTS_MODELS[providerId as keyof typeof DEFAULT_TTS_MODELS] || '';
    return [
      {
        providerId,
        apiKey,
        baseUrl: resolveTTSBaseUrl(providerId) || ttsProvider?.defaultBaseUrl,
        modelId: resolveTTSModel(providerId, defaultModel, scenario) || defaultModel,
        voice,
        format: ttsProvider?.supportedFormats?.[0] || 'mp3',
      },
    ];
  });
}

export function getConfiguredTtsProviderIds(): string[] {
  return Object.entries(getServerTTSProviders())
    .filter(([id, info]) => id !== 'browser-native-tts' && !info.disabled)
    .map(([id]) => id);
}

const TTS_PROVIDER_NOT_CONFIGURED = 'TTS_PROVIDER_NOT_CONFIGURED';

export const IMAGE_PROVIDER_NOT_CONFIGURED = 'IMAGE_PROVIDER_NOT_CONFIGURED';
export const VIDEO_PROVIDER_NOT_CONFIGURED = 'VIDEO_PROVIDER_NOT_CONFIGURED';

export function hasUsableServerImageProvider(): boolean {
  return Object.entries(getServerImageProviders()).some(([id, metadata]) => {
    const providerId = id as ImageProviderId;
    const provider = IMAGE_PROVIDERS[providerId];
    return Boolean(
      provider
      && !metadata.disabled
      && (!provider.requiresApiKey || resolveImageApiKey(providerId)),
    );
  });
}

export function hasUsableServerVideoProvider(): boolean {
  return Object.entries(getServerVideoProviders()).some(([id, metadata]) => {
    const providerId = id as VideoProviderId;
    const provider = VIDEO_PROVIDERS[providerId];
    return Boolean(
      provider
      && !metadata.disabled
      && (!provider.requiresApiKey || resolveVideoApiKey(providerId)),
    );
  });
}

function configurationError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code, isRetryable: false });
}

export function classroomMediaConfigurationErrorResponse(error: unknown): {
  code: string;
  message: string;
} | null {
  if (!error || typeof error !== 'object') return null;
  const code = (error as { code?: unknown }).code;
  if (code !== IMAGE_PROVIDER_NOT_CONFIGURED && code !== VIDEO_PROVIDER_NOT_CONFIGURED && code !== TTS_PROVIDER_NOT_CONFIGURED) return null;
  return {
    code,
    message: error instanceof Error ? error.message : '课程媒体生成服务尚未配置。',
  };
}

/** Fail before page generation instead of silently producing a lower-quality course. */
export function assertRequestedClassroomMediaProviders(input: {
  enableImageGeneration?: boolean;
  enableVideoGeneration?: boolean;
  requireNewSpeech?: boolean;
}): void {
  if (input.enableImageGeneration && !hasUsableServerImageProvider()) {
    throw configurationError(
      IMAGE_PROVIDER_NOT_CONFIGURED,
      '课程已开启图片生成，但服务器没有可用的图片生成服务。请先在教师设置的“图像生成”中保存并测试一个提供方，然后继续生成。',
    );
  }
  if (input.enableVideoGeneration && !hasUsableServerVideoProvider()) {
    throw configurationError(
      VIDEO_PROVIDER_NOT_CONFIGURED,
      '课程已开启视频生成，但服务器没有可用的视频生成服务。请先在教师设置的“视频生成”中保存并测试一个提供方，然后继续生成。',
    );
  }
  if (input.requireNewSpeech && !resolveServerTTSRuntimes(getConfiguredTtsProviderIds()).length) {
    throw configurationError(TTS_PROVIDER_NOT_CONFIGURED,
      '课程已开启讲稿配音，但服务器没有启用的语音合成服务。请先配置语音服务，或关闭本次配音后再生成。');
  }
}
