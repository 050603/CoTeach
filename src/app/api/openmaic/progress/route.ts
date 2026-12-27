import { withReadApiBoundary, readApiOptionsFor, readApiMethodNotAllowed } from "@/lib/auth/read-api-boundary";
import { timeProgress, timeProgressSync } from "@/lib/observability/progress-request-timing";
import { withHttpMetrics } from "@/lib/observability/http";
import { createHash } from "node:crypto";
// AI 课堂学习进度端点
// GET  读取 course.aiLearningProgress
// POST 更新某学生在 AI 课堂中的学习进度

import { PlatformError } from "@/lib/platform/repository";
import { type NextRequest } from 'next/server';
import {
  apiError,
  apiSuccess,
  API_ERROR_CODES,
} from '@openmaic/lib/server/api-response';
import { createLogger } from '@openmaic/lib/logger';
import { loadAiProgressContext } from '@/lib/courses/ai-progress-context';
import { resolveStudentStateScope } from '@/lib/courses/student-state-scope';
import { isDatabaseConfigured, prisma } from '@/lib/db/client';
import type { StudentAiProgress } from '@/lib/session/types';
import { persistStudentAiProgress } from '@/lib/courses/ai-progress-service';
import { coalesceProgressWrite, progressBodyFingerprint } from '@/lib/courses/progress-inflight';
import { readReadonlyClassroom } from '@openmaic/lib/server/classroom-response-cache';
import { selectStudentLearningScenes } from '@openmaic/lib/pbl/scene-routing';
import { isPlayerManagedExploration } from '@openmaic/lib/playback/activity-continuation';
import { mergePlaybackCoverage, narrationTimeline, playbackPercent, PLAYBACK_COMPLETION_PERCENT } from '@openmaic/lib/progress/playback-coverage';
import { normalizeProgressUpdate } from '@openmaic/lib/progress/normalize-progress';
import {
  AI_PROGRESS_COMPLETION_MODEL_VERSION,
  isReliableAiProgress,
} from '@openmaic/lib/progress/completion-model';
import {
  authenticateRequest,
  requireSameOrigin,
} from '@/lib/auth/request-guards';
import { isAuthConfigured, type AuthClaims } from '@/lib/auth/session';
import { canAccessLegacyCourse } from '@/lib/platform/access';

const log = createLogger('ProgressAPI');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function canReadProgressCourse(claims: AuthClaims, courseId: string): Promise<boolean> {
  const studentScope = isDatabaseConfigured() && claims.role === 'student' && claims.sub
    ? await resolveStudentStateScope(prisma, courseId, claims.sub) : null;
  return studentScope ? studentScope.accessible : canAccessLegacyCourse(claims, courseId, 'read');
}

type ProgressRequestBody = {
  requestId?: string;
  quizScore?: unknown;
  courseId?: string;
  studentId?: string;
  studentName?: string;
  classroomId?: string;
  currentSceneIndex?: number;
  totalScenes?: number;
  completedScenes?: string[];
  playbackCoverage?: unknown;
  completionModelVersion?: number;
};

// 计算 masteryLevel：
// - not-started: index===0 且 completedScenes 为空
// - completed: 已完成全部场景
// - in-progress: 其它
function computeMasteryLevel(
  currentSceneIndex: number,
  totalScenes: number,
  completedScenes: string[],
): StudentAiProgress['masteryLevel'] {
  if (currentSceneIndex === 0 && completedScenes.length === 0) {
    return 'not-started';
  }
  const allDone = completedScenes.length >= totalScenes;
  if (allDone) {
    return 'completed';
  }
  return 'in-progress';
}

/** Recover only an explicit completion already recorded by the classroom iframe. */
async function recoverExplorationProgress(courseId: string, entry: StudentAiProgress) {
  const facts = await prisma.$queryRaw<{ sceneId: string }[]>`
    SELECT DISTINCT metadata #>> '{legacy,sceneId}' AS "sceneId"
    FROM "LearningEvent"
    WHERE "classroomInstanceId" = ${courseId} AND "userId" = ${entry.studentId}
      AND "participationId" IS NOT NULL AND "eventType" = 'interaction-result'
      AND metadata #>> '{legacy,stageKey}' = 'ai-learning'
      AND metadata #>> '{legacy,metadata,action}' = 'complete'
      AND metadata #>> '{legacy,metadata,source}' = 'iframe-runtime'
      AND NOT ((metadata #>> '{legacy,sceneId}') = ANY(${entry.completedScenes}::text[]))`;
  if (!facts.length) return [];
  const classroom = await readReadonlyClassroom(entry.classroomId);
  const recordedIds = new Set(facts.map(fact => fact.sceneId));
  return selectStudentLearningScenes(classroom?.scenes ?? [])
    .filter(scene => recordedIds.has(scene.id) && isPlayerManagedExploration(scene))
    .map(scene => scene.id);
}

async function getProgress(request: NextRequest) {
  try {
    const auth = isAuthConfigured() ? await timeProgress("progress-auth", () => authenticateRequest(request)) : null;
    if (auth && 'response' in auth) return auth.response;
    const courseId = request.nextUrl.searchParams.get('courseId');
    const studentId = request.nextUrl.searchParams.get('studentId');

    if (!courseId) {
      return apiError(
        API_ERROR_CODES.MISSING_REQUIRED_FIELD,
        400,
        'Missing required parameter: courseId',
      );
    }

    if (
      auth
      && !('response' in auth)
      && auth.claims.role === 'student'
      && auth.claims.sub !== studentId
    ) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 403, 'Progress is outside the signed-in student scope');
    }
    if (auth && !('response' in auth) && !(await timeProgress("progress-scope", () => canReadProgressCourse(auth.claims, courseId)))) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 403, 'Course is not accessible');
    }

    const course = await timeProgress("progress-context", () => loadAiProgressContext(courseId, studentId ?? undefined));
    if (!course) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 404, 'Course not found');
    }

    const progress = course.aiLearningProgress ?? {};
    const entry = studentId ? progress[studentId] : undefined;
    const classroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
    const recoveredCompletedScenes = request.nextUrl.searchParams.get('recoverExploration') === '1'
      && auth?.claims.role === 'student' && entry && entry.studentId === auth.claims.sub
      && classroomId === entry.classroomId && isReliableAiProgress(entry)
      && entry.completedScenes.length < entry.totalScenes && isDatabaseConfigured()
      ? await recoverExplorationProgress(courseId, entry).catch(error => {
          log.warn('Could not restore recorded exploration completion', error);
          return [];
        })
      : [];
    return apiSuccess({
      data: {
        progress: studentId
          ? { ...(progress[studentId] ? { [studentId]: progress[studentId] } : {}) }
          : progress,
        ...(recoveredCompletedScenes.length ? { recoveredCompletedScenes } : {}),
      },
    });
  } catch (error) {
    log.error(
      `Progress retrieval failed [courseId=${request.nextUrl.searchParams.get('courseId') ?? 'unknown'}]:`,
      error,
    );
    return apiError(
      API_ERROR_CODES.INTERNAL_ERROR,
      500,
      'Failed to retrieve progress',
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function postProgress(request: NextRequest) {
  try {
    const csrfError = timeProgressSync("progress-auth", () => requireSameOrigin(request));
    if (csrfError) return csrfError;
    const auth = isAuthConfigured() ? await timeProgress("progress-auth", () => authenticateRequest(request)) : null;
    if (auth && 'response' in auth) return auth.response;
    const body = (await request.json()) as ProgressRequestBody;
    const {
      courseId,
      studentId,
      studentName,
      classroomId,
      currentSceneIndex,
      totalScenes,
      completedScenes,
    } = body;

    if (!courseId || typeof courseId !== 'string') {
      return apiError(
        API_ERROR_CODES.MISSING_REQUIRED_FIELD,
        400,
        'Missing required field: courseId (string)',
      );
    }
    if (!studentId || typeof studentId !== 'string') {
      return apiError(
        API_ERROR_CODES.MISSING_REQUIRED_FIELD,
        400,
        'Missing required field: studentId (string)',
      );
    }
    if (
      auth
      && !('response' in auth)
      && (
        auth.claims.role !== 'student'
        || auth.claims.sub !== studentId
      )
    ) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 403, 'Progress updates require the matching student identity');
    }
    const canonicalScope = auth && isDatabaseConfigured()
      ? await timeProgress("progress-scope", () => resolveStudentStateScope(prisma, courseId, studentId, { sessionVersion: auth.claims.sv })) : null;
    if (auth && !(canonicalScope ? canonicalScope.accessible
      : await timeProgress("progress-scope", () => canAccessLegacyCourse(auth.claims, courseId, 'read')))) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 403, 'Course is locked');
    }
    if (!classroomId || typeof classroomId !== 'string') {
      return apiError(
        API_ERROR_CODES.MISSING_REQUIRED_FIELD,
        400,
        'Missing required field: classroomId (string)',
      );
    }
    if (typeof currentSceneIndex !== 'number' || typeof totalScenes !== 'number') {
      return apiError(
        API_ERROR_CODES.MISSING_REQUIRED_FIELD,
        400,
        'Missing required fields: currentSceneIndex, totalScenes (number)',
      );
    }

    if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !/^[A-Za-z0-9:_-]{1,160}$/.test(body.requestId))) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 400, 'Invalid progress requestId');
    }
    // Fixed field order hashes the original accepted body, not mutable merged state or server time.
    const fingerprint = createHash('sha256').update(JSON.stringify({ courseId, studentId, classroomId,
      currentSceneIndex, totalScenes, completedScenes, completionModelVersion: body.completionModelVersion,
      studentName, quizScore: body.quizScore, playbackCoverage: body.playbackCoverage })).digest('hex');
    const requestId = body.requestId ?? `legacy-${fingerprint}`;
    const course = await timeProgress("progress-context", () => loadAiProgressContext(courseId, studentId ?? undefined));
    if (!course) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 404, 'Course not found');
    }
    const linkedClassroomId = course.aiLearningClassroomId ?? course.content._openmaicClassroomId;
    if (!linkedClassroomId || linkedClassroomId !== classroomId) {
      return apiError(
        API_ERROR_CODES.INVALID_REQUEST,
        400,
        'Classroom does not belong to this course',
      );
    }
    if (!course.students.some((student) => student.id === studentId)) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 403, 'Student is not enrolled in this course');
    }
    const classroom = await timeProgress("progress-classroom", () => readReadonlyClassroom(classroomId));
    if (!classroom || classroom.scenes.length === 0) {
      return apiError(API_ERROR_CODES.INVALID_REQUEST, 404, 'Classroom scenes not found');
    }
    const learningScenes = selectStudentLearningScenes(classroom.scenes);
    if (!learningScenes.length) return apiError(API_ERROR_CODES.INVALID_REQUEST, 404, 'Student learning scenes not found');
    const storedProgress = course.aiLearningProgress?.[studentId];
    const currentProgress = storedProgress?.classroomId === classroomId ? storedProgress : undefined;

    const updatedEntry = timeProgressSync("progress-normalize", () => {
      const coverageIds = new Set(learningScenes.filter(scene =>
        body.playbackCoverage && Object.hasOwn(body.playbackCoverage, scene.id) && narrationTimeline(scene).size
      ).map(scene => scene.id));
      const playbackCoverage = mergePlaybackCoverage(undefined, body.playbackCoverage, coverageIds);
      const credited = Object.entries(playbackCoverage)
        .filter(([, ranges]) => playbackPercent(ranges) >= PLAYBACK_COMPLETION_PERCENT).map(([id]) => id);
      const normalized = normalizeProgressUpdate({
        validSceneIds: learningScenes.map((scene) => scene.id),
        requestedCurrentSceneIndex: currentSceneIndex,
        requestedCompletedScenes: [
          ...(Array.isArray(completedScenes) ? completedScenes.filter(id => !coverageIds.has(id)) : []),
          ...credited,
        ],
        previousCompletedScenes: isReliableAiProgress(currentProgress)
          ? currentProgress?.completedScenes ?? []
          : [],
      });
      const masteryLevel = computeMasteryLevel(
        normalized.currentSceneIndex,
        normalized.totalScenes,
        normalized.completedScenes,
      );
      const completedRuntimeIds = new Set(normalized.completedScenes);
      const completedOutlineIds = Array.from(new Set(
        learningScenes
          .filter((scene) => completedRuntimeIds.has(scene.id))
          .map((scene) => scene.outlineId?.trim() || scene.id),
      ));

      const now = new Date().toISOString();

      const updatedEntry: StudentAiProgress = {
        ...currentProgress,
        playbackCoverage: Object.keys(playbackCoverage).length ? playbackCoverage : undefined,
        classroomId,
        studentId,
        currentSceneIndex: normalized.currentSceneIndex,
        totalScenes: normalized.totalScenes,
        completedScenes: normalized.completedScenes,
        completedOutlineIds,
        completionModelVersion: AI_PROGRESS_COMPLETION_MODEL_VERSION,
        lastActiveAt: now,
        masteryLevel,
        // A player-reported quiz score is not a verified grading source.
        quizScore: undefined,
      };
      return updatedEntry;
    });
    void studentName;
    const persist = () => persistStudentAiProgress(
      courseId,
      studentId,
      updatedEntry,
      learningScenes,
      { requestId, fingerprint, sessionVersion: auth && !('response' in auth) ? auth.claims.sv : undefined },
    );
    const coalescingIdentity = auth && canonicalScope?.accessible && course.id === courseId
      && body.requestId && Number.isSafeInteger(auth.claims.sv) && auth.claims.sv >= 1
      ? { courseId, actorId: studentId, sessionVersion: auth.claims.sv, requestId,
        bodyFingerprint: progressBodyFingerprint(body) } : null;
    const savedProgress = coalescingIdentity ? await coalesceProgressWrite(coalescingIdentity, persist) : await persist();
    if (coalescingIdentity) {
      // Each waiter revalidates its own cookie/session and live enrollment.
      // Read scope deliberately permits a committed replay after class closure.
      const current = await timeProgress("progress-auth", () => authenticateRequest(request));
      if ('response' in current) return current.response;
      if (current.claims.role !== 'student' || current.claims.sub !== coalescingIdentity.actorId
        || current.claims.sv !== coalescingIdentity.sessionVersion) {
        return apiError(API_ERROR_CODES.INVALID_REQUEST, 403, 'Progress identity changed while saving');
      }
      const liveScope = await timeProgress("progress-scope", () => resolveStudentStateScope(prisma, courseId,
        coalescingIdentity.actorId, { sessionVersion: current.claims.sv }));
      if (!liveScope?.accessible) return apiError(API_ERROR_CODES.INVALID_REQUEST, 403, 'Course is no longer accessible');
    }

    return apiSuccess({ data: { progress: {
      classroomId: savedProgress.classroomId, studentId: savedProgress.studentId,
      currentSceneIndex: savedProgress.currentSceneIndex, totalScenes: savedProgress.totalScenes,
      completedScenes: savedProgress.completedScenes, completedOutlineIds: savedProgress.completedOutlineIds,
      playbackCoverage: savedProgress.playbackCoverage,
      completionModelVersion: savedProgress.completionModelVersion, masteryLevel: savedProgress.masteryLevel,
      lastActiveAt: savedProgress.lastActiveAt,
    } } });
  } catch (error) {
    if (error instanceof PlatformError) return apiError(API_ERROR_CODES.INVALID_REQUEST, error.status, error.message);
    log.error('Progress update failed:', error);
    return apiError(
      API_ERROR_CODES.INTERNAL_ERROR,
      500,
      'Failed to update progress',
      error instanceof Error ? error.message : String(error),
    );
  }
}

export const GET = withReadApiBoundary(withHttpMetrics("GET", "/api/openmaic/progress", getProgress));
export const POST = withReadApiBoundary(withHttpMetrics("POST", "/api/openmaic/progress", postProgress));

export const OPTIONS = readApiOptionsFor(["GET", "POST"]);
export const PUT = readApiMethodNotAllowed;
export const PATCH = readApiMethodNotAllowed;
export const DELETE = readApiMethodNotAllowed;
