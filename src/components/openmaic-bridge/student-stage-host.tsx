'use client';
import { PlaybackDraft } from '@/lib/browser/playback-draft';
import { registerStudentPlaybackExit } from '@/lib/browser/student-playback-exit';
import { browserRandomUUID } from '@/lib/browser/random-uuid';

/**
 * StudentStageHost — 学生端 OpenMAIC Stage 宿主组件
 *
 * 职责：
 * 1. 从 /api/openmaic/classroom?id= 加载课堂（stage + scenes）
 * 2. 从 /api/openmaic/progress?courseId= 恢复学生学习进度（currentSceneIndex / completedScenes）
 * 3. 通过 useStageStore.getState().setStage + setState 把数据喂给 OpenMAIC Stage
 * 4. 包裹 ThemeProvider + I18nProvider + MediaStageProvider，使 Stage 的下游组件可用
 * 5. 订阅 useStageStore 的 currentSceneId 变化，将进度上报到 /api/openmaic/progress
 * 6. 提供 loading / error / retry UI，以及返回课程入口
 *
 * 不修改 OpenMAIC 任何核心算法逻辑，仅作为适配层挂载 Stage。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { GenerationPreviewStatus } from '@/lib/course-generation/preview-status';
import type { CourseMindMap } from '@/lib/course-mind-map/types';
import { PlaybackPreparationContext } from '@openmaic/lib/contexts/playback-preparation-context';
import { Loader2, RefreshCw } from 'lucide-react';
import { Stage } from '@openmaic/components/stage';
import { ThemeProvider } from '@openmaic/lib/hooks/use-theme';
import { I18nProvider } from '@openmaic/lib/hooks/use-i18n';
import { MediaStageProvider } from '@openmaic/lib/contexts/media-stage-context';
import { ServerProvidersInit } from '@openmaic/components/server-providers-init';
import { useStageStore } from '@openmaic/lib/store';
import { useSettingsStore } from '@openmaic/lib/store/settings';
import { migrateScene } from '@openmaic/lib/edit/slide-schema';
import { createLogger } from '@openmaic/lib/logger';
import type { Scene, Stage as StageType } from '@openmaic/lib/types/stage';
import { boundedFetch } from '@/lib/browser/bounded-fetch';
import { measuredSceneTtsDurationSec } from '@/lib/browser/scene-audio-duration';
import { courseReviewKey, courseReviewPages, hasCourseReview, rememberCourseReview } from '@/lib/browser/course-review-access';
import { enqueueLearningWrite, drainLearningWrites, readLearningWrites } from '@/lib/browser/learning-outbox';
import { createLearningEvent } from '@/lib/learning-analytics/telemetry';
import { enqueueLearningEvent, flushLearningEvents } from '@/lib/browser/learning-event-outbox';
import type {
  KnowledgeGraph,
  KnowledgePoint,
  LearningEvent,
  LearningEventType,
} from '@/lib/session/types';
import { TeachingKnowledgeGraphProvider } from '@/components/openmaic-bridge/knowledge-graph-context';
import { LectureChatProvider } from '@/components/openmaic-bridge/lecture-chat-context';
import { TeacherPreviewLearningProvider } from '@/components/openmaic-bridge/teacher-preview-learning';
import { StudentCourseReviewContext, StudentLearningCompletionContext, type StudentLearningCompletion } from '@/components/openmaic-bridge/student-course-review-context';
import { LearningActionContext, LearningActionScopeContext, type LearningActionRecorder } from './learning-action-context';
import { PLAYBACK_MODAL_BLOCK_EVENT, readPlaybackModalBlock, type PlaybackModalBlockDetail } from '@openmaic/lib/playback/activity-events';
import {
  InstructorIdentityProvider,
  type InstructorIdentity,
} from '@/components/openmaic-bridge/instructor-identity-context';
import { cn } from '@/lib/utils';
import { selectStudentLearningScenes } from '@openmaic/lib/pbl/scene-routing';
import { estimateSpeechDurationSec } from '@openmaic/lib/audio/tts-timing';
import type { PlaybackSyncState } from '@openmaic/components/stage-experience';
import { coversPlayback, PlaybackTracker, PLAYBACK_COMPLETION_PERCENT, type PlaybackCoverage, type RecordSpeechRange } from '@openmaic/lib/progress/playback-coverage';
import { sceneAutoAdvanceDelayMs } from '@openmaic/lib/playback/scene-completion';
import { isPlaybackActivityComplete } from '@openmaic/lib/playback/activity-events';
import { readSubmittedState } from '@openmaic/lib/quiz/persistence';
import { calculateQuizScore } from '@openmaic/lib/quiz/grading';
import {
  AI_PROGRESS_COMPLETION_MODEL_VERSION,
  isReliableAiProgress,
} from '@openmaic/lib/progress/completion-model';
import { toast } from '@/components/ui';
import { StudentResourceCacheProvider, useClassroomResourceCacheAccess } from '@/components/classroom/student-resource-cache-context';
import { acquireClassroomForeground, invalidateClassroomResource, isClassroomResourceCacheActive, isClassroomResourceCacheUsable, matchesClassroomResourceVersion, readCachedClassroomResource, retainCachedClassroomResource, type ClassroomResourceCacheScope } from '@/lib/browser/classroom-resource-cache';

const log = createLogger('StudentStageHost');

interface ClassroomPayload {
  stage: StageType;
  scenes: Scene[];
  generationPreview?: GenerationPreviewStatus;
  assetGeneration?: {
    status?: 'running' | 'completed' | 'partial-failure';
    failures?: Array<{ type: string; error: string }>;
  };
}

export function isClassroomAudioPrepared(classroom: Pick<ClassroomPayload, 'scenes'>): boolean {
  const narratedScenes = classroom.scenes.filter((scene) => scene.ttsPolicy === 'target-duration');
  if (!narratedScenes.length) return true;
  const speechActions = narratedScenes.flatMap((scene) =>
    (scene.actions ?? []).filter((action) => action.type === 'speech' && action.text.trim()),
  );
  return speechActions.length > 0 && speechActions.every((action) =>
    Boolean((action as { audioUrl?: string }).audioUrl),
  );
}

function waitForClassroomPoll(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      globalThis.clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

// Only reads are retried. Failed progress writes retain their outbox identity.
const transientReadStatuses = new Set([408, 429, 500, 502, 503, 504]);

function classroomRetryAt(response: Response): number {
  const value = response.headers.get('Retry-After');
  if (!value?.trim()) return 0;
  const seconds = Number(value);
  const timestamp = Number.isFinite(seconds) ? Date.now() + Math.max(0, seconds) * 1_000 : Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp) : 0;
}

class ClassroomLoadError extends Error {
  constructor(message: string, readonly recoverable: boolean, readonly retryAt = 0) { super(message); }
}

async function readClassroomResource(url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await boundedFetch(url, init);
      // Overload responses use the bounded outer recovery window. Do not add
      // an immediate second request or hold the loading screen for Retry-After.
      if (attempt || !transientReadStatuses.has(response.status)
        || response.status === 429 || classroomRetryAt(response) > Date.now()) return response;
    } catch (error) {
      if (attempt || init.signal?.aborted || !(error instanceof TypeError)) throw error;
    }
    await waitForClassroomPoll(400 + Math.random() * 400, init.signal ?? new AbortController().signal);
  }
}

type PreparedClassroomRead = {
  controller: AbortController;
  request: Promise<ClassroomPayload>;
  consumers: number;
  settled: boolean;
};
const preparedClassroomCache = new Map<string, PreparedClassroomRead>();
const MAX_PREPARED_CLASSROOMS = 32;

export function prefetchAdaptiveClassroom(
  preparedClassroomId: string,
  options: { signal?: AbortSignal; scope?: string } = {},
): Promise<ClassroomPayload> {
  const { signal, scope } = options;
  if (signal?.aborted) return Promise.reject(signal.reason);
  // Reuse a private prepared lesson only inside its explicit learner/course
  // scope. Unknown actors revalidate instead of sharing another account's data.
  const key = scope ? JSON.stringify([scope, preparedClassroomId]) : undefined;
  let shared = key ? preparedClassroomCache.get(key) : undefined;
  if (key && shared) { preparedClassroomCache.delete(key); preparedClassroomCache.set(key, shared); }
  if (!shared) {
    const controller = new AbortController();
    const next: PreparedClassroomRead = { controller, request: undefined!, consumers: 0, settled: false };
    next.request = readClassroomResource(
      `/api/openmaic/classroom?id=${encodeURIComponent(preparedClassroomId)}`,
      { cache: 'no-cache', signal: controller.signal },
    ).then(async (response) => {
      if (!response.ok) {
        throw new ClassroomLoadError(`Prepared classroom failed to load (${response.status})`,
          transientReadStatuses.has(response.status), classroomRetryAt(response));
      }
      const payload = (await response.json()) as {
        success: boolean;
        classroom?: ClassroomPayload;
      };
      if (!payload.success || !payload.classroom?.scenes.length) {
        throw new Error('Prepared classroom is empty');
      }
      return payload.classroom;
    });
    const finish = () => { next.settled = true; };
    void next.request.then(finish, () => {
      finish();
      if (key && preparedClassroomCache.get(key) === next) preparedClassroomCache.delete(key);
    });
    if (key) {
      while (preparedClassroomCache.size >= MAX_PREPARED_CLASSROOMS) {
        const oldest = [...preparedClassroomCache].find(([, entry]) => entry.settled)?.[0]
          ?? preparedClassroomCache.keys().next().value!;
        // Eviction drops reuse only. Active consumers still own their request.
        preparedClassroomCache.delete(oldest);
      }
      preparedClassroomCache.set(key, next);
    }
    shared = next;
  }
  const entry = shared;
  entry.consumers += 1;
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return false;
      released = true;
      signal?.removeEventListener('abort', abort);
      entry.consumers -= 1;
      if (!entry.settled && entry.consumers === 0) {
        if (key && preparedClassroomCache.get(key) === entry) preparedClassroomCache.delete(key);
        entry.controller.abort();
      }
      return true;
    };
    const abort = () => { if (release()) reject(signal?.reason); };
    signal?.addEventListener('abort', abort, { once: true });
    entry.request.then(value => { if (release()) resolve(value); }, error => { if (release()) reject(error); });
    if (signal?.aborted) abort();
  });
}

interface ProgressEntry {
  classroomId?: string;
  currentSceneIndex: number;
  totalScenes: number;
  completedScenes: string[];
  masteryLevel: string;
  quizScore?: number;
  lastActiveAt?: string;
  completionModelVersion?: number;
  playbackCoverage?: PlaybackCoverage;
}

interface ProgressResponse {
  data?: {
    progress?: Record<string, ProgressEntry>;
    recoveredCompletedScenes?: string[];
  };
}

interface StudentStageHostProps {
  /** Hidden teacher previews retain their position without playing or handling shortcuts. */
  active?: boolean;
  classroomId: string;
  courseId?: string;
  studentId?: string;
  studentName?: string;
  backHref: string;
  variant?: 'fullscreen' | 'embedded';
  mode?: StudentStageHostMode;
  /** Browse an ended course without changing any saved learning records. */
  readOnly?: boolean;
  className?: string;
  onSceneComplete?: (detail: {
    scene: Scene;
    quizScore?: number;
    completedSceneCount: number;
    totalSceneCount: number;
  }) => void;
  /** Reports the currently visible runtime scene, including its stable outline id. */
  onActiveSceneChange?: (scene: Scene) => void;
  /** Teacher-only deep link; student progress and prerequisites remain authoritative. */
  initialSceneId?: string;
  /** Plays an independently generated branch or micro lesson without course progress writes. */
  standalone?: boolean;
  /** Prepared adaptive classrooms to splice into the already-mounted player. */
  adaptiveInsertions?: AdaptiveSceneInsertion[];
  /** Prepared classroom ids to warm while the student completes the pretest/main lesson. */
  prefetchClassroomIds?: string[];
  knowledgeGraph?: KnowledgeGraph;
  knowledgePoints?: KnowledgePoint[];
  courseMindMap?: CourseMindMap;
  /** Overrides the presenter identity for standalone companion-made lessons. */
  instructorIdentity?: InstructorIdentity;
  /** Keeps standalone micro lessons in a loading state until narration audio is durable. */
  requirePreparedAudio?: boolean;
  /** Optional controlled state for the teacher preview page thumbnail rail. */
  sidebarCollapsed?: boolean;
  onSidebarCollapsedChange?: (collapsed: boolean) => void;
  /** Parent job lifecycle changes wake a completed/failed preview without remounting it. */
  previewRefreshKey?: string;
  /** Shown only below the final course completion report. */
  completionSlot?: ReactNode;
}

export type AdaptiveSceneInsertion = {
  id: string;
  classroomId: string;
  placement: 'before-current' | 'after-current';
  /** Runtime id of the assessment that caused this insertion. */
  anchorSceneId?: string;
};

type AdaptiveScene = Scene & {
  openpblAdaptiveInsertionId?: string;
  openpblAdaptiveLastScene?: boolean;
  openpblAdaptiveClassroomId?: string;
  openpblAdaptiveReturnSceneId?: string;
};

type LoadState = 'loading' | 'ready' | 'error';
export type StudentStageHostMode = 'student' | 'teacher-preview';

export function shouldTrackStudentLearning(mode: StudentStageHostMode): boolean {
  return mode === 'student';
}

export function quizScoreForScene(scene: Scene): number | undefined {
  const submitted = readSubmittedState(scene.id);
  if (submitted?.kind !== 'reviewing' || submitted.results.length === 0) return undefined;
  const questions = scene.content?.type === 'quiz' ? scene.content.questions
    : submitted.results.map((result) => ({ id: result.questionId, points: result.points }));
  const { percentage } = calculateQuizScore(questions, submitted.results);
  return percentage === undefined ? undefined : Math.round(percentage);
}

export { selectStudentLearningScenes } from '@openmaic/lib/pbl/scene-routing';

export function prepareAdaptiveInsertionScenes(
  insertionId: string,
  classroomId: string,
  scenes: Scene[],
): Scene[] {
  return scenes.map((scene, index) => ({
    ...migrateScene(scene),
    id: `adaptive:${insertionId}:${scene.id}`,
    openpblAdaptiveInsertionId: insertionId,
    openpblAdaptiveLastScene: index === scenes.length - 1,
    openpblAdaptiveClassroomId: classroomId,
  })) as AdaptiveScene[];
}

export function resolveAdaptiveInsertionIndex(
  scenes: Scene[],
  currentSceneId: string | null,
  insertion: AdaptiveSceneInsertion,
): number {
  const currentIndex = Math.max(
    0,
    scenes.findIndex((scene) => scene.id === currentSceneId),
  );
  if (insertion.placement === 'before-current') return currentIndex;
  const anchorIndex = insertion.anchorSceneId
    ? scenes.findIndex((scene) => scene.id === insertion.anchorSceneId)
    : -1;
  return (anchorIndex >= 0 ? anchorIndex : currentIndex) + 1;
}

type PreparedAdaptiveInsertion = {
  insertion: AdaptiveSceneInsertion;
  scenes: Scene[];
};

/**
 * Compose a batch before publishing it to the player store. In particular,
 * prerequisite segments must already be at the head of the queue when Stage
 * mounts; inserting them afterwards makes the main lesson audibly start and
 * then jump backwards once for every resource that finishes loading.
 */
export function composeAdaptiveSceneQueue(
  scenes: Scene[],
  currentSceneId: string | null,
  prepared: PreparedAdaptiveInsertion[],
): { scenes: Scene[]; activatedSceneId?: string } {
  const nextScenes = [...scenes];
  const activatedSceneId = prepared[0]?.scenes[0]?.id;
  const insertionGroups = new Map<number, PreparedAdaptiveInsertion[]>();
  for (const item of prepared) {
    const insertionIndex = resolveAdaptiveInsertionIndex(
      scenes,
      currentSceneId,
      item.insertion,
    );
    insertionGroups.set(insertionIndex, [
      ...(insertionGroups.get(insertionIndex) ?? []),
      item,
    ]);
  }
  // Work backwards through the untouched base indexes. Items sharing an
  // anchor are spliced as one declared-order segment and their tails form a
  // deterministic A -> B -> main-course return chain.
  for (const [insertionIndex, group] of [...insertionGroups.entries()].sort(
    ([left], [right]) => right - left,
  )) {
    const returnSceneId = nextScenes[insertionIndex]?.id;
    let downstreamSceneId = returnSceneId;
    for (const item of [...group].reverse()) {
      const lastInsertedScene = item.scenes.at(-1) as AdaptiveScene | undefined;
      if (lastInsertedScene && downstreamSceneId) {
        lastInsertedScene.openpblAdaptiveReturnSceneId = downstreamSceneId;
      }
      downstreamSceneId = item.scenes[0]?.id ?? downstreamSceneId;
    }
    nextScenes.splice(insertionIndex, 0, ...group.flatMap((item) => item.scenes));
  }
  return { scenes: nextScenes, activatedSceneId };
}

function expectedDurationSec(scene?: Scene): number | undefined {
  if (!scene) return undefined;
  if (scene.timingPlan) {
    const target = scene.timingPlan.activityTargetDurationSec ?? scene.timingPlan.targetDurationSec;
    if (target > 0) return target;
  }
  const value = (scene as Scene & { estimatedDuration?: number }).estimatedDuration;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value <= 60 ? value * 60 : value;
  }
  const speechText = (scene.actions ?? [])
    .filter((action) => action.type === 'speech' && 'text' in action && typeof action.text === 'string')
    .map((action) => 'text' in action && typeof action.text === 'string' ? action.text : '')
    .join('\n');
  return speechText ? Math.max(30, estimateSpeechDurationSec(speechText)) : undefined;
}

export function StudentStageHost({
  active = true,
  classroomId,
  courseId,
  studentId,
  studentName,
  backHref,
  variant = 'fullscreen',
  mode = 'student',
  readOnly = false,
  className,
  onSceneComplete,
  onActiveSceneChange,
  initialSceneId: requestedInitialSceneId,
  standalone = false,
  adaptiveInsertions = [],
  prefetchClassroomIds = [],
  knowledgeGraph,
  knowledgePoints = [],
  courseMindMap,
  instructorIdentity,
  requirePreparedAudio = false,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  previewRefreshKey,
  completionSlot,
}: StudentStageHostProps) {
  const [state, setState] = useState<LoadState>('loading');
  const [errorMsg, setErrorMsg] = useState<string | undefined>();
  const [loadErrorVersion, setLoadErrorVersion] = useState(0);
  const [loadingMessage, setLoadingMessage] = useState('正在加载知识讲授课堂...');
  const [activeMediaClassroomId, setActiveMediaClassroomId] = useState(classroomId);
  const inheritedCache = useClassroomResourceCacheAccess();
  const cacheAccessRef = useRef(inheritedCache);
  useLayoutEffect(() => { cacheAccessRef.current = inheritedCache; }, [inheritedCache]);
  const loadedClassroomResponseRef = useRef<{
    courseId: string; studentId: string; classroomId: string; confirmation: number;
    url: string; etag?: string; response?: Response;
  } | null>(null);
  const [loadedCacheScope, setLoadedCacheScope] = useState<ClassroomResourceCacheScope | null>(null);
  const cacheScope = mode === 'student' && !standalone && courseId && studentId
    && loadedCacheScope?.courseId === courseId && loadedCacheScope.studentId === studentId
    && loadedCacheScope.classroomId === classroomId && inheritedCache.scope?.version === loadedCacheScope.version
    && inheritedCache.scope.studentId === studentId && inheritedCache.scope.courseId === courseId
    && inheritedCache.scope.classroomId === classroomId ? loadedCacheScope : null;
  const [autoplaySceneId, setAutoplaySceneId] = useState<string>();
  const reviewScope = JSON.stringify([mode, readOnly, courseId, studentId, classroomId]);
  const preparedReadScope = mode === 'student' && courseId && studentId
    ? JSON.stringify([courseId, studentId, classroomId]) : undefined;
  const reviewKey = courseReviewKey(courseId, studentId, classroomId);
  const [reviewAccess, setReviewAccess] = useState<{ scope: string; pages: string; unlocked: boolean }>();
  const [reviewSidebarCollapsed, setReviewSidebarCollapsed] = useState(true);
  const reviewAccessRef = useRef(reviewAccess);
  const reviewTelemetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionTelemetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (actionTelemetryTimerRef.current !== null) clearTimeout(actionTelemetryTimerRef.current);
    actionTelemetryTimerRef.current = null;
  }, [reviewScope]);
  useEffect(() => { reviewAccessRef.current = reviewAccess; }, [reviewAccess]);
  const adaptiveReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sceneAdvanceBlockersRef = useRef(new Set<string>());
  const [previewStatus, setPreviewStatus] = useState<GenerationPreviewStatus>();
  const [previewSceneId, setPreviewSceneId] = useState<string>();
  const [previewSyncError, setPreviewSyncError] = useState<string>();
  const [previewTeacherId, setPreviewTeacherId] = useState<string>();
  const [previewStorageId] = useState(() => browserRandomUUID());
  useEffect(() => {
    if (mode !== 'teacher-preview' || !courseId) return;
    const controller = new AbortController();
    void readClassroomResource('/api/auth/me', {
      cache: 'no-store', headers: { 'X-OpenPBL-Role': 'teacher' }, signal: controller.signal,
    }).then(async response => response.ok ? response.json() : null).then(payload => {
      if (controller.signal.aborted) return;
      const id = payload?.user?.sub ?? payload?.user?.id;
      setPreviewTeacherId(['teacher', 'admin'].includes(payload?.user?.role) && typeof id === 'string' ? id : undefined);
    }).catch(() => { /* Playback remains available when identity cannot be read. */ });
    return () => controller.abort();
  }, [mode, courseId]);
  const previewPlaybackModeRef = useRef('idle');
  const previewRefreshRef = useRef<Promise<ClassroomPayload> | null>(null);
  const previewEpochRef = useRef(0);
  const lastPreviewRefreshKeyRef = useRef(previewRefreshKey);
  const teacherPreviewCursorRef = useRef<{ courseId: string; sceneId: string } | null>(null);
  const requestedPreviewSceneRef = useRef(requestedInitialSceneId);
  useEffect(() => { requestedPreviewSceneRef.current = requestedInitialSceneId; }, [requestedInitialSceneId]);

  // 已完成的场景 ID 集合（在内存中维护，避免重复上报）
  const playbackRef = useRef<PlaybackTracker | null>(null);
  const playbackCaptureRef = useRef<((pause?: boolean) => void) | null>(null);
  const leavingSceneRef = useRef<string | null>(null);
  const draftRef = useRef<PlaybackDraft | null>(null);
  const completedRef = useRef<Set<string>>(new Set());
  const [learningCompletion, setLearningCompletion] = useState<(StudentLearningCompletion & { scope: string })>();
  const lastMainSceneIdRef = useRef<string | null>(null);
  // 已上报"全部完成"标记
  const completionReportedRef = useRef<boolean>(false);
  // Scene changes can happen faster than a network round-trip. Keep progress
  // writes ordered so an older request cannot finish last and move the saved
  // cursor backwards.
  const classroomLoadControllerRef = useRef<AbortController | null>(null);
  const loadRecoveryRef = useRef({ recoverable: false, attempts: 0, retryAt: 0 });
  // store 订阅卸载函数
  const unsubscribeRef = useRef<(() => void) | null>(null);
  // 是否已成功 hydrate store（用于阻止 hydrate 前的 subscribe 触发误报）
  const hydratedRef = useRef<boolean>(false);
  const telemetryFlushingRef = useRef(false);
  const telemetryFailureCountRef = useRef(0);
  const sceneEnteredAtRef = useRef<number | null>(null);
  const lastHeartbeatAtRef = useRef<number | null>(null);
  const seenSceneIdsRef = useRef<Set<string>>(new Set());
  const ttsDurationBySceneRef = useRef<Map<string, number>>(new Map());
  const mainSceneIdsRef = useRef<Set<string>>(new Set());
  const insertedAdaptiveIdsRef = useRef<Set<string>>(new Set());
  // A prerequisite queue is immutable for this player mount. Capture it so
  // later branch-run persistence cannot reload the main classroom underneath
  // an actively playing student.
  const initialPrerequisiteInsertionsRef = useRef(
    adaptiveInsertions.filter((insertion) => insertion.placement === 'before-current'),
  );
  const beginCourseReview = useCallback(() => {
    if (mode !== 'student' || !hydratedRef.current) return;
    const scenes = useStageStore.getState().scenes;
    if (!scenes.length) return;
    const pages = courseReviewPages(scenes);
    if (!readOnly) rememberCourseReview(reviewKey, pages);
    setReviewAccess({ scope: reviewScope, pages, unlocked: true });
    setReviewSidebarCollapsed(false);
  }, [mode, readOnly, reviewKey, reviewScope]);
  const trackingEnabled = !readOnly && !standalone && shouldTrackStudentLearning(mode) && Boolean(courseId && studentId);
  const progressScope = `progress:${courseId}:${studentId}:${classroomId}`;
  const enqueueProgress = useCallback((currentSceneIndex: number, totalScenes: number, completedScenes: string[], quizScore?: number) => {
    const requestId = browserRandomUUID();
    const tracker = playbackRef.current;
    enqueueLearningWrite(progressScope, {
      requestId, courseId, studentId, studentName, classroomId, currentSceneIndex, totalScenes, completedScenes,
      completionModelVersion: AI_PROGRESS_COMPLETION_MODEL_VERSION,
      ...(tracker?.hasChanges ? { playbackCoverage: tracker.changes() } : {}),
      ...(quizScore !== undefined ? { quizScore } : {}),
    }, requestId);
    tracker?.markQueued();
    draftRef.current?.clearQueued();
  }, [courseId, studentId, studentName, classroomId, progressScope]);
  const flushProgress = useCallback(async () => {
    if (!trackingEnabled) return;
    await drainLearningWrites<ProgressEntry & { requestId?: string; studentId: string }>(progressScope, async (body, entryId) => {
      const response = await boundedFetch('/api/openmaic/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OpenPBL-Role': 'student' },
        body: JSON.stringify({ ...body, requestId: body.requestId ?? entryId }),
        keepalive: true,
      });
      if (!response.ok) throw Object.assign(
        new Error(`学习进度尚未同步（HTTP ${response.status}），恢复连接后将自动重试。`),
        { status: response.status, retryAfterMs: Math.max(0, classroomRetryAt(response) - Date.now()) },
      );
      const receipt = await response.json().catch(() => null);
      const saved = receipt?.data?.progress;
      if (response.status !== 200 || receipt?.success !== true
        || saved?.studentId !== body.studentId || saved?.classroomId !== body.classroomId
        || !Array.isArray(saved?.completedScenes)
        || body.completedScenes?.some(id => !saved.completedScenes.includes(id))
        || !coversPlayback(body.playbackCoverage, saved.playbackCoverage)) {
        throw Object.assign(new Error('学习进度尚未收到有效保存回执，将自动重试。'), { retryable: true });
      }
      window.dispatchEvent(new CustomEvent('openpbl:learning-progress-saved', {
        detail: { courseId, studentId, progressScope, saved },
      }));
    });
  }, [courseId, progressScope, studentId, trackingEnabled]);

  // A previous player may still own the shared drain after quick re-entry.
  // Deliver its verified receipt to the current player for this exact scope.
  useEffect(() => {
    if (!trackingEnabled) return;
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ progressScope: string; saved: ProgressEntry }>).detail;
      const tracker = playbackRef.current;
      if (!tracker || detail?.progressScope !== progressScope) return;
      const saved = detail.saved;
      const acknowledged = saved.completedScenes;
      tracker.restore(saved.playbackCoverage);
      for (const id of acknowledged) completedRef.current.add(id);
      const percentages = tracker.percentages(completedRef.current);
      setLearningCompletion(current => {
        if (current?.scope !== progressScope || (!saved.playbackCoverage
          && acknowledged.every(id => current.savedSceneIds.has(id)))) return current;
        return {
          ...current,
          playbackPercentByScene: percentages,
          savedSceneIds: new Set([...current.savedSceneIds, ...acknowledged]),
          completedSceneIds: new Set([...current.completedSceneIds, ...acknowledged]),
        };
      });
    };
    window.addEventListener('openpbl:learning-progress-saved', onSaved);
    return () => window.removeEventListener('openpbl:learning-progress-saved', onSaved);
  }, [progressScope, trackingEnabled]);
  const prefetchClassroomKey = prefetchClassroomIds.join('|');

  useEffect(() => {
    if (variant !== 'embedded') return;
    // The fullscreen control already prioritizes the scene canvas. Apply the
    // same default to the in-course player instead of restoring a previously
    // expanded sidebar/chat layout that can squeeze interactive scenes into a
    // narrow viewport. Students can still reopen the chat panel from the canvas.
    useSettingsStore.setState({
      sidebarCollapsed: true,
      chatAreaCollapsed: true,
    });
  }, [variant]);

  const flushTelemetry = useCallback(async (coalesce = false) => {
    if (actionTelemetryTimerRef.current !== null) {
      clearTimeout(actionTelemetryTimerRef.current);
      actionTelemetryTimerRef.current = null;
    }
    if (reviewTelemetryTimerRef.current !== null) {
      clearTimeout(reviewTelemetryTimerRef.current);
      reviewTelemetryTimerRef.current = null;
    }
    if (!trackingEnabled || !courseId || !studentId) return;
    // Update the shared sender even while a previous batch is in flight. In
    // particular, pagehide/completion must wake a pending review batch now.
    const flight = coalesce
      ? flushLearningEvents(courseId, studentId, { coalesce: true })
      : flushLearningEvents(courseId, studentId);
    if (telemetryFlushingRef.current) {
      void flight.catch(() => undefined); // The owner reports this shared flight.
      return;
    }
    telemetryFlushingRef.current = true;
    try {
      await flight;
      if (telemetryFailureCountRef.current >= 3) {
        toast.success('学习记录同步已恢复', {
          id: `learning-events-sync-${courseId}-${studentId}`,
        });
      }
      telemetryFailureCountRef.current = 0;
    } catch (error) {
      telemetryFailureCountRef.current += 1;
      log.error('Learning event synchronization failed:', error);
      if (telemetryFailureCountRef.current === 3) {
        toast.error('学习记录同步中断', {
          id: `learning-events-sync-${courseId}-${studentId}`,
          description: error instanceof Error ? error.message : '服务器连接异常，正在自动重试。',
        });
      }
    } finally {
      telemetryFlushingRef.current = false;
    }
  }, [courseId, studentId, trackingEnabled]);

  const flushPageTelemetry = useCallback(() => {
    const access = reviewAccessRef.current;
    if (access?.scope !== reviewScope || !access.unlocked) {
      void flushTelemetry();
      return;
    }
    // Every event is already durably queued. Combine rapid review selections
    // into one send without changing facts, timestamps or the heartbeat rate.
    // A fixed deadline prevents continuous navigation from postponing writes.
    if (reviewTelemetryTimerRef.current === null) {
      reviewTelemetryTimerRef.current = setTimeout(() => {
        reviewTelemetryTimerRef.current = null;
        void flushTelemetry(true);
      }, 500);
    }
  }, [flushTelemetry, reviewScope]);

  const flushScheduledTelemetry = useCallback(() => {
    const access = reviewAccessRef.current;
    return flushTelemetry(access?.scope === reviewScope && access.unlocked);
  }, [flushTelemetry, reviewScope]);

  const queueTelemetry = useCallback((
    type: LearningEventType,
    sceneId?: string | null,
    patch: Partial<Pick<LearningEvent, 'durationMs' | 'visible' | 'progressMarker' | 'metadata'>> = {},
  ) => {
    if (!trackingEnabled || !courseId || !studentId) return;
    const scenes = useStageStore.getState().scenes;
    const sceneIndex = scenes.findIndex((item) => item.id === sceneId);
    const scene = sceneIndex >= 0 ? scenes[sceneIndex] : undefined;
    const measuredTtsDurationSec = sceneId ? ttsDurationBySceneRef.current.get(sceneId) : undefined;
    const event = createLearningEvent(type, {
      courseId,
      studentId,
      stageKey: 'ai-learning',
      ...patch,
      ...(sceneId ? { sceneId } : {}),
      ...(expectedDurationSec(scene) ? { expectedDurationSec: expectedDurationSec(scene) } : {}),
      ...(measuredTtsDurationSec ? { ttsDurationSec: measuredTtsDurationSec } : {}),
      ...(scene?.timingPlan?.studentActivitySec
        ? { plannedStudentActivitySec: scene.timingPlan.studentActivitySec }
        : {}),
      ...(scene ? {
        content: {
          stageLabel: scene.stageLabel ?? '知识讲授',
          sceneTitle: scene.title,
          sceneIndex: sceneIndex + 1,
          sceneType: scene.type,
          activityId: scene.parentActivityId ?? scene.activityId,
          knowledgePointIds: scene.knowledgePointIds ?? [],
        },
        metadata: {
          sceneTitle: scene.title,
          sceneIndex: sceneIndex + 1,
          ...(patch.metadata ?? {}),
        },
      } : {}),
    });
    try {
      enqueueLearningEvent(event);
    } catch {
      toast.error('浏览器无法暂存学习记录', { id: 'learning-storage-error', description: '请保持本页面打开并联系教师，避免刷新后丢失未同步记录。' });
    }
  }, [courseId, studentId, trackingEnabled]);

  const recordLearningAction = useCallback<LearningActionRecorder>((type, sceneId, metadata) => {
    if (!hydratedRef.current || !sceneId || useStageStore.getState().currentSceneId !== sceneId) return;
    queueTelemetry(type, sceneId, { metadata });
    if (type === 'interaction-result' || type === 'quiz-evidence' && metadata.kind !== 'answer-change') {
      void flushTelemetry();
    } else if (actionTelemetryTimerRef.current === null) {
      // Retain each original action immediately; a fixed deadline batches
      // transfer without postponing it while a learner keeps editing.
      actionTelemetryTimerRef.current = setTimeout(() => {
        actionTelemetryTimerRef.current = null;
        void flushTelemetry();
      }, 5_000);
    }
  }, [flushTelemetry, queueTelemetry]);

  const loadClassroom = useCallback(async () => {
    if (loadRecoveryRef.current.retryAt > Date.now()) return;
    classroomLoadControllerRef.current?.abort();
    const loadController = new AbortController();
    classroomLoadControllerRef.current = loadController;
    loadRecoveryRef.current.recoverable = false;
    setLoadedCacheScope(null);
    loadedClassroomResponseRef.current = null;
    setState('loading');
    setErrorMsg(undefined);
    setLoadingMessage('正在加载知识讲授课堂...');
    try {
      // These independent reads share cancellation, but progress must still be
      // restored before mounting the player. Handle rejection immediately so a
      // slow classroom body cannot leave an unhandled progress failure.
      const firstClassroomRead = (async () => {
        const url = `/api/openmaic/classroom?id=${encodeURIComponent(classroomId)}`;
        const record = mode === 'student' && !standalone && courseId && studentId
          ? { courseId, studentId, classroomId, confirmation: cacheAccessRef.current.confirmation, url,
            etag: undefined as string | undefined, response: undefined as Response | undefined } : null;
        loadedClassroomResponseRef.current = record;
        let release: () => void = () => undefined;
        let authorizedScope: ClassroomResourceCacheScope | undefined;
        try {
          if (mode === 'student' && !standalone && courseId && studentId) {
            // Give an already prepared learner a bounded fresh authorization
            // round trip before looking locally. A first cold entry retains its
            // original short total budget rather than waiting for preparation.
            const deadline = performance.now() + 200;
            const access = cacheAccessRef.current;
            const hasPreparedScope = access.scope?.studentId === studentId && access.scope.courseId === courseId
              && access.scope.classroomId === classroomId && isClassroomResourceCacheActive(url, access.scope);
            const failedCache = hasPreparedScope && !isClassroomResourceCacheUsable(url, access.scope!);
            let scope = failedCache ? null : access.scope;
            if (!failedCache && access.getScope) scope = await access.getScope(hasPreparedScope ? 2_000 : 200, loadController.signal, true).catch(() => null);
            if (loadController.signal.aborted) throw loadController.signal.reason ?? new DOMException('Aborted', 'AbortError');
            if (scope?.studentId === studentId && scope.courseId === courseId && scope.classroomId === classroomId) {
              authorizedScope = scope;
              setLoadedCacheScope(scope);
              release = acquireClassroomForeground(url, scope);
              const remaining = hasPreparedScope ? 200 : Math.max(0, deadline - performance.now());
              const blob = remaining > 0 ? await readCachedClassroomResource(url, {
                scope, signal: loadController.signal, timeoutMs: remaining,
              }).catch(() => undefined) : undefined;
              if (blob) {
                try {
                  const cached = JSON.parse(await blob.text()) as { success?: boolean; classroom?: ClassroomPayload };
                  if (!cached.success || !cached.classroom?.stage || !Array.isArray(cached.classroom.scenes)
                    || cached.classroom.scenes.some(scene => !scene || typeof scene.id !== 'string')) {
                    throw new Error('Invalid cached classroom');
                  }
                  return Response.json(cached);
                } catch {
                  // A storage hit is not proof of usable teaching content.
                  // Retry the normal authorized endpoint in this same entry
                  // attempt instead of leaving the learner on an error screen.
                  invalidateClassroomResource(url, scope);
                  setLoadedCacheScope(null);
                  authorizedScope = undefined;
                }
              }
            }
          }
          const response = await readClassroomResource(url, { cache: 'no-cache', signal: loadController.signal });
          if (record && loadedClassroomResponseRef.current === record && response.ok) {
            record.etag = response.headers.get('ETag') ?? undefined;
            if (authorizedScope && (!record.etag || !matchesClassroomResourceVersion(authorizedScope, url, record.etag))) {
              setLoadedCacheScope(null);
              authorizedScope = undefined;
            }
            if (!authorizedScope && record.etag) record.response = response.clone();
          }
          if (authorizedScope && response.ok) {
            // Foreground already obtained the whole JSON body. Retain an exact
            // validated clone without delaying parsing/progress restoration or
            // letting the background queue download this same body again.
            const afterRetention = release;
            release = () => undefined;
            void retainCachedClassroomResource(url, response.clone(), authorizedScope)
              .catch(() => undefined).finally(afterRetention);
          }
          return response;
        } finally { release(); }
      })();
      // A POST from the previous mount can finish while the classroom loads.
      // Keep its snapshot even if this GET predates the commit and the queue
      // entry has already been acknowledged by the time hydration finishes.
      const beforeRead = trackingEnabled ? readLearningWrites<ProgressEntry>(progressScope) : [];
      const progressRead = !standalone && mode === 'student' && courseId && studentId
        ? readClassroomResource(
          `/api/openmaic/progress?courseId=${encodeURIComponent(courseId)}&studentId=${encodeURIComponent(studentId)}${trackingEnabled ? '&recoverExploration=1' : ''}`,
          { cache: 'no-store', signal: loadController.signal, headers: { 'X-OpenPBL-Role': 'student' } },
        ).then((response) => ({ response }), (error: unknown) => ({ error }))
        : undefined;
      // 1. 拉取课堂
      let classroom: ClassroomPayload | undefined;
      for (let attempt = 0; attempt < (requirePreparedAudio ? 100 : 1); attempt += 1) {
        const res = await (attempt === 0 ? firstClassroomRead : readClassroomResource(
          `/api/openmaic/classroom?id=${encodeURIComponent(classroomId)}`,
          { cache: 'no-cache', signal: loadController.signal },
        ));
        if (!res.ok) {
          throw new ClassroomLoadError(res.status === 404 ? '知识讲授课堂不存在或已被移除' : `加载失败（HTTP ${res.status}）`,
            transientReadStatuses.has(res.status), classroomRetryAt(res));
        }
        const json = (await res.json()) as { success: boolean; classroom?: ClassroomPayload };
        if (!json.success || !json.classroom) throw new Error('知识讲授课堂内容为空');
        classroom = json.classroom;
        if (!requirePreparedAudio || isClassroomAudioPrepared(classroom)) break;
        if (classroom.assetGeneration?.status === 'partial-failure') {
          const ttsFailure = classroom.assetGeneration.failures?.find((failure) => failure.type === 'tts');
          throw new Error(ttsFailure?.error || '微课讲解音频生成失败，请重新制作');
        }
        if (classroom.assetGeneration?.status === 'completed') {
          throw new Error('微课讲解音频不完整，请重新制作');
        }
        setLoadingMessage('知知正在准备微课讲解音频...');
        await waitForClassroomPoll(3_000, loadController.signal);
      }
      if (!classroom || (requirePreparedAudio && !isClassroomAudioPrepared(classroom))) {
        throw new Error('微课讲解音频准备超时，请稍后重试');
      }
      setPreviewStatus(classroom.generationPreview);
      const { stage, scenes } = classroom;
      if (!Array.isArray(scenes) || scenes.length === 0) {
        setErrorMsg('知识讲授课堂未包含任何页面');
        setState('error');
        return;
      }

      const studentScenes = standalone ? scenes : selectStudentLearningScenes(scenes);
      if (studentScenes.length === 0) {
        setErrorMsg('知识讲授课堂中没有可供学生学习的页面');
        setState('error');
        return;
      }

      // 2. 拉取已有进度（用于恢复 currentSceneIndex）
      let restoredIndex = 0;
      let tracker = trackingEnabled ? new PlaybackTracker(studentScenes) : null;
      let restoredCompleted: string[] = [];
      let recoveredCompleted: string[] = [];
      let serverCompletedIds = new Set<string>();
      let serverCompleted = false;
      const previewCursor = teacherPreviewCursorRef.current;
      if (mode === 'teacher-preview' && courseId && previewCursor?.courseId === courseId) {
        restoredIndex = Math.max(0, studentScenes.findIndex((scene) => scene.id === previewCursor.sceneId));
      }
      if (mode === 'teacher-preview' && requestedPreviewSceneRef.current) {
        const requestedIndex = studentScenes.findIndex((scene) => scene.id === requestedPreviewSceneRef.current
          || scene.outlineId === requestedPreviewSceneRef.current);
        if (requestedIndex >= 0) restoredIndex = requestedIndex;
      }
      if (!standalone && mode === 'student' && courseId && studentId) {
        try {
          const result = await progressRead!;
          if ('error' in result) throw result.error;
          const progRes = result.response;
          if (!progRes.ok) {
            throw new ClassroomLoadError(`学习进度恢复失败（HTTP ${progRes.status}）`,
              transientReadStatuses.has(progRes.status), classroomRetryAt(progRes));
          }
          const progJson = (await progRes.json()) as ProgressResponse;
          const entry = progJson.data?.progress?.[studentId];
          if (entry?.classroomId === classroomId && isReliableAiProgress(entry)) {
            restoredIndex = Math.min(
              entry.currentSceneIndex ?? 0,
              Math.max(0, studentScenes.length - 1),
            );
            // Historical review may display the saved snapshot, never record a new one.
            tracker ??= new PlaybackTracker(studentScenes);
            tracker.restore(entry.playbackCoverage);
            restoredCompleted = entry.completedScenes ?? [];
            serverCompletedIds = new Set(restoredCompleted);
            serverCompleted = studentScenes.every(scene => serverCompletedIds.has(scene.id));
            recoveredCompleted = progJson.data?.recoveredCompletedScenes ?? [];
          }
        } catch (error) {
          if (
            loadController.signal.aborted
            || (error instanceof DOMException && error.name === 'AbortError')
          ) {
            throw error;
          }
          throw error instanceof Error ? error : new Error('学习进度恢复失败');
        }
      }
      if (loadController.signal.aborted) return;
      playbackRef.current = trackingEnabled ? tracker : null;
      if (trackingEnabled) {
        const pending = readLearningWrites<ProgressEntry>(progressScope);
        const pendingIds = new Set(pending.map(entry => entry.id));
        const acknowledged = beforeRead.filter(entry => !pendingIds.has(entry.id));
        for (const { value } of acknowledged) {
          for (const id of value.completedScenes) serverCompletedIds.add(id);
        }
        for (const { value } of [...acknowledged, ...pending]) {
          tracker?.restore(value.playbackCoverage);
          restoredCompleted = [...new Set([...restoredCompleted, ...value.completedScenes])];
          restoredIndex = Math.min(Math.max(0, value.currentSceneIndex), studentScenes.length - 1);
        }
        serverCompleted = studentScenes.every(scene => serverCompletedIds.has(scene.id));
        const recoveredIds = new Set(recoveredCompleted);
        if (tracker) {
          draftRef.current = new PlaybackDraft(progressScope);
          draftRef.current.recover(tracker);
          for (const [id, percent] of tracker.percentages(new Set(restoredCompleted))) {
            if (percent >= PLAYBACK_COMPLETION_PERCENT) recoveredIds.add(id);
          }
        }
        const missing = studentScenes.filter(scene => recoveredIds.has(scene.id) && !restoredCompleted.includes(scene.id));
        if (missing.length || tracker?.hasChanges) {
          restoredCompleted = [...restoredCompleted, ...missing.map(scene => scene.id)];
          try {
            enqueueProgress(restoredIndex, studentScenes.length, restoredCompleted);
          } catch {
            toast.error('浏览器无法暂存学习进度', { description: '请保持本页面打开。再次翻页时会重新保存。' });
          }
        }
      }
      completedRef.current = new Set(restoredCompleted);
      setLearningCompletion(tracker ? {
        scope: progressScope, mainScenes: studentScenes,
        playbackPercentByScene: tracker.percentages(completedRef.current),
        completedSceneIds: new Set(restoredCompleted), savedSceneIds: serverCompletedIds,
      } : undefined);
      lastMainSceneIdRef.current = studentScenes[restoredIndex]?.id ?? null;
      completionReportedRef.current = serverCompleted;

      // 3. hydrate useStageStore（与 OpenMAIC classroom page 一致）
      const migrated = studentScenes.map(migrateScene);
      mainSceneIdsRef.current = new Set(migrated.map((scene) => scene.id));
      insertedAdaptiveIdsRef.current.clear();
      const restoredMainSceneId = migrated[restoredIndex]?.id ?? migrated[0]?.id ?? null;
      const preparedPrerequisites = await Promise.all(
        initialPrerequisiteInsertionsRef.current.map(async (insertion) => {
          const classroom = await prefetchAdaptiveClassroom(insertion.classroomId, { signal: loadController.signal, scope: preparedReadScope });
          const preparedStudentScenes = selectStudentLearningScenes(classroom.scenes);
          return {
            insertion,
            scenes: prepareAdaptiveInsertionScenes(
              insertion.id,
              insertion.classroomId,
              preparedStudentScenes.length ? preparedStudentScenes : classroom.scenes,
            ),
          };
        }),
      );
      if (loadController.signal.aborted) return;
      const initialQueue = composeAdaptiveSceneQueue(
        migrated,
        restoredMainSceneId,
        preparedPrerequisites,
      );
      preparedPrerequisites.forEach(({ insertion }) =>
        insertedAdaptiveIdsRef.current.add(insertion.id),
      );
      const initialSceneId = initialQueue.activatedSceneId ?? restoredMainSceneId ?? undefined;
      const reviewPages = courseReviewPages(initialQueue.scenes);
      setReviewAccess({ scope: reviewScope, pages: reviewPages, unlocked: readOnly || mode === 'student'
        && (hasCourseReview(reviewKey, reviewPages) || (serverCompleted && !preparedPrerequisites.length)) });
      setReviewSidebarCollapsed(!readOnly);
      useStageStore.setState({ persistenceReadOnly: readOnly });
      useStageStore.getState().setStage(stage);
      useStageStore.setState({
        scenes: initialQueue.scenes,
        currentSceneId: initialSceneId ?? null,
        // playback 模式：学生端只读，不允许进入 Pro 编辑模式
        mode: 'playback',
        // 清空生成相关 transient 状态，避免 IndexedDB 残留触发自动生成
        outlines: [],
        generatingOutlines: [],
        generationComplete: true,
        generationStatus: 'completed',
      });
      setPreviewSceneId(initialSceneId);
      const visibleInitialScene = initialQueue.scenes.find((scene) => scene.id === initialSceneId);
      if (visibleInitialScene) onActiveSceneChange?.(visibleInitialScene);
      const initialAdaptiveScene = initialQueue.scenes.find(
        (scene) => scene.id === initialSceneId,
      ) as AdaptiveScene | undefined;
      setActiveMediaClassroomId(
        initialAdaptiveScene?.openpblAdaptiveClassroomId ?? classroomId,
      );
      if (initialQueue.activatedSceneId) setAutoplaySceneId(initialQueue.activatedSceneId);
      // Preserve the configured provider and voice. Generated classrooms carry
      // server-side audio URLs; forcing browser-native here silently replaced
      // the teacher/system voice choice whenever a segment lacked an asset.
      useSettingsStore.setState((s) => ({
        ttsEnabled: true,
        ttsMuted: false,
        ttsVolume: s.ttsVolume > 0 ? s.ttsVolume : 1,
      }));
      hydratedRef.current = true;
      ttsDurationBySceneRef.current.clear();
      if (trackingEnabled && initialSceneId) {
        seenSceneIdsRef.current.add(initialSceneId);
        sceneEnteredAtRef.current = Date.now();
        lastHeartbeatAtRef.current = Date.now();
        queueTelemetry('stage-enter', initialSceneId);
        queueTelemetry('scene-enter', initialSceneId);
        void flushTelemetry();
      }
      log.info('Stage store hydrated for classroom:', classroomId);

      loadRecoveryRef.current.attempts = 0;
      setState('ready');
    } catch (err) {
      if (
        loadController.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      log.error('Failed to load classroom:', err);
      loadRecoveryRef.current.recoverable = err instanceof TypeError
        || err instanceof ClassroomLoadError && err.recoverable;
      loadRecoveryRef.current.retryAt = err instanceof ClassroomLoadError && err.recoverable ? err.retryAt : 0;
      setErrorMsg(err instanceof Error ? err.message : '网络异常，请稍后重试');
      setLoadErrorVersion(version => version + 1);
      setState('error');
    } finally {
      loadController.abort();
      if (classroomLoadControllerRef.current === loadController) {
        classroomLoadControllerRef.current = null;
      }
    }
  }, [classroomId, courseId, enqueueProgress, flushTelemetry, mode, onActiveSceneChange, preparedReadScope, queueTelemetry, readOnly, requirePreparedAudio, standalone, studentId, trackingEnabled, progressScope, reviewKey, reviewScope]);

  const refreshGenerationPreview = useCallback(async (beforePlaybackSceneId?: string) => {
    const epoch = previewEpochRef.current;
    let request = previewRefreshRef.current;
    if (!request) {
      request = (async () => {
        const response = await boundedFetch(`/api/openmaic/classroom?id=${encodeURIComponent(classroomId)}`, { cache: 'no-cache' });
        if (!response.ok) throw new Error('课堂更新暂时无法同步，请稍后重试');
        const payload = await response.json() as { success: boolean; classroom?: ClassroomPayload };
        if (!payload.success || !payload.classroom) throw new Error('课堂更新暂时无法同步，请稍后重试');
        return payload.classroom;
      })();
      previewRefreshRef.current = request;
    }
    try {
      const classroom = await request;
      if (epoch !== previewEpochRef.current || !hydratedRef.current) return null;
      const apply = () => {
        setPreviewStatus(classroom.generationPreview);
        setPreviewSyncError(undefined);
        const current = useStageStore.getState();
        const incoming = (standalone ? classroom.scenes : selectStudentLearningScenes(classroom.scenes)).map(migrateScene);
        if (!incoming.length) return;
        const oldById = new Map(current.scenes.map((scene) => [scene.id, scene]));
        const scenes = incoming.map((scene) => {
          const old = oldById.get(scene.id);
          // Keep a playing/paused scene and its engine intact until its next start.
          if (old && ((scene.id !== beforePlaybackSceneId && scene.id === current.currentSceneId && previewPlaybackModeRef.current !== 'idle')
            || JSON.stringify(old) === JSON.stringify(scene))) return old;
          return scene;
        });
        const currentSceneId = scenes.some((scene) => scene.id === current.currentSceneId)
          ? current.currentSceneId : scenes[0].id;
        if (scenes.length !== current.scenes.length || scenes.some((scene, index) => scene !== current.scenes[index])) {
          useStageStore.setState({ scenes, currentSceneId });
        }
      };
      // The playback callback must see the rebuilt engine, not the pre-refresh one.
      if (beforePlaybackSceneId) flushSync(apply);
      else apply();
      return classroom;
    } finally {
      if (previewRefreshRef.current === request) previewRefreshRef.current = null;
    }
  }, [classroomId, standalone]);

  const preparePreviewPlayback = useCallback(async (sceneId: string) => {
    // Published student lessons already have durable media. Re-downloading the
    // whole classroom before every page makes playback depend on another HTTP
    // round-trip even though this page is ready locally.
    if (mode === 'student' && !previewStatus?.active
      && previewStatus?.scenes[sceneId]?.status === 'ready') return true;
    try {
      const classroom = await refreshGenerationPreview(sceneId);
      return classroom?.generationPreview?.scenes[sceneId]?.status === 'ready';
    } catch (error) {
      setPreviewSyncError(error instanceof Error ? error.message : '课堂更新失败，请稍后重试');
      return false;
    }
  }, [mode, previewStatus, refreshGenerationPreview]);

  useEffect(() => {
    if (state !== 'ready' || !previewStatus?.active) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const classroom = await refreshGenerationPreview();
        if (!classroom?.generationPreview?.active) return;
      } catch (error) {
        if (!disposed) setPreviewSyncError(error instanceof Error ? error.message : '课堂更新失败，正在重试');
      }
      if (!disposed) timer = setTimeout(() => { void poll(); }, 3_000);
    };
    timer = setTimeout(() => { void poll(); }, 3_000);
    return () => { disposed = true; clearTimeout(timer); };
  }, [previewStatus?.active, refreshGenerationPreview, state]);

  useEffect(() => {
    if (state !== 'ready' || !previewStatus || lastPreviewRefreshKeyRef.current === previewRefreshKey) return;
    lastPreviewRefreshKeyRef.current = previewRefreshKey;
    void refreshGenerationPreview().catch((error) => {
      setPreviewSyncError(error instanceof Error ? error.message : '课堂更新失败，请稍后重试');
    });
  }, [previewRefreshKey, previewStatus, refreshGenerationPreview, state]);

  useEffect(() => {
    if (state !== 'ready' || !previewStatus) return;
    if (mode === 'student' && !previewStatus.active
      && Object.values(previewStatus.scenes).every((scene) => scene.status === 'ready')) return;
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void refreshGenerationPreview().catch((error) => {
        setPreviewSyncError(error instanceof Error ? error.message : '课堂更新失败，请稍后重试');
      });
    };
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [mode, previewStatus, refreshGenerationPreview, state]);

  const loadPreparedClassroom = useCallback(
    (preparedClassroomId: string, signal?: AbortSignal) =>
      prefetchAdaptiveClassroom(preparedClassroomId, { signal, scope: preparedReadScope }),
    [preparedReadScope],
  );

  useEffect(() => {
    const record = loadedClassroomResponseRef.current;
    const scope = inheritedCache.scope;
    if (state !== 'ready' || mode !== 'student' || standalone || !record?.etag || !scope
      || scope.studentId !== studentId || scope.courseId !== courseId || scope.classroomId !== classroomId
      || record.studentId !== studentId || record.courseId !== courseId || record.classroomId !== classroomId
      || inheritedCache.confirmation <= record.confirmation
      || !matchesClassroomResourceVersion(scope, record.url, record.etag)) return;
    // A slow fresh manifest may finish after foreground HTTP. Enable only the
    // exact bytes already loaded, without hydrating or rebuilding playback.
    queueMicrotask(() => {
      if (loadedClassroomResponseRef.current !== record || cacheAccessRef.current.scope?.version !== scope.version
        || !matchesClassroomResourceVersion(scope, record.url, record.etag!)) return;
      setLoadedCacheScope(current => current?.version === scope.version && current.studentId === scope.studentId
        && current.courseId === scope.courseId && current.classroomId === scope.classroomId ? current : scope);
      const response = record.response;
      record.response = undefined;
      if (response) {
        const release = acquireClassroomForeground(record.url, scope);
        void retainCachedClassroomResource(record.url, response, scope).catch(() => undefined).finally(release);
      }
    });
  }, [classroomId, courseId, inheritedCache.confirmation, inheritedCache.scope, mode, standalone, state, studentId]);

  useEffect(() => {
    if (state !== 'ready' || !trackingEnabled) return;
    let controller: AbortController | undefined;
    const measureCurrentScene = () => {
      controller?.abort();
      const current = useStageStore.getState();
      const scene = current.scenes.find((item) => item.id === current.currentSceneId);
      if (!scene || ttsDurationBySceneRef.current.has(scene.id)) return;
      const measurement = new AbortController();
      controller = measurement;
      // Analytics must not request every audio track in the course at startup.
      // Measure only this page, one asset at a time, and release it on navigation.
      void measuredSceneTtsDurationSec(scene, measurement.signal).then((duration) => {
        if (!duration || measurement.signal.aborted) return;
        ttsDurationBySceneRef.current.set(scene.id, duration);
        queueTelemetry('heartbeat', scene.id, { durationMs: 0, visible: true });
        void flushTelemetry();
      });
    };
    measureCurrentScene();
    const unsubscribe = useStageStore.subscribe((current, previous) => {
      if (current.currentSceneId !== previous.currentSceneId) measureCurrentScene();
    });
    return () => { controller?.abort(); unsubscribe(); };
  }, [state, trackingEnabled, queueTelemetry, flushTelemetry]);

  useEffect(() => {
    if (state !== 'ready' || !prefetchClassroomKey) return;
    const controller = new AbortController();
    void (async () => {
      for (const preparedClassroomId of prefetchClassroomKey.split('|')) {
        if (controller.signal.aborted) break;
        try { await loadPreparedClassroom(preparedClassroomId, controller.signal); }
        catch { /* Selected resources retain their explicit retry/error path. */ }
      }
    })();
    return () => { controller.abort(); };
  }, [loadPreparedClassroom, prefetchClassroomKey, state]);

  useEffect(() => {
    if (state !== 'ready') return;
    const pending = adaptiveInsertions.filter(
      (insertion) => !insertedAdaptiveIdsRef.current.has(insertion.id),
    );
    if (!pending.length) return;
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      const prepared = await Promise.all(
        pending.map(async (insertion) => {
          const classroom = await loadPreparedClassroom(insertion.classroomId, controller.signal);
          const studentScenes = selectStudentLearningScenes(classroom.scenes);
          return {
            insertion,
            scenes: prepareAdaptiveInsertionScenes(
              insertion.id,
              insertion.classroomId,
              studentScenes.length ? studentScenes : classroom.scenes,
            ),
          };
        }),
      );
      if (cancelled) return;
      const storeState = useStageStore.getState();
      const nextQueue = composeAdaptiveSceneQueue(
        storeState.scenes,
        storeState.currentSceneId,
        prepared,
      );
      prepared.forEach(({ insertion }) =>
        insertedAdaptiveIdsRef.current.add(insertion.id),
      );
      if (nextQueue.activatedSceneId) setAutoplaySceneId(nextQueue.activatedSceneId);
      useStageStore.setState({
        scenes: nextQueue.scenes,
        currentSceneId: nextQueue.activatedSceneId ?? storeState.currentSceneId,
      });
    })().catch((error) => {
      if (cancelled || controller.signal.aborted) return;
      log.error('Failed to insert prepared adaptive classroom:', error);
      toast.error('额外学习资源加载失败', {
        id: `adaptive-resource-${courseId}-${studentId}`,
        description: error instanceof Error ? error.message : '请检查服务器连接后重试。',
      });
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [adaptiveInsertions, courseId, loadPreparedClassroom, state, studentId]);

  // 上报进度到 /api/openmaic/progress
  const reportProgress = useCallback(
    async (nextSceneId: string | null, quizScore?: number) => {
      if (!trackingEnabled || !courseId || !studentId || !classroomId) return;
      // 取当前 store 的 scenes 列表
      const storeState = useStageStore.getState();
      const scenes = storeState.scenes.filter((scene) =>
        mainSceneIdsRef.current.has(scene.id),
      );
      if (scenes.length === 0) return;

      const directIndex = scenes.findIndex(scene => scene.id === nextSceneId);
      if (directIndex >= 0) lastMainSceneIdRef.current = nextSceneId;
      const currentIdx = directIndex >= 0 ? directIndex
        : Math.max(0, scenes.findIndex(scene => scene.id === lastMainSceneIdRef.current));
      const completedScenes = Array.from(completedRef.current).filter((id) =>
        mainSceneIdsRef.current.has(id),
      );
      const isAllComplete = completedScenes.length >= scenes.length;

      // 已上报过完成且状态未变化则跳过
      const tracker = playbackRef.current;
      if (isAllComplete && completionReportedRef.current && !tracker?.hasChanges) return;
      if (tracker?.hasChanges) {
        const percentages = tracker.percentages(completedRef.current);
        setLearningCompletion(current => current?.scope === progressScope
          ? { ...current, playbackPercentByScene: percentages } : current);
      }

      try {
        enqueueProgress(currentIdx, scenes.length, completedScenes, quizScore);
        await flushProgress();
        if (tracker === playbackRef.current && isAllComplete) completionReportedRef.current = true;
      } catch (error) {
        log.error('AI learning progress synchronization failed:', error);
        toast.error('学习进度尚未同步', {
          id: `ai-progress-sync-${courseId}-${studentId}`,
          description: error instanceof Error ? error.message : '请保持本页面打开，恢复连接后将自动重试。',
        });
      }
    },
    [courseId, studentId, classroomId, trackingEnabled, enqueueProgress, flushProgress, progressScope],
  );

  const settleScene = useCallback(
    (
      scene: Scene,
      storeScenes: Scene[],
      options: { requireSubmittedAssessment?: boolean } = {},
    ): boolean => {
      if (readOnly || completedRef.current.has(scene.id)) return false;
      const quizScore = quizScoreForScene(scene);
      if (options.requireSubmittedAssessment && quizScore === undefined) return false;

      completedRef.current.add(scene.id);
      if (mainSceneIdsRef.current.has(scene.id)) {
        setLearningCompletion(current => current ? {
          ...current, completedSceneIds: new Set([...current.completedSceneIds, scene.id]),
        } : current);
      }
      void reportProgress(scene.id, quizScore);
      queueTelemetry('scene-complete', scene.id, { progressMarker: 'completed' });
      const completedMainSceneCount = Array.from(completedRef.current).filter((id) =>
        mainSceneIdsRef.current.has(id),
      ).length;
      if (completedMainSceneCount >= mainSceneIdsRef.current.size) {
        queueTelemetry('stage-goal-complete', null, { progressMarker: 'completed' });
      }
      void flushTelemetry();
      onSceneComplete?.({
        scene,
        quizScore,
        completedSceneCount: completedRef.current.size,
        totalSceneCount: storeScenes.length,
      });
      return true;
    },
    [flushTelemetry, onSceneComplete, queueTelemetry, readOnly, reportProgress],
  );

  const savePartialPlayback = useCallback(() => {
    if (!hydratedRef.current) return;
    playbackCaptureRef.current?.();
    if (playbackRef.current?.hasChanges) {
      void reportProgress(useStageStore.getState().currentSceneId);
    }
  }, [reportProgress]);

  useEffect(() => {
    if (!trackingEnabled || state !== 'ready') return;
    return registerStudentPlaybackExit(async () => {
      playbackCaptureRef.current?.(true);
      savePartialPlayback();
      await Promise.allSettled([flushProgress(), flushTelemetry()]);
    });
  }, [flushProgress, flushTelemetry, savePartialPlayback, state, trackingEnabled]);

  const handleSpeechRange = useCallback<RecordSpeechRange>((sceneId, index, from, to) => {
    const tracker = playbackRef.current;
    const store = useStageStore.getState();
    if (!tracker || !hydratedRef.current
      || (store.currentSceneId !== sceneId && leavingSceneRef.current !== sceneId)) return;
    // Earlier releases recorded only the completion flag. Replaying a few
    // seconds must not replace that historical credit with a tiny percentage.
    if (completedRef.current.has(sceneId) && !tracker.hasCoverage(sceneId)) return;
    const percent = tracker.record(sceneId, index, from, to);
    if (percent === undefined) return;
    draftRef.current?.checkpoint(tracker);
    if (percent < PLAYBACK_COMPLETION_PERCENT || completedRef.current.has(sceneId)) return;
    const scene = store.scenes.find(item => item.id === sceneId);
    // Credit now. Only the engine's natural end can auto-advance the page.
    if (scene) settleScene(scene, store.scenes);
  }, [settleScene]);

  const handlePlaybackStateChange = useCallback(
    (playbackState: Omit<PlaybackSyncState, 'version'>) => {
      previewPlaybackModeRef.current = playbackState.engineMode;
      if (playbackState.engineMode === 'paused') savePartialPlayback();
      if (playbackState.engineMode === 'playing' && adaptiveReturnTimerRef.current !== null) {
        clearTimeout(adaptiveReturnTimerRef.current);
        adaptiveReturnTimerRef.current = null;
      }
    },
    [savePartialPlayback],
  );

  const handleLearningSceneComplete = useCallback(
    (sceneId: string) => {
      if (mode !== 'student' || readOnly || !hydratedRef.current) return;
      const storeState = useStageStore.getState();
      if (storeState.currentSceneId !== sceneId) return;
      const scene = storeState.scenes.find(item => item.id === sceneId);
      if (!scene) return;
      // Seeking to the last sentence can exhaust the cursor with large gaps.
      if (playbackRef.current?.tracks(sceneId)) {
        savePartialPlayback();
        return;
      }
      if (scene.type === 'quiz' && !isPlaybackActivityComplete({ sceneId: scene.id, purpose: 'quiz' })) return;
      if (!settleScene(scene, storeState.scenes)) return;
      const adaptiveScene = scene as AdaptiveScene;
      if (adaptiveScene.openpblAdaptiveLastScene) {
        const sceneIndex = storeState.scenes.findIndex((item) => item.id === scene.id);
        const nextScene = adaptiveScene.openpblAdaptiveReturnSceneId
          ? storeState.scenes.find((item) => item.id === adaptiveScene.openpblAdaptiveReturnSceneId)
          : storeState.scenes[sceneIndex + 1];
        if (nextScene) {
          if (adaptiveReturnTimerRef.current !== null) clearTimeout(adaptiveReturnTimerRef.current);
          adaptiveReturnTimerRef.current = setTimeout(() => {
            adaptiveReturnTimerRef.current = null;
            if (sceneAdvanceBlockersRef.current.size > 0) return;
            if (useStageStore.getState().currentSceneId !== scene.id) return;
            setAutoplaySceneId(nextScene.id);
            useStageStore.getState().setCurrentSceneId(nextScene.id);
          }, sceneAutoAdvanceDelayMs(scene));
        }
      }
    },
    [mode, readOnly, settleScene, savePartialPlayback],
  );

  useEffect(() => () => {
    if (adaptiveReturnTimerRef.current !== null) clearTimeout(adaptiveReturnTimerRef.current);
  }, []);

  useEffect(() => {
    const onBlock = (event: Event) => {
      const detail = (event as CustomEvent<PlaybackModalBlockDetail>).detail;
      if (!detail || !['lecture-chat', 'learning-display'].includes(detail.source)) return;
      if (detail.blocked) sceneAdvanceBlockersRef.current.add(detail.source);
      else sceneAdvanceBlockersRef.current.delete(detail.source);
      if (detail.blocked && adaptiveReturnTimerRef.current !== null) {
        clearTimeout(adaptiveReturnTimerRef.current);
        adaptiveReturnTimerRef.current = null;
      }
    };
    window.addEventListener(PLAYBACK_MODAL_BLOCK_EVENT, onBlock);
    const displayBlock = readPlaybackModalBlock('learning-display');
    if (displayBlock) onBlock(new CustomEvent(PLAYBACK_MODAL_BLOCK_EVENT, { detail: displayBlock }));
    return () => window.removeEventListener(PLAYBACK_MODAL_BLOCK_EVENT, onBlock);
  }, []);

  // 订阅 useStageStore 的 currentSceneId 变化
  useEffect(() => {
    if (state !== 'ready') return;
    if (unsubscribeRef.current) return; // 避免重复订阅

    let prevSceneId = useStageStore.getState().currentSceneId;
    unsubscribeRef.current = useStageStore.subscribe((current, previous) => {
      if (!hydratedRef.current) return;
      if (current.scenes !== previous.scenes) {
        const pages = courseReviewPages(current.scenes);
        setReviewAccess((access) => access?.scope === reviewScope && access.pages === pages ? access
          : { scope: reviewScope, pages, unlocked: readOnly || hasCourseReview(reviewKey, pages) });
      }
      if (current.currentSceneId === prevSceneId) return;
      if (adaptiveReturnTimerRef.current !== null) {
        clearTimeout(adaptiveReturnTimerRef.current);
        adaptiveReturnTimerRef.current = null;
      }
      prevSceneId = current.currentSceneId;
      setPreviewSceneId(current.currentSceneId ?? undefined);
      if (
        previous.currentSceneId &&
        previous.currentSceneId !== current.currentSceneId
      ) {
        const previousScene = previous.scenes.find(
          (scene) => scene.id === previous.currentSceneId,
        );
        if (previousScene && playbackRef.current?.tracks(previousScene.id)) {
          // The store has already advanced. Accept the old engine only for
          // this synchronous sample, never for a delayed playback callback.
          leavingSceneRef.current = previousScene.id;
          try { playbackCaptureRef.current?.(); }
          finally { leavingSceneRef.current = null; }
        } else if (previousScene) {
          settleScene(previousScene, previous.scenes, {
            requireSubmittedAssessment: true,
          });
        }
        queueTelemetry('scene-leave', previous.currentSceneId, {
          durationMs: Math.max(0, Date.now() - (sceneEnteredAtRef.current ?? Date.now())),
          visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
        });
      }
      if (current.currentSceneId) {
        const currentScene = current.scenes.find(
          (scene) => scene.id === current.currentSceneId,
        ) as AdaptiveScene | undefined;
        if (currentScene) onActiveSceneChange?.(currentScene);
        setActiveMediaClassroomId(
          currentScene?.openpblAdaptiveClassroomId ?? classroomId,
        );
        if (seenSceneIdsRef.current.has(current.currentSceneId)) {
          queueTelemetry('scene-replay', current.currentSceneId);
        }
        seenSceneIdsRef.current.add(current.currentSceneId);
        sceneEnteredAtRef.current = Date.now();
        lastHeartbeatAtRef.current = Date.now();
        queueTelemetry('scene-enter', current.currentSceneId);
        flushPageTelemetry();
      }
      void reportProgress(current.currentSceneId);
    });
    return () => {
      if (unsubscribeRef.current) {
        unsubscribeRef.current();
        unsubscribeRef.current = null;
      }
    };
  }, [classroomId, flushPageTelemetry, onActiveSceneChange, queueTelemetry, readOnly, reportProgress, settleScene, state, reviewKey, reviewScope]);

  useEffect(() => {
    if (mode !== 'teacher-preview' || state !== 'ready' || !requestedInitialSceneId) return;
    const current = useStageStore.getState();
    const requested = current.scenes.find((scene) => scene.id === requestedInitialSceneId
      || scene.outlineId === requestedInitialSceneId);
    if (requested && current.currentSceneId !== requested.id) current.setCurrentSceneId(requested.id);
  }, [mode, requestedInitialSceneId, state]);

  useEffect(() => {
    if (state !== 'ready' || !trackingEnabled) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      const currentSceneId = useStageStore.getState().currentSceneId;
      queueTelemetry('heartbeat', currentSceneId, {
        durationMs: Math.max(0, now - (lastHeartbeatAtRef.current ?? now)),
        visible: true,
      });
      lastHeartbeatAtRef.current = now;
      void flushScheduledTelemetry();
    }, 10_000);
    const handleVisibility = () => {
      lastHeartbeatAtRef.current = Date.now();
      if (document.visibilityState === 'hidden') {
        savePartialPlayback();
        void flushTelemetry();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [flushScheduledTelemetry, flushTelemetry, queueTelemetry, savePartialPlayback, state, trackingEnabled]);

  useEffect(() => {
    if (!trackingEnabled || state !== 'ready') return;
    const replay = (event?: Event) => {
      if (!event || event.type === 'pagehide') savePartialPlayback();
      if (event?.type === 'pagehide') void flushTelemetry();
      else void flushScheduledTelemetry();
      void flushProgress().catch((error) => {
        log.error('Pending learning progress retry failed:', error);
      });
    };
    replay();
    const timer = window.setInterval(replay, 10_000);
    window.addEventListener('online', replay);
    window.addEventListener('focus', replay);
    window.addEventListener('pagehide', replay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', replay);
      window.removeEventListener('focus', replay);
      window.removeEventListener('pagehide', replay);
    };
  }, [flushProgress, flushScheduledTelemetry, flushTelemetry, savePartialPlayback, state, trackingEnabled]);

  // 初次加载
  useEffect(() => {
    let disposed = false;
    loadRecoveryRef.current = { recoverable: false, attempts: 0, retryAt: 0 };
    queueMicrotask(() => {
      if (!disposed) void loadClassroom();
    });
    // 组件卸载时清空 store，避免跨课堂污染
    return () => {
      disposed = true;
      classroomLoadControllerRef.current?.abort();
      loadedClassroomResponseRef.current = null;
      previewEpochRef.current += 1;
      previewRefreshRef.current = null;
      const currentSceneId = useStageStore.getState().currentSceneId;
      if (mode === 'teacher-preview' && courseId && currentSceneId) {
        teacherPreviewCursorRef.current = { courseId, sceneId: currentSceneId };
      }
      if (hydratedRef.current) queueTelemetry('stage-exit', currentSceneId, { metadata: { source: 'component-unmount' } });
      queueTelemetry('scene-leave', currentSceneId, {
        durationMs: Math.max(0, Date.now() - (sceneEnteredAtRef.current ?? Date.now())),
        visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      });
      void flushTelemetry();
      savePartialPlayback();
      hydratedRef.current = false;
      playbackRef.current = null;
      draftRef.current = null;
      useStageStore.getState().clearStore();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classroomId, courseId, mode, readOnly, flushTelemetry, queueTelemetry]);

  useEffect(() => {
    if (state !== 'error' || !loadRecoveryRef.current.recoverable) return;
    const retry = (event?: Event) => {
      if (document.visibilityState === 'hidden'
        || classroomLoadControllerRef.current || loadRecoveryRef.current.retryAt > Date.now()) return;
      if (event) loadRecoveryRef.current.attempts = 0;
      else if (loadRecoveryRef.current.attempts >= 3) return;
      loadRecoveryRef.current.attempts += 1;
      void loadClassroom();
    };
    // OS internet detection may report offline while the campus server is
    // reachable. Only actual same-origin requests determine recovery here.
    // Bound and jitter background retries; a later reconnect/focus opens a new
    // recovery window. Authorization and missing-content failures never enter it.
    const timer = loadRecoveryRef.current.attempts < 3
      ? window.setTimeout(retry, Math.max(1_500 * 2 ** loadRecoveryRef.current.attempts,
        loadRecoveryRef.current.retryAt - Date.now()) + Math.random() * 500)
      : undefined;
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [loadClassroom, loadErrorVersion, state]);

  const activePreviewMedia = previewSceneId ? previewStatus?.scenes[previewSceneId] : undefined;
  const mediaLabel = activePreviewMedia?.phase === 'alignment' ? '教学动作对齐' : '音频生成';
  const previewMessage = previewSyncError ?? (activePreviewMedia?.status === 'preparing'
    ? activePreviewMedia.phase === 'alignment'
      ? '本页教学动作正在与音频对齐，可先浏览页面；完成后即可播放。'
      : '本页音频准备中，可先浏览页面；准备完成后即可播放。'
    : activePreviewMedia?.status === 'failed'
      ? `本页${mediaLabel}未完成${activePreviewMedia.error ? `：${activePreviewMedia.error}` : '，请恢复生成后重试。'}`
      : undefined);

  return (
    <ThemeProvider fixedTheme={mode === 'teacher-preview' ? 'light' : undefined}>
      <I18nProvider>
        <ServerProvidersInit role={mode === 'teacher-preview' ? 'teacher' : 'student'} />
        <MediaStageProvider value={activeMediaClassroomId}>
          <StudentResourceCacheProvider value={cacheScope}>
          <div
            data-openpbl-embed
            data-stage-host-mode={mode}
            data-active-scene-id={previewSceneId}
            data-back-href={backHref}
            className={cn(
              'relative flex flex-col overflow-hidden bg-background text-foreground',
              variant === 'embedded'
                ? 'h-full min-h-0 max-h-full rounded-[8px] border border-[var(--pbl-border)]'
                : 'fixed inset-0 h-dvh',
              className,
            )}
          >

            {state === 'ready' && previewMessage && (
              <div role="status" className="shrink-0 border-b border-[var(--pbl-border)] bg-[var(--pbl-surface-soft)] px-4 py-2 text-sm text-[var(--pbl-text-muted)]">
                {previewMessage}
              </div>
            )}
            {state === 'loading' ? (
              <div className="flex flex-1 items-center justify-center">
                <div className="text-center text-muted-foreground">
                  <Loader2 className="mx-auto mb-3 h-7 w-7 animate-spin text-primary" />
                  <p className="text-sm">{loadingMessage}</p>
                </div>
              </div>
            ) : state === 'error' ? (
              <div className="flex flex-1 items-center justify-center">
                <div className="max-w-md text-center">
                  <p className="mb-4 text-sm text-destructive">{errorMsg}</p>
                  <button
                    onClick={() => { loadRecoveryRef.current.attempts = 0; void loadClassroom(); }}
                    className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
                  >
                    <RefreshCw size={16} /> 重试
                  </button>
                </div>
              </div>
            ) : (
              <InstructorIdentityProvider value={instructorIdentity}>
                <TeachingKnowledgeGraphProvider graph={knowledgeGraph} points={knowledgePoints} mindMap={courseMindMap}>
                  <TeacherPreviewLearningProvider enabled={mode === 'teacher-preview'} courseId={courseId} classroomId={classroomId}
                    teacherId={previewTeacherId ?? previewStorageId}>
                  <StudentCourseReviewContext.Provider value={readOnly}>
                  <StudentLearningCompletionContext.Provider value={learningCompletion?.scope === progressScope && mode === 'student' && !standalone ? learningCompletion : undefined}>
                  <LectureChatProvider scope={mode === 'teacher-preview' && courseId && previewTeacherId
                    ? { courseId, classroomId, studentId: `teacher-preview:${previewTeacherId}`, teacherPreview: true }
                    : mode === 'student' && !standalone && courseId && studentId ? { courseId, classroomId, studentId, readOnly } : null}>
                  <PlaybackPreparationContext.Provider value={previewStatus ? preparePreviewPlayback : undefined}>
                  <LearningActionScopeContext.Provider value={trackingEnabled ? progressScope : undefined}>
                  <LearningActionContext.Provider value={trackingEnabled ? recordLearningAction : undefined}>
                  <Stage
                    active={active}
                    autoplaySceneId={autoplaySceneId}
                    experience="student-course"
                    allowSceneDirectory={readOnly || mode === 'teacher-preview' || (reviewAccess?.scope === reviewScope && reviewAccess.unlocked)}
                    onCourseReviewStart={beginCourseReview}
                    completionSlot={mode === 'student' && !readOnly && !standalone ? completionSlot : undefined}
                    onPlaybackStateChange={handlePlaybackStateChange}
                    onSpeechRange={trackingEnabled ? handleSpeechRange : undefined}
                    playbackCaptureRef={trackingEnabled ? playbackCaptureRef : undefined}
                    onLearningSceneComplete={handleLearningSceneComplete}
                    sidebarCollapsed={mode === 'student' ? reviewSidebarCollapsed : sidebarCollapsed}
                    onSidebarCollapsedChange={mode === 'student' ? setReviewSidebarCollapsed : onSidebarCollapsedChange}
                  />
                  </LearningActionContext.Provider>
                  </LearningActionScopeContext.Provider>
                  </PlaybackPreparationContext.Provider>
                  </LectureChatProvider>
                  </StudentLearningCompletionContext.Provider>
                  </StudentCourseReviewContext.Provider>
                  </TeacherPreviewLearningProvider>
                </TeachingKnowledgeGraphProvider>
              </InstructorIdentityProvider>
            )}
          </div>
          </StudentResourceCacheProvider>
        </MediaStageProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}
