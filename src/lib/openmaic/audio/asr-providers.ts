import { proxyFetch } from '@openmaic/lib/server/proxy-fetch';
/**
 * ASR (Automatic Speech Recognition) Provider Implementation
 *
 * Factory pattern for routing ASR requests to appropriate provider implementations.
 * Follows the same architecture as lib/ai/providers.ts for consistency.
 *
 * Currently Supported Providers:
 * - OpenAI Whisper: https://platform.openai.com/docs/guides/speech-to-text
 * - Browser Native: Web Speech API (https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API)
 * - Qwen ASR: https://bailian.console.aliyun.com/
 *
 * HOW TO ADD A NEW PROVIDER:
 *
 * 1. Add provider ID to ASRProviderId in lib/audio/types.ts
 *    Example: | 'assemblyai-asr'
 *
 * 2. Add provider configuration to lib/audio/constants.ts
 *    Example:
 *    'assemblyai-asr': {
 *      id: 'assemblyai-asr',
 *      name: 'AssemblyAI',
 *      requiresApiKey: true,
 *      defaultBaseUrl: 'https://api.assemblyai.com/v2',
 *      icon: '/assemblyai.svg',
 *      supportedLanguages: ['en', 'es', 'fr', 'de', 'auto'],
 *      supportedFormats: ['mp3', 'wav', 'flac', 'm4a']
 *    }
 *
 * 3. Implement provider function in this file
 *    Pattern: async function transcribeXxxASR(config, audioBuffer): Promise<ASRTranscriptionResult>
 *    - Handle Buffer/Blob conversion (see helper patterns below)
 *    - Build API request with audio data (FormData or base64)
 *    - Handle API authentication (apiKey, headers)
 *    - Convert language codes if needed
 *    - Return { text: string }
 *
 *    Example:
 *    async function transcribeAssemblyAIASR(
 *      config: ASRModelConfig,
 *      audioBuffer: Buffer | Blob
 *    ): Promise<ASRTranscriptionResult> {
 *      const baseUrl = config.baseUrl || ASR_PROVIDERS['assemblyai-asr'].defaultBaseUrl;
 *
 *      // Step 1: Upload audio file
 *      let blob: Blob;
 *      if (audioBuffer instanceof Buffer) {
 *        blob = new Blob([audioBuffer.buffer.slice(
 *          audioBuffer.byteOffset,
 *          audioBuffer.byteOffset + audioBuffer.byteLength
 *        ) as ArrayBuffer], { type: 'audio/webm' });
 *      } else {
 *        blob = audioBuffer;
 *      }
 *
 *      const uploadResponse = await proxyFetch(`${baseUrl}/upload`, {
 *        method: 'POST',
 *        headers: {
 *          'authorization': config.apiKey!,
 *        },
 *        body: blob,
 *      });
 *
 *      if (!uploadResponse.ok) {
 *        throw new Error(`AssemblyAI upload error: ${uploadResponse.statusText}`);
 *      }
 *
 *      const { upload_url } = await uploadResponse.json();
 *
 *      // Step 2: Request transcription
 *      const transcriptResponse = await proxyFetch(`${baseUrl}/transcript`, {
 *        method: 'POST',
 *        headers: {
 *          'authorization': config.apiKey!,
 *          'Content-Type': 'application/json',
 *        },
 *        body: JSON.stringify({
 *          audio_url: upload_url,
 *          language_code: config.language === 'auto' ? undefined : config.language,
 *        }),
 *      });
 *
 *      const { id } = await transcriptResponse.json();
 *
 *      // Step 3: Poll for completion
 *      while (true) {
 *        const statusResponse = await proxyFetch(`${baseUrl}/transcript/${id}`, {
 *          headers: { 'authorization': config.apiKey! },
 *        });
 *        const result = await statusResponse.json();
 *
 *        if (result.status === 'completed') {
 *          return { text: result.text || '' };
 *        } else if (result.status === 'error') {
 *          throw new Error(`AssemblyAI error: ${result.error}`);
 *        }
 *
 *        await new Promise(resolve => setTimeout(resolve, 1000));
 *      }
 *    }
 *
 * 4. Add case to transcribeAudio() switch statement
 *    case 'assemblyai-asr':
 *      return await transcribeAssemblyAIASR(config, audioBuffer);
 *
 * 5. Add i18n translations in lib/i18n.ts
 *    providerAssemblyAIASR: { zh: 'AssemblyAI 语音识别', en: 'AssemblyAI ASR' }
 *
 * Buffer/Blob Conversion Patterns:
 *
 * Pattern 1: Buffer to Blob (for FormData)
 *   const blob = new Blob([
 *     audioBuffer.buffer.slice(audioBuffer.byteOffset, audioBuffer.byteOffset + audioBuffer.byteLength) as ArrayBuffer
 *   ], { type: 'audio/webm' });
 *
 * Pattern 2: Buffer to base64 (for JSON API)
 *   let base64Audio: string;
 *   if (audioBuffer instanceof Buffer) {
 *     base64Audio = audioBuffer.toString('base64');
 *   } else {
 *     const arrayBuffer = await audioBuffer.arrayBuffer();
 *     base64Audio = Buffer.from(arrayBuffer).toString('base64');
 *   }
 *
 * Pattern 3: Buffer/Blob to File (for Vercel AI SDK)
 *   let audioFile: File;
 *   if (audioBuffer instanceof Buffer) {
 *     const arrayBuffer = audioBuffer.buffer.slice(...) as ArrayBuffer;
 *     const blob = new Blob([arrayBuffer], { type: 'audio/webm' });
 *     audioFile = new File([blob], 'audio.webm', { type: 'audio/webm' });
 *   } else {
 *     audioFile = new File([audioBuffer], 'audio.webm', { type: 'audio/webm' });
 *   }
 *
 * Error Handling Patterns:
 * - Always validate API key if requiresApiKey is true
 * - Throw descriptive errors for API failures
 * - Include response.statusText or error messages from API
 * - For client-only providers (browser-native), throw error directing to client-side usage
 * - Handle polling/async APIs with proper timeout and error checking
 *
 * API Call Patterns:
 * - Vercel AI SDK: Use createOpenAI + transcribe (OpenAI, compatible providers)
 * - FormData: For providers expecting multipart/form-data (most providers)
 * - Base64: For providers expecting JSON with base64 audio (Qwen, DashScope)
 * - Upload + Poll: For async providers (AssemblyAI, Deepgram batch)
 */

import { createOpenAI } from '@ai-sdk/openai';
import { experimental_transcribe as transcribe } from 'ai';
import type { ASRModelConfig } from './types';
import { isCustomASRProvider } from './types';
import { ASR_PROVIDERS } from './constants';
import { resolveOpenAIAsrModel } from './openai-audio-catalog';

/**
 * Result of ASR transcription
 */
export interface ASRTranscriptionResult {
  text: string;
}

/**
 * Transcribe audio using specified ASR provider
 */
export async function transcribeAudio(
  config: ASRModelConfig,
  audioBuffer: Buffer | Blob,
): Promise<ASRTranscriptionResult> {
  const provider = ASR_PROVIDERS[config.providerId as keyof typeof ASR_PROVIDERS];

  // Validate API key if required (only for built-in providers with known config)
  if (provider?.requiresApiKey && !config.apiKey) {
    throw new Error(`API key required for ASR provider: ${config.providerId}`);
  }

  switch (config.providerId) {
    case 'openai-whisper':
      return await transcribeOpenAIWhisper(config, audioBuffer);

    case 'browser-native':
      throw new Error('Browser Native ASR must be handled client-side using useBrowserASR hook');

    case 'qwen-asr':
      return await transcribeQwenASR(config, audioBuffer);

    case 'azure-asr':
      return await transcribeAzureASR(config, audioBuffer);

    case 'lemonade-asr':
      return await transcribeLemonadeASR(config, audioBuffer);

    default:
      if (isCustomASRProvider(config.providerId)) {
        return await transcribeOpenAIWhisper(config, audioBuffer);
      }
      throw new Error(`Unsupported ASR provider: ${config.providerId}`);
  }
}

/**
 * Lemonade ASR implementation (OpenAI-compatible multipart transcription).
 *
 * Lemonade currently supports WAV input and JSON response format.
 */
async function transcribeLemonadeASR(
  config: ASRModelConfig,
  audioBuffer: Buffer | Blob,
): Promise<ASRTranscriptionResult> {
  const baseUrl = (config.baseUrl || ASR_PROVIDERS['lemonade-asr'].defaultBaseUrl || '').replace(
    /\/$/,
    '',
  );

  const audioBlob = await toAudioBlob(audioBuffer);
  if (!(await isWavAudio(audioBlob))) {
    throw new Error(
      'Lemonade ASR currently supports WAV input only. Recordings should be converted to WAV before upload.',
    );
  }

  const formData = new FormData();
  formData.set('file', audioBlob, 'audio.wav');
  formData.set('model', config.modelId || ASR_PROVIDERS['lemonade-asr'].defaultModelId);
  formData.set('response_format', 'json');
  if (config.language && config.language !== 'auto') {
    formData.set('language', config.language);
  }

  const response = await proxyFetch(`${baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: getOptionalBearerAuthHeaders(config.apiKey),
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => response.statusText);
    if (errorText.includes('audio is empty') || errorText.includes('too short')) {
      return { text: '' };
    }
    throw new Error(`Lemonade ASR API error: ${errorText || response.statusText}`);
  }

  const data = await response.json();
  return { text: typeof data.text === 'string' ? data.text : '' };
}

async function toAudioBlob(audioBuffer: Buffer | Blob): Promise<Blob> {
  if (audioBuffer instanceof Blob) {
    return audioBuffer;
  }
  if (audioBuffer instanceof Buffer) {
    const arrayBuffer = audioBuffer.buffer.slice(
      audioBuffer.byteOffset,
      audioBuffer.byteOffset + audioBuffer.byteLength,
    ) as ArrayBuffer;
    return new Blob([arrayBuffer], { type: detectWavBuffer(audioBuffer) ? 'audio/wav' : '' });
  }
  throw new Error('Invalid audio buffer type');
}

async function isWavAudio(blob: Blob): Promise<boolean> {
  if (blob.type.includes('audio/wav') || blob.type.includes('audio/x-wav')) {
    return true;
  }

  if (blob instanceof File && /\.wav$/i.test(blob.name)) {
    return true;
  }

  const header = await blob.slice(0, 12).arrayBuffer();
  return detectWavBytes(new Uint8Array(header));
}

function detectWavBuffer(buffer: Buffer): boolean {
  return (
    buffer.byteLength >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE'
  );
}

function detectWavBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WAVE'
  );
}

function getOptionalBearerAuthHeaders(apiKey?: string): Record<string, string> {
  const key = apiKey?.trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/**
 * OpenAI Whisper implementation (using Vercel AI SDK)
 */
async function transcribeOpenAIWhisper(
  config: ASRModelConfig,
  audioBuffer: Buffer | Blob,
): Promise<ASRTranscriptionResult> {
  const modelId = config.providerId === 'openai-whisper'
    ? resolveOpenAIAsrModel(config.modelId, config.baseUrl) : config.modelId || 'gpt-4o-mini-transcribe';
  if (modelId.startsWith('gpt-live-transcribe')) {
    throw new Error('GPT-Live-Transcribe requires the Live API; choose GPT-Transcribe for file transcription.');
  }
  // GPT-Transcribe uses languages[] rather than the legacy singular language.
  // Keep this request explicit: older SDKs do not carry the current model schema.
  if (/^gpt-transcribe(?:-|$)/.test(modelId) || modelId === 'gpt-4o-transcribe-diarize') {
    const baseUrl = (config.baseUrl || ASR_PROVIDERS['openai-whisper'].defaultBaseUrl || '').replace(/\/+$/, '');
    const audioBlob = await toAudioBlob(audioBuffer);
    const header = Buffer.from(await audioBlob.slice(0, 12).arrayBuffer());
    const extension = audioBlob.type.includes('wav') || detectWavBytes(header) ? 'wav'
      : /mpeg|mp3/.test(audioBlob.type) || header.toString('ascii', 0, 3) === 'ID3' || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0) ? 'mp3'
        : /mp4|m4a/.test(audioBlob.type) || header.toString('ascii', 4, 8) === 'ftyp' ? 'm4a'
          : audioBlob.type.includes('ogg') || header.toString('ascii', 0, 4) === 'OggS' ? 'ogg'
            : audioBlob.type.includes('flac') || header.toString('ascii', 0, 4) === 'fLaC' ? 'flac' : 'webm';
    const fileName = audioBlob instanceof File && /\.(mp3|mp4|mpeg|mpga|m4a|wav|webm|flac|ogg)$/i.test(audioBlob.name)
      ? audioBlob.name : `audio.${extension}`;
    const body = new FormData();
    body.set('file', audioBlob, fileName);
    body.set('model', modelId);
    if (modelId === 'gpt-4o-transcribe-diarize') body.set('chunking_strategy', 'auto');
    if (config.language && config.language !== 'auto') {
      body.set(modelId === 'gpt-4o-transcribe-diarize' ? 'language' : 'languages[]', config.language);
    }
    const response = await proxyFetch(`${baseUrl}/audio/transcriptions`, {
      method: 'POST', headers: getOptionalBearerAuthHeaders(config.apiKey), body,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => undefined);
      throw new Error(`OpenAI transcription API error: ${error?.error?.message || response.statusText}`);
    }
    const result = await response.json();
    if (typeof result.text !== 'string') throw new Error('OpenAI transcription returned an invalid transcript');
    return { text: result.text };
  }
  const openai = createOpenAI({
    fetch: proxyFetch,
    apiKey: config.apiKey!,
    baseURL: config.baseUrl || ASR_PROVIDERS['openai-whisper'].defaultBaseUrl,
  });

  // Convert to Buffer or Uint8Array (which is required by the AI SDK)
  let audioData: Buffer | Uint8Array;
  if (audioBuffer instanceof Buffer) {
    audioData = audioBuffer;
  } else if (audioBuffer instanceof Blob) {
    const arrayBuffer = await audioBuffer.arrayBuffer();
    audioData = new Uint8Array(arrayBuffer);
  } else {
    throw new Error('Invalid audio buffer type');
  }

  try {
    const result = await transcribe({
      model: openai.transcription(modelId),
      audio: audioData,
      providerOptions: {
        openai: {
          language: config.language === 'auto' ? undefined : config.language,
        },
      },
    });

    return { text: result.text || '' };
  } catch (error: unknown) {
    // Short/silent audio may cause the SDK to throw — treat as empty transcription
    const errMsg = error instanceof Error ? error.message : '';
    if (errMsg.includes('empty') || errMsg.includes('too short')) {
      return { text: '' };
    }
    throw error;
  }
}

/**
 * Batch transcription for Qwen Audio ASR and Qwen3 ASR.
 */
async function transcribeQwenASR(
  config: ASRModelConfig,
  audioBuffer: Buffer | Blob,
): Promise<ASRTranscriptionResult> {
  const configuredBaseUrl = config.baseUrl || ASR_PROVIDERS['qwen-asr'].defaultBaseUrl || '';
  const baseUrl = configuredBaseUrl
    .replace(/\/+$/, '')
    .replace(/\/compatible-mode\/v1$/i, '/api/v1');
  const modelId = config.modelId || ASR_PROVIDERS['qwen-asr'].defaultModelId;
  const isQwenAudio3 = modelId.startsWith('qwen-audio-3.0-asr-flash')
    || modelId === 'qwen-audio-3.1-asr-flash';
  const { dataUri, format } = await encodeAudioDataUri(audioBuffer);
  const language = normalizeASRLanguage(config.language);

  const requestBody: Record<string, unknown> = isQwenAudio3
    ? {
        model: modelId,
        input: {
          messages: [
            {
              role: 'user',
              content: [{ type: 'input_audio', input_audio: { data: dataUri } }],
            },
          ],
        },
        parameters: {
          format,
          ...(language ? { language_hints: [language] } : {}),
        },
      }
    : {
        model: modelId,
        input: {
          messages: [
            {
              role: 'user',
              content: [{ audio: dataUri }],
            },
          ],
        },
        parameters: {
          asr_options: {
            ...(language ? { language } : {}),
            enable_itn: true,
          },
        },
      };

  const response = await proxyFetch(`${baseUrl}/services/aigc/multimodal-generation/generation`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json; charset=utf-8',
      'X-DashScope-SSE': 'disable',
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => response.statusText);
    const normalizedError = errorText.toLowerCase();
    if (
      normalizedError.includes('audio is empty') ||
      normalizedError.includes('audio too short') ||
      normalizedError.includes('no speech')
    ) {
      return { text: '' };
    }
    throw new Error(
      `Qwen ASR API error (${response.status}): ${errorText || response.statusText || 'Unknown error'}`,
    );
  }

  const data = await response.json();

  if (isQwenAudio3) {
    const text =
      data.text ?? data.output?.text ?? data.sentence?.text ?? data.output?.sentence?.text;
    if (typeof text === 'string') return { text };
    throw new Error(`Qwen ASR error: No text in response. Response: ${JSON.stringify(data)}`);
  }

  if (
    !data.output?.choices ||
    !Array.isArray(data.output.choices) ||
    data.output.choices.length === 0
  ) {
    throw new Error(`Qwen ASR error: No choices in response. Response: ${JSON.stringify(data)}`);
  }

  const firstChoice = data.output.choices[0];
  const messageContent = firstChoice?.message?.content;

  if (!Array.isArray(messageContent) || messageContent.length === 0) {
    // Empty content typically means audio was too short or contained no speech
    return { text: '' };
  }

  // Extract text from first content item
  const transcribedText = messageContent[0]?.text || '';
  return { text: transcribedText };
}

async function encodeAudioDataUri(
  audioBuffer: Buffer | Blob,
): Promise<{ dataUri: string; format: string }> {
  let bytes: Buffer;
  let mimeType = '';
  if (audioBuffer instanceof Buffer) {
    bytes = audioBuffer;
    mimeType = detectWavBuffer(audioBuffer) ? 'audio/wav' : 'audio/webm';
  } else if (audioBuffer instanceof Blob) {
    bytes = Buffer.from(await audioBuffer.arrayBuffer());
    mimeType = audioBuffer.type.split(';')[0] || (detectWavBuffer(bytes) ? 'audio/wav' : 'audio/webm');
  } else {
    throw new Error('Invalid audio buffer type');
  }

  const formatByMimeType: Record<string, string> = {
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/ogg': 'ogg',
    'audio/opus': 'opus',
    'audio/webm': 'webm',
    'audio/flac': 'flac',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
  };

  return {
    dataUri: `data:${mimeType};base64,${bytes.toString('base64')}`,
    format: formatByMimeType[mimeType] || 'webm',
  };
}

function normalizeASRLanguage(language?: string): string | undefined {
  if (!language || language === 'auto') return undefined;
  if (language.toLowerCase().startsWith('yue')) return 'yue';
  return language.toLowerCase().split(/[-_]/)[0];
}

/**
 * Azure STT implementation (Fast Transcription REST API)
 * https://learn.microsoft.com/azure/ai-services/speech-service/fast-transcription-create
 */
async function transcribeAzureASR(
  config: ASRModelConfig,
  audioBuffer: Buffer | Blob,
): Promise<ASRTranscriptionResult> {
  const rawBaseUrl = config.baseUrl || ASR_PROVIDERS['azure-asr'].defaultBaseUrl!;

  if (!rawBaseUrl || rawBaseUrl.includes('{region}')) {
    throw new Error('Azure STT base URL must include a real region');
  }

  let endpoint = rawBaseUrl.replace(/\/+$/, '');
  if (/\.stt\.speech\.microsoft\.com$/i.test(endpoint)) {
    endpoint = endpoint.replace(/\.stt\.speech\.microsoft\.com$/i, '.api.cognitive.microsoft.com');
  }
  if (!/\/speechtotext\/transcriptions:transcribe/i.test(endpoint)) {
    endpoint = `${endpoint}/speechtotext/transcriptions:transcribe`;
  }
  const url = new URL(endpoint);
  if (!url.searchParams.get('api-version')) {
    url.searchParams.set('api-version', '2025-10-15');
  }

  let audioBlob: Blob;
  if (audioBuffer instanceof Blob) {
    audioBlob = audioBuffer;
  } else {
    audioBlob = new Blob([audioBuffer as unknown as BlobPart], { type: 'audio/webm' });
  }

  const formData = new FormData();
  formData.append('audio', audioBlob, 'recording.webm');

  const localeMap: Record<string, string> = {
    en: 'en-US',
    zh: 'zh-CN',
    ja: 'ja-JP',
    ko: 'ko-KR',
    de: 'de-DE',
    fr: 'fr-FR',
    es: 'es-ES',
    it: 'it-IT',
    pt: 'pt-BR',
    ru: 'ru-RU',
    ar: 'ar-SA',
    hi: 'hi-IN',
  };

  if (config.language && config.language !== 'auto') {
    const locale = localeMap[config.language] || config.language;
    formData.append('definition', JSON.stringify({ locales: [locale] }));
  }

  const response = await proxyFetch(url.toString(), {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': config.apiKey! },
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => response.statusText);
    throw new Error(`Azure STT error (${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as {
    combinedPhrases?: Array<{ text?: string }>;
    phrases?: Array<{ text?: string }>;
  };

  const combinedText = data.combinedPhrases
    ?.map((p) => p.text || '')
    .filter(Boolean)
    .join(' ');
  const phraseText = data.phrases
    ?.map((p) => p.text || '')
    .filter(Boolean)
    .join(' ');

  return { text: combinedText || phraseText || '' };
}

/**
 * Get current ASR configuration from settings store
 * Note: This function should only be called in browser context
 */
export async function getCurrentASRConfig(): Promise<ASRModelConfig> {
  if (typeof window === 'undefined') {
    throw new Error('getCurrentASRConfig() can only be called in browser context');
  }

  // Lazy import to avoid circular dependency
  const { useSettingsStore } = await import('@openmaic/lib/store/settings');
  const { asrProviderId, asrLanguage, asrProvidersConfig } = useSettingsStore.getState();

  const providerConfig = asrProvidersConfig?.[asrProviderId];

  return {
    providerId: asrProviderId,
    modelId:
      providerConfig?.modelId ||
      ASR_PROVIDERS[asrProviderId as keyof typeof ASR_PROVIDERS]?.defaultModelId ||
      '',
    apiKey: providerConfig?.apiKey,
    baseUrl: providerConfig?.baseUrl || providerConfig?.customDefaultBaseUrl,
    language: asrLanguage,
  };
}

// Re-export from constants for convenience
export { getAllASRProviders, getASRProvider, getASRSupportedLanguages } from './constants';
