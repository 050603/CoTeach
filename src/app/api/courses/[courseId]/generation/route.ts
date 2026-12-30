import { progressToken, readGenerationProgress } from "@/lib/course-generation/progress-read";
import { courseQueueMessage, readCourseQueueStatus } from '@/lib/course-generation/course-queue';
import { templateGenerationPermissions, getOrganizationAi, getOrganizationProvider, organizationCapabilityResponse, withOrganizationAiRequest } from "@/lib/organizations/ai-context";
import { withOrganizationMediaPermissions } from "@/lib/organizations/media-policy";
import { newCourseGenerationExecutionPins, resolveCourseGenerationPolicyPins } from '@/lib/openmaic/generation/course-generation-policy';
import { newInteractiveGenerationPins } from '@/lib/openmaic/generation/interactive-generation-policy';
import { IMAGE_GUIDANCE_VERSION } from '@/lib/openmaic/generation/image-grounded-guidance';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import { courseGenerationRecoveryCapability, recoverCourseGeneration, GenerationRecoveryError } from '@/lib/course-generation/recovery';
import { newCourseTeachingAnimationPolicy } from '@/lib/course-generation/animation-rollout';
import { teachingAnimationAuthoringVersionForNewRequest } from '@/lib/openmaic/teaching-animation/policy';
import { Prisma } from "@prisma/client";
import { after, type NextRequest } from "next/server";
import { contentGenerationJobs } from "@/lib/course-generation/job-storage";
import { CourseGenerationInactiveError } from "@/lib/course-generation/execution-context";
import { isBackgroundCourseGenerationEnabled } from "@/lib/course-generation/capability";
import {
  cancelCourseGeneration,
  estimatePersistedCourseGenerationSeconds,
  runQueuedCourseGenerationToCompletion,
  type PersistedCourseGenerationRequest,
} from "@/lib/course-generation/job-runner";
import { teacherGenerationFailureMessage } from "@/lib/course-generation/teacher-generation-feedback";
import { courseGenerationPreviewClassroomId } from "@/lib/course-generation/generation-preview";
import { authorizeTemplateRequest } from "@/lib/platform/template-access";
import { loadPblTemplateCourse } from "@/lib/platform/pbl-template-repository";
import { activeConfirmedPreparation, hasCurrentPreparationSource } from '@/lib/course-design/preparation-source';
import {
  assertRequestedClassroomMediaProviders,
  classroomMediaConfigurationErrorResponse,
} from "@openmaic/lib/server/classroom-media-readiness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 1_800;

function retainRequestBoundGeneration(courseId: string): void {
  after(() => runQueuedCourseGenerationToCompletion(courseId));
}



/** Only actual teaching input can establish a fresh generation cycle. Policy,
 * credentials, recovery receipts and incidental client fields cannot reset it. */
function teachingInputFingerprint(input: PersistedCourseGenerationRequest): string {
  const keys = ['courseId', 'requirement', 'generationMode', 'pblProfile', 'pblTeachingActivities',
    'pblActivityCatalog', 'knowledgePoints', 'teachingConstraints', 'courseTitle', 'languageDirective',
    'sceneOutlines', 'teachingExplanationNodes', 'pdfContent', 'textbookImages', 'referenceMaterials',
    'teachingSourceContext', 'generationScope', 'testLesson', 'fullSceneCount', 'moduleTimingPlan',
    'resourcePackageIdentity', 'preparationIdentity', 'assessmentMode', 'enableInteractiveWhiteboard', 'updateTarget'] as const satisfies readonly (keyof PersistedCourseGenerationRequest)[];
  return fingerprintGenerationValue(Object.fromEntries(keys.flatMap((key) => input[key] === undefined
    || key === 'updateTarget' && input.updateTarget?.kind === 'teaching-animation'
    || key === 'enableInteractiveWhiteboard' && input.enableInteractiveWhiteboard !== false
    ? [] : [[key, key === 'requirement' ? input.requirement.trim() : input[key]]])));
}

async function responseJob(job: Awaited<ReturnType<typeof contentGenerationJobs.findUnique>>, compact = false) {
  if (!job) return null;
  const queue = await readCourseQueueStatus(job);
  const recovery = await courseGenerationRecoveryCapability("content", job);
  const error = job.status === "failed" ? teacherGenerationFailureMessage(recovery) : null;
  const persistedRequest = (job.request ?? {}) as unknown as Partial<PersistedCourseGenerationRequest>;
  const testOutlineIds = persistedRequest.generationScope === "test-lesson"
    ? new Set(persistedRequest.testLesson?.sceneOutlineIds ?? [])
    : null;
  const requestOutlines = Array.isArray(persistedRequest.sceneOutlines)
    ? persistedRequest.sceneOutlines.filter((scene) => !testOutlineIds || testOutlineIds.has(scene.id))
    : [];
  return {
    id: job.id,
    progressToken: progressToken(job),
    queue,
    version: job.version,
    recovery: error && recovery ? { ...recovery, reason: error } : recovery,
    status: job.status,
    step: job.step,
    retryAt: job.retryAt?.toISOString() ?? null,
    progress: job.progress,
    message: error ? "课程生成未完成" : queue?.reason === "resource" ? job.message + " · " + courseQueueMessage(queue) : courseQueueMessage(queue) ?? job.message,
    scenesGenerated: job.scenesGenerated,
    totalScenes: job.totalScenes,
    estimatedRemainingSeconds: job.estimatedRemainingSeconds,
    tokenUsage: {
      totalTokens: job.tokenUsage,
      calls: job.tokenUsageCalls,
      complete: typeof job.tokenUsageIncomplete === 'boolean' ? !job.tokenUsageIncomplete : null,
      approximate: true,
    },
    activePages: job.activePages,
    stageProgress: job.stageProgress,
    currentStage: job.currentStage,
    events: job.events,
    result: compact ? undefined : job.result,
    qualityReport: compact ? undefined : job.qualityReport,
    delivery: job.status === 'completed' ? {
      status: job.qualityReport && typeof job.qualityReport === 'object' && !Array.isArray(job.qualityReport)
        && job.qualityReport.ok === true ? 'ready' : 'needs-review',
    } : { status: job.scenesGenerated > 0 ? 'partial' : 'pending' },
    preview: job.scenesGenerated > 0 && job.status !== "completed"
      ? {
          classroomId: courseGenerationPreviewClassroomId(job.id),
          scenesCount: job.scenesGenerated,
        }
      : null,
    error,
    startedAt: job.startedAt?.toISOString() ?? null,
    lastHeartbeatAt: job.lastHeartbeatAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    updatedAt: job.updatedAt.toISOString(),
    requestPreview: compact ? undefined : {
      courseTitle: persistedRequest.courseTitle,
      generationScope: persistedRequest.generationScope === "test-lesson" ? "test-lesson" : "full-course",
      testLesson: persistedRequest.testLesson,
      fullSceneCount: persistedRequest.fullSceneCount,
      sceneOutlines: requestOutlines.map((scene) => ({
            id: scene.id,
            title: scene.title,
            type: scene.type,
            stageKey: scene.stageKey,
            stageLabel: scene.stageLabel,
            estimatedDuration: scene.estimatedDuration,
          })),
      enableImageGeneration: persistedRequest.enableImageGeneration !== false,
      enableVideoGeneration: persistedRequest.enableVideoGeneration === true,
      enableInteractiveWhiteboard: persistedRequest.enableInteractiveWhiteboard !== false,
      enableTTS: persistedRequest.enableTTS !== false,
    },
  };
}

export async function GET(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
  if (requestedBy instanceof Response) return requestedBy;
  const backgroundEnabled = isBackgroundCourseGenerationEnabled();
  const { job, compact } = await readGenerationProgress(contentGenerationJobs, courseId, request.headers.get("X-CoTeach-Progress"));
  return Response.json({ backgroundEnabled, job: await responseJob(job, compact) });
}

async function handlePatch(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
  if (requestedBy instanceof Response) return requestedBy;
  const body = await request.json().catch(() => null) as { action?: unknown; requestId?: unknown; expectedVersion?: unknown; interruptedPageCycleId?: unknown } | null;
  if (body?.action !== "start-persisted-job" && body?.action !== "resume-from-checkpoints"
    && body?.action !== 'regenerate-failed-stages' && body?.action !== 'recover') {
    return Response.json({ error: "INVALID_GENERATION_ACTION" }, { status: 400 });
  }
  const backgroundEnabled = isBackgroundCourseGenerationEnabled();
  const existingJob = await contentGenerationJobs.findUnique({ where: { courseId } });
  if (existingJob) {
    const course = await loadPblTemplateCourse(courseId);
    if (course && !hasCurrentPreparationSource(course, (existingJob.request as unknown as PersistedCourseGenerationRequest).preparationIdentity)) {
      return Response.json({ error: 'PREPARATION_SOURCE_CHANGED', detail: '协同备课目标已经修改或切换，请从最新确认的方案重新生成。' }, { status: 409 });
    }
  }
  if (body.action === 'recover' || body.action === 'resume-from-checkpoints' || body.action === 'regenerate-failed-stages') {
    if (!existingJob) return Response.json({ error: 'GENERATION_JOB_NOT_FOUND' }, { status: 404 });
    try {
      const recovered = await recoverCourseGeneration('content', courseId, body.action === 'recover' ? body : {
        requestId: `legacy:${existingJob!.id}:${existingJob!.version}:${body.action}`, expectedVersion: existingJob!.version,
      }, requestedBy);
      if (!recovered) return Response.json({ error: 'GENERATION_JOB_NOT_FOUND' }, { status: 404 });
      if (!backgroundEnabled && recovered.status === 'queued') retainRequestBoundGeneration(courseId);
      return Response.json({ backgroundEnabled, job: await responseJob(recovered) }, { status: 202 });
    } catch (error) {
      if (error instanceof GenerationRecoveryError) return Response.json({ error: error.code, detail: error.message }, { status: error.status });
      if (error instanceof Error && error.message === 'GENERATION_JOB_NOT_FOUND') return Response.json({ error: 'GENERATION_JOB_CONFLICT' }, { status: 409 });
      throw error;
    }
  }
  if (!backgroundEnabled) retainRequestBoundGeneration(courseId);
  const job = await contentGenerationJobs.findUnique({ where: { courseId } });
  if (!job) return Response.json({ error: "GENERATION_JOB_NOT_FOUND" }, { status: 404 });
  return Response.json({ backgroundEnabled, job: await responseJob(job) }, { status: 202 });
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
  if (requestedBy instanceof Response) return requestedBy;
  const job = await cancelCourseGeneration(courseId);
  if (!job) return Response.json({ error: "GENERATION_JOB_NOT_FOUND" }, { status: 404 });
  return Response.json({
    backgroundEnabled: isBackgroundCourseGenerationEnabled(),
    job: await responseJob(job),
  });
}

async function handlePost(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
  if (requestedBy instanceof Response) return requestedBy;
  if (getOrganizationAi() && !getOrganizationProvider("providers")) return organizationCapabilityResponse("providers");
  const backgroundEnabled = isBackgroundCourseGenerationEnabled();
  if (!backgroundEnabled) return Response.json({ backgroundEnabled, job: null });

  const course = await loadPblTemplateCourse(courseId);
  if (!course) return Response.json({ error: "Course not found" }, { status: 404 });

  const body = withOrganizationMediaPermissions(await request.json() as PersistedCourseGenerationRequest);
  // Recovery permission and budgets are server-owned, never supplied by POST.
  delete body.generationRecovery;
  if (body.courseId !== courseId || typeof body.requirement !== "string" || !body.requirement.trim()) {
    return Response.json({ error: "Invalid generation request" }, { status: 400 });
  }
  if (activeConfirmedPreparation(course) || course.content?.preparationSource === 'collaborative-preparation' || body.preparationIdentity) {
    const saved = await contentGenerationJobs.findUnique({ where: { courseId } });
    if (!saved || !hasCurrentPreparationSource(course, (saved.request as unknown as PersistedCourseGenerationRequest).preparationIdentity)) {
      return Response.json({ error: 'PREPARATION_SOURCE_CHANGED', detail: '请先使用已确认的协同备课方案完成课程设计。' }, { status: 409 });
    }
    return Response.json({ error: 'PERSISTED_GENERATION_REQUIRED', detail: '协同备课课程请继续已保存的课堂任务，避免覆盖已确认的大纲。' }, { status: 409 });
  }
  if (body.generationScope !== undefined
    && body.generationScope !== "full-course"
    && body.generationScope !== "test-lesson") {
    return Response.json({ error: "INVALID_GENERATION_SCOPE" }, { status: 400 });
  }
  if (body.generationScope === "test-lesson" && (
    !body.testLesson
    || !Array.isArray(body.testLesson.sceneOutlineIds)
    || body.testLesson.sceneOutlineIds.length === 0
    || !Number.isInteger(body.fullSceneCount)
    || (body.fullSceneCount ?? 0) < body.testLesson.sceneOutlineIds.length
  )) {
    return Response.json({ error: "INVALID_TEST_LESSON_TARGET" }, { status: 400 });
  }
  try {
    assertRequestedClassroomMediaProviders(body);
  } catch (error) {
    const configurationError = classroomMediaConfigurationErrorResponse(error);
    if (!configurationError) throw error;
    return Response.json({
      error: configurationError.code,
      detail: configurationError.message,
    }, { status: 409 });
  }
  const totalScenes = Array.isArray(body.sceneOutlines) ? body.sceneOutlines.length : 0;
  const adaptiveBranchCount = Math.max(0, Math.round(body.adaptiveBranchCount ?? 0));
  const initialEstimate = estimatePersistedCourseGenerationSeconds({
    totalScenes,
    adaptiveBranchCount,
    enableImageGeneration: body.enableImageGeneration,
    enableVideoGeneration: body.enableVideoGeneration,
    enableTTS: body.enableTTS,
  });
  // POST creates a fresh request. Recovery endpoints retain the stored policy,
  // including its absence on legacy jobs.
  const teachingAnimationPolicy = newCourseTeachingAnimationPolicy();
  const { demoInteractionPolicy, whiteboardAllowed } = await templateGenerationPermissions(courseId);
  if (!whiteboardAllowed) body.enableInteractiveWhiteboard = false;
  const requestJson = { ...body, ...resolveCourseGenerationPolicyPins(), ...newCourseGenerationExecutionPins(),
    ...newInteractiveGenerationPins(body), demoInteractionPolicy,
    imageGuidanceVersion: IMAGE_GUIDANCE_VERSION, resourcePipelineVersion: 'section-resource-pipeline-v1', enableInteractiveWhiteboard: !demoInteractionPolicy && body.enableInteractiveWhiteboard !== false,
    whiteboardTeachingPolicy: !whiteboardAllowed ? undefined : 'reasoning-board-v1',
    teachingAnimationPolicy: !whiteboardAllowed ? undefined : teachingAnimationPolicy,
    teachingAnimationAuthoringVersion: !whiteboardAllowed ? undefined : teachingAnimationAuthoringVersionForNewRequest(teachingAnimationPolicy) } as unknown as Prisma.InputJsonValue;
  let job = await contentGenerationJobs.findUnique({ where: { courseId } });

  if (!job) {
    try {
      job = await contentGenerationJobs.create({
        data: {
          courseId,
          requestedBy: requestedBy || null,
          request: requestJson,
          totalScenes,
          estimatedRemainingSeconds: initialEstimate,
        },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
      job = await contentGenerationJobs.findUnique({ where: { courseId } });
    }
  } else if (job.status === "failed" || job.status === "cancelled") {
    const prior = job.request as unknown as PersistedCourseGenerationRequest;
    // An unchanged legacy POST is a recovery command, never a new allowance
    // to discard saved work or repurchase the same failed method.
    const effectiveSubmission = prior.demoInteractionPolicy ? { ...body, enableInteractiveWhiteboard: false } : body;
    if (teachingInputFingerprint(prior) === teachingInputFingerprint(effectiveSubmission)) {
      try {
        job = await recoverCourseGeneration('content', courseId, {
          requestId: `legacy-post:${job.id}:${job.version}`, expectedVersion: job.version,
        }, requestedBy) ?? job;
        return Response.json({ backgroundEnabled, job: await responseJob(job) }, { status: 202 });
      } catch (error) {
        if (error instanceof GenerationRecoveryError) return Response.json({ error: error.code, detail: error.message }, { status: error.status });
        throw error;
      }
    }
    // A changed teaching input belongs to a new request and cannot reuse pages
    // prepared from the old facts and outline.
    try {
      job = await contentGenerationJobs.replace({
        newSubmission: true,
        where: { id: job.id, version: job.version, status: job.status },
        checkpointPolicy: "all",
        data: {
          status: "queued",
          step: "queued",
          progress: 0,
          message: "课程生成任务已重新提交",
          scenesGenerated: 0,
          totalScenes,
          estimatedRemainingSeconds: initialEstimate,
          tokenUsage: 0,
          tokenUsageCalls: 0,
          activePages: [],
          stageProgress: [],
          currentStage: null,
          currentCall: Prisma.JsonNull,
          preparedOutlines: [],
          trace: [],
          stepIndex: 0,
          request: requestJson,
          result: Prisma.JsonNull,
          qualityReport: Prisma.JsonNull,
          events: [],
          error: null,
          startedAt: null,
          completedAt: null,
          lastHeartbeatAt: null,
          executionId: null,
          executionOwner: null,
          leaseExpiresAt: null,
          version: { increment: 1 },
        },
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "GENERATION_JOB_NOT_FOUND") throw error;
      return Response.json({ error: "GENERATION_JOB_CONFLICT" }, { status: 409 });
    }
  }

  return Response.json({ backgroundEnabled, job: await responseJob(job) }, { status: 202 });
}

function generationMutation(handler: typeof handlePost) {
  return withOrganizationAiRequest(async (...args: Parameters<typeof handlePost>) => {
    try { return await handler(...args); }
    catch (error) {
      if (error instanceof CourseGenerationInactiveError) {
        return Response.json({ error: 'TEMPLATE_ARCHIVED', detail: error.message }, { status: 409 });
      }
      throw error;
    }
  }, 'teacher');
}

export const POST = generationMutation(handlePost);
export const PATCH = generationMutation(handlePatch);
