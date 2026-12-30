import { progressToken, readGenerationProgress } from "@/lib/course-generation/progress-read";
import { courseQueueMessage, readCourseQueueStatus } from '@/lib/course-generation/course-queue';
import { SHORT_LECTURE_ASSESSMENT_POLICY } from "@/lib/course-design/lecture-assessment";
import { CURRENT_SECTION_LECTURE_POLICY } from '@/lib/course-design/section-lecture-policy';
import { PRIOR_TEACHING_EVIDENCE_POLICY } from '@/lib/course-design/prior-teaching-evidence';
import { templateGenerationPermissions, getOrganizationAi, getOrganizationProvider, organizationCapabilityResponse, withOrganizationAiRequest } from "@/lib/organizations/ai-context";
import { withOrganizationMediaPermissions } from "@/lib/organizations/media-policy";
import { DEFAULT_STUDENT_TIME_RESERVE_PERCENT, isValidStudentTimeReservePercent } from "@/lib/classroom/knowledge-lecture-budget";
import { courseGenerationRecoveryCapability, recoverCourseGeneration, GenerationRecoveryError } from '@/lib/course-generation/recovery';
import { newCourseTeachingAnimationPolicy } from '@/lib/course-generation/animation-rollout';
import { newCourseGenerationExecutionPins, resolveCourseGenerationPolicyPins } from '@/lib/openmaic/generation/course-generation-policy';
import { newInteractiveGenerationPins } from '@/lib/openmaic/generation/interactive-generation-policy';
import { IMAGE_GUIDANCE_VERSION } from '@/lib/openmaic/generation/image-grounded-guidance';
import { teachingAnimationAuthoringVersionForNewRequest } from '@/lib/openmaic/teaching-animation/policy';
import { Prisma } from "@prisma/client";
import { randomUUID } from 'node:crypto';
import { after, type NextRequest } from "next/server";
import { designGenerationJobs, resourcePackageJobs } from "@/lib/course-generation/job-storage";
import { CourseGenerationInactiveError } from "@/lib/course-generation/execution-context";
import { isBackgroundCourseGenerationEnabled } from "@/lib/course-generation/capability";
import {
  cancelCourseDesignJob,
  claimQueuedCourseDesignJob,
  pauseCourseDesignForOutlineReview,
  promoteTestLessonToFullCourse,
  resumeCourseDesignAfterOutlineReview,
  runCourseDesignJob,
  TestLessonPromotionError,
  TestLessonSelectionError,
  initialQuickGenerationEstimateSeconds,
  type QuickDesignRequest,
} from "@/lib/course-design/job-runner";
import { authorizeTemplateRequest } from "@/lib/platform/template-access";
import { loadPblTemplateCourse } from "@/lib/platform/pbl-template-repository";
import { isSameCourseDesignRequest } from "@/lib/course-design/resume-policy";
import { teacherGenerationFailureMessage } from "@/lib/course-generation/teacher-generation-feedback";
import type {
  KnowledgeGraph,
  KnowledgePoint,
  LessonOutlineSection,
  OpenMaicSceneOutlineSnapshot,
} from "@/lib/session/types";
import { getCourse, updateCourse } from "@/lib/session/server-store";
import { PreparationError, resolveConfirmedPreparation } from '@/lib/collaborative-preparation/server';
import { preparationTeachingPoints } from '@/lib/course-design/preparation-source';
import { getOpenPblSystemMode } from "@/lib/system-mode";
import {
  GenerationReferenceError,
  resolveGenerationReferenceMaterials,
} from "@/lib/course-design/generation-references";
import {
  assertRequestedClassroomMediaProviders,
  classroomMediaConfigurationErrorResponse,
} from "@openmaic/lib/server/classroom-media-readiness";
import { ResourcePackageError, resolveConfirmedResourcePackage } from "@/lib/resource-package/server";
import { findServerDefaultModelString } from "@/lib/openmaic/server/provider-config";
import { CourseEvidenceError, resolveCourseEvidenceSnapshot } from "@/lib/textbook/course-evidence";
import type { CourseTextbookSelection } from "@/lib/textbook/course-evidence-types";
import { resourcePackageTeachingPoints } from "@/lib/course-design/resource-package-knowledge";
import {
  SavedCourseDesignFirstDraftResumeError,
} from '@/lib/course-design/saved-first-draft-resume';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


async function responseJob(job: Awaited<ReturnType<typeof designGenerationJobs.findUnique>>, compact = false) {
  if (!job) return null;
  const queue = await readCourseQueueStatus(job);
  const recovery = await courseGenerationRecoveryCapability("design", job);
  const error = job.status === "failed" ? teacherGenerationFailureMessage(recovery) : null;
  const request = (job.request ?? {}) as unknown as Partial<QuickDesignRequest>;
  const packageDocumentIds = new Set(Object.values(request.resourcePackage?.documents ?? {}).map((document) => document.id));
  return {
    id: job.id,
    progressToken: progressToken(job),
    queue,
    version: job.version,
    recovery: error && recovery ? { ...recovery, reason: error } : recovery,
    status: job.status,
    step: job.step,
    retryAt: job.retryAt?.toISOString() ?? null,
    reviewStatus: job.reviewStatus,
    reviewKind: job.step === "knowledgeReview"
      ? "knowledge"
      : job.step === "capacityReview"
        ? "capacity"
      : job.step === "outlineReview" || job.step === "lessonOutline"
        ? "outline"
        : null,
    reviewAvailableUntil: job.reviewAvailableUntil?.toISOString() ?? null,
    stepIndex: job.stepIndex,
    progress: job.progress,
    message: error ? "课程生成未完成" : queue?.reason === "resource" ? job.message + " · " + courseQueueMessage(queue) : courseQueueMessage(queue) ?? job.message,
    estimatedRemainingSeconds: job.estimatedRemainingSeconds,
    tokenUsage: {
      totalTokens: job.tokenUsage,
      calls: job.tokenUsageCalls,
      complete: typeof job.tokenUsageIncomplete === 'boolean' ? !job.tokenUsageIncomplete : null,
      approximate: true,
    },
    currentCall: job.currentCall,
    trace: job.trace,
    qualityReport: compact ? undefined : job.qualityReport,
    // Failed first drafts remain available until the teacher explicitly
    // replaces them. Polling never opens another authoring request.
    error,
    startedAt: job.startedAt?.toISOString() ?? null,
    lastHeartbeatAt: job.lastHeartbeatAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    updatedAt: job.updatedAt.toISOString(),
    requestPreview: compact ? undefined : {
      teacherBrief: typeof request.teacherBrief === "string" ? request.teacherBrief : "",
      resourcePackage: request.resourcePackage ?? null,
      resourcePackageId: request.resourcePackage?.id,
      resourcePackageRevision: request.resourcePackage?.revision,
      confirmedPreparation: request.confirmedPreparation ?? null,
      preparationSessionId: request.confirmedPreparation?.sessionId,
      preparationRevision: request.confirmedPreparation?.revision,
      supplementalAnswers: request.supplementalAnswers ?? null,
      generationScope: request.generationScope === "test-lesson"
        ? "test-lesson"
        : "full-course",
      testSectionId: typeof request.testSectionId === "string" ? request.testSectionId : undefined,
      ...(request.testLessonPlanning ? { testLessonPlanning: request.testLessonPlanning } : {}),
      ...(request.priorTeachingEvidencePolicy ? { priorTeachingEvidencePolicy: request.priorTeachingEvidencePolicy } : {}),
      generationMode: request.generationMode === "deep-interaction"
        ? "deep-interaction"
        : "standard",
      assessmentMode: request.assessmentMode === "constructed-response"
        ? "constructed-response"
        : "adaptive",
      ...(request.studentTimeReservePercent !== undefined ? { studentTimeReservePercent: request.studentTimeReservePercent } : {}),
      options: request.options ?? null,
      referenceMaterials: (request.referenceMaterials ?? []).filter((material) => ![...packageDocumentIds].some((id) => material.id === id || material.id.startsWith(`${id}:part-`))).map((material) => ({
        id: material.id,
        fileName: material.fileName,
        mimeType: material.mimeType,
      })),
      textbookSelections: request.textbookSelections ?? [],
    },
  };
}

function persistedJobMode(
  job: NonNullable<Awaited<ReturnType<typeof designGenerationJobs.findUnique>>>,
): "new" {
  void job;
  return "new";
}

function parseTextbookSelections(value: unknown): CourseTextbookSelection[] | Response {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5) {
    return Response.json({ error: "INVALID_TEXTBOOK_SELECTION", detail: "每门课程最多选择 5 本教材。" }, { status: 400 });
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const selections: CourseTextbookSelection[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") {
      return Response.json({ error: "INVALID_TEXTBOOK_SELECTION", detail: "教材选择格式无效。" }, { status: 400 });
    }
    const record = item as Record<string, unknown>;
    const revisionId = typeof record.revisionId === "string" ? record.revisionId.trim() : "";
    const sectionIds = Array.isArray(record.sectionIds)
      ? [...new Set(record.sectionIds.filter((id): id is string => typeof id === "string" && uuid.test(id)))].slice(0, 200)
      : [];
    if (!uuid.test(revisionId) || seen.has(revisionId)) {
      return Response.json({ error: "INVALID_TEXTBOOK_SELECTION", detail: "教材版本不存在或选择重复。" }, { status: 400 });
    }
    seen.add(revisionId);
    selections.push({ revisionId, primary: record.primary === true, sectionIds });
  }
  if (selections.length && selections.filter((item) => item.primary).length !== 1) {
    return Response.json({ error: "INVALID_TEXTBOOK_SELECTION", detail: "请选择且只选择一本主教材。" }, { status: 400 });
  }
  return selections;
}

async function structuredResponse(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CourseGenerationInactiveError) {
      return Response.json({ error: 'TEMPLATE_ARCHIVED', detail: error.message }, { status: 409 });
    }
    if (error instanceof TestLessonPromotionError || error instanceof TestLessonSelectionError
      || error instanceof SavedCourseDesignFirstDraftResumeError || error instanceof GenerationRecoveryError) {
      return Response.json({ error: error.code, detail: error.message }, { status: error.status });
    }
    if (error instanceof CourseEvidenceError || error instanceof PreparationError) {
      return Response.json({ error: error.code, detail: error.message }, { status: error.status });
    }
    const migrationMissing = error instanceof Prisma.PrismaClientKnownRequestError
      && (error.code === "P2021" || error.code === "P2022");
    return Response.json({
      error: migrationMissing ? "FAST_GENERATION_MIGRATION_REQUIRED" : "FAST_GENERATION_UNAVAILABLE",
      detail: migrationMissing
        ? "快速生成所需的数据库迁移尚未应用，请先执行 prisma migrate deploy 后重试。"
        : "快速生成服务暂时不可用，请稍后重试。",
    }, { status: 503 });
  }
}

export async function GET(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  return structuredResponse(async () => {
    const { courseId } = await context.params;
    const requestedBy = await authorizeTemplateRequest(request, courseId);
    if (requestedBy instanceof Response) return requestedBy;
    const { job, compact } = await readGenerationProgress(designGenerationJobs, courseId, request.headers.get("X-CoTeach-Progress"));
    if (compact) return Response.json({ backgroundEnabled: isBackgroundCourseGenerationEnabled(), job: await responseJob(job, true) });
    const course = await getCourse(courseId);
    const reviewAvailable = job && ["review_available", "paused"].includes(job.status);
    return Response.json({
      whiteboardAllowed: (await templateGenerationPermissions(courseId)).whiteboardAllowed,
      backgroundEnabled: isBackgroundCourseGenerationEnabled(),
      job: await responseJob(job),
      knowledgePreview: reviewAvailable && course
        ? {
            knowledgePoints: course.content.knowledgePoints,
            knowledgeGraph: course.content.knowledgeGraph ?? { nodes: [], edges: [] },
            knowledgeScopePlan: course.content.knowledgeScopePlan,
            courseEvidence: course.content.courseEvidence,
          }
        : null,
      outlinePreview: course?.content._openmaicSceneOutlines ?? [],
      blueprintPreview: course?.content.teachingBlueprint ?? null,
    });
  });
}

async function handlePost(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  return structuredResponse(async () => {
    const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
    if (requestedBy instanceof Response) return requestedBy;
    if (getOrganizationAi() && !getOrganizationProvider("providers")) return organizationCapabilityResponse("providers");
    const course = await loadPblTemplateCourse(courseId);
    if (!course) return Response.json({ error: "Course not found" }, { status: 404 });
    const body = await request.json().catch(() => null) as {
      teacherBrief?: unknown;
      supplementalAnswers?: unknown;
      resourcePackageId?: unknown;
      resourcePackageRevision?: unknown;
      preparationSessionId?: unknown;
      preparationRevision?: unknown;
      generationScope?: unknown;
      generationMode?: unknown;
      assessmentMode?: unknown;
      studentTimeReservePercent?: unknown;
      options?: Partial<NonNullable<QuickDesignRequest["options"]>>;
      referenceIds?: unknown;
      textbookSelections?: unknown;
    } | null;
    if (body?.studentTimeReservePercent !== undefined && !isValidStudentTimeReservePercent(body.studentTimeReservePercent)) {
      return Response.json({ error: "INVALID_STUDENT_TIME_RESERVE", detail: "学生机动时间须为 0%–15% 之间的整数。" }, { status: 400 });
    }
    const answers = body?.supplementalAnswers && typeof body.supplementalAnswers === "object"
      ? body.supplementalAnswers as Record<string, unknown> : {};
    const supplementalBrief = typeof answers.brief === "string" ? answers.brief.trim().slice(0, 4_000) : "";
    let teacherBrief = typeof body?.teacherBrief === "string" ? body.teacherBrief.trim().slice(0, 4_000) : supplementalBrief;
    if (body?.assessmentMode !== undefined
      && body.assessmentMode !== "adaptive"
      && body.assessmentMode !== "constructed-response") {
      return Response.json({ error: "INVALID_ASSESSMENT_MODE", detail: "小节测验模式无效，请刷新页面后重试。" }, { status: 400 });
    }
    if (body?.generationScope !== undefined
      && body.generationScope !== "full-course"
      && body.generationScope !== "test-lesson") {
      return Response.json({ error: "INVALID_GENERATION_SCOPE", detail: "课程生成范围无效，请刷新页面后重试。" }, { status: 400 });
    }
    let job = await designGenerationJobs.findUnique({ where: { courseId } });
    const previousRequest = job?.request as unknown as QuickDesignRequest | undefined;
    const hasPackageIdentifier = body?.resourcePackageId !== undefined || body?.resourcePackageRevision !== undefined;
    const hasPreparationIdentifier = body?.preparationSessionId !== undefined || body?.preparationRevision !== undefined;
    if (hasPackageIdentifier && hasPreparationIdentifier) {
      return Response.json({ error: 'GENERATION_SOURCE_CONFLICT', detail: '请选择交接包或协同备课中的一种生成来源。' }, { status: 400 });
    }
    let confirmedPreparation: QuickDesignRequest['confirmedPreparation'];
    if (hasPreparationIdentifier) {
      if (typeof body?.preparationSessionId !== 'string' || !body.preparationSessionId.trim()
        || typeof body?.preparationRevision !== 'number' || !Number.isInteger(body.preparationRevision) || body.preparationRevision < 1) {
        return Response.json({ error: 'INVALID_PREPARATION', detail: '协同备课标识或版本无效，请重新确认。' }, { status: 400 });
      }
      confirmedPreparation = await resolveConfirmedPreparation(courseId, body.preparationSessionId, body.preparationRevision, requestedBy);
      teacherBrief = confirmedPreparation.plan.teacherRequirements.join("\n");
    }
    const generationSettings = confirmedPreparation?.generationSettings ?? body;
    const requestedReserve = generationSettings?.studentTimeReservePercent ?? undefined;
    const hasStartedPackageImport = !hasPackageIdentifier && !hasPreparationIdentifier && Boolean(await resourcePackageJobs.findUnique({ where: { courseId } }));
    if (!hasPackageIdentifier && !hasPreparationIdentifier && (!previousRequest || previousRequest.resourcePackage || previousRequest.confirmedPreparation
      || course.content?.resourcePackage || course.content?.preparationSource === 'collaborative-preparation' || hasStartedPackageImport)) {
      return Response.json({ error: "RESOURCE_PACKAGE_REQUIRED", detail: "请先上传资源包、补充关键问题并确认教案，再开始生成课堂。" }, { status: 400 });
    }
    const suppliedReferenceIds = Array.isArray(body?.referenceIds)
      ? body.referenceIds.filter((id): id is string => typeof id === "string").slice(0, 4)
      : [];
    const suppliedTextbookSelections = parseTextbookSelections(body?.textbookSelections);
    if (suppliedTextbookSelections instanceof Response) return suppliedTextbookSelections;
    const selectionKey = (selections: CourseTextbookSelection[]) => JSON.stringify(selections.map((selection) => ({
      revisionId: selection.revisionId, primary: selection.primary, sectionIds: [...selection.sectionIds].sort(),
    })).sort((a, b) => a.revisionId.localeCompare(b.revisionId)));
    if (confirmedPreparation && ((body?.referenceIds !== undefined
      && JSON.stringify([...new Set(suppliedReferenceIds)].sort()) !== JSON.stringify([...confirmedPreparation.referenceIds].sort()))
      || (body?.textbookSelections !== undefined && selectionKey(suppliedTextbookSelections) !== selectionKey(confirmedPreparation.textbookSelections)))) {
      return Response.json({ error: 'PREPARATION_REFERENCES_CHANGED', detail: '参考资料或教材已改变，请在协同备课中重新确认后生成。' }, { status: 409 });
    }
    const referenceIds = confirmedPreparation?.referenceIds ?? suppliedReferenceIds;
    const textbookSelections = parseTextbookSelections(confirmedPreparation?.textbookSelections ?? suppliedTextbookSelections);
    if (textbookSelections instanceof Response) return textbookSelections;
    let referenceMaterials: QuickDesignRequest["referenceMaterials"] = [];
    let resourcePackage: QuickDesignRequest["resourcePackage"];
    try {
      const extraReferences = await resolveGenerationReferenceMaterials({
        courseId,
        uploadIds: referenceIds,
        uploadedById: requestedBy || null,
      });
      referenceMaterials = extraReferences;
      if (hasPackageIdentifier) {
        if (typeof body?.resourcePackageId !== "string" || !body.resourcePackageId.trim()
          || typeof body.resourcePackageRevision !== "number" || !Number.isInteger(body.resourcePackageRevision) || body.resourcePackageRevision < 1) {
          return Response.json({ error: "INVALID_RESOURCE_PACKAGE", detail: "资源包标识或版本无效，请重新确认资源包。" }, { status: 400 });
        }
        const confirmed = await resolveConfirmedResourcePackage(courseId, body.resourcePackageId, body.resourcePackageRevision, requestedBy);
        resourcePackage = confirmed.resourcePackage;
        referenceMaterials = [...confirmed.referenceMaterials, ...extraReferences];
      }
    } catch (error) {
      if (error instanceof GenerationReferenceError || error instanceof ResourcePackageError) {
        return Response.json({ error: error.code, detail: error.message }, { status: error.status });
      }
      throw error;
    }
    const requestedWhiteboard = generationSettings?.options?.enableInteractiveWhiteboard !== false;
    const mediaOptions = withOrganizationMediaPermissions({
      enableImageGeneration: generationSettings?.options?.enableImageGeneration !== false,
      enableTTS: generationSettings?.options?.enableTTS !== false,
      enableVideoGeneration: generationSettings?.options?.enableVideoGeneration === true,
      enableInteractiveWhiteboard: !previousRequest?.demoInteractionPolicy && requestedWhiteboard,
    });
    const quickRequest: QuickDesignRequest = {
      ...(previousRequest?.demoInteractionPolicy ? { demoInteractionPolicy: previousRequest.demoInteractionPolicy } : {}),
      ...(previousRequest?.hostMicrocoursePolicy ? { hostMicrocoursePolicy: previousRequest.hostMicrocoursePolicy } : {}),
      ...(previousRequest?.sectionLecturePolicy ? { sectionLecturePolicy: previousRequest.sectionLecturePolicy } : {}),
      ...(previousRequest?.priorTeachingEvidencePolicy ? { priorTeachingEvidencePolicy: previousRequest.priorTeachingEvidencePolicy } : {}),
      ...(previousRequest?.lectureAssessmentPolicy ? { lectureAssessmentPolicy: previousRequest.lectureAssessmentPolicy } : {}),
      ...(previousRequest?.learningEntryPolicy ? { learningEntryPolicy: previousRequest.learningEntryPolicy }
        : !previousRequest ? { learningEntryPolicy: 'budgeted-concrete-learning-entry-v1' as const } : {}),
      ...(previousRequest?.imageGuidanceVersion ? { imageGuidanceVersion: previousRequest.imageGuidanceVersion }
        : !previousRequest ? { imageGuidanceVersion: IMAGE_GUIDANCE_VERSION } : {}),
      ...(previousRequest?.whiteboardDemonstrationPolicy
        ? { whiteboardDemonstrationPolicy: previousRequest.whiteboardDemonstrationPolicy } : {}),
      ...(previousRequest?.teachingAnimationPolicy
        ? { teachingAnimationPolicy: previousRequest.teachingAnimationPolicy } : {}),
      ...(previousRequest?.teachingAnimationAuthoringVersion
        ? { teachingAnimationAuthoringVersion: previousRequest.teachingAnimationAuthoringVersion } : {}),
      ...(previousRequest?.whiteboardTeachingPolicy
        ? { whiteboardTeachingPolicy: previousRequest.whiteboardTeachingPolicy } : {}),
      courseId,
      authoringRequestId: job && !['failed', 'cancelled', 'completed'].includes(job.status)
        ? previousRequest?.authoringRequestId : randomUUID(),
      generationModelString: previousRequest ? previousRequest.generationModelString : findServerDefaultModelString(),
      ...(previousRequest ? {
        ...(previousRequest.authoringProjectionPolicy ? { authoringProjectionPolicy: previousRequest.authoringProjectionPolicy } : {}),
        ...(previousRequest.pageGuidancePolicy ? { pageGuidancePolicy: previousRequest.pageGuidancePolicy } : {}),
        ...(previousRequest.spotlightScopeVersion ? { spotlightScopeVersion: previousRequest.spotlightScopeVersion } : {}),
        ...(previousRequest.interactiveGenerationPolicy ? { interactiveGenerationPolicy: previousRequest.interactiveGenerationPolicy } : {}),
        ...(previousRequest.outputBudgetPolicy ? { outputBudgetPolicy: previousRequest.outputBudgetPolicy } : {}),
        ...(previousRequest.generationPolicyVersion ? { generationPolicyVersion: previousRequest.generationPolicyVersion } : {}),
        ...(previousRequest.inputEncodingPolicy ? { inputEncodingPolicy: previousRequest.inputEncodingPolicy } : {}),
        ...(previousRequest.generationSchedulingVersion ? { generationSchedulingVersion: previousRequest.generationSchedulingVersion } : {}),
      } : { ...resolveCourseGenerationPolicyPins(), ...newCourseGenerationExecutionPins() }),
      systemMode: getOpenPblSystemMode(),
      teacherBrief,
      ...(requestedReserve !== undefined
        ? { studentTimeReservePercent: requestedReserve as number }
        : previousRequest
          ? previousRequest.studentTimeReservePercent !== undefined ? { studentTimeReservePercent: previousRequest.studentTimeReservePercent } : {}
          : { studentTimeReservePercent: DEFAULT_STUDENT_TIME_RESERVE_PERCENT }),
      ...(confirmedPreparation ? { confirmedPreparation } : {}),
      ...(resourcePackage ? { resourcePackage, supplementalAnswers: { brief: supplementalBrief || teacherBrief } } : {}),
      referenceMaterials,
      textbookSelections,
      generationScope: generationSettings?.generationScope === "test-lesson"
        ? "test-lesson"
        : "full-course",
      generationMode: generationSettings?.generationMode === "deep-interaction"
        ? "deep-interaction"
        : "standard",
      ...(!previousRequest ? newInteractiveGenerationPins({ generationMode: generationSettings?.generationMode === 'deep-interaction'
        ? 'deep-interaction' : 'standard' }) : {}),
      ...(previousRequest?.generationContractVersion
        ? { generationContractVersion: previousRequest.generationContractVersion }
        : !previousRequest || confirmedPreparation ? { generationContractVersion: 3 as const } : {}),
      assessmentMode: generationSettings?.assessmentMode === "constructed-response"
        ? "constructed-response"
        : generationSettings?.assessmentMode === "adaptive"
          ? "adaptive"
          : previousRequest?.assessmentMode === "constructed-response"
            ? "constructed-response"
            : "adaptive",
      options: mediaOptions,
    };
    const sameSubmittedRequest = previousRequest
      && isSameCourseDesignRequest({ ...previousRequest, textbookEvidence: undefined }, quickRequest);
    if (sameSubmittedRequest) {
      quickRequest.textbookSelections = previousRequest.textbookSelections;
      quickRequest.textbookEvidence = previousRequest.textbookEvidence;
    } else if (job && ["queued", "running", "review_available", "paused", "cancelling"].includes(job.status)) {
      return Response.json({ error: "GENERATION_REQUEST_CONFLICT", detail: "当前生成仍在使用已确认的课程要求，请先中断当前任务后再应用新来源或新要求。" }, { status: 409 });
    } else if ((resourcePackage || confirmedPreparation) && textbookSelections.length) {
      quickRequest.textbookEvidence = await resolveCourseEvidenceSnapshot({
        courseId,
        selections: textbookSelections,
        upstreamKnowledgePoints: confirmedPreparation ? preparationTeachingPoints(confirmedPreparation) : resourcePackageTeachingPoints(resourcePackage),
        teacherBrief,
        includeDescendantSections: true,
      });
    }
    // Server default changes never turn an unchanged teacher request into a
    // new purchase or discard the model identity of its saved responses.
    if (!isSameCourseDesignRequest(previousRequest, quickRequest)) {
      if (requestedReserve === undefined) quickRequest.studentTimeReservePercent = DEFAULT_STUDENT_TIME_RESERVE_PERCENT;
      quickRequest.generationModelString = findServerDefaultModelString();
      Object.assign(quickRequest, resolveCourseGenerationPolicyPins(), newCourseGenerationExecutionPins());
      Object.assign(quickRequest, newInteractiveGenerationPins(quickRequest));
      const permissions = await templateGenerationPermissions(courseId);
      quickRequest.demoInteractionPolicy = permissions.demoInteractionPolicy;
      quickRequest.options = { ...mediaOptions, enableInteractiveWhiteboard: permissions.whiteboardAllowed && requestedWhiteboard };
      quickRequest.lectureAssessmentPolicy = SHORT_LECTURE_ASSESSMENT_POLICY;
      quickRequest.learningEntryPolicy = 'budgeted-concrete-learning-entry-v1';
      quickRequest.sectionLecturePolicy = CURRENT_SECTION_LECTURE_POLICY;
      // Only the first job of the explicitly selected unpublished trial can acquire this pin.
      if (!job && (course.status === 'draft' || course.status === 'preparing')
        && course.id === process.env.OPENPBL_PRIOR_TEACHING_EVIDENCE_TRIAL_COURSE_ID) {
        quickRequest.priorTeachingEvidencePolicy = PRIOR_TEACHING_EVIDENCE_POLICY;
      } else {
        delete quickRequest.priorTeachingEvidencePolicy;
      }
      quickRequest.imageGuidanceVersion = IMAGE_GUIDANCE_VERSION;
      delete quickRequest.hostMicrocoursePolicy;
    }
    // An identical retry resumes its saved manuscript and board policy. Only
    // a fresh authoring request adopts the new default.
    if (!job || (['failed', 'cancelled', 'completed'].includes(job.status)
      && Boolean(resourcePackage || confirmedPreparation)
      && !isSameCourseDesignRequest(previousRequest, quickRequest))) {
      if (quickRequest.options?.enableInteractiveWhiteboard === false) {
        delete quickRequest.whiteboardTeachingPolicy;
        delete quickRequest.whiteboardDemonstrationPolicy;
        delete quickRequest.teachingAnimationPolicy;
        delete quickRequest.teachingAnimationAuthoringVersion;
      } else {
        quickRequest.whiteboardTeachingPolicy = 'reasoning-board-v1';
        quickRequest.teachingAnimationPolicy = newCourseTeachingAnimationPolicy();
        quickRequest.teachingAnimationAuthoringVersion = teachingAnimationAuthoringVersionForNewRequest(quickRequest.teachingAnimationPolicy);
      }
    }
    if (!resourcePackage && !confirmedPreparation && !isSameCourseDesignRequest(previousRequest, quickRequest)) {
      return Response.json({ error: "RESOURCE_PACKAGE_REQUIRED", detail: "历史无资源包任务仅支持按原参数恢复；新建或修改生成要求请先上传资源包。" }, { status: 400 });
    }
    // Preserve saved trial semantics on an identical resume. Fresh trials use
    // the production section author with a bounded first-section scope.
    if (quickRequest.generationScope === 'test-lesson') {
      if (previousRequest?.testLessonPlanning) quickRequest.testLessonPlanning = previousRequest.testLessonPlanning;
      else if (!job || !isSameCourseDesignRequest(previousRequest, quickRequest)) {
        quickRequest.testLessonPlanning = 'first-section-v1';
        quickRequest.generationContractVersion = 3;
      }
    }
    try {
      assertRequestedClassroomMediaProviders({
        ...quickRequest.options,
        // Resumes can already have every required audio file.
        requireNewSpeech: quickRequest.options?.enableTTS === true && (!job
          || (['completed', 'failed', 'cancelled'].includes(job.status)
            && !isSameCourseDesignRequest(job.request, quickRequest))),
      });
    } catch (error) {
      const configurationError = classroomMediaConfigurationErrorResponse(error);
      if (!configurationError) throw error;
      return Response.json({
        error: configurationError.code,
        detail: configurationError.message,
      }, { status: 409 });
    }
    const requestJson = quickRequest as unknown as Prisma.InputJsonValue;
    const estimate = initialQuickGenerationEstimateSeconds(
      quickRequest.options,
      quickRequest.systemMode,
    );
    if (
      job
      && persistedJobMode(job) !== quickRequest.systemMode
      && ["queued", "running", "review_available", "paused", "cancelling"].includes(job.status)
    ) {
      return Response.json({
        error: "OTHER_SYSTEM_GENERATION_RUNNING",
        detail: "该课程正在由另一套启动模式生成，请等待当前任务结束后再切换生成。",
      }, { status: 409 });
    }

    if (resourcePackage && course.content?.preparationSource === 'collaborative-preparation') {
      await updateCourse(courseId, (current) => ({ ...current, content: { ...current.content, preparationSource: 'resource-package' } }));
    }
    if (!job) {
      job = await designGenerationJobs.create({
        data: { courseId, requestedBy: requestedBy || null, request: requestJson, estimatedRemainingSeconds: estimate },
      });
    } else if (
      job.status === "failed"
      || job.status === "cancelled"
      || (job.status === "completed" && !isSameCourseDesignRequest(job.request, quickRequest))
    ) {
      if (isSameCourseDesignRequest(job.request, quickRequest)) {
        job = await recoverCourseGeneration('design', courseId, {
          requestId: `legacy-post:${job.id}:${job.version}`, expectedVersion: job.version,
        }, requestedBy) ?? job;
      } else try {
        job = await designGenerationJobs.replace({
          newSubmission: true,
          where: { id: job.id, status: job.status, version: job.version },
          checkpointPolicy: "all",
          data: {
            status: "queued",
            step: "queued",
            reviewStatus: "unavailable",
            reviewAvailableUntil: null,
            stepIndex: 0,
            progress: 0,
            message: "快速生成任务已重新提交",
            currentCall: null,
            estimatedRemainingSeconds: estimate,
            tokenUsage: 0,
            tokenUsageCalls: 0,
            request: requestJson,
            trace: [],
            qualityReport: Prisma.JsonNull,
            error: null,
            startedAt: null,
            completedAt: null,
            lastHeartbeatAt: null,
            retryAt: null,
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

    const backgroundEnabled = isBackgroundCourseGenerationEnabled();
    if (!backgroundEnabled && job.status === "queued") {
      const claimed = await claimQueuedCourseDesignJob(job);
      job = claimed ?? await designGenerationJobs.findUnique({ where: { id: job.id } }) ?? job;
      if (claimed) after(() => runCourseDesignJob(claimed));
    }

    return Response.json({ backgroundEnabled, job: await responseJob(job) }, { status: 202 });
  });
}

async function handlePatch(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  return structuredResponse(async () => {
    const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
    if (requestedBy instanceof Response) return requestedBy;
    const body = await request.json().catch(() => null) as {
      action?: unknown;
      reviewKind?: unknown;
      knowledgePoints?: unknown;
      knowledgeGraph?: unknown;
      lessonOutline?: unknown;
      sceneOutlines?: unknown;
      testSectionId?: unknown;
      requestId?: unknown;
      expectedVersion?: unknown;
    } | null;
    if (body?.action !== "pause" && body?.action !== "resume"
      && body?.action !== "resume-saved-first-draft" && body?.action !== "promote-test-lesson" && body?.action !== 'recover') {
      return Response.json({ error: "INVALID_REVIEW_ACTION" }, { status: 400 });
    }

    if (body.action === 'recover' || body.action === 'resume-saved-first-draft') {
      const existing = body.action === 'recover' ? null : await designGenerationJobs.findUnique({ where: { courseId } });
      if (body.action !== 'recover' && !existing) return Response.json({ error: 'FAST_GENERATION_NOT_FOUND' }, { status: 404 });
      let recovered;
      try { recovered = await recoverCourseGeneration('design', courseId, body.action === 'recover' ? body : {
        requestId: `legacy-draft:${existing!.id}:${existing!.version}`, expectedVersion: existing!.version,
      }, requestedBy); }
      catch (error) {
        if (error instanceof GenerationRecoveryError) return Response.json({ error: error.code, detail: error.message }, { status: error.status });
        throw error;
      }
      if (!recovered) return Response.json({ error: 'FAST_GENERATION_NOT_FOUND' }, { status: 404 });
      const backgroundEnabled = isBackgroundCourseGenerationEnabled();
      if (!backgroundEnabled && recovered.status === 'queued') {
        const claimed = await claimQueuedCourseDesignJob(recovered, '正在恢复课程生成');
        if (claimed) { recovered = claimed; after(() => runCourseDesignJob(claimed)); }
      }
      return Response.json({ backgroundEnabled, job: await responseJob(recovered) }, { status: 202 });
    }

    if (body.action === "promote-test-lesson") {
      const promoted = await promoteTestLessonToFullCourse(courseId);
      const backgroundEnabled = isBackgroundCourseGenerationEnabled();
      let job = promoted.designJob;
      if (!backgroundEnabled && job.status === 'queued') {
        const claimed = await claimQueuedCourseDesignJob(job);
        if (claimed) { job = claimed; after(() => runCourseDesignJob(claimed)); }
      }
      return Response.json({
        backgroundEnabled,
        job: await responseJob(job),
      }, { status: 202 });
    }

    let job = body.action === "pause"
      ? await pauseCourseDesignForOutlineReview(courseId)
        : await resumeCourseDesignAfterOutlineReview(courseId, {
          actorId: requestedBy,
          reviewKind: body.reviewKind === "knowledge"
            ? "knowledge"
            : body.reviewKind === "capacity"
              ? "capacity"
              : "outline",
          knowledgePoints: Array.isArray(body.knowledgePoints)
            ? body.knowledgePoints.slice(0, 120) as KnowledgePoint[]
            : undefined,
          knowledgeGraph: body.knowledgeGraph && typeof body.knowledgeGraph === "object"
            ? body.knowledgeGraph as KnowledgeGraph
            : undefined,
          lessonOutline: Array.isArray(body.lessonOutline)
            ? body.lessonOutline.slice(0, 240) as LessonOutlineSection[]
            : undefined,
          sceneOutlines: Array.isArray(body.sceneOutlines)
            ? body.sceneOutlines.slice(0, 240) as OpenMaicSceneOutlineSnapshot[]
            : undefined,
          testSectionId: typeof body.testSectionId === "string" ? body.testSectionId : undefined,
        });
    if (!job) return Response.json({ error: "FAST_GENERATION_NOT_FOUND" }, { status: 404 });

    const backgroundEnabled = isBackgroundCourseGenerationEnabled();
    if (body.action === "resume"
      && !backgroundEnabled && job.status === "queued") {
      const claimed = await claimQueuedCourseDesignJob(job,
        body.reviewKind === "capacity"
            ? "正在按教师决定的范围与时长继续生成"
            : body.reviewKind === "knowledge"
              ? "正在按教师确认的知识图谱继续生成"
              : "正在按教师确认的大纲继续生成");
      job = claimed ?? await designGenerationJobs.findUnique({ where: { id: job.id } }) ?? job;
      if (claimed) after(() => runCourseDesignJob(claimed));
    }

    const course = ["review_available", "paused"].includes(job.status)
      ? await getCourse(courseId)
      : null;
    return Response.json({
      backgroundEnabled,
      job: await responseJob(job),
      knowledgePreview: course
        ? {
            knowledgePoints: course.content.knowledgePoints,
            knowledgeGraph: course.content.knowledgeGraph ?? { nodes: [], edges: [] },
          }
        : null,
      outlinePreview: course?.content._openmaicSceneOutlines ?? [],
    });
  });
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  return structuredResponse(async () => {
    const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
    if (requestedBy instanceof Response) return requestedBy;
    const job = await cancelCourseDesignJob(courseId);
    return Response.json({
      backgroundEnabled: isBackgroundCourseGenerationEnabled(),
      job: await responseJob(job),
    });
  });
}

export const POST = withOrganizationAiRequest(handlePost, "teacher");
export const PATCH = withOrganizationAiRequest(handlePatch, "teacher");
