/**
 * Post-response classroom asset generation.
 *
 * The classroom body is useful before any external media provider responds.
 * This module fills in image/video placeholders and TTS URLs after the body
 * has been persisted, updating each split classroom snapshot atomically.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { hasReferencedMediaReceipt } from './classroom-media-checkpoint';
import { createLogger } from '@openmaic/lib/logger';
import {
  CLASSROOMS_DIR,
  isValidClassroomId,
  updatePersistedClassroomScenes,
  updatePersistedClassroomAssetStatus,
} from '@openmaic/lib/server/classroom-storage';
import {
  generateMediaForClassroom,
  generateTTSForClassroom,
  findUnresolvedClassroomMedia,
  replaceMediaPlaceholders,
  type ClassroomMediaItemProgress,
  type ClassroomSpeechScene,
  type ServerTtsTimingSelection,
} from '@openmaic/lib/server/classroom-media-generation';
import { runIndependentClassroomAssetTasks } from '@openmaic/lib/server/classroom-asset-tasks';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import type { Scene } from '@openmaic/lib/types/stage';
import type { TeachingTimingAudit } from '@/lib/session/types';
import type { MediaGenerationRequest } from '@openmaic/lib/media/types';
import { throwIfAborted } from '@openmaic/lib/generation/generation-retry';
import { assertRequestedClassroomMediaProviders } from '@openmaic/lib/server/classroom-media-readiness';
import { calibrateGeneratedVisualCues } from '@openmaic/lib/generation/semantic-visual-cues';
import { currentGenerationExecution } from '@/lib/course-generation/execution-context';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import { TTS_MAX_TEXT_LENGTH } from '../audio/tts-utils';
import { TTS_PROVIDERS } from '../audio/constants';
import type { TTSProviderId } from '../audio/types';

const log = createLogger('ClassroomAssets');

type MediaFailure = {
  elementId: string;
  type: 'image' | 'video';
  error: string;
  code?: string;
};

type AssetFailure = MediaFailure | {
  elementId: string;
  type: 'tts';
  error: string;
  code?: string;
};

function assetFailureCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const value = current as { code?: unknown; cause?: unknown };
    if (typeof value.code === 'string') return value.code;
    current = value.cause;
  }
}

export function formatClassroomMediaItemProgress(item: ClassroomMediaItemProgress): string {
  const label = item.type === 'image' ? '课堂配图' : '课堂视频';
  const ordinal = Math.min(
    item.total,
    item.completed + (item.status === 'completed' || item.status === 'failed' ? 0 : 1),
  );
  if (item.status === 'retrying') {
    return `${label} ${ordinal} / ${item.total} 正在进行第 ${item.attempt} / ${item.maxAttempts} 次生成，约 ${Math.max(1, Math.ceil((item.nextDelayMs ?? 0) / 1_000))} 秒后继续`;
  }
  if (item.status === 'completed') return `${label}已完成 ${item.completed} / ${item.total}`;
  if (item.status === 'failed') return `${label} ${item.completed} / ${item.total} 未通过审校，正在继续处理其余资源`;
  return `正在生成${label} ${ordinal} / ${item.total}`;
}

function mediaRequestKey(request: Pick<MediaGenerationRequest, 'elementId' | 'type'>): string {
  return `${request.type}:${request.elementId}`;
}

export function collectRequestedClassroomMedia(
  outlines: SceneOutline[],
  capabilities: { image: boolean; video: boolean },
): MediaGenerationRequest[] {
  const unique = new Map<string, MediaGenerationRequest>();
  for (const request of outlines.flatMap((outline) => outline.mediaGenerations ?? [])) {
    if (request.type === 'image' ? !capabilities.image : !capabilities.video) continue;
    unique.set(mediaRequestKey(request), request);
  }
  return Array.from(unique.values());
}

export function buildMediaRepairOutlines(
  outlines: SceneOutline[],
  failures: MediaFailure[],
): SceneOutline[] {
  const failureByKey = new Map(failures.map((failure) => [mediaRequestKey(failure), failure]));
  return outlines.flatMap((outline) => {
    const mediaGenerations = (outline.mediaGenerations ?? []).flatMap((request) => {
      const failure = failureByKey.get(mediaRequestKey(request));
      if (!failure) return [];
      return [{
        ...request,
        // Retry the teacher-confirmed request unchanged. Never replace failed
        // course media with generic/generated filler that could misrepresent
        // the intended teaching content.
        prompt: request.prompt,
      }];
    });
    return mediaGenerations.length > 0 ? [{ ...outline, mediaGenerations }] : [];
  });
}

export function reconcileMediaFailures(
  requestedMedia: MediaGenerationRequest[],
  mediaMap: Record<string, string>,
  latestFailures: MediaFailure[],
): MediaFailure[] {
  const failureByKey = new Map(latestFailures.map((failure) => [mediaRequestKey(failure), failure]));
  return requestedMedia.flatMap((request) => {
    if (mediaMap[request.elementId]) return [];
    return [failureByKey.get(mediaRequestKey(request)) ?? {
      elementId: request.elementId,
      type: request.type,
      error: '素材生成未返回可用文件',
    }];
  });
}

type AcceptedTrialMedia = { classroomId: string; outlineIds: readonly string[] };

/** Historical filenames identify their resource slot. Current filenames identify a full
 * provider request and must also match its receipt and the request computed at dispatch. */
export async function collectPersistedClassroomMedia(
  requests: MediaGenerationRequest[], scenes: Scene[], classroomId: string, acceptedTrial?: AcceptedTrialMedia,
) {
  const byElementId: Record<string, string> = {};
  const byFingerprint = new Map<string, string>();
  const requestIds = new Set(requests.map(mediaRequestKey));
  const acceptedPages = new Set(acceptedTrial?.outlineIds);
  for (const scene of scenes) {
    if (scene.content.type !== 'slide') continue;
    const references = [
      ...scene.content.canvas.elements.flatMap(el => el.type === 'image' || el.type === 'video' ? [{ type: el.type, src: el.src, canvas: true }] : []),
      ...(scene.actions ?? []).flatMap(action => action.type === 'wb_draw_image' ? [{ type: 'image' as const, src: action.src, canvas: false }] : []),
    ];
    for (const { type, src, canvas } of references) {
      if (!src) continue;
      const prefix = '/api/openmaic/classroom-media/';
      let parts: string[];
      try {
        const pathname = new URL(src, 'http://localhost').pathname;
        if (!pathname.startsWith(prefix)) continue;
        parts = pathname.slice(prefix.length).split('/').map(decodeURIComponent);
      } catch { continue; }
      const [ownerId, directory, filename] = parts;
      if (parts.length !== 3 || !ownerId || !isValidClassroomId(ownerId) || directory !== 'media'
        || !filename || filename === '.' || filename === '..' || !/^[a-zA-Z0-9_.:-]+$/u.test(filename)) continue;
      const ext = path.extname(filename);
      if (!(type === 'video' ? /^\.mp4$/iu : /^\.(?:png|webp|jpe?g|gif)$/iu).test(ext)) continue;
      const stem = path.basename(filename, ext);
      const fingerprint = /^generated-([a-f0-9]{64})$/u.exec(stem)?.[1];
      // Legacy canvases may already refer to another namespace by the exact requested
      // element filename. Reading that same URL retains the original access controls.
      if ((fingerprint || !canvas) && ownerId !== classroomId && (!acceptedTrial || ownerId !== acceptedTrial.classroomId
        || !scene.outlineId || !acceptedPages.has(scene.outlineId))) continue;
      if (!fingerprint && !requestIds.has(`${type}:${stem}`)) continue;
      const mediaDir = path.join(CLASSROOMS_DIR, ownerId, 'media');
      if (fingerprint && (byFingerprint.has(fingerprint) || !await hasReferencedMediaReceipt(
        mediaDir, fingerprint, filename, `${prefix}${ownerId}/media/${filename}`))) continue;
      const available = await fs.stat(path.join(mediaDir, filename))
        .then(stat => stat.isFile() && stat.size > 0, (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
      if (available && fingerprint) byFingerprint.set(fingerprint, src);
      else if (available) byElementId[stem] = src;
    }
  }
  return { byElementId, byFingerprint };
}

export interface ClassroomAssetGenerationInput {
  acceptedTrialMedia?: AcceptedTrialMedia;
  outlines: SceneOutline[];
  baseUrl: string;
  studentClassroomId: string;
  studentScenes: Scene[];
  teacherClassroomId?: string;
  teacherScenes?: Scene[];
  enableImageGeneration: boolean;
  enableVideoGeneration: boolean;
  enableTTS: boolean;
  isPblCourse: boolean;
  ttsTimingSelection: ServerTtsTimingSelection;
  signal?: AbortSignal;
  retryUnknownMediaRequestId?: string;
  onProgress?: (progress: ClassroomAssetGenerationProgress) => Promise<void> | void;
}

export type ClassroomAssetGenerationProgress = {
  phase: 'media' | 'tts' | 'persisting';
  status: 'running' | 'completed' | 'partial-failure';
  completed: number;
  total: number;
  message: string;
};

const TEACHING_DURATION_TOLERANCE_RATIO = 0.1;

export function summarizeTeachingTimingAudit(input: Pick<ClassroomAssetGenerationInput, "outlines" | "studentScenes" | "enableTTS">): TeachingTimingAudit {
  const outlineById = new Map(input.outlines.map((outline) => [outline.id, outline]));
  const sceneByOutlineId = new Map(input.studentScenes.map((scene) => [scene.outlineId ?? scene.id, scene]));
  let measuredSegmentCount = 0;
  let narrationSegmentCount = 0;
  let measuredTeachingSec = 0;
  let measuredAssessmentSec = 0;
  for (const scene of input.studentScenes) {
    const outline = outlineById.get(scene.outlineId ?? scene.id);
    const role = outline?.plannedTiming?.role ?? (scene.type === "quiz" ? "assessment" : "teaching");
    for (const action of scene.actions ?? []) {
      if (action.type !== "speech" || !action.text.trim()) continue;
      narrationSegmentCount += 1;
      if (!input.enableTTS) continue;
      if (typeof action.audioDurationSec !== "number" || !Number.isFinite(action.audioDurationSec) || action.audioDurationSec <= 0) continue;
      measuredSegmentCount += 1;
      if (role === "assessment") measuredAssessmentSec += action.audioDurationSec;
      else measuredTeachingSec += action.audioDurationSec;
    }
  }
  const totalBudgetSec = input.outlines.reduce((sum, outline) => sum + Math.max(0, outline.targetDurationSec ?? outline.estimatedDuration ?? 0), 0);
  const plannedSubstantiveTeachingSec = input.outlines
    .filter((outline) => outline.type !== "quiz" && outline.plannedTiming?.role !== "assessment")
    .reduce((sum, outline) => sum + (outline.plannedTiming?.narrationSec
      ?? sceneByOutlineId.get(outline.id)?.timingPlan?.targetDurationSec
      ?? 0), 0);
  const plannedAssessmentSec = input.outlines
    .filter((outline) => outline.type === "quiz" || outline.plannedTiming?.role === "assessment")
    .reduce((sum, outline) => sum + Math.max(0, outline.targetDurationSec ?? outline.estimatedDuration ?? 0), 0);
  const plannedLearnerActivitySec = Math.max(0, totalBudgetSec - plannedSubstantiveTeachingSec - plannedAssessmentSec);
  // Keep the historical remainder above for existing readers. New diagnostics
  // project the actual adopted allocations rather than relabeling transitions
  // or unallocated time as student work.
  const hasCompleteTimingSplit = input.outlines.length > 0 && input.outlines.every((outline) =>
    outline.plannedTiming && [outline.plannedTiming.narrationSec, outline.plannedTiming.learnerActivitySec,
      outline.plannedTiming.transitionSec].every((value) => Number.isFinite(value) && value >= 0));
  let budgetBreakdown: TeachingTimingAudit['budgetBreakdown'];
  if (hasCompleteTimingSplit) {
    const studentActivitySec = input.outlines.filter((outline) => outline.type !== 'quiz'
      && outline.plannedTiming?.role !== 'assessment')
      .reduce((sum, outline) => sum + outline.plannedTiming!.learnerActivitySec, 0);
    const transitionSec = input.outlines.reduce((sum, outline) => sum + outline.plannedTiming!.transitionSec, 0);
    const assessmentTransitions = input.outlines.filter((outline) => outline.type === 'quiz'
      || outline.plannedTiming?.role === 'assessment')
      .reduce((sum, outline) => sum + outline.plannedTiming!.transitionSec, 0);
    const assessmentSec = plannedAssessmentSec - assessmentTransitions;
    const unallocatedSec = totalBudgetSec - plannedSubstantiveTeachingSec - studentActivitySec
      - transitionSec - assessmentSec;
    budgetBreakdown = { version: 'separate-operation-v1', lectureSec: plannedSubstantiveTeachingSec,
      studentActivitySec, transitionSec, assessmentSec, unallocatedSec,
      conserved: Math.abs(unallocatedSec) < 0.001 && assessmentSec >= 0 };
  }
  const substantiveTeachingDurationSec = Math.round((input.enableTTS ? measuredTeachingSec : plannedSubstantiveTeachingSec) * 10) / 10;
  const substantiveTeachingRatio = substantiveTeachingDurationSec / Math.max(1, totalBudgetSec);
  const teachingDurationDeviationRatio = plannedSubstantiveTeachingSec > 0
    ? Math.abs(substantiveTeachingDurationSec - plannedSubstantiveTeachingSec) / plannedSubstantiveTeachingSec
    : Number.POSITIVE_INFINITY;
  const teachingRatioValid = plannedSubstantiveTeachingSec > 0
    ? teachingDurationDeviationRatio <= TEACHING_DURATION_TOLERANCE_RATIO
    : substantiveTeachingDurationSec > 0 && substantiveTeachingDurationSec <= totalBudgetSec;
  return {
    schemaVersion: 1,
    totalBudgetSec: Math.round(totalBudgetSec),
    plannedSubstantiveTeachingSec: Math.round(plannedSubstantiveTeachingSec),
    plannedAssessmentSec: Math.round(plannedAssessmentSec),
    plannedLearnerActivitySec: Math.round(plannedLearnerActivitySec),
    ...(budgetBreakdown ? { budgetBreakdown } : {}),
    substantiveTeachingDurationSec,
    assessmentAudioDurationSec: Math.round(measuredAssessmentSec * 10) / 10,
    narrationDurationSource: input.enableTTS ? "actual-audio" : "estimated-script",
    measuredSegmentCount,
    narrationSegmentCount,
    complete: !input.enableTTS || (narrationSegmentCount > 0 && measuredSegmentCount === narrationSegmentCount),
    substantiveTeachingRatio: Math.round(substantiveTeachingRatio * 10_000) / 10_000,
    teachingDurationDeviationRatio: Math.round(teachingDurationDeviationRatio * 10_000) / 10_000,
    teachingDurationToleranceRatio: TEACHING_DURATION_TOLERANCE_RATIO,
    teachingRatioValid,
    generatedAt: new Date().toISOString(),
  };
}

function classroomGroups(input: ClassroomAssetGenerationInput): Array<{
  classroomId: string;
  scenes: Scene[];
  role: 'student' | 'teacher';
}> {
  const groups: Array<{
    classroomId: string;
    scenes: Scene[];
    role: 'student' | 'teacher';
  }> = [
    {
      classroomId: input.studentClassroomId,
      scenes: input.studentScenes,
      role: 'student',
    },
  ];

  if (input.teacherClassroomId && input.teacherScenes?.length) {
    groups.push({
      classroomId: input.teacherClassroomId,
      scenes: input.teacherScenes,
      role: 'teacher',
    });
  }

  return groups;
}

async function persistSceneGroups(
  groups: ReturnType<typeof classroomGroups>,
): Promise<void> {
  await Promise.all(
    groups.map((group) =>
      updatePersistedClassroomScenes(group.classroomId, group.scenes),
    ),
  );
}

type PageWarmupMedia = Awaited<ReturnType<typeof generateMediaForClassroom>>;
export type ClassroomPageAssetWarmup = {
  kind: 'image' | 'tts';
  fingerprint: string;
  speechIds?: readonly string[];
  settled: Promise<PromiseSettledResult<PageWarmupMedia | void>>;
};
type PageAssetInput = {
  outline: SceneOutline; scene: Scene; classroomId: string;
  enableImageGeneration: boolean; enableTTS: boolean;
  ttsTimingSelection: ServerTtsTimingSelection; signal?: AbortSignal;
};
const imageWarmupFingerprint = (outline: SceneOutline, classroomId: string) => fingerprintGenerationValue({
  classroomId, outlineId: outline.id, requests: outline.mediaGenerations?.filter(request => request.type === 'image') ?? [],
});
const speechWarmupFingerprint = (input: Pick<PageAssetInput, 'classroomId' | 'ttsTimingSelection'> & { scene: ClassroomSpeechScene },
  speechIds: readonly string[]) => fingerprintGenerationValue({ classroomId: input.classroomId, sceneId: input.scene.id,
  timing: input.scene.timingPlan ?? input.ttsTimingSelection,
  speech: speechIds.map(id => input.scene.actions?.find(action => action.id === id && action.type === 'speech'))
    .map(action => action?.type === 'speech' ? { id: action.id, text: action.text } : null),
});

/** Only warm immutable, unsplit speech. GLM long-text splitting depends on
 * the animation/cue anchors which do not exist yet; those segments wait for
 * final assembly. No temporary scene or its audio URLs is ever persisted. */
export function prewarmClassroomPageAssets(input: Omit<PageAssetInput, 'scene'> & (
  { kind: 'image'; scene?: Scene } | { kind: 'tts'; scene: ClassroomSpeechScene }
)): ClassroomPageAssetWarmup | undefined {
  throwIfAborted(input.signal);
  let fingerprint: string;
  let speechIds: string[] | undefined;
  let operation: () => Promise<PageWarmupMedia | void>;
  if (input.kind === 'image') {
    if (!input.enableImageGeneration || !input.outline.mediaGenerations?.some(request => request.type === 'image')) return;
    fingerprint = imageWarmupFingerprint(input.outline, input.classroomId);
    operation = async () => {
      const requests = collectRequestedClassroomMedia([input.outline], { image: true, video: false });
      const retained = await collectPersistedClassroomMedia(requests, input.scene ? [input.scene] : [], input.classroomId);
      const missing = requests.filter(request => !retained.byElementId[request.elementId]);
      if (!missing.length) return { mediaMap: retained.byElementId, failures: [] };
      const result = await generateMediaForClassroom([{ ...input.outline, mediaGenerations: missing }], input.classroomId,
        '', { image: true, video: false }, input.signal, undefined, { referencedMedia: retained.byFingerprint });
      return { ...result, mediaMap: { ...retained.byElementId, ...result.mediaMap } };
    };
  } else {
    const scene = input.scene;
    if (!input.enableTTS || !scene || !currentGenerationExecution()
      || scene.ttsPolicy === 'none' || scene.audience === 'teacher' || scene.generationPurpose === 'teacher-resource') return;
    const providerId = String((scene.timingPlan ?? input.ttsTimingSelection).providerId ?? '');
    if (!providerId || providerId === 'default' || !TTS_PROVIDERS[providerId as keyof typeof TTS_PROVIDERS]) return;
    const maxLength = TTS_MAX_TEXT_LENGTH[providerId as TTSProviderId];
    const speech = scene.actions?.filter(action => action.type === 'speech' && action.text.trim()
      && (!maxLength || action.text.length <= maxLength)) ?? [];
    if (!speech.length) return;
    speechIds = speech.map(action => action.id);
    fingerprint = speechWarmupFingerprint({ ...input, scene }, speechIds);
    // Audio generation mutates this private action array. The final assembler
    // independently reloads exact durable bytes and binds its real cue set.
    const temporary = { ...scene, actions: structuredClone(speech), teachingAnimations: undefined };
    operation = () => generateTTSForClassroom([temporary], input.classroomId, '', input.signal, input.ttsTimingSelection);
  }
  const settled = Promise.resolve().then(operation).then(
    value => ({ status: 'fulfilled' as const, value }), reason => ({ status: 'rejected' as const, reason }),
  );
  return { kind: input.kind, fingerprint, ...(speechIds ? { speechIds } : {}), settled };
}

/** A frozen page can buy its images and speech before the rest of the course
 * exists. Provider receipts use the same stable classroom namespace as final
 * assembly, so the ordinary final asset pass only reconciles saved results. */
export async function prepareClassroomPageAssets(input: PageAssetInput & {
  prewarmed?: readonly ClassroomPageAssetWarmup[];
}): Promise<void> {
  throwIfAborted(input.signal);
  const { scene, outline } = input;
  const warmed = input.prewarmed ?? [];
  // Both identities are available before either provider settles. Validate them
  // together before dispatching any new work, then wait only on the matching receipt.
  for (const warmup of warmed) {
    const expected = warmup.kind === 'image' ? imageWarmupFingerprint(outline, input.classroomId)
      : speechWarmupFingerprint(input, warmup.speechIds ?? []);
    if (warmup.fingerprint !== expected) {
      await Promise.allSettled(warmed.map(item => item.settled));
      throw Object.assign(new Error('页面预热资源与最终正文、讲稿或语音配置身份不一致，保留原请求并停止重复购买'),
        { code: 'CLASSROOM_PAGE_ASSET_IDENTITY_CHANGED', isRetryable: false });
    }
  }
  const outcomes = await Promise.allSettled([
    (async () => {
      const warm = await warmed.find(item => item.kind === 'image')?.settled;
      if (!input.enableImageGeneration || !outline.mediaGenerations?.some(request => request.type === 'image')) return;
      if (warm?.status === 'rejected') throw warm.reason;
      const result = warm?.status === 'fulfilled' && warm.value ? warm.value
        : await generateMediaForClassroom([outline], input.classroomId, '', { image: true, video: false }, input.signal);
      replaceMediaPlaceholders([scene], result.mediaMap, [outline]);
      if (result.failures.length) throw Object.assign(new Error(result.failures.map(failure => failure.error).join('；')),
        { code: result.failures.find(failure => failure.code)?.code ?? 'CLASSROOM_PAGE_IMAGE_INCOMPLETE' });
    })(),
    (async () => {
      const warm = await warmed.find(item => item.kind === 'tts')?.settled;
      if (!input.enableTTS || scene.audience === 'teacher' || scene.generationPurpose === 'teacher-resource') return;
      if (warm?.status === 'rejected') throw warm.reason;
      await generateTTSForClassroom([scene], input.classroomId, '', input.signal, input.ttsTimingSelection);
      if (scene.content.type === 'slide') scene.actions = calibrateGeneratedVisualCues({
        outline, elements: scene.content.canvas.elements, actions: scene.actions ?? [],
      });
    })(),
  ]);
  // Both independently paid siblings settle before lease recovery can start.
  const rejected = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
  if (rejected) throw rejected.reason;
}

/**
 * Generate and backfill all optional media for a split classroom.
 *
 * Images and videos are generated once against the student classroom media
 * directory, matching the original classroom URL contract. The resulting map
 * is applied to both student and teacher scene snapshots, avoiding duplicate
 * image/video API calls for the same course content.
 */
export async function generateClassroomAssets(
  input: ClassroomAssetGenerationInput,
): Promise<TeachingTimingAudit> {
  assertRequestedClassroomMediaProviders(input);
  const groups = classroomGroups(input);
  const allScenes = groups.flatMap((group) => group.scenes);
  const hasMediaGeneration = input.enableImageGeneration || input.enableVideoGeneration;
  const capabilities = { image: input.enableImageGeneration, video: input.enableVideoGeneration };
  const requestedMedia = collectRequestedClassroomMedia(input.outlines, capabilities);
  const trackedAssetCount = requestedMedia.length + (input.enableTTS ? (input.isPblCourse ? 1 : groups.length) : 0);
  const recordedFailures = new Map<string, AssetFailure>();
  let assetsSettled = false;

  const updateAssetStatus = async (
    status: 'running' | 'completed' | 'partial-failure',
    completed: number,
    failures: AssetFailure[],
  ) => {
    for (const failure of failures) recordedFailures.set(`${failure.type}:${failure.elementId}`, failure);
    await Promise.all(groups.map((group) => updatePersistedClassroomAssetStatus(group.classroomId, {
      status: recordedFailures.size > 0 ? 'partial-failure' : assetsSettled ? status : 'running',
      requested: trackedAssetCount,
      completed,
      failures: [...recordedFailures.values()],
      updatedAt: new Date().toISOString(),
    })));
  };

  const generateMediaAssets = async () => {
    if (!hasMediaGeneration) return;
    if (requestedMedia.length === 0) {
      const unplannedFailures = findUnresolvedClassroomMedia([], allScenes);
      if (unplannedFailures.length === 0) return;
      await updateAssetStatus('partial-failure', 0, unplannedFailures);
      await input.onProgress?.({
        phase: 'media',
        status: 'partial-failure',
        completed: 0,
        total: unplannedFailures.length,
        message: `检测到 ${unplannedFailures.length} 项媒体生成计划缺失`,
      });
      log.error(
        `Classroom media plan missing [studentClassroomId=${input.studentClassroomId}, placeholders=${unplannedFailures.length}]`,
      );
      return;
    }
    try {
      throwIfAborted(input.signal);
      await input.onProgress?.({
        phase: 'media',
        status: 'running',
        completed: 0,
        total: requestedMedia.length,
        message: `正在生成并插入 ${requestedMedia.length} 项图片与视频资源`,
      });
      await updateAssetStatus('running', 0, []);
      const retainedMedia = await collectPersistedClassroomMedia(requestedMedia, allScenes, input.studentClassroomId, input.acceptedTrialMedia);
      const acceptedOutlineIds = new Set(input.acceptedTrialMedia?.outlineIds);
      const acceptedMediaKeys = new Set(input.outlines.filter(outline => acceptedOutlineIds.has(outline.id))
        .flatMap(outline => (outline.mediaGenerations ?? []).map(mediaRequestKey)));
      const pendingOutlines = input.outlines.map((outline) => ({
        ...outline,
        mediaGenerations: outline.mediaGenerations?.filter((request) => !retainedMedia.byElementId[request.elementId]),
      }));
      const result = await generateMediaForClassroom(
        pendingOutlines, input.studentClassroomId, input.baseUrl, capabilities, input.signal,
        async (item) => {
          await input.onProgress?.({ phase: 'media', status: 'running', completed: item.completed,
            total: item.total, message: formatClassroomMediaItemProgress(item) });
        },
        { retryUnknownMediaRequestId: input.retryUnknownMediaRequestId, referencedMedia: retainedMedia.byFingerprint, acceptedMediaKeys },
      );
      Object.assign(result.mediaMap, retainedMedia.byElementId);
      replaceMediaPlaceholders(allScenes, result.mediaMap, input.outlines);
      await persistSceneGroups(groups);
      const failures = reconcileMediaFailures(requestedMedia, result.mediaMap, result.failures);

      const completed = requestedMedia.length - failures.length;
      await updateAssetStatus(failures.length > 0 ? 'partial-failure' : 'completed', completed, failures);
      await input.onProgress?.({
        phase: 'media',
        status: failures.length > 0 ? 'partial-failure' : 'completed',
        completed,
        total: requestedMedia.length,
        message: failures.length > 0
          ? `已插入 ${completed} / ${requestedMedia.length} 项媒体资源`
          : `已完成 ${completed} 项图片与视频资源`,
      });
      log.info(
        `Classroom media backfilled [studentClassroomId=${input.studentClassroomId}, files=${completed}, missing=${failures.length}]`,
      );
    } catch (error) {
      if (input.signal?.aborted) throw error;
      log.warn('Classroom media backfill failed; content remains available:', error);
      await updateAssetStatus('partial-failure', 0, [{
        elementId: 'media-batch',
        type: input.enableImageGeneration ? 'image' : 'video',
        error: error instanceof Error ? error.message : String(error),
      }]).catch((statusError) => log.warn('Failed to persist asset failure status:', statusError));
      await input.onProgress?.({
        phase: 'media',
        status: 'partial-failure',
        completed: 0,
        total: requestedMedia.length,
        message: '视觉资源生成暂未完成，课堂正文与已生成资源均已保留',
      });
    }
  };

  const generateSpeechAssets = async () => {
    if (!input.enableTTS) return;

    // PBL teacher resources are intentionally excluded from server-side TTS.
    // Non-PBL classrooms retain the previous behavior and receive audio for
    // both split resource sets.
    const ttsGroups = input.isPblCourse
      ? groups.filter((group) => group.role === 'student')
      : groups;

    await input.onProgress?.({
      phase: 'tts',
      status: 'running',
      completed: 0,
      total: ttsGroups.length,
      message: '正在生成课堂讲授语音',
    });

    // Process split classrooms one at a time so the provider concurrency limit
    // remains global even when a non-PBL classroom has both student and teacher
    // resources. Speech segments inside each call are finite-concurrent.
    for (let index = 0; index < ttsGroups.length; index += 1) {
      const group = ttsGroups[index];
      throwIfAborted(input.signal);
      try {
        let speechFailure: unknown;
        try {
          await generateTTSForClassroom(
            group.scenes,
            group.classroomId,
            input.baseUrl,
            input.signal,
            input.ttsTimingSelection,
            { retryUnknownRequestId: input.retryUnknownMediaRequestId },
          );
        } catch (error) { speechFailure = error; }
        const outlineById = new Map(input.outlines.map((outline) => [outline.id, outline]));
        for (const scene of group.scenes) {
          const outline = outlineById.get(scene.outlineId ?? scene.id);
          if (!outline || scene.content.type !== 'slide') continue;
          scene.actions = calibrateGeneratedVisualCues({
            outline,
            elements: scene.content.canvas.elements,
            actions: scene.actions ?? [],
          });
        }
        await updatePersistedClassroomScenes(group.classroomId, group.scenes);
        if (speechFailure) throw speechFailure;
        log.info(
          `Classroom TTS backfilled [classroomId=${group.classroomId}, role=${group.role}]`,
        );
        await input.onProgress?.({
          phase: 'tts',
          status: index === ttsGroups.length - 1 ? 'completed' : 'running',
          completed: index + 1,
          total: ttsGroups.length,
          message: index === ttsGroups.length - 1 ? '课堂讲授语音已经生成并写入页面' : '正在继续生成课堂讲授语音',
        });
      } catch (error) {
        if (input.signal?.aborted) throw error;
        // Keep successful segments durable, but surface the remaining missing
        // audio to the caller so generation cannot be marked fully ready.
        await updatePersistedClassroomScenes(group.classroomId, group.scenes);
        log.warn(
          `Classroom TTS backfill failed [classroomId=${group.classroomId}]; content remains available:`,
          error,
        );
        await updateAssetStatus('partial-failure', 0, [{
          elementId: 'tts-batch',
          type: 'tts',
          error: error instanceof Error ? error.message : String(error),
          code: assetFailureCode(error),
        }]);
        throw error;
      }
    }
  };

  // Media/video providers and speech providers are independent. Their existing
  // bounded pipelines can overlap without changing prompts, retry policies,
  // provider concurrency, or quality checks. Persist once more after both have
  // finished so the shared scene snapshots contain the merged asset updates.
  await updateAssetStatus('running', 0, []);
  await runIndependentClassroomAssetTasks({
    media: generateMediaAssets,
    tts: generateSpeechAssets,
    persistMergedState: async () => {
      await input.onProgress?.({
        phase: 'persisting',
        status: 'running',
        completed: 0,
        total: groups.length,
        message: '正在合并并保存课堂资源',
      });
      await persistSceneGroups(groups);
      await input.onProgress?.({
        phase: 'persisting',
        status: 'completed',
        completed: groups.length,
        total: groups.length,
        message: '课堂页面与配套资源已经保存',
      });
    },
  });
  // Only advertise a playable classroom after the merged scene snapshot —
  // including every generated audioUrl — has been durably persisted. Keeping
  // this outside persistMergedState also prevents a rejected TTS task from
  // overwriting its partial-failure status with completed.
  assetsSettled = true;
  if (recordedFailures.size > 0) {
    await updateAssetStatus('partial-failure', 0, []);
    throw new Error(`课堂仍有 ${recordedFailures.size} 项资源未完成`);
  }
  await updateAssetStatus('completed', trackedAssetCount, []);
  return summarizeTeachingTimingAudit(input);
}
