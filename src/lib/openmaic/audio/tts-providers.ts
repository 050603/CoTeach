import { createHash } from 'node:crypto';
import { withScheduledProviderCall, publishCurrentProviderResult } from '@/lib/course-generation/shared-provider-quota';
import { generationProviderReadyConcurrency, withGenerationResource } from '@/lib/course-generation/scheduling-controller';
import { measureGenerationPhase } from '@/lib/course-generation/performance';
import { getTtsConcurrencyLimit } from '@openmaic/lib/server/provider-config';
import { generationProviderQuotaLedger } from '@/lib/course-generation/provider-quota-ledger';
import { proxyFetch } from '@openmaic/lib/server/proxy-fetch';
/**
 * TTS (Text-to-Speech) Provider Implementation
 *
 * Factory pattern for routing TTS requests to appropriate provider implementations.
 * Follows the same architecture as lib/ai/providers.ts for consistency.
 *
 * Currently Supported Providers:
 * - OpenAI TTS: https://platform.openai.com/docs/guides/text-to-speech
 * - Azure TTS: https://learn.microsoft.com/en-us/azure/ai-services/speech-service/text-to-speech
 * - GLM TTS: https://docs.bigmodel.cn/cn/guide/models/sound-and-video/glm-tts
 * - Qwen TTS: https://bailian.console.aliyun.com/
 * - MiniMax TTS: https://platform.minimaxi.com/docs/api-reference/speech-t2a-http
 * - Doubao TTS: https://www.volcengine.com/docs/6561/1257543
 * - ElevenLabs TTS: https://elevenlabs.io/docs/api-reference/text-to-speech/convert
 * - Browser Native: Web Speech API (client-side only)
 *
 * HOW TO ADD A NEW PROVIDER:
 *
 * 1. Add provider ID to TTSProviderId in lib/audio/types.ts
 *    Example: | 'elevenlabs-tts'
 *
 * 2. Add provider configuration to lib/audio/constants.ts
 *    Example:
 *    'elevenlabs-tts': {
 *      id: 'elevenlabs-tts',
 *      name: 'ElevenLabs',
 *      requiresApiKey: true,
 *      defaultBaseUrl: 'https://api.elevenlabs.io/v1',
 *      icon: '/logos/elevenlabs.svg',
 *      voices: [...],
 *      supportedFormats: ['mp3', 'pcm'],
 *      speedRange: { min: 0.5, max: 2.0, default: 1.0 }
 *    }
 *
 * 3. Implement provider function in this file
 *    Pattern: async function generateXxxTTS(config, text): Promise<TTSGenerationResult>
 *    - Validate config and build API request
 *    - Handle API authentication (apiKey, headers)
 *    - Convert provider-specific parameters (voice, speed, format)
 *    - Return { audio: Uint8Array, format: string }
 *
 *    Example:
 *    async function generateElevenLabsTTS(
 *      config: TTSModelConfig,
 *      text: string
 *    ): Promise<TTSGenerationResult> {
 *      const baseUrl = config.baseUrl || TTS_PROVIDERS['elevenlabs-tts'].defaultBaseUrl;
 *
 *      const response = await proxyFetch(`${baseUrl}/text-to-speech/${config.voice}`, {
 *        method: 'POST',
 *        headers: {
 *          'xi-api-key': config.apiKey!,
 *          'Content-Type': 'application/json',
 *        },
 *        body: JSON.stringify({
 *          text,
 *          model_id: 'eleven_multilingual_v2',
 *          voice_settings: {
 *            stability: 0.5,
 *            similarity_boost: 0.75,
 *          }
 *        }),
 *      });
 *
 *      if (!response.ok) {
 *        throw new Error(`ElevenLabs TTS API error: ${response.statusText}`);
 *      }
 *
 *      const arrayBuffer = await response.arrayBuffer();
 *      return {
 *        audio: new Uint8Array(arrayBuffer),
 *        format: 'mp3',
 *      };
 *    }
 *
 * 4. Add case to generateTTS() switch statement
 *    case 'elevenlabs-tts':
 *      return await generateElevenLabsTTS(config, text);
 *
 * 5. Add i18n translations in lib/i18n.ts
 *    providerElevenLabsTTS: { zh: 'ElevenLabs TTS', en: 'ElevenLabs TTS' }
 *
 * Error Handling Patterns:
 * - Always validate API key if requiresApiKey is true
 * - Throw descriptive errors for API failures
 * - Include response.statusText or error messages from API
 * - For client-only providers (browser-native), throw error directing to client-side usage
 *
 * API Call Patterns:
 * - Direct API: Use fetch with appropriate headers and body format (recommended for better encoding support)
 * - SSML: For Azure-like providers requiring SSML markup
 * - URL-based: For providers returning audio URL (download in second step)
 */

import type { TTSModelConfig, TTSProviderAudioResult } from './types';
import { withGenerationRetry } from '@openmaic/lib/generation/generation-retry';
import { isCustomTTSProvider } from './types';
import { TTS_PROVIDERS } from './constants';
import { splitConcatenatedJsonObjects } from './json-stream';
import { hasWavHeader, normalizePlayableWav } from './wav-container';
import { isOpenAIRealtimeTtsModel, normalizeOpenAITtsVoice, resolveOpenAITtsModel } from './openai-audio-catalog';
import { generateOpenAIRealtimePcm } from './openai-realtime-tts';
import { normalizeQwenAudioTtsSelection } from './qwen-audio-tts-catalog';
import {
  VOXCPM_VLLM_MODEL_ID,
  VOXCPM_AUTO_VOICE_ID,
  normalizeVoxCPMBackend,
  type VoxCPMProviderOptions,
} from './voxcpm';

/**
 * Result of TTS generation
 */
export interface TTSGenerationResult {
  audio: Uint8Array;
  format: string;
}

/**
 * Thrown when a TTS provider returns a rate-limit / concurrency-quota error.
 * Allows downstream consumers to distinguish rate-limit errors from other TTS failures.
 *
 * Preserve retry and upstream identifiers without exposing credentials or text.
 */
export class TTSRateLimitError extends Error {
  statusCode?: number;
  retryAfterMs?: number;
  upstreamCode?: string;
  upstreamRequestId?: string;
  constructor(
    public readonly provider: string,
    message: string,
  ) {
    super(message);
    this.name = 'TTSRateLimitError';
  }
}

/**
 * Map an upstream HTTP 429 to a typed {@link TTSRateLimitError} so the API route
 * can surface it as 429 instead of a generic 500. Call right after an
 * `!response.ok` check, before building the provider-specific error message.
 */
export function throwIfTtsRateLimited(provider: string, status: number, headers?: Headers): void {
  if (status === 429) {
    throw Object.assign(new TTSRateLimitError(provider, `${provider} TTS rate limit exceeded (HTTP 429)`), { statusCode: status, retryAfterMs: retryAfterMilliseconds(headers) });
  }
  if (status >= 500 && status < 600) {
    throw Object.assign(new Error(`${provider} TTS service failed (HTTP ${status})`), {
      statusCode: status, retryAfterMs: retryAfterMilliseconds(headers),
    });
  }
}

function retryAfterMilliseconds(headers?: Headers): number | undefined {
  const value = headers?.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1_000) : Math.max(0, Date.parse(value) - Date.now()) || 0;
}

/**
 * Generate speech using specified TTS provider
 */
export async function generateTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  config.signal?.throwIfAborted();
  const provider = TTS_PROVIDERS[config.providerId as keyof typeof TTS_PROVIDERS];
  if (provider?.requiresApiKey && !config.apiKey) throw new Error(`API key required for TTS provider: ${config.providerId}`);
  if (config.providerId === 'browser-native-tts') throw new Error('Browser Native TTS must be handled client-side using Web Speech API. This provider cannot be used on the server.');
  if (!provider && !isCustomTTSProvider(config.providerId)) throw new Error(`Unsupported TTS provider: ${config.providerId}`);
  let providerResultKnown = false;
  const requestConfig = { ...config, onProviderAudioResult: async (result: TTSProviderAudioResult) => {
    providerResultKnown = true; await config.onProviderAudioResult?.(result);
  } };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({ providerId: config.providerId,
    modelId: config.modelId, voice: config.voice, speed: config.speed, pitch: config.pitch, instruction: config.instruction, ssml: config.ssml,
    format: config.format, text })).digest('hex');
  try {
    const result = await withScheduledProviderCall({ kind: 'tts', providerId: config.providerId, modelId: config.modelId,
      maxConcurrency: generationProviderReadyConcurrency('tts', config.providerId, getTtsConcurrencyLimit(config.providerId)),
      accountKey: JSON.stringify([config.baseUrl?.replace(/\/+$/u, '') ?? config.providerId, config.apiKey ?? '']),
      signal: config.signal, outcomeIsKnown: () => providerResultKnown || undefined,
      ...generationProviderQuotaLedger({ source: 'tts', requestFingerprint }) }, () => generateProviderTTS(requestConfig, text));
    config.signal?.throwIfAborted();
    return result;
  } catch (error) {
    // Provider error-body parsing may wrap an AbortError. Preserve cancellation
    // identity so callers do not retry synthesis after a cancelled request.
    config.signal?.throwIfAborted();
    throw error;
  }
}

async function generateProviderTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const provider = TTS_PROVIDERS[config.providerId as keyof typeof TTS_PROVIDERS];

  // Validate API key if required (only for built-in providers with known config)
  if (provider?.requiresApiKey && !config.apiKey) {
    throw new Error(`API key required for TTS provider: ${config.providerId}`);
  }

  switch (config.providerId) {
    case 'openai-tts':
      return await generateOpenAITTS(config, text);

    case 'azure-tts':
      return await generateAzureTTS(config, text);

    case 'glm-tts':
      return await generateGLMTTS(config, text);

    case 'qwen-tts':
      return await generateQwenTTS(config, text);

    case 'voxcpm-tts':
      return await generateVoxCPMTTS(config, text);

    case 'minimax-tts':
      return await generateMiniMaxTTS(config, text);
    case 'doubao-tts':
      return await generateDoubaoTTS(config, text);
    case 'elevenlabs-tts':
      return await generateElevenLabsTTS(config, text);

    case 'lemonade-tts':
      return await generateLemonadeTTS(config, text);

    case 'browser-native-tts':
      throw new Error(
        'Browser Native TTS must be handled client-side using Web Speech API. This provider cannot be used on the server.',
      );

    default:
      if (isCustomTTSProvider(config.providerId)) {
        return await generateOpenAITTS(config, text);
      }
      throw new Error(`Unsupported TTS provider: ${config.providerId}`);
  }
}

/**
 * OpenAI TTS implementation (direct API call with explicit UTF-8 encoding)
 */
async function generateOpenAITTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const baseUrl = (config.baseUrl || TTS_PROVIDERS['openai-tts'].defaultBaseUrl || '').replace(/\/+$/, '');
  // Custom OpenAI-compatible providers retain the Speech API contract.
  const modelId = config.providerId === 'openai-tts'
    ? resolveOpenAITtsModel(config.modelId, config.baseUrl) : config.modelId || 'gpt-4o-mini-tts';
  if (config.providerId === 'openai-tts' && isOpenAIRealtimeTtsModel(modelId)) {
    const pcm = await generateOpenAIRealtimePcm(config, text, baseUrl, modelId);
    return { audio: pcmToWav(pcm, 24000, 16, 1), format: 'wav' };
  }

  const response = await proxyFetch(`${baseUrl}/audio/speech`, {
    method: 'POST',
    signal: config.signal,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      model: modelId,
      input: text,
      voice: config.providerId === 'openai-tts' ? normalizeOpenAITtsVoice(modelId, config.voice) : config.voice,
      speed: config.speed || 1.0,
      ...(config.format ? { response_format: config.format } : {}),
      ...(modelId.startsWith('gpt-4o-mini-tts') && config.instruction ? { instructions: config.instruction } : {}),
    }),
  });

  if (!response.ok) {
    throwIfTtsRateLimited('OpenAI', response.status, response.headers);
    const error = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(`OpenAI TTS API error: ${error.error?.message || response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const contentType = response.headers.get('content-type') || '';
  const format = config.format || getAudioResponseFormat(contentType);
  const audio = new Uint8Array(arrayBuffer);
  return {
    audio: config.format === 'pcm' ? pcmToWav(audio, 24000, 16, 1) : format === 'wav' ? normalizePlayableWav(audio) : audio,
    format: config.format === 'pcm' ? 'wav' : format,
  };
}

/**
 * Lemonade TTS implementation (OpenAI-compatible /v1/audio/speech).
 */
async function generateLemonadeTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const baseUrl = (config.baseUrl || TTS_PROVIDERS['lemonade-tts'].defaultBaseUrl || '').replace(
    /\/$/,
    '',
  );
  const modelId = config.modelId || TTS_PROVIDERS['lemonade-tts'].defaultModelId;
  const voice = config.voice || 'af_heart';

  const response = await proxyFetch(`${baseUrl}/audio/speech`, {
    method: 'POST',
    signal: config.signal,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getBackendAuthHeaders(config.apiKey),
    },
    body: JSON.stringify({
      model: modelId,
      input: text,
      voice,
      speed: config.speed || 1.0,
      response_format: config.format || 'wav',
    }),
  });

  if (!response.ok) {
    throwIfTtsRateLimited('Lemonade', response.status, response.headers);
    throw new Error(`Lemonade TTS API error: ${await readTTSApiError(response)}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const contentType = response.headers.get('content-type') || '';
  return {
    audio: new Uint8Array(arrayBuffer),
    format: getAudioResponseFormat(contentType),
  };
}

/**
 * VoxCPM2 TTS implementation.
 *
 * OpenMAIC keeps one internal VoxCPM request shape, then adapts it to the
 * selected official backend protocol.
 */
async function generateVoxCPMTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const baseUrl = (config.baseUrl || TTS_PROVIDERS['voxcpm-tts'].defaultBaseUrl || '').replace(
    /\/$/,
    '',
  );
  if (!baseUrl) {
    throw new Error('VoxCPM base URL is required');
  }

  const options = (config.providerOptions || {}) as VoxCPMProviderOptions;
  const backend = normalizeVoxCPMBackend(options.backend);
  const voicePrompt =
    options.voicePrompt ||
    (config.voice && config.voice !== 'default' && config.voice !== VOXCPM_AUTO_VOICE_ID
      ? config.voice
      : undefined);
  // A registered voice carries timbre by id, so no voice prompt is required.
  const registeredVoiceId = options.registeredVoiceId?.trim() || undefined;
  if (config.voice === VOXCPM_AUTO_VOICE_ID && !voicePrompt && !registeredVoiceId) {
    throw new Error('VoxCPM Auto Voice requires agent context');
  }
  const cfgValue = options.cfgValue ?? 2.0;
  const inferenceTimesteps = options.inferenceTimesteps ?? 10;
  const normalize = options.normalize ?? false;
  const denoise = options.denoise ?? false;
  const usePromptContinuation = Boolean(options.promptText?.trim() && options.referenceAudioBase64);

  const request = {
    targetText: usePromptContinuation ? text : buildVoxCPMTargetText(text, voicePrompt),
    rawText: text,
    registeredVoiceId,
    voicePrompt,
    promptText: options.promptText,
    cfgValue,
    inferenceTimesteps,
    normalize,
    denoise,
    referenceAudioBase64: options.referenceAudioBase64,
    referenceAudioMimeType: options.referenceAudioMimeType,
    referenceAudioName: options.referenceAudioName,
  };

  const response =
    backend === 'nano-vllm'
      ? await postVoxCPMNanoVLLM(baseUrl, request, config.apiKey, config.signal)
      : backend === 'python-api'
        ? await postVoxCPMPythonAPI(baseUrl, request, config.apiKey, config.signal)
        : await postVoxCPMVLLMOmni(baseUrl, request, config);

  if (!response.ok) {
    throwIfTtsRateLimited('VoxCPM', response.status, response.headers);
    throw new Error(`VoxCPM TTS API error: ${await readTTSApiError(response)}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const contentType = response.headers.get('content-type') || '';
  const format = getAudioResponseFormat(contentType);
  return {
    audio: new Uint8Array(arrayBuffer),
    format,
  };
}

function buildVoxCPMTargetText(text: string, voicePrompt?: string): string {
  const prompt = voicePrompt
    ?.replace(/[\p{C}]+/gu, ' ')
    .replace(/[()（）]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return prompt ? `(${prompt})${text}` : text;
}

function getAudioResponseFormat(contentType: string): string {
  if (contentType.includes('audio/wav') || contentType.includes('audio/x-wav')) return 'wav';
  if (contentType.includes('audio/mpeg') || contentType.includes('audio/mp3')) return 'mp3';
  if (contentType.includes('audio/flac')) return 'flac';
  if (contentType.includes('audio/ogg')) return 'ogg';
  if (contentType.includes('audio/webm')) return 'webm';
  return 'mp3';
}

function getVoxCPMAudioFormat(mimeType?: string, fileName?: string): string {
  const lowerName = fileName?.toLowerCase() || '';
  if (mimeType?.includes('wav') || lowerName.endsWith('.wav')) return 'wav';
  if (mimeType?.includes('mpeg') || mimeType?.includes('mp3') || lowerName.endsWith('.mp3')) {
    return 'mp3';
  }
  if (mimeType?.includes('flac') || lowerName.endsWith('.flac')) return 'flac';
  if (mimeType?.includes('ogg') || lowerName.endsWith('.ogg')) return 'ogg';
  if (mimeType?.includes('webm') || lowerName.endsWith('.webm')) return 'webm';
  return 'wav';
}

function getVLLMOmniSpeechUrl(baseUrl: string): string {
  return baseUrl.endsWith('/v1') ? `${baseUrl}/audio/speech` : `${baseUrl}/v1/audio/speech`;
}

function getVLLMOmniModelId(config: TTSModelConfig): string {
  const modelId = config.modelId?.trim();
  if (!modelId || modelId === 'VoxCPM2') return VOXCPM_VLLM_MODEL_ID;
  return modelId;
}

function getBackendAuthHeaders(apiKey?: string): Record<string, string> {
  return apiKey?.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {};
}

async function postVoxCPMVLLMOmni(
  baseUrl: string,
  params: {
    targetText: string;
    rawText?: string;
    registeredVoiceId?: string;
    promptText?: string;
    referenceAudioBase64?: string;
    referenceAudioMimeType?: string;
    referenceAudioName?: string;
  },
  config: TTSModelConfig,
): Promise<Response> {
  const payload: Record<string, unknown> = {
    model: getVLLMOmniModelId(config),
    input: params.targetText,
    voice: 'default',
    response_format: 'wav',
    stream: false,
  };

  if (params.registeredVoiceId) {
    // A registered voice carries timbre by id (pre-encoded latents): reference it
    // directly and send the raw text — no inline voice-design prompt or ref_audio.
    payload.voice = params.registeredVoiceId;
    payload.input = params.rawText ?? params.targetText;
  } else if (params.referenceAudioBase64) {
    const referenceAudio = getVoxCPMDataAudioUrl(
      params.referenceAudioBase64,
      params.referenceAudioMimeType,
      params.referenceAudioName,
    );
    payload.ref_audio = referenceAudio;
    if (params.promptText?.trim()) {
      payload.prompt_audio = referenceAudio;
      payload.prompt_text = params.promptText.trim();
    }
  }

  return proxyFetch(getVLLMOmniSpeechUrl(baseUrl), {
    method: 'POST',
    signal: config.signal,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getBackendAuthHeaders(config.apiKey),
    },
    body: JSON.stringify(payload),
  });
}

function getVoxCPMDataAudioUrl(base64: string, mimeType?: string, fileName?: string): string {
  const format = getVoxCPMAudioFormat(mimeType, fileName);
  const mediaType =
    mimeType?.trim() ||
    (format === 'mp3'
      ? 'audio/mpeg'
      : format === 'flac'
        ? 'audio/flac'
        : format === 'ogg'
          ? 'audio/ogg'
          : format === 'webm'
            ? 'audio/webm'
            : 'audio/wav');
  return `data:${mediaType};base64,${base64}`;
}

function base64ToBlob(base64: string, mimeType?: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mimeType || 'audio/wav' });
}

async function postVoxCPMPythonAPI(
  baseUrl: string,
  params: {
    targetText: string;
    promptText?: string;
    cfgValue: number;
    inferenceTimesteps: number;
    normalize: boolean;
    denoise: boolean;
    referenceAudioBase64?: string;
    referenceAudioMimeType?: string;
    referenceAudioName?: string;
  },
  apiKey?: string,
  signal?: AbortSignal,
): Promise<Response> {
  const formData = new FormData();
  formData.set('text', params.targetText);
  formData.set('cfg_value', String(params.cfgValue));
  formData.set('inference_timesteps', String(params.inferenceTimesteps));
  formData.set('normalize', String(params.normalize));
  formData.set('denoise', String(params.denoise));

  if (params.referenceAudioBase64) {
    const audioBlob = base64ToBlob(params.referenceAudioBase64, params.referenceAudioMimeType);
    const audioName = params.referenceAudioName || 'reference.wav';
    formData.set('reference_audio', audioBlob, audioName);
    if (params.promptText?.trim()) {
      formData.set('prompt_audio', audioBlob, audioName);
      formData.set('prompt_text', params.promptText.trim());
    }
  }

  return proxyFetch(`${baseUrl}/tts/upload`, {
    method: 'POST',
    signal,
    headers: getBackendAuthHeaders(apiKey),
    body: formData,
  });
}

async function postVoxCPMNanoVLLM(
  baseUrl: string,
  params: {
    targetText: string;
    promptText?: string;
    cfgValue: number;
    referenceAudioBase64?: string;
    referenceAudioMimeType?: string;
    referenceAudioName?: string;
  },
  apiKey?: string,
  signal?: AbortSignal,
): Promise<Response> {
  const payload: Record<string, unknown> = {
    target_text: params.targetText,
    cfg_value: params.cfgValue,
  };

  if (params.referenceAudioBase64) {
    const format = getVoxCPMAudioFormat(params.referenceAudioMimeType, params.referenceAudioName);
    payload.ref_audio_wav_base64 = params.referenceAudioBase64;
    payload.ref_audio_wav_format = format;
    if (params.promptText?.trim()) {
      payload.prompt_wav_base64 = params.referenceAudioBase64;
      payload.prompt_wav_format = format;
      payload.prompt_text = params.promptText.trim();
    }
  }

  return proxyFetch(`${baseUrl}/generate`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getBackendAuthHeaders(apiKey),
    },
    body: JSON.stringify(payload),
  });
}

async function readTTSApiError(response: Response): Promise<string> {
  const text = await response.text().catch(() => response.statusText);
  if (!text) return response.statusText;
  try {
    const json = JSON.parse(text) as { detail?: unknown; error?: { message?: string } | string };
    if (typeof json.detail === 'string') return json.detail;
    if (typeof json.error === 'string') return json.error;
    if (json.error?.message) return json.error.message;
  } catch {
    // Fall through to raw text.
  }
  return text;
}

/**
 * Azure TTS implementation (direct API call with SSML)
 */
async function generateAzureTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const baseUrl = config.baseUrl || TTS_PROVIDERS['azure-tts'].defaultBaseUrl;

  // Build SSML
  const rate = config.speed ? `${((config.speed - 1) * 100).toFixed(0)}%` : '0%';
  const pitch = config.pitch == null ? '' : ` pitch='${config.pitch >= 0 ? '+' : ''}${config.pitch}st'`;
  const ssml = `
    <speak version='1.0' xml:lang='zh-CN'>
      <voice xml:lang='zh-CN' name='${escapeXml(config.voice)}'>
        <prosody rate='${rate}'${pitch}>${escapeXml(text)}</prosody>
      </voice>
    </speak>
  `.trim();

  const response = await proxyFetch(`${baseUrl}/cognitiveservices/v1`, {
    method: 'POST',
    signal: config.signal,
    headers: {
      'Ocp-Apim-Subscription-Key': config.apiKey!,
      'Content-Type': 'application/ssml+xml; charset=utf-8',
      'X-Microsoft-OutputFormat': 'audio-16khz-128kbitrate-mono-mp3',
    },
    body: ssml,
  });

  if (!response.ok) {
    throwIfTtsRateLimited('Azure', response.status, response.headers);
    throw new Error(`Azure TTS API error: ${response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return {
    audio: new Uint8Array(arrayBuffer),
    format: 'mp3',
  };
}

/**
 * GLM TTS implementation (GLM API)
 */
async function generateGLMTTS(config: TTSModelConfig, text: string): Promise<TTSGenerationResult> {
  const baseUrl = config.baseUrl || TTS_PROVIDERS['glm-tts'].defaultBaseUrl;

  const response = await proxyFetch(`${baseUrl}/audio/speech`, {
    method: 'POST',
    signal: config.signal,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      model: config.modelId || 'glm-tts',
      input: text,
      voice: config.voice,
      speed: config.speed || 1.0,
      volume: 1.0,
      response_format: 'wav',
    }),
  });

  if (!response.ok) {
    throwIfTtsRateLimited('GLM', response.status, response.headers);
    const errorText = await response.text().catch(() => response.statusText);
    let errorMessage = `GLM TTS API error: ${errorText}`;
    try {
      const errorJson = JSON.parse(errorText);
      if (errorJson.error?.message) {
        errorMessage = `GLM TTS API error: ${errorJson.error.message} (code: ${errorJson.error.code})`;
      }
    } catch {
      // If not JSON, use the text as is
    }
    throw new Error(errorMessage);
  }

  const arrayBuffer = await response.arrayBuffer();
  return {
    audio: normalizePlayableWav(new Uint8Array(arrayBuffer)),
    format: 'wav',
  };
}

/**
 * Qwen Audio 3.0 TTS implementation (DashScope SpeechSynthesizer HTTP API).
 */
// https://help.aliyun.com/zh/model-studio/cosyvoice-tts-http-api
export function qwenSpeechLanguage(language?: string): string | undefined {
  const code = language?.trim().toLowerCase().split('-')[0];
  return code === 'zh' || code === 'en' ? code : undefined;
}

export function resolveQwenAudioTtsEndpoint(baseUrl?: string): string {
  const fallback = TTS_PROVIDERS['qwen-tts'].defaultBaseUrl || 'https://dashscope.aliyuncs.com/api/v1';
  const normalized = (baseUrl || fallback).replace(/\/+$/, '');
  const endpointPath = '/services/audio/tts/SpeechSynthesizer';
  if (normalized.endsWith(endpointPath)) return normalized;
  if (/\/compatible-mode\/v1$/i.test(normalized)) {
    return `${normalized.replace(/\/compatible-mode\/v1$/i, '/api/v1')}${endpointPath}`;
  }
  if (/\/api\/v1$/i.test(normalized)) return `${normalized}${endpointPath}`;
  return `${normalized}/api/v1${endpointPath}`;
}

async function generateQwenTTS(config: TTSModelConfig, text: string): Promise<TTSGenerationResult> {
  const endpoint = resolveQwenAudioTtsEndpoint(config.baseUrl);
  const selection = normalizeQwenAudioTtsSelection(config.modelId, config.voice);
  const languageHint = qwenSpeechLanguage(config.language);
  const rate = Math.min(2, Math.max(0.5, config.speed || 1));
  const stream = config.providerOptions?.qwenTransport !== 'download';

  // 优先使用 SSE 流式模式:音频以 Base64 PCM(24kHz/16bit/mono)直接随响应
  // 返回,无需再从 OSS 结果 CDN 下载完整音频。部分网络环境(如仅 IPv6 出站
  // 的校园网)无法访问 IPv4-only 的 dashscope-result CDN,会拿到门户劫持页
  // 而非音频字节,导致客户端"音频无法解码"。
  const response = await proxyFetch(endpoint, {
    method: 'POST',
    signal: config.signal,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json; charset=utf-8',
      ...(stream ? { 'X-DashScope-SSE': 'enable' } : {}),
    },
    body: JSON.stringify({
      model: selection.modelId,
      input: {
        text: config.ssml || text,
        ...(config.ssml ? { enable_ssml: true } : {}),
        voice: selection.voiceId,
        format: 'wav',
        sample_rate: 24000,
        rate,
        ...(config.instruction ? { instruction: config.instruction } : {}),
        ...(languageHint ? { language_hints: [languageHint] } : {}),
      },
    }),
  });

  if (!response.ok) {
    const detail = await qwenHttpErrorDetail(response, config.apiKey);
    const message = `Qwen TTS API error (HTTP ${response.status})${detail.code ? ` ${detail.code}` : ''}${detail.requestId ? ` (request_id=${detail.requestId})` : ''}${detail.message ? `: ${detail.message}` : ''}`;
    throw Object.assign(response.status === 429 ? new TTSRateLimitError('Qwen', message) : new Error(message), {
      statusCode: response.status, retryAfterMs: retryAfterMilliseconds(response.headers),
      upstreamCode: detail.code, upstreamRequestId: detail.requestId,
      // Balance/free-tier failures require configuration or account changes;
      // Throttling.AllocationQuota is a rate quota and remains retryable.
      ...(/Arrearage|QuotaExhausted|InsufficientQuota|FreeTierOnly/i.test(detail.code ?? '') ? { isRetryable: false } : {}),
    });
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    if (!response.body) throw incompleteQwenStream('Qwen TTS returned an empty audio stream');
    const result = await collectQwenSseAudio(response.body);
    if (!result.finished) throw incompleteQwenStream(`Qwen TTS audio stream ended before completion${result.requestId ? ` (request_id=${result.requestId})` : ''}`);
    if (result.audio.length > 0) {
      return {
        audio: normalizePlayableWav(
          hasWavHeader(result.audio) ? result.audio : pcmToWav(result.audio, 24000, 16, 1),
        ),
        format: 'wav',
      };
    }
    // The final SSE event may contain only the complete audio URL. Reuse the
    // already generated file instead of paying for another synthesis request.
    if (result.url) {
      return saveAndDownloadQwenAudioResult(config, result.url, result.requestId);
    }
    throw incompleteQwenStream(`Qwen TTS returned an empty audio stream${result.requestId ? ` (request_id=${result.requestId})` : ''}`);
  }

  const data = await response.json();
  throwIfQwenResponseError(data);
  const inline = data?.output?.audio?.data;
  if (typeof inline === 'string' && inline.length > 0) {
    const bytes = decodeBase64(inline);
    return {
      audio: normalizePlayableWav(
        hasWavHeader(bytes) ? bytes : pcmToWav(bytes, 24000, 16, 1),
      ),
      format: 'wav',
    };
  }
  return saveAndDownloadQwenAudioResult(config, data?.output?.audio?.url,
    typeof data?.request_id === 'string' ? data.request_id : undefined);
}

function providerAudioResult(url: unknown, requestId?: string): TTSProviderAudioResult {
  let parsed: URL;
  try { if (typeof url !== 'string') throw new Error(); parsed = new URL(url); }
  catch { throw Object.assign(new Error('Qwen TTS response has no valid audio URL'), { isRetryable: false }); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw Object.assign(new Error('Qwen TTS returned an unsupported audio URL'), { isRetryable: false });
  }
  return { url: parsed.href, format: 'wav', ...(requestId ? { requestId } : {}) };
}

async function saveAndDownloadQwenAudioResult(config: TTSModelConfig, url: unknown, requestId?: string): Promise<TTSGenerationResult> {
  const saved = providerAudioResult(url, requestId);
  config.signal?.throwIfAborted();
  try { await config.onProviderAudioResult?.(saved); }
  catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error('Could not persist TTS provider audio result', { cause: error }), { isRetryable: false });
  }
  config.signal?.throwIfAborted();
  // The vendor finished and the original URL is durable before its synthesis
  // permit is released. Download failures can only resume this saved result.
  await publishCurrentProviderResult();
  return downloadTTSProviderAudioResult(saved, config.signal);
}

/** Download the exact saved Qwen result. This function never invokes a
 * synthesis endpoint, including after a failed download or process restart. */
export async function downloadTTSProviderAudioResult(saved: TTSProviderAudioResult, signal?: AbortSignal): Promise<TTSGenerationResult> {
  signal?.throwIfAborted();
  if (saved.format !== 'wav') throw Object.assign(new Error('Unsupported saved TTS audio result format'), { isRetryable: false });
  const result = providerAudioResult(saved.url, saved.requestId);
  try {
    const audio = normalizePlayableWav(await withGenerationResource('download', () => measureGenerationPhase('download',
      () => downloadQwenAudio({ output: { audio: { url: result.url } } }, signal)), { signal }));
    signal?.throwIfAborted();
    return { audio, format: result.format };
  } catch (error) { signal?.throwIfAborted(); throw error; }
}

async function qwenHttpErrorDetail(response: Response, credential?: string): Promise<{ code?: string; requestId?: string; message?: string }> {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = []; let bytes = 0;
  try {
    while (bytes < 8192) {
      const { done, value } = await reader.read();
      if (done) break;
      const selected = value.subarray(0, 8192 - bytes); chunks.push(selected); bytes += selected.length;
    }
  } finally { await reader.cancel().catch(() => undefined); }
  const body = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
  try {
    const value = JSON.parse(new TextDecoder().decode(body)) as { code?: unknown; request_id?: unknown; message?: unknown };
    return {
      code: typeof value.code === 'string' && /^[\w.-]{1,100}$/.test(value.code) ? value.code : undefined,
      requestId: typeof value.request_id === 'string' && /^[\w-]{1,100}$/.test(value.request_id) ? value.request_id : undefined,
      message: typeof value.message === 'string' ? (credential ? value.message.split(credential).join('[key]') : value.message).slice(0, 300)
        .replace(/https?:\/\/\S+/g, '[url]').replace(/sk-[\w-]+/gi, '[key]') : undefined,
    };
  } catch { return {}; }
}

function incompleteQwenStream(message: string): Error {
  return Object.assign(new Error(message), { isRetryable: true, qwenUseNonStreamingOnRetry: true });
}

function throwIfQwenResponseError(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const event = value as { code?: unknown; message?: unknown; request_id?: unknown; status_code?: unknown };
  if (typeof event.code !== 'string' || !event.code) return;
  const requestId = typeof event.request_id === 'string' ? event.request_id : undefined;
  const message = typeof event.message === 'string'
    ? event.message.slice(0, 300).replace(/https?:\/\/\S+/g, '[url]').replace(/sk-[\w-]+/gi, '[key]')
    : '';
  const statusCode = typeof event.status_code === 'number' ? event.status_code : undefined;
  const isRetryable = statusCode === 429 || (statusCode !== undefined && statusCode >= 500)
    || /(?:throttl|rate.?limit|internal|service.?unavailable|timeout)/i.test(event.code);
  throw Object.assign(
    new Error(`Qwen TTS error ${event.code}${requestId ? ` (request_id=${requestId})` : ''}${message ? `: ${message}` : ''}`),
    { code: event.code, statusCode, isRetryable },
  );
}

/** Parse SSE frames, preserving the terminal audio URL and completion marker. */
async function collectQwenSseAudio(body: ReadableStream<Uint8Array>): Promise<{
  audio: Uint8Array; url?: string; requestId?: string; finished: boolean;
}> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: Uint8Array[] = [];
  let buffer = '';
  let eventLines: string[] = [];
  let url: string | undefined;
  let requestId: string | undefined;
  let finished = false;

  const handleEvent = () => {
    const payload = eventLines.join('\n');
    eventLines = [];
    if (!payload) return;
    if (payload === '[DONE]') {
      finished = true;
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw incompleteQwenStream('Qwen TTS returned a malformed audio stream event');
    }
    throwIfQwenResponseError(parsed);
    const event = parsed as { request_id?: unknown; output?: { finish_reason?: unknown; audio?: { data?: unknown; url?: unknown } } };
    if (typeof event.request_id === 'string') requestId = event.request_id;
    if (event.output?.finish_reason === 'stop') finished = true;
    if (typeof event.output?.audio?.url === 'string' && event.output.audio.url) url = event.output.audio.url;
    const data = event.output?.audio?.data;
    if (typeof data === 'string' && data.length > 0) {
      const chunk = decodeBase64(data);
      if (!chunk.length) throw incompleteQwenStream(`Qwen TTS returned an invalid audio chunk${requestId ? ` (request_id=${requestId})` : ''}`);
      chunks.push(chunk);
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
      buffer = buffer.slice(newlineIndex + 1);
      if (line === '') handleEvent();
      else if (line.startsWith('data:')) eventLines.push(line.slice(5).trimStart());
    }
  }
  buffer += decoder.decode();
  if (buffer.startsWith('data:')) eventLines.push(buffer.slice(5).trimStart());
  handleEvent();

  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return { audio: merged, url, requestId, finished };
}

/** PCM 裸流封装为可播放的 WAV(小端)。 */
function pcmToWav(pcm: Uint8Array, sampleRate: number, bitsPerSample: number, channels: number): Uint8Array {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length);
  out.set(header, 0);
  out.set(pcm, 44);
  return out;
}

function decodeBase64(base64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}

/** 从 DashScope 响应提取 OSS 音频 URL 并下载,校验确为音频字节。 */
async function downloadQwenAudio(data: unknown, signal?: AbortSignal): Promise<Uint8Array> {
  const audioUrl = (data as { output?: { audio?: { url?: unknown } } })?.output?.audio?.url;
  if (!audioUrl) {
    throw new Error(`Qwen TTS error: No audio URL in response. Response: ${JSON.stringify(data)}`);
  }

  // Download audio from URL
  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await withGenerationRetry(async () => {
      const audioResponse = await proxyFetch(audioUrl as string, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) });
      if (!audioResponse.ok) throw Object.assign(new Error(`Failed to download audio: HTTP ${audioResponse.status}`), {
        statusCode: audioResponse.status, retryAfterMs: retryAfterMilliseconds(audioResponse.headers),
      });
      return audioResponse.arrayBuffer();
    }, { label: 'TTS audio download', maxRetries: 2, signal });
  } catch (error) {
    throw Object.assign(new Error('TTS 音频下载失败，不能通过重新合成恢复', { cause: error }), { isRetryable: false });
  }
  const bytes = new Uint8Array(arrayBuffer);
  // 网关/门户劫持会以 200 返回 HTML 页面;RIFF/ID3/ftyp/OggS 均不是 HTML,
  // 以 '<' 开头的基本可断定不是音频。明确报错优于把 HTML 当音频下发。
  if (bytes[0] === 0x3c /* '<' */ || bytes[0] === 0x0a) {
    const preview = Buffer.from(bytes.slice(0, 64)).toString('latin1').replace(/\s+/g, ' ');
    throw new Error(
      `Qwen TTS error: audio download returned non-audio content (likely a captive portal page). First bytes: ${JSON.stringify(preview)}`,
    );
  }
  return bytes;
}

/**
 * MiniMax TTS implementation (synchronous HTTP API)
 */
async function generateMiniMaxTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const baseUrl = (config.baseUrl || TTS_PROVIDERS['minimax-tts'].defaultBaseUrl || '').replace(
    /\/$/,
    '',
  );
  const endpoint = baseUrl.endsWith('/v1/t2a_v2') ? baseUrl : `${baseUrl}/v1/t2a_v2`;
  const response = await proxyFetch(endpoint, {
    method: 'POST',
    signal: config.signal,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      model: config.modelId || 'speech-2.8-hd',
      text,
      stream: false,
      output_format: 'hex',
      voice_setting: {
        voice_id: config.voice,
        speed: config.speed || 1.0,
        vol: 1,
        pitch: config.pitch ?? 0,
      },
      audio_setting: {
        sample_rate: 32000,
        bitrate: 128000,
        format: config.format || 'mp3',
        channel: 1,
      },
      language_boost: 'auto',
    }),
  });

  if (!response.ok) {
    throwIfTtsRateLimited('MiniMax', response.status, response.headers);
    const errorText = await response.text().catch(() => response.statusText);
    throw new Error(`MiniMax TTS API error: ${errorText}`);
  }

  const data = await response.json();
  const hexAudio = data?.data?.audio;
  if (!hexAudio || typeof hexAudio !== 'string') {
    throw new Error(`MiniMax TTS error: No audio returned. Response: ${JSON.stringify(data)}`);
  }

  const cleanedHex = hexAudio.trim();
  if (cleanedHex.length % 2 !== 0) {
    throw new Error('MiniMax TTS error: invalid hex audio payload length');
  }

  const audio = new Uint8Array(
    cleanedHex.match(/.{1,2}/g)?.map((byte: string) => parseInt(byte, 16)) || [],
  );
  return {
    audio,
    format: data?.extra_info?.audio_format || config.format || 'mp3',
  };
}

/**
 * ElevenLabs TTS implementation (direct API call with voice-specific endpoint)
 */
async function generateElevenLabsTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const baseUrl = config.baseUrl || TTS_PROVIDERS['elevenlabs-tts'].defaultBaseUrl;
  const requestedFormat = config.format || 'mp3';
  const clampedSpeed = Math.min(1.2, Math.max(0.7, config.speed || 1.0));
  const outputFormatMap: Record<string, string> = {
    mp3: 'mp3_44100_128',
    opus: 'opus_48000_96',
    pcm: 'pcm_44100',
    wav: 'wav_44100',
    ulaw: 'ulaw_8000',
    alaw: 'alaw_8000',
  };
  const outputFormat = outputFormatMap[requestedFormat] || outputFormatMap.mp3;

  const response = await proxyFetch(
    `${baseUrl}/text-to-speech/${encodeURIComponent(config.voice)}?output_format=${outputFormat}`,
    {
      method: 'POST',
      signal: config.signal,
      headers: {
        'xi-api-key': config.apiKey!,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        text,
        model_id: config.modelId || 'eleven_multilingual_v2',
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
          speed: clampedSpeed,
        },
      }),
    },
  );

  if (!response.ok) {
    throwIfTtsRateLimited('ElevenLabs', response.status, response.headers);
    const errorText = await response.text().catch(() => response.statusText);
    throw new Error(`ElevenLabs TTS API error: ${errorText || response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return {
    audio: new Uint8Array(arrayBuffer),
    format: requestedFormat,
  };
}

/**
 * Get current TTS configuration from settings store
 * Note: This function should only be called in browser context
 */
export async function getCurrentTTSConfig(): Promise<TTSModelConfig> {
  if (typeof window === 'undefined') {
    throw new Error('getCurrentTTSConfig() can only be called in browser context');
  }

  // Lazy import to avoid circular dependency
  const { useSettingsStore } = await import('@openmaic/lib/store/settings');
  const { ttsProviderId, ttsVoice, ttsSpeed, ttsProvidersConfig } = useSettingsStore.getState();

  const providerConfig = ttsProvidersConfig?.[ttsProviderId];

  return {
    providerId: ttsProviderId,
    modelId:
      providerConfig?.modelId ||
      TTS_PROVIDERS[ttsProviderId as keyof typeof TTS_PROVIDERS]?.defaultModelId ||
      '',
    apiKey: providerConfig?.apiKey,
    baseUrl: providerConfig?.baseUrl || providerConfig?.customDefaultBaseUrl,
    voice: ttsVoice,
    speed: ttsSpeed,
  };
}

// Re-export from constants for convenience
export { getAllTTSProviders, getTTSProvider, getTTSVoices } from './constants';

/**
 * Doubao TTS 2.0 implementation (Volcengine Seed-TTS 2.0)
 */
async function generateDoubaoTTS(
  config: TTSModelConfig,
  text: string,
): Promise<TTSGenerationResult> {
  const colonIdx = (config.apiKey || '').indexOf(':');
  if (colonIdx <= 0) {
    throw new Error(
      'Doubao TTS requires API key in format "appId:accessKey". Get both from the Volcengine console.',
    );
  }
  const appId = config.apiKey!.slice(0, colonIdx);
  const accessKey = config.apiKey!.slice(colonIdx + 1);

  const baseUrl = config.baseUrl || TTS_PROVIDERS['doubao-tts'].defaultBaseUrl;
  const speechRate = Math.round(((config.speed || 1.0) - 1.0) * 100);

  const response = await proxyFetch(`${baseUrl}/unidirectional`, {
    method: 'POST',
    signal: config.signal,
    headers: {
      'Content-Type': 'application/json',
      'X-Api-App-Id': appId,
      'X-Api-Access-Key': accessKey,
      'X-Api-Resource-Id': 'seed-tts-2.0',
    },
    body: JSON.stringify({
      user: { uid: 'openmaic' },
      req_params: {
        text,
        speaker: config.voice,
        audio_params: { format: 'mp3', sample_rate: 24000, speech_rate: speechRate },
      },
    }),
  });

  if (!response.ok) {
    throwIfTtsRateLimited('Doubao', response.status, response.headers);
    const errorText = await response.text().catch(() => response.statusText);
    throw new Error(`Doubao TTS API error (${response.status}): ${errorText}`);
  }

  const responseText = await response.text();
  const audioChunks: Uint8Array[] = [];

  // Doubao streams a run of concatenated JSON objects with no delimiter. Split
  // them string-aware (see splitConcatenatedJsonObjects) — a naive `{`/`}` depth
  // counter miscounts braces that appear inside a string value (e.g. an error
  // `message` containing `}`), which corrupts the object boundaries.
  for (const objectText of splitConcatenatedJsonObjects(responseText)) {
    let chunk: { code: number; message?: string; data?: string };
    try {
      chunk = JSON.parse(objectText);
    } catch {
      continue;
    }

    if (chunk.code === 0 && chunk.data) {
      audioChunks.push(new Uint8Array(Buffer.from(chunk.data, 'base64')));
    } else if (chunk.code === 20000000) {
      break;
    } else if (chunk.code && chunk.code !== 0) {
      if (chunk.code === 45000000 || chunk.code === 45000292) {
        throw new TTSRateLimitError('doubao-tts', chunk.message || 'concurrency quota exceeded');
      }
      throw new Error(`Doubao TTS error: ${chunk.message || 'unknown'} (code: ${chunk.code})`);
    }
  }

  if (audioChunks.length === 0) {
    throw new Error('Doubao TTS: no audio data received');
  }

  const totalLength = audioChunks.reduce((sum, c) => sum + c.length, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of audioChunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }

  return { audio: combined, format: 'mp3' };
}

/**
 * Escape XML special characters for SSML
 */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
