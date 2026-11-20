import { getOrganizationAi, organizationSpeechFor } from '@/lib/organizations/ai-context';
import { withScheduledProviderCall } from '@/lib/course-generation/shared-provider-quota';
import { withGenerationResource, generationProviderReadyConcurrency } from '@/lib/course-generation/scheduling-controller';
import { generationProviderQuotaLedger } from '@/lib/course-generation/provider-quota-ledger';
import { measureGenerationPhase } from '@/lib/course-generation/performance';
/**
 * Server-side media and TTS generation for classrooms.
 *
 * Generates image/video files and TTS audio for a classroom,
 * writes them to disk, and returns serving URL mappings.
 */

import { promises as fs } from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createLogger } from '@openmaic/lib/logger';
import { CLASSROOMS_DIR, assertClassroomMutationOwnership } from '@openmaic/lib/server/classroom-storage';
import { classroomAudioStoragePath } from './classroom-asset-recovery';
import { generateImage } from '@openmaic/lib/media/image-providers';
import { generateVideo, normalizeVideoOptions } from '@openmaic/lib/media/video-providers';
import { generateTTS, downloadTTSProviderAudioResult } from '@openmaic/lib/audio/tts-providers';
import { teachingTtsDelivery } from '@openmaic/lib/audio/teaching-tts';
import { DEFAULT_TTS_VOICES, DEFAULT_TTS_MODELS, TTS_PROVIDERS } from '@openmaic/lib/audio/constants';
import { IMAGE_PROVIDERS } from '@openmaic/lib/media/image-providers';
import { VIDEO_PROVIDERS } from '@openmaic/lib/media/video-providers';
import { isMediaPlaceholder } from '@openmaic/lib/store/media-generation';
import {
  getServerImageProviders,
  getServerVideoProviders,
  getServerTTSProviders,
  resolveImageApiKey,
  resolveImageBaseUrl,
  resolveVideoApiKey,
  resolveVideoBaseUrl,
  resolveTTSApiKey,
  resolveTTSBaseUrl,
  resolveTTSModel,
  resolveTTSVoice,
  resolveTTSTimingCalibration,
  getTtsConcurrencyLimit,
} from '@openmaic/lib/server/provider-config';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import type { Scene } from '@openmaic/lib/types/stage';
import type { SpeechAction } from '@openmaic/lib/types/action';
import type {
  ImageGenerationResult,
  ImageProviderId,
  MediaGenerationRequest,
} from '@openmaic/lib/media/types';
import type { VideoProviderId } from '@openmaic/lib/media/types';
import type { TTSProviderId, TTSProviderAudioResult } from '@openmaic/lib/audio/types';
import type { TtsScenarioId } from '@openmaic/lib/audio/tts-scenarios';
import { splitLongSpeechActions, rebindTeachingAnimationsAfterSpeechSplit } from '@openmaic/lib/audio/tts-utils';
import { VOXCPM_AUTO_VOICE_ID, VOXCPM_TTS_PROVIDER_ID } from '@openmaic/lib/audio/voxcpm';
import { throwIfAborted, withGenerationRetry } from '@openmaic/lib/generation/generation-retry';
import { mapWithConcurrency } from '@openmaic/lib/utils/concurrency';
import { audioDurationSec } from '@openmaic/lib/audio/audio-duration';
import { normalizePlayableWav } from '@openmaic/lib/audio/wav-container';
import {
  alignSpeechFile,
  SPEECH_ALIGNMENT_VERSION,
  SpeechAlignmentError,
} from '@openmaic/lib/server/speech-alignment';
import { proxyFetch } from '@openmaic/lib/server/proxy-fetch';
import { restoreOrGenerateClassroomMedia, writeClassroomMediaAtomically } from './classroom-media-checkpoint';
import { resolveClassroomTtsDelivery, restoreOrGenerateClassroomTts } from './classroom-tts-checkpoint';
import { currentGenerationExecution } from '@/lib/course-generation/execution-context';
import {
  hasPblRoutingMetadata,
  isStudentAiLearningScene,
} from '@openmaic/lib/pbl/scene-routing';

const log = createLogger('ClassroomMedia');
const TTS_SEGMENT_RETRIES = 2;
const PLAYABLE_CLASSROOM_AUDIO_FORMATS = new Set([
  'aac', 'flac', 'm4a', 'mp3', 'ogg', 'opus', 'wav', 'webm',
]);

const imageProviderQueue = new Map<ImageProviderId, Promise<void>>();
const imageProviderLastStartedAt = new Map<ImageProviderId, number>();

/** Fields required to synthesize and align immutable speech before media
 * content exists. The assembler supplies the same fields on the real scene. */
export type ClassroomSpeechScene = Pick<Scene, 'id' | 'actions' | 'timingPlan' | 'ttsPolicy' | 'audience'
  | 'stageKey' | 'stageLabel' | 'generationPurpose' | 'teachingAnimations' | 'teachingAnimationDiagnostics'>;

export function isStudentNarratedScene(scene: Pick<ClassroomSpeechScene, 'ttsPolicy' | 'audience' | 'generationPurpose' | 'stageKey'>): boolean {
  if (scene.ttsPolicy === 'none') return false;
  if (isStudentAiLearningScene(scene)) return true;
  return (
    scene.audience === 'student'
    && scene.generationPurpose === 'knowledge-teaching'
    && (scene.stageKey === 'proposal' || scene.stageKey === 'make')
  );
}

function imageRequestSpacingMs(providerId: ImageProviderId): number {
  if (providerId !== 'qwen-image') return 0;
  const configured = Number(process.env.OPENMAIC_QWEN_IMAGE_MIN_INTERVAL_MS ?? 5_000);
  return Number.isFinite(configured) && configured >= 0 ? configured : 5_000;
}

async function waitForProviderSlot(
  providerId: ImageProviderId,
  signal: AbortSignal | undefined,
  operation: () => Promise<Awaited<ReturnType<typeof generateImage>>>,
) {
  const prior = imageProviderQueue.get(providerId) ?? Promise.resolve();
  const ready = prior.catch(() => undefined).then(async () => {
    throwIfAborted(signal);
    const spacingMs = imageRequestSpacingMs(providerId);
    const remainingMs = spacingMs - (Date.now() - (imageProviderLastStartedAt.get(providerId) ?? 0));
    if (remainingMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const finish = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        const timer = setTimeout(finish, remainingMs);
        const onAbort = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    throwIfAborted(signal);
    imageProviderLastStartedAt.set(providerId, Date.now());
  });
  imageProviderQueue.set(providerId, ready.catch(() => undefined));
  await ready;
  return operation();
}

type ServerTTSRuntime = {
  providerId: TTSProviderId;
  apiKey: string;
  baseUrl?: string;
  modelId: string;
  voice: string;
  format: string;
};

function normalizedClassroomAudioFormat(format: string | undefined): string {
  const normalized = (format ?? '')
    .trim()
    .toLowerCase()
    .replace(/^audio\//, '')
    .split(/[;.]/, 1)[0];
  const canonical = normalized === 'mpeg' || normalized === 'mpga'
    ? 'mp3'
    : normalized === 'wave' || normalized === 'x-wav'
      ? 'wav'
      : normalized === 'mp4'
        ? 'm4a'
        : normalized;
  if (!PLAYABLE_CLASSROOM_AUDIO_FORMATS.has(canonical)) {
    throw Object.assign(
      new Error(`TTS 返回了不受课堂播放器支持的音频格式：${format || 'unknown'}`),
      { isRetryable: false },
    );
  }
  return canonical;
}

export function prepareGeneratedClassroomAudio(
  audio: Uint8Array,
  format: string | undefined,
): { audio: Uint8Array; format: string; durationSec?: number; storageId: string } {
  const normalizedFormat = normalizedClassroomAudioFormat(format);
  const normalizedAudio = normalizedFormat === 'wav' ? normalizePlayableWav(audio) : audio;
  const durationSec = audioDurationSec(normalizedAudio, normalizedFormat);
  if (normalizedFormat === 'wav' && !durationSec) {
    throw Object.assign(new Error('TTS 返回的 WAV 音频容器无效'), { isRetryable: true });
  }
  const digest = createHash('sha256').update(normalizedAudio).digest('hex');
  return {
    audio: normalizedAudio,
    format: normalizedFormat,
    durationSec,
    storageId: `tts-${digest}`,
  };
}

export type ServerTtsTimingSelection = {
  providerId: string;
  modelId: string;
  voiceId: string;
  speed: number;
  pitch?: number;
  language: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function ensureDir(dir: string) {
  await fs.mkdir(dir, { recursive: true });
}

const DOWNLOAD_TIMEOUT_MS = 120_000; // 2 minutes
const DOWNLOAD_MAX_SIZE = 100 * 1024 * 1024; // 100 MB
const DOWNLOAD_RETRIES = 2;

async function downloadToBufferOnce(url: string, signal?: AbortSignal): Promise<Buffer> {
  const timeoutSignal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const downloadSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  let resp: Response;
  try {
    // Generated files may live on an OSS acceleration host that requires the
    // deployment's media-scoped outbound proxy. LLM/API calls remain direct.
    resp = await proxyFetch(url, { signal: downloadSignal });
  } catch (error) {
    const cause = error instanceof Error
      ? (error as Error & { cause?: unknown }).cause
      : undefined;
    const causeCode = cause && typeof cause === 'object' && 'code' in cause
      ? String((cause as { code?: unknown }).code ?? '')
      : '';
    const reason = error instanceof Error ? error.message : String(error);
    const hostname = new URL(url).hostname;
    throw new Error(
      `Generated resource download failed [host=${hostname}]: ${reason}${causeCode ? ` (${causeCode})` : ''}`,
      { cause: error },
    );
  }
  if (!resp.ok) {
    const retryAfter = resp.headers.get('retry-after') || '0';
    const retryAfterSeconds = Number(retryAfter);
    throw Object.assign(
      new Error(`Generated resource download failed: ${resp.status} ${resp.statusText}`),
      {
        statusCode: resp.status,
        isRetryable: resp.status === 429 || resp.status >= 500,
        retryAfterMs: Number.isFinite(retryAfterSeconds) ? Math.max(0, retryAfterSeconds * 1_000) : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0,
      },
    );
  }
  const contentLength = Number(resp.headers.get('content-length') || 0);
  if (contentLength > DOWNLOAD_MAX_SIZE) {
    await resp.body?.cancel().catch(() => undefined);
    throw Object.assign(new Error(`File too large: ${contentLength} bytes (max ${DOWNLOAD_MAX_SIZE})`), { isRetryable: false });
  }
  if (!resp.body) return Buffer.alloc(0);
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      throwIfAborted(downloadSignal);
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > DOWNLOAD_MAX_SIZE) {
        throw Object.assign(new Error(`File too large: ${size} bytes (max ${DOWNLOAD_MAX_SIZE})`), { isRetryable: false });
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function downloadToBuffer(url: string, signal?: AbortSignal): Promise<Buffer> {
  return withGenerationRetry(
    () => withGenerationResource('download', () => measureGenerationPhase('download', () => downloadToBufferOnce(url, signal)), { signal }),
    {
      label: `generated resource download ${new URL(url).hostname}`,
      signal,
      maxRetries: DOWNLOAD_RETRIES,
      baseDelayMs: 2_000,
      maxDelayMs: 15_000,
      onRetry: ({ attempt, maxAttempts, nextDelayMs, reason }) => {
        log.warn(
          `Retrying generated resource download [host=${new URL(url).hostname}, attempt=${attempt + 1}/${maxAttempts}, waitMs=${nextDelayMs}, reason=${reason}]`,
        );
      },
    },
  );
}

export function mediaServingUrl(_baseUrl: string, classroomId: string, subPath: string): string {
  // Classroom assets are served by this application and must remain
  // same-origin. Persisting the generation request's origin makes an otherwise
  // healthy course lose audio/images after a hostname, port, reverse-proxy or
  // HTTP -> HTTPS migration (and can also drop the session cookie/CSP access).
  return `/api/openmaic/classroom-media/${classroomId}/${subPath}`;
}

const COURSE_IMAGE_DIMENSIONS: Record<string, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '4:3': { width: 1024, height: 768 },
  '1:1': { width: 1024, height: 1024 },
  '9:16': { width: 720, height: 1280 },
};

export function resolveCourseImageDimensions(aspectRatio = '16:9'): {
  width: number;
  height: number;
} {
  return COURSE_IMAGE_DIMENSIONS[aspectRatio] ?? COURSE_IMAGE_DIMENSIONS['16:9']!;
}

export function buildInstructionalImagePrompt(request: MediaGenerationRequest): string {
  return [
    '生成一张直接服务于课程讲解的高质量教学配图，呈现一个明确的情境或视觉示例。',
    `教学内容与构图要求：${request.prompt}`,
    request.observationContext
      ? `本页观察情境：${request.observationContext}。仅从中补全与上述构图同一对象的可见特征，不绘制无关问题或抽象术语。`
      : undefined,
    request.style ? `视觉形式：${request.style}。` : undefined,
    `画幅：${request.aspectRatio || '16:9'}。主体、关键动作和对象关系必须位于画面中央 80% 安全区域，四周保留裁切余量。`,
    '严格遵守给定概念、关系、步骤和学习者年龄范围；不增加未经要求的事实或结论。',
    '画面不要文字、字母、数字、公式、标签、标题、标志或水印。精确文字、数值、公式和关系标签由页面原生可编辑元素呈现，图片只表达主体及空间关系。',
    '适合课堂投影，具有明确视觉焦点、充足留白和清晰对比；不以细小细节承载必须理解的知识点。',
  ].filter(Boolean).join('\n');
}

export async function validateGeneratedCourseImage(
  buffer: Buffer,
  _aspectRatio = '16:9',
): Promise<{ extension: 'png' | 'jpg' | 'webp'; width: number; height: number }> {
  let metadata: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
  try {
    metadata = await sharp(buffer).metadata();
  } catch (error) {
    throw Object.assign(new Error('图片生成结果不是可解析的有效图片', { cause: error }), {
      code: 'GENERATED_IMAGE_INVALID',
      isRetryable: false,
    });
  }
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width < 1 || height < 1) {
    throw Object.assign(new Error('图片生成结果缺少有效尺寸'), {
      code: 'GENERATED_IMAGE_INVALID', isRetryable: false,
    });
  }
  const extension = metadata.format === 'jpeg'
    ? 'jpg'
    : metadata.format === 'webp'
      ? 'webp'
      : metadata.format === 'png'
        ? 'png'
        : undefined;
  if (!extension) {
    throw Object.assign(new Error(`图片生成结果格式不受支持：${metadata.format || 'unknown'}`), {
      code: 'GENERATED_IMAGE_FORMAT_UNSUPPORTED',
      isRetryable: false,
    });
  }
  return { extension, width, height };
}

export async function normalizeCourseImageToAspectRatio(
  buffer: Buffer,
  aspectRatio = '16:9',
): Promise<Buffer> {
  const expected = resolveCourseImageDimensions(aspectRatio);
  return sharp(buffer)
    .rotate()
    .resize(expected.width, expected.height, { fit: 'cover', position: 'attention' })
    .webp({ quality: 90 })
    .toBuffer();
}

export async function persistGeneratedClassroomImage(input: {
  result: ImageGenerationResult;
  classroomId: string;
  elementId: string;
  aspectRatio?: string;
  baseUrl: string;
  signal?: AbortSignal;
  normalizeToAspectRatio?: boolean;
}): Promise<string> {
  throwIfAborted(input.signal);
  const sourceBuffer = input.result.base64
    ? Buffer.from(input.result.base64, 'base64')
    : input.result.url
      ? await downloadToBuffer(input.result.url, input.signal)
      : null;
  if (!sourceBuffer?.length) {
    throw Object.assign(new Error('图片生成服务未返回可用的图片文件'), {
      code: 'GENERATED_IMAGE_EMPTY',
      isRetryable: false,
    });
  }
  const buffer = input.normalizeToAspectRatio
    ? await normalizeCourseImageToAspectRatio(sourceBuffer, input.aspectRatio)
    : sourceBuffer;
  const validated = await validateGeneratedCourseImage(buffer, input.aspectRatio);
  throwIfAborted(input.signal);
  const mediaDir = path.join(CLASSROOMS_DIR, input.classroomId, 'media');
  await ensureDir(mediaDir);
  const filename = `${input.elementId}.${validated.extension}`;
  await writeClassroomMediaAtomically(path.join(mediaDir, filename), buffer);
  return mediaServingUrl(input.baseUrl, input.classroomId, `media/${filename}`);
}

// ---------------------------------------------------------------------------
// Image / Video generation
// ---------------------------------------------------------------------------

export type ClassroomMediaItemProgress = {
  type: 'image' | 'video';
  elementId: string;
  status: 'generating' | 'retrying' | 'completed' | 'failed';
  completed: number;
  total: number;
  attempt?: number;
  maxAttempts?: number;
  nextDelayMs?: number;
};

export async function generateMediaForClassroom(
  outlines: SceneOutline[],
  classroomId: string,
  baseUrl: string,
  capabilities: { image: boolean; video: boolean },
  signal?: AbortSignal,
  onProgress?: (progress: ClassroomMediaItemProgress) => Promise<void> | void,
  recovery?: { retryUnknownMediaRequestId?: string },
): Promise<{
  mediaMap: Record<string, string>;
  failures: Array<{ elementId: string; type: 'image' | 'video'; error: string; code?: string }>;
}> {
  throwIfAborted(signal);
  const mediaDir = path.join(CLASSROOMS_DIR, classroomId, 'media');
  await ensureDir(mediaDir);

  // Collect all media generation requests from outlines
  const requests = Array.from(
    new Map(
      outlines
        .flatMap((o) => o.mediaGenerations ?? [])
        .map((request) => [`${request.type}:${request.elementId}`, request] as const),
    ).values(),
  ) as MediaGenerationRequest[];
  if (requests.length === 0) return { mediaMap: {}, failures: [] };

  // Resolve providers
  const imageProviders = getServerImageProviders();
  const videoProviders = getServerVideoProviders();
  const imageProviderIds = Object.keys(imageProviders);
  const videoProviderIds = Object.keys(videoProviders);

  const mediaMap: Record<string, string> = {};
  const failures: Array<{ elementId: string; type: 'image' | 'video'; error: string; code?: string }> = [];

  if (capabilities.image && imageProviderIds.length === 0) {
    for (const request of requests.filter((item) => item.type === 'image')) {
      failures.push({ elementId: request.elementId, type: 'image', error: '未配置可用的图像生成服务' });
    }
  }
  if (capabilities.video && videoProviderIds.length === 0) {
    for (const request of requests.filter((item) => item.type === 'video')) {
      failures.push({ elementId: request.elementId, type: 'video', error: '未配置可用的视频生成服务' });
    }
  }

  // Prepare ready work up to verified supplier capacity. The shared fair
  // scheduler and account quotas own actual execution concurrency.
  const imageRequests = requests.filter((r) => capabilities.image && r.type === 'image' && imageProviderIds.length > 0);
  const videoRequests = requests.filter((r) => capabilities.video && r.type === 'video' && videoProviderIds.length > 0);
  const totalRequests = imageRequests.length + videoRequests.length;
  let completedRequests = 0;

  const generateImages = async () => {
    await mapWithConcurrency(imageRequests, Math.max(1, ...imageProviderIds.map(providerId => generationProviderReadyConcurrency('image', providerId, 1))), async req => {
      try {
        throwIfAborted(signal);
        await onProgress?.({
          type: 'image', elementId: req.elementId, status: 'generating',
          completed: completedRequests, total: totalRequests,
        });
        const providerId = imageProviderIds[0] as ImageProviderId;
        const apiKey = resolveImageApiKey(providerId);
        const providerConfig = IMAGE_PROVIDERS[providerId];
        if (providerConfig?.requiresApiKey && !apiKey) {
          log.warn(`No API key for image provider "${providerId}", skipping ${req.elementId}`);
          failures.push({ elementId: req.elementId, type: 'image', error: '图像生成服务缺少 API 密钥' });
          return;
        }
        const model = imageProviders[providerId]?.defaultModel || providerConfig?.models?.[0]?.id;

        const aspectRatio = req.aspectRatio || '16:9';
        const dimensions = resolveCourseImageDimensions(aspectRatio);
        const providerBaseUrl = resolveImageBaseUrl(providerId);
        const options = {
          prompt: buildInstructionalImagePrompt(req), aspectRatio, ...dimensions, style: req.style,
          negativePrompt: 'text, numbers, formula, label, watermark, logo, irrelevant decoration, cropped subject, cluttered layout',
        };
        const fingerprint = createHash('sha256').update(JSON.stringify({
          type: 'image', elementId: req.elementId, providerId, model, baseUrl: providerBaseUrl, options,
        })).digest('hex');
        const legacyKey = createHash('sha256').update(JSON.stringify({ req, providerId, model })).digest('hex');
        let providerInvoked = false;
        mediaMap[req.elementId] = await restoreOrGenerateClassroomMedia({
          mediaDir, fingerprint, legacyResultPath: path.join(mediaDir, `.pending-image-${legacyKey}.json`),
          retryRequestId: recovery?.retryUnknownMediaRequestId,
          wasProviderInvoked: () => providerInvoked,
          generate: () => waitForProviderSlot(providerId, signal, () => withScheduledProviderCall({
            kind: 'image', providerId, modelId: model,
            accountKey: JSON.stringify([providerBaseUrl?.replace(/\/+$/u, '') ?? providerId, apiKey ?? '']), signal,
            wasProviderInvoked: () => providerInvoked,
            outcomeIsKnown: error => !providerInvoked || Boolean(error && typeof error === 'object'
              && 'mediaSubmissionRejected' in error && error.mediaSubmissionRejected),
            ...generationProviderQuotaLedger({ source: 'image', requestFingerprint: fingerprint }),
          }, () => {
            providerInvoked = true;
            return generateImage({ providerId, apiKey, baseUrl: providerBaseUrl, model }, { ...options, signal });
          })),
          persist: (result, storageId) => persistGeneratedClassroomImage({
            result, classroomId, elementId: storageId, aspectRatio, baseUrl, signal,
          }),
        });
        log.info(`Generated image: ${req.elementId}`);
        completedRequests += 1;
        await onProgress?.({
          type: 'image', elementId: req.elementId, status: 'completed',
          completed: completedRequests, total: totalRequests,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        log.warn(`Image generation failed for ${req.elementId}:`, err);
        failures.push({ elementId: req.elementId, type: 'image', error: err instanceof Error ? err.message : String(err),
          ...(err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? { code: err.code } : {}) });
        completedRequests += 1;
        await onProgress?.({
          type: 'image', elementId: req.elementId, status: 'failed',
          completed: completedRequests, total: totalRequests,
        });
      }
    });
  };

  const generateVideos = async () => {
    await mapWithConcurrency(videoRequests, Math.max(1, ...videoProviderIds.map(providerId => generationProviderReadyConcurrency('video', providerId, 1))), async req => {
      try {
        throwIfAborted(signal);
        await onProgress?.({
          type: 'video', elementId: req.elementId, status: 'generating',
          completed: completedRequests, total: totalRequests,
        });
        const providerId = req.videoProviderId ?? videoProviderIds[0] as VideoProviderId;
        if (!videoProviders[providerId]) throw Object.assign(new Error(`已锁定的视频供应商 ${providerId} 当前不可用`), { isRetryable: false });
        const apiKey = resolveVideoApiKey(providerId);
        if (!apiKey) {
          log.warn(`No API key for video provider "${providerId}", skipping ${req.elementId}`);
          failures.push({ elementId: req.elementId, type: 'video', error: '视频生成服务缺少 API 密钥' });
          return;
        }
        const providerConfig = VIDEO_PROVIDERS[providerId];
        const model = videoProviders[providerId]?.defaultModel || providerConfig?.models?.[0]?.id;

        const normalized = normalizeVideoOptions(providerId, {
          prompt: req.prompt,
          duration: req.duration,
          aspectRatio: (req.aspectRatio as '16:9' | '4:3' | '1:1' | '9:16') || '16:9',
        });
        if (req.videoProviderId && normalized.duration !== req.duration) {
          throw Object.assign(new Error(`已锁定的视频时长 ${req.duration} 秒与供应商能力不一致`), { isRetryable: false });
        }

        const providerBaseUrl = resolveVideoBaseUrl(providerId);
        const fingerprint = createHash('sha256').update(JSON.stringify({
          type: 'video', elementId: req.elementId, providerId, model, baseUrl: providerBaseUrl, options: normalized,
        })).digest('hex');
        let providerInvoked = false;
        mediaMap[req.elementId] = await restoreOrGenerateClassroomMedia({
          mediaDir, fingerprint,
          retryRequestId: recovery?.retryUnknownMediaRequestId,
          wasProviderInvoked: () => providerInvoked,
          generate: () => withScheduledProviderCall({
            kind: 'video', providerId, modelId: model,
            accountKey: JSON.stringify([providerBaseUrl?.replace(/\/+$/u, '') ?? providerId, apiKey ?? '']), signal,
            wasProviderInvoked: () => providerInvoked,
            outcomeIsKnown: error => !providerInvoked || Boolean(error && typeof error === 'object'
              && 'mediaSubmissionRejected' in error && error.mediaSubmissionRejected),
            ...generationProviderQuotaLedger({ source: 'video', requestFingerprint: fingerprint }),
          }, () => {
            providerInvoked = true;
            return generateVideo({ providerId, apiKey, baseUrl: providerBaseUrl, model }, { ...normalized, signal });
          }),
          persist: async (result, storageId) => {
            const buf = await downloadToBuffer(result.url, signal);
            throwIfAborted(signal);
            if (!buf.length) throw new Error('视频生成服务返回了空文件');
            const filename = `${storageId}.mp4`;
            await writeClassroomMediaAtomically(path.join(mediaDir, filename), buf);
            return mediaServingUrl(baseUrl, classroomId, `media/${filename}`);
          },
        });
        completedRequests += 1;
        await onProgress?.({
          type: 'video', elementId: req.elementId, status: 'completed',
          completed: completedRequests, total: totalRequests,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        log.warn(`Video generation failed for ${req.elementId}:`, err);
        failures.push({ elementId: req.elementId, type: 'video', error: err instanceof Error ? err.message : String(err),
          ...(err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? { code: err.code } : {}) });
        completedRequests += 1;
        await onProgress?.({
          type: 'video', elementId: req.elementId, status: 'failed',
          completed: completedRequests, total: totalRequests,
        });
      }
    });
  };

  await Promise.all([generateImages(), generateVideos()]);
  throwIfAborted(signal);

  return { mediaMap, failures };
}

// ---------------------------------------------------------------------------
// The canvas and narrated whiteboard share the same generated asset identities.
// Binding a board reference never submits another media request.
// ---------------------------------------------------------------------------

function replaceMediaReference(
  reference: { src?: string; mediaRef?: string },
  type: 'image' | 'video',
  mediaMap: Record<string, string>,
  plannedMedia: readonly MediaGenerationRequest[],
): void {
  if (type === 'video' && typeof reference.mediaRef === 'string' && mediaMap[reference.mediaRef]
    && (!reference.src || reference.src === reference.mediaRef || isMediaPlaceholder(reference.src))) {
    reference.src = mediaMap[reference.mediaRef];
    return;
  }
  if (typeof reference.src !== 'string') return;
  const exactUrl = mediaMap[reference.src];
  if (exactUrl) {
    reference.src = exactUrl;
    return;
  }
  if (!isMediaPlaceholder(reference.src)) return;
  // Retain the existing unique-plan alias compatibility. Ambiguous plans
  // cannot choose a picture for either the slide or the case board.
  const matches = plannedMedia.filter(request => request.type === type);
  const onlyUrl = matches.length === 1 ? mediaMap[matches[0]!.elementId] : undefined;
  if (onlyUrl) reference.src = onlyUrl;
}

export function replaceMediaPlaceholders(
  scenes: Scene[],
  mediaMap: Record<string, string>,
  outlines: ReadonlyArray<SceneOutline> = [],
): void {
  if (Object.keys(mediaMap).length === 0) return;

  const mediaByOutline = new Map(
    outlines.map((outline) => [
      outline.id,
      outline.mediaGenerations ?? [],
    ]),
  );

  for (const scene of scenes) {
    if (scene.type !== 'slide') continue;
    const canvas = (
      scene.content as {
        canvas?: {
          elements?: Array<{ id: string; src?: string; mediaRef?: string; type?: string }>;
        };
      }
    )?.canvas;
    const plannedMedia = scene.outlineId ? (mediaByOutline.get(scene.outlineId) ?? []) : [];

    for (const element of canvas?.elements ?? []) {
      if (element.type === 'image' || element.type === 'video') {
        replaceMediaReference(element, element.type, mediaMap, plannedMedia);
      }
    }
    for (const action of scene.actions ?? []) {
      if (action.type === 'wb_draw_image') replaceMediaReference(action, 'image', mediaMap, plannedMedia);
    }
  }
}

export function findUnresolvedClassroomMedia(
  outlines: ReadonlyArray<{ id: string; mediaGenerations?: unknown }>,
  scenes: ReadonlyArray<Scene>,
): Array<{ elementId: string; type: 'image' | 'video'; error: string }> {
  const requestsByOutlineId = new Map(outlines.map((outline) => [
    outline.id,
    Array.isArray(outline.mediaGenerations)
      ? outline.mediaGenerations.filter((value): value is MediaGenerationRequest => {
          if (!value || typeof value !== 'object') return false;
          const request = value as Partial<MediaGenerationRequest>;
          return (request.type === 'image' || request.type === 'video')
            && typeof request.elementId === 'string'
            && request.elementId.length > 0;
        })
      : [],
  ]));
  const unresolved = new Map<string, { elementId: string; type: 'image' | 'video'; error: string }>();

  for (const scene of scenes) {
    if (scene.type !== 'slide') continue;
    const requests = scene.outlineId ? (requestsByOutlineId.get(scene.outlineId) ?? []) : [];
    const canvasElements = (
      scene.content as {
        canvas?: { elements?: Array<{ src?: string; mediaRef?: string; type?: string }> };
      }
    )?.canvas?.elements ?? [];
    const elements: Array<{ type?: string; src?: string; mediaRef?: string }> = [...canvasElements, ...(scene.actions ?? []).flatMap(action =>
      action.type === 'wb_draw_image' ? [{ type: 'image' as const, src: action.src }] : [])];

    for (const request of requests) {
      const sameTypeRequests = requests.filter((candidate) => candidate.type === request.type);
      const hasUnresolvedElement = elements.some((element) => {
        if (element.type !== request.type) return false;
        if (request.type === 'video' && element.mediaRef === request.elementId) {
          return !element.src || element.src === request.elementId || isMediaPlaceholder(element.src);
        }
        if (typeof element.src !== 'string') return false;
        return element.src === request.elementId
          || (isMediaPlaceholder(element.src) && sameTypeRequests.length === 1);
      });
      if (!hasUnresolvedElement) continue;
      unresolved.set(`${request.type}:${request.elementId}`, {
        elementId: request.elementId,
        type: request.type,
        error: '页面仍包含未解析的媒体占位符',
      });
    }

    // A raw generation placeholder is itself an integrity failure even when
    // an older course record lost its media plan. Reporting it prevents an
    // empty plan from being mistaken for a successfully completed batch.
    for (const element of elements) {
      if (element.type !== 'image' && element.type !== 'video') continue;
      const placeholder = typeof element.src === 'string' && isMediaPlaceholder(element.src)
        ? element.src
        : element.type === 'video'
          && typeof element.mediaRef === 'string'
          && isMediaPlaceholder(element.mediaRef)
            ? element.mediaRef
            : undefined;
      if (!placeholder) continue;
      const sameTypeRequests = requests.filter((request) => request.type === element.type);
      const matchingRequest = sameTypeRequests.find((request) => request.elementId === placeholder)
        ?? (sameTypeRequests.length === 1 ? sameTypeRequests[0] : undefined);
      const key = `${element.type}:${matchingRequest?.elementId ?? placeholder}`;
      if (unresolved.has(key)) continue;
      unresolved.set(key, {
        elementId: matchingRequest?.elementId ?? placeholder,
        type: element.type,
        error: matchingRequest
          ? '页面仍包含未解析的媒体占位符'
          : '媒体生成计划缺失，无法生成真实资源',
      });
    }
  }

  return Array.from(unresolved.values());
}

// ---------------------------------------------------------------------------
// TTS generation
// ---------------------------------------------------------------------------

function resolveServerTTSRuntimes(
  providerIds: string[],
  scenario: TtsScenarioId = 'course-generation',
): ServerTTSRuntime[] {
  return providerIds.flatMap((id) => {
    const providerId = id as TTSProviderId;
    const apiKey = resolveTTSApiKey(providerId);
    const ttsProvider = TTS_PROVIDERS[providerId as keyof typeof TTS_PROVIDERS];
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

function getConfiguredTtsProviderIds(): string[] {
  return Object.entries(getServerTTSProviders())
    .filter(([id, info]) => id !== 'browser-native-tts' && !info.disabled)
    .map(([id]) => id);
}

/** Resolve the same provider/model that server-side audio generation will use. */
export function resolveServerTtsTimingSelection(options: {
  providerId?: string;
  modelId?: string;
  voiceId?: string;
  speed?: number;
  language?: string;
} = {}): ServerTtsTimingSelection {
  const configuredIds = getConfiguredTtsProviderIds();
  const runtimes = resolveServerTTSRuntimes(
    options.providerId && configuredIds.includes(options.providerId)
      ? [options.providerId, ...configuredIds.filter((id) => id !== options.providerId)]
      : configuredIds,
  );
  const runtime = runtimes[0];
  if (getOrganizationAi()) {
    const speech = runtime && organizationSpeechFor(runtime.providerId);
    return {
      providerId: runtime?.providerId ?? 'default', modelId: runtime?.modelId ?? '', voiceId: runtime?.voice ?? 'default',
      speed: speech?.speed ?? 1, ...(speech?.pitch != null ? { pitch: speech.pitch } : {}), language: options.language || 'zh-CN',
    };
  }
  const providerId = runtime?.providerId ?? options.providerId ?? 'default';
  const modelId = runtime?.modelId ?? options.modelId ?? '';
  const voiceId = options.voiceId && (!options.providerId || options.providerId === providerId)
    ? options.voiceId
    : runtime?.voice ?? options.voiceId ?? 'default';
  const language = options.language || 'zh-CN';
  const speed = 1;
  resolveTTSTimingCalibration(providerId, modelId, voiceId, language, speed);
  return { providerId, modelId, voiceId, speed, language };
}

export async function generateTTSForClassroom(
  scenes: ClassroomSpeechScene[],
  classroomId: string,
  baseUrl: string,
  signal?: AbortSignal,
  timingOptions: Partial<ServerTtsTimingSelection> = {},
  recovery: { retryUnknownRequestId?: string; durableCheckpoint?: boolean } = {},
): Promise<void> {
  throwIfAborted(signal);
  // Defensive second gate: if the caller passes a routed PBL scene set, only
  // the explicit student AI-learning route may receive audio. This keeps
  // future callers from accidentally reintroducing TTS on teacher resources.
  const hasRoutedScenes = scenes.some(hasPblRoutingMetadata);
  const eligibleScenes = hasRoutedScenes
    ? scenes.filter(isStudentNarratedScene)
    : scenes;

  if (eligibleScenes.length === 0) return;
  const audioDir = path.join(CLASSROOMS_DIR, classroomId, 'audio');
  await ensureDir(audioDir);

  // Check durable files before splitting or choosing a synthesis provider.
  // A recovered clip keeps its original text and audio identity.
  for (const scene of eligibleScenes) {
    for (const action of scene.actions ?? []) {
      if (action.type === 'speech' && action.audioUrl) {
        const localPath = classroomSpeechAudioPath(action.audioUrl);
        if (action.audioInvalidated || (localPath && !await fs.stat(localPath).then((stat) => stat.isFile() && stat.size > 0, () => false))) {
          delete action.audioUrl;
          delete action.audioId;
          delete action.audioDurationSec;
          delete action.speechAlignment;
        }
      }
    }
  }
  if (!eligibleScenes.some((scene) => scene.actions?.some((action) =>
    action.type === 'speech' && action.text.trim() && !action.audioUrl))) {
    await alignClassroomSpeechActions({ scenes: eligibleScenes, classroomId, signal, language: timingOptions.language, failOnTechnicalError: true });
    return;
  }

  // Resolve TTS provider (exclude browser-native-tts and operator force-disabled
  // providers — server precedence, #665).
  const ttsProviderIds = Object.entries(getServerTTSProviders())
    .filter(([id, info]) => id !== 'browser-native-tts' && !info.disabled)
    .map(([id]) => id);
  if (ttsProviderIds.length === 0) {
    if (timingOptions.providerId && timingOptions.providerId !== 'default') throw new Error('已锁定的 TTS 供应商不可用，请恢复原配置');
    throw new Error('课堂语音供应商未配置，无法完成课堂音频');
  }

  const runtimes = resolveServerTTSRuntimes(ttsProviderIds);
  if (runtimes.length === 0) {
    throw new Error('课堂语音供应商不可用，无法完成课堂音频');
  }
  const speechTasks: Array<{
    sceneId: string;
    speechAction: SpeechAction;
    actionId: string;
    runtime: ServerTTSRuntime;
    timing: Partial<ServerTtsTimingSelection>;
  }> = [];

  // Prepare all scene actions before starting requests. This keeps action
  // splitting and duration allocation deterministic, while the actual TTS
  // calls below can run concurrently without mutating the same action twice.
  for (const scene of eligibleScenes) {
    throwIfAborted(signal);
    if (!scene.actions) continue;

    const plannedTiming = scene.timingPlan ?? timingOptions;
    const timing = getOrganizationAi()
      ? resolveServerTtsTimingSelection({ language: plannedTiming.language })
      : plannedTiming;
    const runtime = timing.providerId && timing.providerId !== 'default'
      ? runtimes.find((candidate) => candidate.providerId === timing.providerId)
      : runtimes[0];
    if (!runtime) throw new Error('页面已锁定的 TTS 供应商不可用，请恢复原配置');
    // Split long speech actions into multiple shorter ones before TTS generation,
    // mirroring the client-side approach. Each sub-action gets its own audio file.
    const originalActions = scene.actions;
    scene.actions = splitLongSpeechActions(originalActions, runtime.providerId,
      scene.teachingAnimations?.flatMap((resource) => [...resource.beats, resource.exit]));
    if (scene.teachingAnimations?.length) {
      const rebound = rebindTeachingAnimationsAfterSpeechSplit(scene.teachingAnimations, originalActions, scene.actions);
      scene.teachingAnimations = rebound.teachingAnimations;
      if (rebound.issues.length) scene.teachingAnimationDiagnostics = [...new Set([...(scene.teachingAnimationDiagnostics ?? []), ...rebound.issues])];
      for (const diagnostic of rebound.issues) log.warn(diagnostic);
    }

    for (const action of scene.actions) {
      if (
        action.type !== 'speech'
        || !(action as SpeechAction).text
        || (action as SpeechAction).audioUrl
      ) continue;
      const speechAction = action as SpeechAction;
      speechTasks.push({ speechAction, actionId: action.id, sceneId: scene.id, runtime, timing });
    }
  }

  const concurrency = Math.min(
    speechTasks.length,
    Math.max(1, ...speechTasks.map((task) => generationProviderReadyConcurrency('tts', task.runtime.providerId, getTtsConcurrencyLimit(task.runtime.providerId)))),
  );
  log.info(
    `Generating TTS with bounded concurrency [classroomId=${classroomId}, segments=${speechTasks.length}, concurrency=${concurrency}]`,
  );

  const durable = Boolean(currentGenerationExecution()) || recovery.durableCheckpoint === true;
  const fatalFailures: unknown[] = [];
  const outcomes = await mapWithConcurrency(speechTasks, concurrency, async (task) => {
    try {
      throwIfAborted(signal);
      const { runtime, timing } = task;
      const identity = { classroomId, sceneId: task.sceneId, actionId: task.actionId, text: task.speechAction.text,
        timing: { providerId: timing.providerId, modelId: timing.modelId, voiceId: timing.voiceId,
          speed: timing.speed, pitch: timing.pitch, language: timing.language } };
      const requestedDelivery = teachingTtsDelivery(runtime.providerId);
      const delivery = durable ? await resolveClassroomTtsDelivery({ audioDir, identity, delivery: requestedDelivery }) : requestedDelivery;
      let useQwenDownloadTransport = Boolean(durable && recovery.retryUnknownRequestId && runtime.providerId === 'qwen-tts');
      const synthesized = await withGenerationRetry(
        async () => {
          let result: Awaited<ReturnType<typeof generateTTS>>;
          let providerInvoked = false;
          const config = {
            providerId: runtime.providerId,
            modelId: timing.modelId || runtime.modelId,
            apiKey: runtime.apiKey,
            baseUrl: runtime.baseUrl,
            voice: timing.voiceId || runtime.voice,
            speed: timing.speed ?? 1,
            pitch: timing.pitch,
            language: timing.language,
            ...delivery,
            signal,
            ...(useQwenDownloadTransport ? { providerOptions: { qwenTransport: 'download' } } : {}),
          };
          let providerResultPublished = false;
          const synthesize = async (recordProviderResult?: (result: TTSProviderAudioResult) => Promise<void>) => {
            throwIfAborted(signal);
            providerInvoked = true;
            try {
              return await generateTTS({ ...config,
                ...(recordProviderResult ? { onProviderAudioResult: async (saved: TTSProviderAudioResult) => {
                  providerResultPublished = true;
                  await recordProviderResult(saved);
                } } : {}),
              }, task.speechAction.text);
            } catch (error) {
              const value = error as { statusCode?: unknown; status?: unknown; code?: unknown; isRetryable?: unknown };
              const status = Number(value?.statusCode ?? value?.status);
              if (durable && !providerResultPublished && [400, 401, 402, 403, 404, 422, 429].includes(status)) {
                throw Object.assign(new Error(error instanceof Error ? error.message : '语音请求未被供应商接受', { cause: error }), {
                  code: [401, 402, 403, 404].includes(status) ? 'CLASSROOM_TTS_CONFIGURATION_REQUIRED'
                    : status === 429 ? 'CLASSROOM_TTS_RATE_LIMITED' : 'CLASSROOM_TTS_REQUEST_REJECTED',
                  statusCode: status, mediaSubmissionRejected: true, isRetryable: status === 429,
                });
              }
              throw error;
            }
          };
          const providerSlot = <T>(operation: () => Promise<T>) => withScheduledProviderCall({
              kind: 'tts', providerId: runtime.providerId, modelId: config.modelId,
              maxConcurrency: generationProviderReadyConcurrency('tts', runtime.providerId, getTtsConcurrencyLimit(runtime.providerId)),
              accountKey: JSON.stringify([runtime.baseUrl?.replace(/\/+$/u, '') ?? runtime.providerId, runtime.apiKey ?? '']),
              signal, wasProviderInvoked: () => providerInvoked,
              outcomeIsKnown: () => !providerInvoked || providerResultPublished ? true : undefined,
              ...generationProviderQuotaLedger({ source: 'tts', requestFingerprint: createHash('sha256')
                .update(JSON.stringify({ sceneId: task.sceneId, actionId: task.actionId, text: task.speechAction.text,
                  providerId: config.providerId, modelId: config.modelId, voice: config.voice, speed: config.speed, pitch: config.pitch,
                  ...delivery, language: config.language }))
                .digest('hex') }),
            }, operation);
          try {
            result = durable ? await restoreOrGenerateClassroomTts({
              audioDir,
              identity,
              request: { providerId: runtime.providerId, modelId: config.modelId, baseUrl: runtime.baseUrl,
                voice: config.voice, speed: config.speed, pitch: config.pitch, language: config.language,
                ...delivery },
              currentDelivery: requestedDelivery,
              retryRequestId: recovery.retryUnknownRequestId,
              wasProviderInvoked: () => providerInvoked,
              beforeProvider: () => assertClassroomMutationOwnership(classroomId),
              generate: synthesize,
              resumeProviderResult: (saved) => downloadTTSProviderAudioResult(saved, signal),
              withProviderSlot: providerSlot,
            }) : await providerSlot(() => synthesize());
          } catch (error) {
            // A second synthesis uses Qwen's URL response when its SSE stream
            // ended without usable audio. Keep the existing three-call budget.
            if (runtime.providerId === 'qwen-tts'
              && error && typeof error === 'object'
              && 'qwenUseNonStreamingOnRetry' in error
              && error.qwenUseNonStreamingOnRetry === true) {
              useQwenDownloadTransport = true;
            }
            throw error;
          }
          if (!result.audio.length) {
            throw Object.assign(new Error('TTS 返回了空音频文件'), { isRetryable: true });
          }
          return result;
        },
        { label: `tts action ${task.actionId}`, maxRetries: TTS_SEGMENT_RETRIES, signal },
      );
      throwIfAborted(signal);
      // Conversion/alignment/storage failures never purchase the successful
      // synthesis again. Durable executions replay the original paid bytes.
      const prepared = await prepareGeneratedClassroomAudio(synthesized.audio, synthesized.format || runtime.format);
      // Content-addressed filenames are immutable and contain only the path
      // characters accepted by audit/recovery. Action IDs remain metadata and
      // may contain blueprint separators such as `:` without leaking into a
      // filesystem path.
      const filename = `${prepared.storageId}.${prepared.format}`;
      await writeClassroomMediaAtomically(path.join(audioDir, filename), prepared.audio);
      task.speechAction.audioId = prepared.storageId;
      task.speechAction.audioUrl = mediaServingUrl(baseUrl, classroomId, `audio/${filename}`);
      task.speechAction.audioDurationSec = prepared.durationSec;
      delete task.speechAction.audioInvalidated;
      log.info(`Generated TTS via ${runtime.providerId}: ${filename} (${prepared.audio.length} bytes)`);
      return true;
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      if (signal?.aborted || durable && (/^(?:CLASSROOM_TTS_|GENERATION_JOB_|RESOURCE_REPAIR_|ADAPTIVE_RESOURCE_|P\d{4}$)/u.test(code)
        || /^(?:EACCES|EPERM|EROFS|ENOSPC|EIO)$/u.test(code)
        || error instanceof Error && /GENERATION_JOB_EXECUTION_LOST|SOURCE_CHANGED|REVISION_CONFLICT/u.test(error.message))) fatalFailures.push(error);
      log.warn(`TTS generation remained incomplete for action ${task.actionId}`, error);
      return false;
    }
  });

  // All independent requests have settled before surfacing an ownership or
  // persistence failure; no late background request can overwrite recovery.
  if (fatalFailures.length) throw fatalFailures[0];

  const failedActionIds = speechTasks.flatMap((task, index) => outcomes[index] ? [] : [task.actionId]);
  await alignClassroomSpeechActions({
    scenes: eligibleScenes,
    classroomId,
    signal,
    language: timingOptions.language,
    failOnTechnicalError: true,
  });
  if (failedActionIds.length > 0) {
    const error = new Error(
      `课堂语音仍有 ${failedActionIds.length} 段未生成：${failedActionIds.join(', ')}`,
    ) as Error & { isRetryable: boolean };
    error.name = 'ClassroomTtsIncompleteError';
    error.isRetryable = false;
    throw error;
  }
}

export type SpeechAlignmentProgress = {
  completed: number;
  total: number;
  actionId: string;
  status: 'aligned' | 'failed';
};

function classroomSpeechAudioPath(audioUrl: string): string | undefined {
  let pathname: string;
  try {
    pathname = new URL(audioUrl, 'http://localhost').pathname;
  } catch {
    return undefined;
  }
  // Promotion reuses valid clips owned by the test classroom. Resolve their
  // actual local owner rather than requiring the newly generated classroom ID.
  return classroomAudioStoragePath(CLASSROOMS_DIR, pathname) ?? undefined;
}

/** Align persisted narration without regenerating either its audio or wording. */
export async function alignClassroomSpeechActions(input: {
  scenes: Pick<ClassroomSpeechScene, 'id' | 'actions' | 'timingPlan'>[];
  classroomId: string;
  language?: string;
  /** Restrict work to newly generated clips; keys are JSON `[sceneId, actionId]` tuples. */
  actionKeys?: ReadonlySet<string>;
  signal?: AbortSignal;
  /** Keep invalid timing as a diagnostic; surface actual service/input failures. */
  failOnTechnicalError?: boolean;
  onProgress?: (progress: SpeechAlignmentProgress) => void | Promise<void>;
}): Promise<{ aligned: number; failed: number; total: number }> {
  const tasks = input.scenes.flatMap((scene) => (scene.actions ?? []).flatMap((action) => {
    if (action.type !== 'speech' || !action.text.trim() || !action.audioUrl) return [];
    if (input.actionKeys && !input.actionKeys.has(JSON.stringify([scene.id, action.id]))) return [];
    const audioPath = classroomSpeechAudioPath(action.audioUrl);
    return audioPath ? [{ action, audioPath, language: scene.timingPlan?.language ?? input.language }] : [];
  }));
  let aligned = 0;
  let failed = 0;
  for (const [index, task] of tasks.entries()) {
    throwIfAborted(input.signal);
    task.action.speechAlignment = {
      version: SPEECH_ALIGNMENT_VERSION,
      status: 'pending',
      textHash: '',
      audioHash: '',
      spans: [],
    };
    try {
      const result = await alignSpeechFile({
        audioPath: task.audioPath,
        text: task.action.text,
        language: task.language,
        signal: input.signal,
      });
      task.action.speechAlignment = {
        version: result.version,
        status: 'aligned',
        textHash: result.textHash,
        audioHash: result.audioHash,
        language: result.language,
        spans: result.spans,
      };
      aligned += 1;
      await input.onProgress?.({
        completed: index + 1,
        total: tasks.length,
        actionId: task.action.id,
        status: 'aligned',
      });
    } catch (error) {
      if (input.signal?.aborted) throw error;
      const previous = task.action.speechAlignment;
      task.action.speechAlignment = {
        ...previous,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
      failed += 1;
      log.warn(`Speech alignment failed for ${task.action.id}; visual cues will be disabled`, error);
      await input.onProgress?.({
        completed: index + 1,
        total: tasks.length,
        actionId: task.action.id,
        status: 'failed',
      });
      const invalidTiming = error instanceof SpeechAlignmentError && error.code === 'INVALID_SPANS';
      if (input.failOnTechnicalError && !invalidTiming) throw error;
    }
  }
  return { aligned, failed, total: tasks.length };
}
