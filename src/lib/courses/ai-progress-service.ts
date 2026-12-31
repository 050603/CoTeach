import { mergePlaybackCoverage, playbackPercent, PLAYBACK_COMPLETION_PERCENT } from "@openmaic/lib/progress/playback-coverage";
import { prisma } from "@/lib/db/client";
import { timeProgress, timeProgressSync } from "@/lib/observability/progress-request-timing";
import { PlatformError } from "@/lib/platform/repository";
import { createHash, randomUUID } from "node:crypto";
import { publishCourseEvent } from "@/lib/realtime/event-bus";
import type { StudentAiProgress } from "@/lib/session/types";
import { runMutationTransaction } from "@/lib/db/transaction-retry";

export function playbackProgress(progress: StudentAiProgress): StudentAiProgress {
  return { classroomId: progress.classroomId, studentId: progress.studentId,
    currentSceneIndex: progress.currentSceneIndex, totalScenes: progress.totalScenes,
    // Omit absent keys just as the durable JSON receipt does on replay.
    ...(progress.playbackCoverage === undefined ? {} : { playbackCoverage: progress.playbackCoverage }),
    completedScenes: progress.completedScenes,
    ...(progress.completedOutlineIds === undefined ? {} : { completedOutlineIds: progress.completedOutlineIds }),
    ...(progress.completionModelVersion === undefined ? {} : { completionModelVersion: progress.completionModelVersion }),
    masteryLevel: progress.masteryLevel,
    lastActiveAt: progress.lastActiveAt };
}

type ProgressReceipt = { requestId: string; fingerprint: string; sessionVersion?: number };
type StoredProgressReceipt = { receipt: unknown; matchesScope: boolean | null; classroomId: string | null };

function replayProgressReceipt(stored: StoredProgressReceipt, studentId: string, progress: StudentAiProgress,
  requestId: string, fingerprint: string): StudentAiProgress {
  const receipt = stored.receipt as { fingerprint?: string; requestId?: string; studentId?: string;
    stageKey?: string; scope?: string; response?: StudentAiProgress } | null;
  if (!stored.matchesScope || receipt?.fingerprint !== fingerprint || receipt.requestId !== requestId
    || receipt.studentId !== studentId || receipt.stageKey !== "ai-learning" || receipt.scope !== "student"
    || progress.studentId !== studentId || receipt.response?.studentId !== studentId
    || receipt.response.classroomId !== progress.classroomId || stored.classroomId !== progress.classroomId) {
    throw new PlatformError("IDEMPOTENCY_CONFLICT", "请求标识已用于其他进度", 409);
  }
  return receipt.response;
}

export async function persistStudentAiProgress(
  courseId: string,
  studentId: string,
  progress: StudentAiProgress,
  allowedScenes?: ReadonlyArray<{ id: string; outlineId?: string }>,
  request?: ProgressReceipt,
): Promise<StudentAiProgress> {
  const fallback = playbackProgress(progress);
  const fingerprint = request?.fingerprint ?? createHash("sha256").update(JSON.stringify({ ...fallback, lastActiveAt: undefined })).digest("hex");
  const requestId = request?.requestId ?? `legacy-${fingerprint}`;
  const receiptKey = `ai-progress:${courseId}:${studentId}:${requestId}`;
  // A committed receipt is immutable and was inserted atomically with its
  // workspace/version. Read it together with fresh ownership and permission in
  // one statement; a miss still needs the original locked transaction below.
  const [committed] = await timeProgress("progress-receipt-read", () => prisma.$queryRaw<Array<StoredProgressReceipt & {
    participationId: string | null; userStatus: string | null; userRole: string | null;
    sessionVersion: number | null; enrollmentStatus: string | null;
  }>>`SELECT d.payload AS receipt, live.*,
    (d."actorId" = ${studentId} AND d."classroomInstanceId" = ${courseId}
      AND d."participationId" = live."participationId" AND d."offeringId" = live."offeringId"
      AND d."eventType" = 'UPDATE_STUDENT_PROGRESS') AS "matchesScope"
    FROM "DomainEvent" d LEFT JOIN (
      SELECT p.id AS "participationId", e."offeringId", u.status AS "userStatus", u.role AS "userRole",
        u."sessionVersion", e.status AS "enrollmentStatus",
        COALESCE(v.snapshot #>> '{design,aiLearningClassroomId}', v.snapshot #>> '{design,content,_openmaicClassroomId}') AS "classroomId"
      FROM "ClassroomParticipation" p JOIN "Enrollment" e ON e.id = p."enrollmentId"
      JOIN "User" u ON u.id = e."userId" JOIN "ClassroomInstance" ci ON ci.id = p."instanceId"
      JOIN "ClassroomTemplateVersion" v ON v.id = ci."templateVersionId"
      JOIN "Activity" a ON a.id = ci."activityId" JOIN "Chapter" c ON c.id = a."chapterId"
      JOIN "CourseOffering" o ON o.id = c."offeringId" AND o.id = e."offeringId"
      WHERE p."instanceId" = ${courseId} AND e."userId" = ${studentId}
        AND NOT EXISTS (SELECT 1 FROM "ClassroomTemplate" t WHERE t.id = ${courseId})
        AND NOT EXISTS (SELECT 1 FROM "CourseOffering" same_id WHERE same_id.id = ${courseId})
    ) live ON true WHERE d."idempotencyKey" = ${receiptKey}`);
  if (committed) {
    if (!committed.participationId) throw new PlatformError("STUDENT_NOT_FOUND", "未加入当前课堂", 403);
    if (committed.userStatus?.toUpperCase() !== "ACTIVE" || committed.userRole?.toUpperCase() !== "STUDENT"
      || (request?.sessionVersion !== undefined && committed.sessionVersion !== request.sessionVersion)
      || !["ACTIVE", "COMPLETED"].includes(committed.enrollmentStatus?.toUpperCase() ?? "")) {
      throw new PlatformError("FORBIDDEN", "账户或选课权限已变化", 403);
    }
    // Successful receipt replay deliberately remains available after closure or
    // an enrolment becoming COMPLETED. New writes retain every guard below.
    return replayProgressReceipt(committed, studentId, progress, requestId, fingerprint);
  }
  // These allowlists belong to the immutable request context. Prepare them
  // before joining the course write queue; merge only against locked data.
  const validIds = allowedScenes && new Set(allowedScenes.map(scene => scene.id));
  const validOutlines = allowedScenes && new Set(allowedScenes.map(scene => scene.outlineId?.trim() || scene.id));
  const result = await timeProgress("progress-transaction", () => runMutationTransaction(async (tx) => timeProgress("progress-callback", async () => {
    // Admission holds both the advisory and instance row locks. Keep the
    // fresh read separate and let PostgreSQL retain unrelated workspace data.
    const [participation] = await timeProgress("progress-read", () => tx.$queryRaw<Array<StoredProgressReceipt & {
      id: string; offeringId: string; researchKey: string; previousProgress: StudentAiProgress | null; hasReceipt: boolean;
      userStatus: string; userRole: string; sessionVersion: number; enrollmentStatus: string;
      stageProgress: unknown; runtimeVersion: unknown; classroomStatus: string; offeringStatus: string; archivedAt: Date | null;
    }>>`SELECT p.id, e."offeringId", e."researchKey", w."projectState" -> 'aiLearningProgress' AS "previousProgress", p."stageProgress",
      u.status AS "userStatus", u.role AS "userRole", u."sessionVersion", e.status AS "enrollmentStatus",
      d.payload AS receipt, d.id IS NOT NULL AS "hasReceipt",
      (d."actorId" = ${studentId} AND d."classroomInstanceId" = ci.id AND d."participationId" = p.id
        AND d."offeringId" = e."offeringId" AND d."eventType" = 'UPDATE_STUDENT_PROGRESS') AS "matchesScope",
      COALESCE(v.snapshot #>> '{design,aiLearningClassroomId}', v.snapshot #>> '{design,content,_openmaicClassroomId}') AS "classroomId",
      ci."runtimeConfig"->'version' AS "runtimeVersion", ci.status AS "classroomStatus", o.status AS "offeringStatus", a."archivedAt"
      FROM "ClassroomParticipation" p JOIN "Enrollment" e ON e.id = p."enrollmentId" JOIN "User" u ON u.id = e."userId"
      JOIN "ClassroomInstance" ci ON ci.id = p."instanceId" JOIN "ClassroomTemplateVersion" v ON v.id = ci."templateVersionId"
      JOIN "Activity" a ON a.id = ci."activityId" JOIN "Chapter" c ON c.id = a."chapterId"
      JOIN "CourseOffering" o ON o.id = c."offeringId" AND o.id = e."offeringId"
      LEFT JOIN "StudentProjectWorkspace" w ON w."participationId" = p.id
      LEFT JOIN "DomainEvent" d ON d."idempotencyKey" = ${receiptKey}
      WHERE p."instanceId" = ${courseId} AND e."userId" = ${studentId}`);
    if (!participation) throw new PlatformError("STUDENT_NOT_FOUND", "未加入当前课堂", 403);
    if (participation.userStatus.toUpperCase() !== "ACTIVE" || participation.userRole.toUpperCase() !== "STUDENT"
      || (request?.sessionVersion !== undefined && participation.sessionVersion !== request.sessionVersion)
      || !["ACTIVE", "COMPLETED"].includes(participation.enrollmentStatus.toUpperCase())) {
      throw new PlatformError("FORBIDDEN", "账户或选课权限已变化", 403);
    }
    if (participation.hasReceipt) {
      // A receipt can commit after the unlocked read misses. Apply exactly the
      // same scope validation here; never fall back to a global-key-only ACK.
      return { progress: replayProgressReceipt(participation, studentId, progress, requestId, fingerprint) };
    }
    if (participation.enrollmentStatus.toUpperCase() !== "ACTIVE" || participation.classroomStatus !== "TEACHING" || participation.offeringStatus !== "OPEN" || participation.archivedAt) throw new PlatformError("CLASSROOM_READ_ONLY", "课堂已结束，无法更新进度", 409);
    const { mergedProgress, response, stageProgress, stageState, values, version, now } = timeProgressSync("progress-merge", () => {
      const previous = participation.previousProgress;
      const matchingPrevious = previous?.classroomId === progress.classroomId ? previous : undefined;
      // The route sends only changed slides. Union them under the workspace
      // lock so retries and concurrent devices can only add played intervals.
      const playbackCoverage = mergePlaybackCoverage(matchingPrevious?.playbackCoverage, progress.playbackCoverage,
        validIds ?? new Set(Object.keys(progress.playbackCoverage ?? {})));
      const credited = new Set(Object.entries(playbackCoverage)
        .filter(([, ranges]) => playbackPercent(ranges) >= PLAYBACK_COMPLETION_PERCENT).map(([id]) => id));
      const completedScenes = Array.from(new Set([
        ...(matchingPrevious?.completedScenes ?? []),
        ...progress.completedScenes,
        ...credited,
      ])).filter(id => !validIds || validIds.has(id));
      const completedOutlineIds = Array.from(new Set([
        ...(matchingPrevious?.completedOutlineIds ?? []),
        ...(progress.completedOutlineIds ?? []),
        ...(allowedScenes ?? []).filter(scene => credited.has(scene.id)).map(scene => scene.outlineId?.trim() || scene.id),
      ])).filter(id => !validOutlines || validOutlines.has(id));
      const mergedProgress: StudentAiProgress = {
        ...matchingPrevious,
        ...progress,
        playbackCoverage: Object.keys(playbackCoverage).length ? playbackCoverage : undefined,
        completedScenes,
        completedOutlineIds,
        // The playback update may have been built before a concurrent quiz/tutor
        // transaction. Keep those independently persisted records from the row
        // locked above instead of restoring the caller's older snapshot.
        ...(matchingPrevious?.knowledgeLectureAttempts ? { knowledgeLectureAttempts: matchingPrevious.knowledgeLectureAttempts } : {}),
        ...(matchingPrevious?.knowledgeLectureTutorThreads ? { knowledgeLectureTutorThreads: matchingPrevious.knowledgeLectureTutorThreads } : {}),
        ...(matchingPrevious?.adaptiveLearning ? { adaptiveLearning: matchingPrevious.adaptiveLearning } : {}),
        masteryLevel: completedScenes.length >= progress.totalScenes && progress.totalScenes > 0
          ? "completed"
          : completedScenes.length > 0 || Object.keys(playbackCoverage).length > 0 || progress.currentSceneIndex > 0 || (matchingPrevious?.knowledgeLectureAttempts?.length ?? 0) > 0
            ? "in-progress"
            : "not-started",
        quizScore: undefined,
      };
      // Return only the affected ranges in receipts. GET restores the full set.
      const response = playbackProgress({ ...mergedProgress, playbackCoverage: progress.playbackCoverage
        && Object.fromEntries(Object.keys(progress.playbackCoverage).filter(id => Object.hasOwn(playbackCoverage, id)).map(id => [id, playbackCoverage[id]])) });
      const stageProgress = Math.min(100, Math.round(completedScenes.length / Math.max(1, progress.totalScenes) * 100));
      const stageState = (participation.stageProgress ?? {}) as Record<string, unknown>;
      const values = (stageState.progress ?? {}) as Record<string, number>;
      const version = Number(participation.runtimeVersion ?? 1) + 1;
      const now = new Date();
      return { mergedProgress, response, stageProgress, stageState, values, version, now };
    });
    // Keep lock acquisition and its fresh read in separate statements above.
    // Only the already validated writes share a statement: every receipt is
    // committed atomically with the workspace, percentage and course version.
    const rows = await timeProgress("progress-write", () => tx.$queryRaw<Array<{ id: string; createdAt: Date }>>`WITH course AS (
      UPDATE "ClassroomInstance" SET "runtimeConfig" = jsonb_set(
        CASE WHEN jsonb_typeof("runtimeConfig") = 'object' THEN "runtimeConfig" ELSE '{}'::jsonb END,
        '{version}', ${JSON.stringify(version)}::jsonb), "updatedAt" = ${now}
      WHERE id = ${courseId} RETURNING id
    ), workspace AS (
      INSERT INTO "StudentProjectWorkspace" (id, "participationId", "projectState", "updatedAt")
      SELECT ${randomUUID()}, ${participation.id}, ${JSON.stringify({ aiLearningProgress: mergedProgress })}::jsonb, ${now} FROM course
      ON CONFLICT ("participationId") DO UPDATE SET "projectState" =
        CASE WHEN jsonb_typeof("StudentProjectWorkspace"."projectState") = 'object'
          THEN "StudentProjectWorkspace"."projectState" || EXCLUDED."projectState"
          ELSE EXCLUDED."projectState" END,
        version = "StudentProjectWorkspace".version + 1, "updatedAt" = EXCLUDED."updatedAt"
      RETURNING "participationId"
    ), stage AS (
      UPDATE "ClassroomParticipation" p SET "stageProgress" = ${JSON.stringify({ ...stageState, progress: { ...values, "ai-learning": stageProgress } })}::jsonb
      FROM workspace WHERE p.id = workspace."participationId" AND ${values["ai-learning"] !== stageProgress} RETURNING p.id
    ) INSERT INTO "DomainEvent" (id, "idempotencyKey", "createdAt", "actorId", "offeringId", "classroomInstanceId", "participationId", "researchKey", "eventType", payload)
      SELECT ${randomUUID()}, ${receiptKey}, ${now}, ${studentId}, ${participation.offeringId}, ${courseId}, workspace."participationId", ${participation.researchKey ?? null},
        'UPDATE_STUDENT_PROGRESS', ${JSON.stringify({ studentId, stageKey: "ai-learning", progress: stageProgress, scope: "student", courseVersion: version, requestId, fingerprint, response })}::jsonb
      FROM workspace RETURNING id, "createdAt"`);
    if (rows.length !== 1) throw new Error("PROGRESS_COMMIT_INCOMPLETE");
    const row = rows[0];
    return { event: { courseVersion: version, cursor: `${row.createdAt.toISOString()}~${row.id}` }, progress: response };
  }), {
    lowPriorityCourseId: courseId,
    lockCourseRow: true,
    admissionTimeoutError: () => new PlatformError("COURSE_BUSY", "课堂保存繁忙，请稍后重试", 503),
  }));

  const event = result.event;
  if (!event) return result.progress;
  try {
    await timeProgress("progress-publish", () => publishCourseEvent(courseId, {
      type: "course-updated",
      courseId,
      at: new Date().toISOString(),
      payload: {
        actionType: "UPDATE_STUDENT_PROGRESS",
        scope: "student",
        studentId,
        courseVersion: event.courseVersion,
        eventCursor: event.cursor.toString(),
      },
    }));
  } catch (error) {
    console.error("[ai-progress] realtime invalidation failed; clients will reconcile by cursor", {
      courseId,
      studentId,
      eventCursor: event.cursor.toString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return result.progress;
}
