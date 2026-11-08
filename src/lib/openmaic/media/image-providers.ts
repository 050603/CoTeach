import { createHash } from 'node:crypto';
import { withScheduledProviderCall } from '@/lib/course-generation/shared-provider-quota';
import { generationProviderQuotaLedger } from '@/lib/course-generation/provider-quota-ledger';
import { resolveOpenAIImageModel } from './openai-image-catalog';
/**
 * Image Generation Service -- routes to provider adapters
 */

import type {
  ImageGenerationConfig,
  ImageGenerationOptions,
  ImageGenerationResult,
} from './types';
import { generateWithSeedream, testSeedreamConnectivity } from './adapters/seedream-adapter';
import {
  generateWithOpenAIImage,
  testOpenAIImageConnectivity,
} from './adapters/openai-image-adapter';
import { generateWithQwenImage, testQwenImageConnectivity } from './adapters/qwen-image-adapter';
import { generateWithNanoBanana, testNanoBananaConnectivity } from './adapters/nano-banana-adapter';
import {
  generateWithMiniMaxImage,
  testMiniMaxImageConnectivity,
} from './adapters/minimax-image-adapter';
import { generateWithGrokImage, testGrokImageConnectivity } from './adapters/grok-image-adapter';
import {
  generateWithLemonadeImage,
  testLemonadeImageConnectivity,
} from './adapters/lemonade-image-adapter';

export { IMAGE_PROVIDERS } from './image-provider-config';
import { IMAGE_PROVIDERS } from './image-provider-config';

export async function testImageConnectivity(
  config: ImageGenerationConfig,
): Promise<{ success: boolean; message: string }> {
  switch (config.providerId) {
    case 'seedream':
      return testSeedreamConnectivity(config);
    case 'openai-image':
      return testOpenAIImageConnectivity(config);
    case 'qwen-image':
      return testQwenImageConnectivity(config);
    case 'nano-banana':
      return testNanoBananaConnectivity(config);
    case 'minimax-image':
      return testMiniMaxImageConnectivity(config);
    case 'grok-image':
      return testGrokImageConnectivity(config);
    case 'lemonade':
      return testLemonadeImageConnectivity(config);
    default:
      return {
        success: false,
        message: `Unsupported image provider: ${config.providerId}`,
      };
  }
}

export async function generateImage(
  config: ImageGenerationConfig,
  options: ImageGenerationOptions,
): Promise<ImageGenerationResult> {
  options.signal?.throwIfAborted();
  if (!IMAGE_PROVIDERS[config.providerId]) throw new Error(`Unsupported image provider: ${config.providerId}`);
  if (config.providerId === 'openai-image') {
    config = { ...config, model: resolveOpenAIImageModel(config.model, config.baseUrl) };
  }
  const requestFingerprint = createHash('sha256').update(JSON.stringify({ providerId: config.providerId,
    model: config.model, ...options, signal: undefined })).digest('hex');
  return withScheduledProviderCall({ kind: 'image', providerId: config.providerId, modelId: config.model,
    accountKey: JSON.stringify([config.baseUrl?.replace(/\/+$/u, '') ?? config.providerId, config.apiKey ?? '']),
    signal: options.signal, outcomeIsKnown: error => Boolean(error && typeof error === 'object' && 'mediaSubmissionRejected' in error && error.mediaSubmissionRejected),
    ...generationProviderQuotaLedger({ source: 'image', requestFingerprint }) },
  () => generateImageFromProvider(config, options));
}

async function generateImageFromProvider(config: ImageGenerationConfig, options: ImageGenerationOptions): Promise<ImageGenerationResult> {
  // HTTP requests retry inside adapters; completed operations never restart here.
  try {
    switch (config.providerId) {
      case 'seedream':
        return await generateWithSeedream(config, options);
      case 'openai-image':
        return await generateWithOpenAIImage(config, options);
      case 'qwen-image':
        return await generateWithQwenImage(config, options);
      case 'nano-banana':
        return await generateWithNanoBanana(config, options);
      case 'minimax-image':
        return await generateWithMiniMaxImage(config, options);
      case 'grok-image':
        return await generateWithGrokImage(config, options);
      case 'lemonade':
        return await generateWithLemonadeImage(config, options);
      default:
        throw new Error(`Unsupported image provider: ${config.providerId}`);
    }
  } catch (error) {
    if (error instanceof Error) throw Object.assign(error, { isRetryable: false });
    throw Object.assign(new Error(String(error)), { isRetryable: false });
  }
}

export function aspectRatioToDimensions(
  ratio: string,
  maxWidth = 1024,
): { width: number; height: number } {
  const [w, h] = ratio.split(':').map(Number);
  if (!w || !h) return { width: maxWidth, height: Math.round((maxWidth * 9) / 16) };
  return { width: maxWidth, height: Math.round((maxWidth * h) / w) };
}
