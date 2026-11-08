import type { ImageModelInfo } from './types';

// Official Images API catalog, checked 2026-11-08:
// https://developers.openai.com/api/reference/resources/images/methods/generate
// https://developers.openai.com/api/docs/deprecations
export const DEFAULT_OPENAI_IMAGE_MODEL = 'gpt-image-2.6-flare';

export const OPENAI_IMAGE_MODELS: ImageModelInfo[] = [
  { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare' },
  { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst' },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare' },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst' },
  { id: 'gpt-image-2.5-flare-2026-09-08', name: 'GPT Image 2.5 Flare (2026-09-08)' },
  { id: 'gpt-image-2.5-sunburst-2026-09-08', name: 'GPT Image 2.5 Sunburst (2026-09-08)' },
  { id: 'gpt-image-2', name: 'GPT Image 2' },
  { id: 'gpt-image-2-2026-04-21', name: 'GPT Image 2 (2026-04-21)' },
  { id: 'gpt-image-1.5', name: 'GPT Image 1.5 (retires 2026-12-01)' },
  { id: 'gpt-image-1.5-2025-12-16', name: 'GPT Image 1.5 (2025-12-16, retires 2026-12-01)' },
  { id: 'gpt-image-1-mini', name: 'GPT Image 1 Mini (retires 2026-12-01)' },
  { id: 'chatgpt-image-latest', name: 'ChatGPT Image Latest (retires 2026-12-01)' },
];

/** Preserve custom gateway aliases; only migrate models retired by OpenAI itself. */
export function resolveOpenAIImageModel(model?: string, baseUrl?: string): string {
  if (!model) return DEFAULT_OPENAI_IMAGE_MODEL;
  if (!['gpt-image-1', 'dall-e-2', 'dall-e-3'].includes(model)) return model;
  if (!baseUrl?.trim()) return DEFAULT_OPENAI_IMAGE_MODEL;
  try {
    if (new URL(baseUrl).hostname === 'api.openai.com') return DEFAULT_OPENAI_IMAGE_MODEL;
  } catch { /* Invalid endpoints are reported by the caller. */ }
  return model;
}
