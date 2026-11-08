import { createHash } from 'node:crypto';
import { withScheduledProviderCall } from '@/lib/course-generation/shared-provider-quota';
import { generationProviderQuotaLedger } from '@/lib/course-generation/provider-quota-ledger';
/**
 * Video Generation Service -- routes to provider adapters
 */

import type {
  VideoProviderId,
  VideoGenerationConfig,
  VideoGenerationOptions,
  VideoGenerationResult,
} from './types';
import { generateWithSeedance, testSeedanceConnectivity } from './adapters/seedance-adapter';
import { generateWithKling, testKlingConnectivity } from './adapters/kling-adapter';
import { generateWithVeo, testVeoConnectivity } from './adapters/veo-adapter';
import {
  generateWithMiniMaxVideo,
  testMiniMaxVideoConnectivity,
} from './adapters/minimax-video-adapter';
import { generateWithGrokVideo, testGrokVideoConnectivity } from './adapters/grok-video-adapter';
import { generateWithHappyHorse, testHappyHorseConnectivity } from './adapters/happyhorse-adapter';

export { VIDEO_PROVIDERS } from './video-provider-config';
import { SORA_SHUTDOWN_MESSAGE, VIDEO_PROVIDERS } from './video-provider-config';

export async function testVideoConnectivity(
  config: VideoGenerationConfig,
): Promise<{ success: boolean; message: string }> {
  switch (config.providerId) {
    case 'sora':
      return { success: false, message: SORA_SHUTDOWN_MESSAGE };
    case 'seedance':
      return testSeedanceConnectivity(config);
    case 'kling':
      return testKlingConnectivity(config);
    case 'veo':
      return testVeoConnectivity(config);
    case 'minimax-video':
      return testMiniMaxVideoConnectivity(config);
    case 'grok-video':
      return testGrokVideoConnectivity(config);
    case 'happyhorse':
      return testHappyHorseConnectivity(config);
    default:
      return {
        success: false,
        message: `Unsupported video provider: ${config.providerId}`,
      };
  }
}

/**
 * Normalize video generation options against provider capabilities.
 * Ensures duration, aspectRatio, and resolution are valid for the given provider.
 * Falls back to the first supported value when the requested value is unsupported.
 */
export function normalizeVideoOptions(
  providerId: VideoProviderId,
  options: VideoGenerationOptions,
): VideoGenerationOptions {
  const provider = VIDEO_PROVIDERS[providerId];
  if (!provider) return options;

  const normalized = { ...options };

  // Duration: use first supported value if unset or unsupported
  if (provider.supportedDurations && provider.supportedDurations.length > 0) {
    if (!normalized.duration || !provider.supportedDurations.includes(normalized.duration)) {
      normalized.duration = provider.supportedDurations[0];
    }
  }

  // Aspect ratio: use first supported value if unset or unsupported
  if (provider.supportedAspectRatios && provider.supportedAspectRatios.length > 0) {
    if (
      !normalized.aspectRatio ||
      !provider.supportedAspectRatios.includes(normalized.aspectRatio)
    ) {
      normalized.aspectRatio = provider
        .supportedAspectRatios[0] as VideoGenerationOptions['aspectRatio'];
    }
  }

  // Resolution: use first supported value if unset or unsupported
  if (provider.supportedResolutions && provider.supportedResolutions.length > 0) {
    if (!normalized.resolution || !provider.supportedResolutions.includes(normalized.resolution)) {
      normalized.resolution = provider.supportedResolutions[0];
    }
  }

  return normalized;
}

export async function generateVideo(
  config: VideoGenerationConfig,
  options: VideoGenerationOptions,
): Promise<VideoGenerationResult> {
  options.signal?.throwIfAborted();
  if (config.providerId === 'sora') {
    throw Object.assign(new Error(SORA_SHUTDOWN_MESSAGE), { isRetryable: false, mediaSubmissionRejected: true });
  }
  if (!VIDEO_PROVIDERS[config.providerId]) throw new Error(`Unsupported video provider: ${config.providerId}`);
  const requestFingerprint = createHash('sha256').update(JSON.stringify({ providerId: config.providerId,
    model: config.model, ...options, signal: undefined })).digest('hex');
  return withScheduledProviderCall({ kind: 'video', providerId: config.providerId, modelId: config.model,
    accountKey: JSON.stringify([config.baseUrl?.replace(/\/+$/u, '') ?? config.providerId, config.apiKey ?? '']),
    signal: options.signal, outcomeIsKnown: error => Boolean(error && typeof error === 'object' && 'mediaSubmissionRejected' in error && error.mediaSubmissionRejected),
    ...generationProviderQuotaLedger({ source: 'video', requestFingerprint }) },
  () => generateVideoFromProvider(config, options));
}

async function generateVideoFromProvider(config: VideoGenerationConfig, options: VideoGenerationOptions): Promise<VideoGenerationResult> {
  // HTTP requests retry inside adapters; completed operations never restart here.
  try {
    switch (config.providerId) {
      case 'seedance':
        return await generateWithSeedance(config, options);
      case 'kling':
        return await generateWithKling(config, options);
      case 'veo':
        return await generateWithVeo(config, options);
      case 'minimax-video':
        return await generateWithMiniMaxVideo(config, options);
      case 'grok-video':
        return await generateWithGrokVideo(config, options);
      case 'happyhorse':
        return await generateWithHappyHorse(config, options);
      default:
        throw new Error(`Unsupported video provider: ${config.providerId}`);
    }
  } catch (error) {
    if (error instanceof Error) throw Object.assign(error, { isRetryable: false });
    throw Object.assign(new Error(String(error)), { isRetryable: false });
  }
}
