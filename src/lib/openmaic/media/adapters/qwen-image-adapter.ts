import { proxyFetch } from '@openmaic/lib/server/proxy-fetch';
/**
 * Qwen Image (Alibaba Cloud / DashScope) Image Generation Adapter
 *
 * Uses DashScope multimodal generation API (synchronous, no polling needed).
 * Endpoint: https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation
 *
 * API docs: https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference
 */

import { fetchMediaRequest, mediaGenerationFailure } from '../media-request';
import type {
  ImageGenerationConfig,
  ImageGenerationOptions,
  ImageGenerationResult,
} from '../types';
import {
  DEFAULT_QWEN_IMAGE_MODEL_ID,
  normalizeQwenImageModel,
} from '../qwen-image-catalog';

const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com';

/**
 * Detect and fix base URLs intended for LLM compatible-mode endpoints
 * (e.g. /compatible-mode/v1) which are not valid for DashScope multimodal API.
 * Returns the correct DashScope base URL when a LLM-compatible URL is detected.
 */
function resolveBaseUrl(baseUrl: string | undefined): string {
  if (!baseUrl) return DEFAULT_BASE_URL;
  // LLM compatible-mode URLs contain /compatible-mode or /v1 but NOT /api/v1
  if (baseUrl.includes('/compatible-mode') || baseUrl.includes('maas.aliyuncs')) {
    return DEFAULT_BASE_URL;
  }
  return baseUrl;
}

/**
 * Map our width x height to DashScope size format "WxH".
 * Common sizes: 1024*1024, 1280*720, 1664*928, 1120*1440, etc.
 */
function resolveDashScopeSize(options: ImageGenerationOptions): string {
  const w = options.width || 1024;
  const h = options.height || 576;
  return `${w}*${h}`;
}

/**
 * Lightweight connectivity test — validates API key by making a minimal
 * request. 401/403 means key invalid; other errors mean key is valid.
 */
export async function testQwenImageConnectivity(
  config: ImageGenerationConfig,
): Promise<{ success: boolean; message: string }> {
  const baseUrl = resolveBaseUrl(config.baseUrl);
  try {
    const response = await proxyFetch(
      `${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`,
      {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: normalizeQwenImageModel(config.model || DEFAULT_QWEN_IMAGE_MODEL_ID),
          input: { messages: [{ role: 'user', content: [{ text: '' }] }] },
          parameters: { size: '1*1' },
        }),
      },
    );
    if (response.status === 401 || response.status === 403) {
      const text = await response.text();
      return {
        success: false,
        message: `Qwen Image auth failed (${response.status}): ${text}`,
      };
    }
    return { success: true, message: 'Connected to Qwen Image' };
  } catch (err) {
    return { success: false, message: `Qwen Image connectivity error: ${err}` };
  }
}

export async function generateWithQwenImage(
  config: ImageGenerationConfig,
  options: ImageGenerationOptions,
): Promise<ImageGenerationResult> {
  const baseUrl = resolveBaseUrl(config.baseUrl);
  const model = normalizeQwenImageModel(config.model);
  const supportsNegativePrompt = !model.startsWith('qwen-image-2.1-');
  const negativePrompt = options.negativePrompt?.trim();
  const prompt = !supportsNegativePrompt && negativePrompt
    ? `${options.prompt}\nAvoid including the following content.\n${negativePrompt}`
    : options.prompt;

  const response = await fetchMediaRequest(`${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`, {
    method: 'POST',
    signal: options.signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model,
      input: {
        messages: [
          {
            role: 'user',
            content: [
              {
                text: prompt,
              },
            ],
          },
        ],
      },
      parameters: {
        negative_prompt: supportsNegativePrompt ? options.negativePrompt || undefined : undefined,
        prompt_extend: options.promptExtend ?? true,
        watermark: false,
        size: resolveDashScopeSize(options),
        seed: options.seed,
      },
    }),
  }, { rateLimitFallbackMs: 15_000, phase: 'submission' });

  const data = await response.json();

  // DashScope multimodal generation response format:
  // { output: { choices: [{ message: { content: [{ image: "url" }] } }] } }
  const choices = data.output?.choices;
  if (!choices || choices.length === 0) {
    // Check for error in response
    if (data.code || data.message) {
      throw mediaGenerationFailure(`Qwen Image error: ${data.code} - ${data.message}`);
    }
    throw mediaGenerationFailure('Qwen Image returned empty response');
  }

  const content = choices[0]?.message?.content;
  const imageContent = content?.find((c: { image?: string }) => c.image);

  if (!imageContent?.image) {
    throw mediaGenerationFailure('Qwen Image response missing image URL');
  }

  return {
    url: imageContent.image,
    width: options.width || 1024,
    height: options.height || 576,
  };
}
