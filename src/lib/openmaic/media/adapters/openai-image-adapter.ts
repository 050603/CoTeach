import { proxyFetch } from '@openmaic/lib/server/proxy-fetch';
/**
 * OpenAI Image Generation Adapter
 *
 * Uses the OpenAI Images API.
 * Endpoint: https://api.openai.com/v1/images/generations
 */

import { fetchMediaRequest, mediaGenerationFailure } from '../media-request';
import { resolveOpenAIImageModel } from '../openai-image-catalog';
import type {
  ImageGenerationConfig,
  ImageGenerationOptions,
  ImageGenerationResult,
} from '../types';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

function normalizeBaseUrl(baseUrl?: string): string {
  return (baseUrl?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function resolveDimensions(model: string, options: ImageGenerationOptions) {
  const ratioParts = (options.aspectRatio || '1:1').split(':').map(Number);
  const ratio = ratioParts[0] / ratioParts[1];
  let width = options.width || (ratio > 1 ? 1536 : 1024);
  let height = options.height || Math.round(width / ratio);
  if (!options.width && options.height) width = Math.round(height * ratio);

  if (/^(gpt-image-1(?:[.-]|$)|chatgpt-image-latest$)/.test(model)) {
    // Earlier models accept only these three output sizes.
    return width === height ? { width: 1024, height: 1024 }
      : width > height ? { width: 1536, height: 1024 } : { width: 1024, height: 1536 };
  }
  if (/^gpt-image-2(?:[.-]|$)/.test(model)) {
    // Custom resolutions use 16px edges, <=3:1, <=3840px and 655360..8294400 pixels.
    const targetRatio = Math.max(1 / 3, Math.min(3, width / height));
    const pixels = Math.max(655_360, Math.min(8_294_400, width * height));
    width = Math.sqrt(pixels * targetRatio);
    height = width / targetRatio;
    const maxScale = Math.min(1, 3840 / Math.max(width, height));
    width = Math.min(3840, Math.ceil(width * maxScale / 16) * 16);
    height = Math.min(3840, Math.ceil(height * maxScale / 16) * 16);
    while (width * height > 8_294_400) {
      if (width >= height) width -= 16; else height -= 16;
    }
    if (width > height * 3) height = Math.ceil(width / 3 / 16) * 16;
    if (height > width * 3) width = Math.ceil(height / 3 / 16) * 16;
  }
  return { width, height };
}

export async function testOpenAIImageConnectivity(
  config: ImageGenerationConfig,
): Promise<{ success: boolean; message: string }> {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const model = resolveOpenAIImageModel(config.model, config.baseUrl);

  try {
    const response = await proxyFetch(
      `${baseUrl}/models/${encodeURIComponent(model)}`,
      {
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
        },
      },
    );

    if (response.ok) {
      return { success: true, message: 'Connected to OpenAI Image' };
    }

    const text = await response.text().catch(() => response.statusText);
    if (response.status === 401 || response.status === 403) {
      return { success: false, message: `OpenAI Image auth failed (${response.status}): ${text}` };
    }
    if (response.status === 404) {
      return {
        success: false,
        message: `OpenAI Image model not found: ${model}`,
      };
    }
    return { success: false, message: `OpenAI Image API error (${response.status}): ${text}` };
  } catch (err) {
    return { success: false, message: `OpenAI Image connectivity error: ${err}` };
  }
}

export async function generateWithOpenAIImage(
  config: ImageGenerationConfig,
  options: ImageGenerationOptions,
): Promise<ImageGenerationResult> {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const model = resolveOpenAIImageModel(config.model, config.baseUrl);
  const { width, height } = resolveDimensions(model, options);
  const isGPTImage = model.startsWith('gpt-image-') || model === 'chatgpt-image-latest';
  if (options.complexity && !/^gpt-image-2\.6-/.test(model)) {
    throw Object.assign(mediaGenerationFailure('Image complexity requires GPT Image 2.6'), { mediaSubmissionRejected: true });
  }
  if (['xhigh', 'max'].includes(options.quality || '') && !/^gpt-image-2\.[56]-/.test(model)) {
    throw Object.assign(mediaGenerationFailure('Image xhigh/max quality requires GPT Image 2.5 or 2.6'), { mediaSubmissionRejected: true });
  }

  const response = await fetchMediaRequest(`${baseUrl}/images/generations`, {
    method: 'POST',
    signal: options.signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model,
      prompt: options.prompt,
      n: 1,
      size: `${width}x${height}`,
      ...(isGPTImage ? { quality: options.quality || 'auto', output_format: 'png' } : {}),
      ...(options.complexity ? { complexity: options.complexity } : {}),
    }),
  }, { phase: 'submission' });


  const data = await response.json();
  const imageData = data.data?.[0];
  if (!imageData?.url && !imageData?.b64_json) {
    throw mediaGenerationFailure('OpenAI Image returned empty image response');
  }

  const returnedSize = typeof data.size === 'string' ? /^(\d+)x(\d+)$/.exec(data.size) : null;
  return {
    url: imageData.url,
    base64: imageData.b64_json,
    width: returnedSize ? Number(returnedSize[1]) : width,
    height: returnedSize ? Number(returnedSize[2]) : height,
  };
}
