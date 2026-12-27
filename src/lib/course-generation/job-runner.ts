import { isCompleteSupplementScene } from './interactive-supplement-plan';
import { hasPblRoutingMetadata, isStudentAiLearningScene } from '@openmaic/lib/pbl/scene-routing';
import { withTeacherOrganizationAi } from "@/lib/organizations/ai-context";
import { withOrganizationMediaPermissions } from "@/lib/organizations/media-policy";
import { durableAdaptiveResource, adaptiveResourceSourceFingerprint } from './adaptive-resource-checkpoints';
import { courseWorkerScheduler } from '@/lib/course-generation/worker-scheduler';
import { insertClassroomSupplement } from '@/lib/course-design/workspace';
import { INTERACTIVE_GENERATION_POLICY, isOpenMaicInteractivePolicy } from '@openmaic/generation';
import { deferUnsentCourseGeneration } from './admission-requeue';
import { isExternalCourseGenerationWorkerEnabled } from './capability';
import { createCourseGenerationUsageRecorder } from '@/lib/course-generation/usage-ledger';
import { activeCourseResourcePackage, assertCurrentPreparationSource, hasCurrentPreparationSource, type PreparationIdentity } from "@/lib/course-design/preparation-source";
import path from "node:path";
import { bindTeachingManuscript, teachingManuscripts, type TeachingManuscript } from '@/lib/course-design/teaching-manuscript';
import { randomUUID } from "node:crypto";
import { assertGenerationCourseActive, CourseGenerationInactiveError, runWithGenerationExecution } from './execution-context';
import { watchGenerationCancellation } from './cancellation-watch';
import { withGenerationResource } from './scheduling-controller';
import { reconcileKnownGenerationProviderQuota } from './provider-quota-ledger';
import { runWithGenerationPerformance, markGenerationMilestone } from './performance';
import { createGenerationProgressWriter } from './progress-persistence';
import { generateAndSaveCourseMindMap, prepareCourseMindMap, type CourseMindMapDraft } from '@/lib/course-mind-map/job';
import type { CourseMindMapCheckpoint } from '@/lib/course-mind-map/generation';
import { readFile } from "node:fs/promises";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { CourseGenerationJob } from "@/lib/course-generation/job-storage";
import { COURSE_FINALIZATION_STEP, COURSE_MIND_MAP_STEP, loadGenerationCheckpoints, loadGenerationCheckpoint, loadGenerationRecoveryCheckpoints, saveGenerationCheckpoint, saveSourceNarrationBaselineCheckpoint, resetGenerationCheckpoints, resetPreparedOutlinesCheckpoint, countGenerationPageCheckpoints } from "./checkpoint-storage";
import { contentGenerationJobs } from "@/lib/course-generation/job-storage";
import { AUTHORING_RESPONSE_PREFIX, restoreAuthoringResponse, indexSceneStageAuthoringCheckpoints, previousStageAuthoringPrompts,
  deferAuthoringResponse, type AuthoringResponseCheckpoint, type IndexedAuthoringResponseCheckpoint } from './authoring-checkpoints';
import { COURSE_FIRST_PASS_CONTRACT_VERSION } from './first-pass-policy';
import { planFailedStageRegeneration, explicitFailedStageRequestIdentity } from './failed-stage-regeneration';
import { createLogger } from "@openmaic/lib/logger";
import {
  generateClassroom,
  fingerprintTestLessonSources,
  hasCompletedTestLessonPrefix,
  hasCompletedTestLessonScenes,
  textbookImagesForOutline,
  type ClassroomGenerationProgress,
  type GenerateClassroomInput,
  type GenerateClassroomOptions,
  type NativeRenderRepairCheckpoint,
} from "@openmaic/lib/server/classroom-generation";
import {
  generateClassroomAssets,
  type ClassroomAssetGenerationProgress,
} from "@openmaic/lib/server/classroom-asset-generation";
import { reusePersistedSceneAssets } from "@openmaic/lib/server/classroom-asset-recovery";
import { INTERACTIVE_HOST_MICROCOURSE_POLICY, nativePromptVersionForPolicy, resolveCourseGenerationPolicyPins, usesFirstPassInteractiveMicrocourse, usesParallelInteractiveMicrocourse, usesPlayerManagedInteractiveMicrocourse } from '@/lib/openmaic/generation/course-generation-policy';
import { readClassroom } from "@openmaic/lib/server/classroom-storage";
import { signFirstPassCourseDelivery } from '@/lib/course-quality-review/review-service';
import { splitGeneratedClassroom } from "@/lib/openmaic-bridge/server-classroom-split";
import { classifyScenes } from '@/lib/openmaic-bridge/scene-classifier';
import { linkClassroomToCourse } from "@/lib/openmaic-bridge/course-linker";
import {
  isAbortError,
} from "@openmaic/lib/generation/generation-retry";
import { getCourse, updateCourse } from "@/lib/session/server-store";
import { resolveCourseTextbookFigures, hydrateCourseEvidenceFigureReferences } from "@/lib/textbook/course-evidence";
import { assertRequiredTextbookFiguresAvailable, bindRequiredTextbookFiguresToOutlines,
  type FigureSequenceContract } from "@/lib/textbook/course-visual-binding";
import { formatCourseEvidenceContext, resolveCourseSourceSequenceContracts } from "@/lib/textbook/course-evidence-types";
import { scopeSourceSequenceContracts } from '@/lib/textbook/source-sequence-use';
import { scopeCourseTextbookFigures } from '@/lib/textbook/figure-use';
import { hasCompatibleKnowledgeLecturePageBudget, hasExactKnowledgeLecturePageBudget, isNewSystemAiTimingPlan } from "@/lib/classroom/new-system-course";
import {
  adaptiveBranchGenerationSignature,
  selectAdaptiveBranchesForGeneration,
} from "@/lib/teacher/adaptive-resource-generation";
import type { GeneratedSlideContent, SceneOutline } from "@/lib/openmaic/types/generation";
import type { AssessmentMode } from "@/lib/openmaic/types/generation";
import { runWithCourseGenerationLlmContext } from "@/lib/course-generation/llm-concurrency";
import type { Scene } from "@openmaic/lib/types/stage";
import {
  canReplayInterruptedSceneStageAttempt,
  fingerprintSceneOutline,
  fingerprintGenerationValue,
  restoreSceneCheckpoint,
  restoreSceneStageAttemptCount,
  migrateSceneStageAttemptInputFingerprint,
  restoreSceneStageCheckpoint,
  SCENE_STAGE_CHECKPOINT_VERSION,
  sceneStageRequestCheckpointKey,
  type PageCheckpointSnapshot,
  type SceneGenerationCheckpointStage,
  type SceneStageAttemptSnapshot,
  type SceneStageCheckpointSnapshot,
  type SceneStageRequestIdentity,
} from "@/lib/course-generation/page-checkpoints";
import {
  SECTION_CAPACITY_CHECKPOINT_PREFIX, restoreSectionCapacityCheckpoint,
  type SectionCapacityRecoveryCheckpoint,
} from "./section-capacity-checkpoints";
import {
  SOURCE_CONTENT_CHECKPOINT_PREFIX,
  SOURCE_NARRATION_BASELINE_POLICY, fingerprintSourceContent, sourceTeachingSectionId,
  restoreSourceContentCheckpoint, type SourceContentRecoveryCheckpoint,
  findClassroomSourceContentIssues, sourceContentDiagnosticWarnings,
} from "./source-content-acceptance";
import {
  ADAPTIVE_RESOURCE_CONCURRENCY,
  runAdaptiveResourcePool,
} from "@/lib/course-generation/adaptive-resource-pool";
import type { AdaptivePreparedBranchResource, Course, CourseContent, KnowledgePoint, LessonOutlineSection, OpenMaicSceneOutlineSnapshot, TeachingBlueprintPage } from "@/lib/session/types";
import { buildAdaptiveBranchTeachingContext, buildAdaptiveBranchSceneOutline } from "./adaptive-teaching-context";
import { ensureTeachingToolPlans } from "@/lib/openmaic/generation/teaching-tool-plan";
import { TeachingPagePreflightError } from '@/lib/openmaic/generation/teaching-page-preflight';
import {
  COURSE_COVER_GENERATION_SPEC,
} from "@/lib/course-cover";
import { generateCourseCoverImageOnServer } from "@/lib/course-cover-server";
import { buildCourseCoverPlanningInput } from '@/lib/course-cover-planner-server';
import { TEMPLATE_COVER_MEDIA_PREFIX } from "@/lib/platform/classroom-cover";
import {
  serializeCourseGenerationFailure,
} from "@/lib/course-generation/failure-policy";
import {
  auditCourseGeneratedResources,
  type CourseResourceIssue,
} from "@/lib/course-generation/resource-audit-server";
import { summarizeGeneratedMediaReadiness, assertRequiredClassroomResources } from "@/lib/course-generation/resource-readiness";
import { estimateRemainingSeconds } from "@/lib/course-generation/progress-estimate";
import { deriveKnowledgeLectureSectionsFromOutlines } from "@/lib/knowledge-lecture";
import { COURSE_DESIGN_WORKSPACE_SECTIONS, mergeCourseDesignClassroomScenes } from "@/lib/course-design/workspace";
import {
  getOutlineSourcePageIds,
  hasCompatibleOutlinePlan,
  hasCompleteGenerationOutlineCoverage,
  isOutlineWithinSourceSelection,
  resolveGenerationOutlineSelection,
  type ClassroomGenerationScope,
  type GenerationPlanIdentity,
  type TestLessonGenerationTarget,
} from "@/lib/course-generation/generation-scope";

const log = createLogger("CourseGenerationWorker");
const HEARTBEAT_INTERVAL_MS = 5_000;
const LEASE_DURATION_MS = 30_000;
const WORKER_ID = `course-content:${process.pid}:${randomUUID()}`;
const MAX_STORED_EVENTS = 80;

/** Source adoption retains its historical identity shape. The separate
 * server-only authoring directory resolves actual teaching refs, never source
 * checkpoint identity or additional page responsibilities. */
export function buildCourseGenerationKnowledgeContext(
  knowledgePoints: readonly Pick<KnowledgePoint, 'id' | 'evidenceItemIds' | 'authoring' | 'teachingSelection'>[] | undefined,
  sourceSelectionPolicy?: 'selected-materials-v1',
) {
  return {
    sourceKnowledgePoints: knowledgePoints?.map((point) => ({ id: point.id,
      ...(sourceSelectionPolicy && point.teachingSelection ? { teachingSelection: structuredClone(point.teachingSelection) } : {}),
      ...(point.evidenceItemIds !== undefined ? { evidenceItemIds: [...point.evidenceItemIds] } : {}) })),
    teachingAuthoringKnowledge: knowledgePoints?.flatMap((point) => point.authoring
      ? [{ id: point.id, authoring: point.authoring }] : []),
  };
}

export async function hydrateTextbookFigureBytes(
  images: readonly NonNullable<GenerateClassroomInput["textbookImages"]>[number][] | undefined,
  signal?: AbortSignal,
): Promise<NonNullable<GenerateClassroomInput["textbookImages"]> | undefined> {
  signal?.throwIfAborted();
  if (!images?.length) return undefined;
  const assetIds = [...new Set(images.map((image) => image.assetId))];
  const assets = await prisma.fileAsset.findMany({
    where: { id: { in: assetIds }, deletedAt: null },
    select: { id: true, storageKey: true, mimeType: true, size: true },
  });
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));
  signal?.throwIfAborted();
  const uploadDir = process.env.UPLOAD_DIR?.trim() || path.resolve(".openpbl-data", "uploads");
  const hydrated = await Promise.all(images.map(async (image) => {
    signal?.throwIfAborted();
    const asset = assetById.get(image.assetId);
    const invalidReason = !asset
      ? "文件记录不存在或已删除"
      : !asset.mimeType.startsWith("image/")
        ? `文件类型无效：${asset.mimeType}`
        : path.basename(asset.storageKey) !== asset.storageKey
          ? "存储路径无效"
          : Number(asset.size) > 16 * 1024 * 1024
            ? "文件超过 16MB"
            : undefined;
    if (invalidReason) {
      if (image.required) throw new Error(`必用教材原图 ${image.figureId} 不可读取：${invalidReason}`);
      return image;
    }
    if (!asset) return image;
    const bytes = await readFile(/* turbopackIgnore: true */ path.join(uploadDir, asset.storageKey), { signal })
      .catch(() => { signal?.throwIfAborted(); return null; });
    signal?.throwIfAborted();
    if (!bytes || bytes.byteLength !== Number(asset.size)) {
      if (image.required) throw new Error(`必用教材原图 ${image.figureId} 不可读取：文件缺失或大小不一致`);
      return image;
    }
    return {
      ...image,
      publicSrc: image.src,
      src: `data:${asset.mimeType};base64,${bytes.toString("base64")}`,
    };
  }));
  return hydrated;
}
function mediaFailuresFromAudit(issues: CourseResourceIssue[]): Array<{
  elementId: string;
  type: "image" | "video";
  error: string;
}> {
  return issues.flatMap((issue) => {
    const match = /^media:(image|video):(.+)$/.exec(issue.id);
    return match
      ? [{ type: match[1] as "image" | "video", elementId: match[2], error: issue.detail }]
      : [];
  });
}

type StoredCheckpointState = {
  preparedOutlines: SceneOutline[];
  checkpoints: Map<string, PageCheckpointSnapshot>;
  stageCheckpoints: Map<string, SceneStageCheckpointSnapshot>;
  stageAttemptCheckpoints: Map<string, SceneStageAttemptSnapshot>;
  authoringResponses: Map<string, IndexedAuthoringResponseCheckpoint>;
  auxiliaryAuthoringStates: Map<string, {
    modelFingerprint: string; inputFingerprint: string; attemptsStarted: number; rawResponse?: string; complete?: boolean;
    deferredResponseStep?: string;
  }>;
  teachingSectionCheckpoints: Map<string, TeachingSectionCheckpointSnapshot>;
  sectionCapacityCheckpoints: Map<string, SectionCapacityRecoveryCheckpoint>;
  sourceContentCheckpoints: Map<string, SourceContentRecoveryCheckpoint>;
  courseFinalization: unknown;
  sourceNarrationBaseline: unknown;
  authoringHistory: Array<{ request: unknown; stages: unknown[] }>;
};

/** Execution-guarded writes and request-guarded reads keep the one optional
 * section repair budget durable without treating stale work as fresh budget. */
export function nativeRenderRepairCheckpointCallbacks(jobId: string, executionId: string, requestFingerprint: string):
  Pick<GenerateClassroomOptions, 'loadNativeRenderRepairCheckpoint' | 'onNativeRenderRepairCheckpoint'> {
  return {
    loadNativeRenderRepairCheckpoint: async (sectionId) => {
      const row = await prisma.generationCheckpoint.findUnique({
        where: { jobId_step: { jobId, step: `native-render-repair:${sectionId}` } }, select: { state: true },
      });
      if (!row) return null;
      const saved = row.state;
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)
        || saved.requestFingerprint !== requestFingerprint) {
        throw Object.assign(new Error('已保存排版修复检查点属于不同的生成请求'),
          { code: 'NATIVE_RENDER_REPAIR_IDENTITY_MISMATCH', isRetryable: false });
      }
      return saved;
    },
    onNativeRenderRepairCheckpoint: async (checkpoint: NativeRenderRepairCheckpoint) => {
      await saveGenerationCheckpoint(jobId, `native-render-repair:${checkpoint.sectionId}`,
        { ...checkpoint, requestFingerprint }, { executionId });
    },
  };
}

type TeachingSectionCheckpointSnapshot = {
  schemaVersion: 1;
  sectionKey: string;
  inputFingerprint: string;
  modelFingerprint: string;
  briefs: Array<[string, unknown]>;
};

type GeneratedClassroomSnapshot = Awaited<ReturnType<typeof generateClassroom>>;
type SplitClassroomSnapshot = Awaited<ReturnType<typeof splitGeneratedClassroom>>;
type CourseFinalizationCheckpoint = {
  schemaVersion: 1;
  inputFingerprint: string;
  /** Source and canonical speech identity, required when restoring spoken output. */
  sourceContextFingerprint?: string;
  generated: GeneratedClassroomSnapshot;
  split?: SplitClassroomSnapshot;
  courseLinkedAt?: string;
  assetsCompletedAt?: string;
  teachingTimingAudit?: Awaited<ReturnType<typeof generateClassroomAssets>>;
};

export type SourceNarrationBaselineCheckpoint = {
  schemaVersion: 1;
  planningPolicy: typeof SOURCE_NARRATION_BASELINE_POLICY;
  requestFingerprint: string;
  sourceContextFingerprint: string;
  modelFingerprint: string;
  finalization: CourseFinalizationCheckpoint;
  narrationStages: SceneStageCheckpointSnapshot[];
  bodyStages: SceneStageCheckpointSnapshot[];
};

function stageSlideContent(checkpoint: SceneStageCheckpointSnapshot | undefined): GeneratedSlideContent | null {
  const payload = checkpoint?.payload;
  if (!payload || typeof payload !== 'object' || !('content' in payload) || !payload.content
    || typeof payload.content !== 'object' || !('elements' in payload.content)
    || !Array.isArray(payload.content.elements)) return null;
  return payload.content as GeneratedSlideContent;
}

/** A baseline is original authoring evidence, not another finalized result.
 * Verify the full submitted scope and exact current page plan, then bind each
 * original narration to its actual page/body/model rather than a linked class. */
export function restoreSourceNarrationBaselineCheckpoint(
  value: unknown,
  request: PersistedCourseGenerationRequest,
  preparedOutlines: readonly SceneOutline[],
  sourceContextFingerprint: string,
): SourceNarrationBaselineCheckpoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const baseline = value as Partial<SourceNarrationBaselineCheckpoint>;
  if (baseline.schemaVersion !== 1 || baseline.planningPolicy !== SOURCE_NARRATION_BASELINE_POLICY
    || baseline.requestFingerprint !== fingerprintCourseFinalizationRequest(request)
    || typeof sourceContextFingerprint !== 'string' || !sourceContextFingerprint
    || baseline.sourceContextFingerprint !== sourceContextFingerprint
    || typeof baseline.modelFingerprint !== 'string' || !baseline.modelFingerprint
    || !Array.isArray(baseline.narrationStages) || !Array.isArray(baseline.bodyStages)) return null;
  const finalization = restoreCourseFinalizationCheckpoint(baseline.finalization, request, preparedOutlines);
  if (!finalization) return null;
  const actual = finalization.generated.assetContext.outlines;
  const expected = resolveGenerationOutlineSelection(preparedOutlines.length ? preparedOutlines : actual,
    request.generationScope === 'test-lesson' ? request.testLesson?.sceneOutlineIds ?? [] : undefined);
  if (!expected) return null;
  const expectedById = new Map(expected.map((outline) => [outline.id, fingerprintSceneOutline(outline)]));
  if (expectedById.size !== expected.length || actual.length !== expected.length
    || actual.some((outline) => expectedById.get(outline.id) !== fingerprintSceneOutline(outline))) return null;
  const pages = actual.filter((outline) => outline.type === 'slide' && outline.generationPurpose === 'knowledge-teaching');
  if (!pages.length || baseline.narrationStages.length !== pages.length || baseline.bodyStages.length !== pages.length
    || new Set(baseline.narrationStages.map((stage) => stage?.pageKey)).size !== pages.length
    || new Set(baseline.bodyStages.map((stage) => stage?.pageKey)).size !== pages.length) return null;
  const scenes = new Map(finalization.generated.scenes.map((scene) => [scene.outlineId, scene]));
  for (const outline of pages) {
    const narration = baseline.narrationStages.find((stage) => stage?.pageKey === outline.id);
    const body = baseline.bodyStages.find((stage) => stage?.pageKey === outline.id);
    if (typeof narration?.inputFingerprint !== 'string' || !narration.inputFingerprint
      || typeof body?.inputFingerprint !== 'string' || !body.inputFingerprint) return null;
    const narrationPayload = restoreSceneStageCheckpoint({ outline, stage: 'narration', checkpoint: narration,
      modelFingerprint: baseline.modelFingerprint, inputFingerprint: narration.inputFingerprint });
    const bodyPayload = restoreSceneStageCheckpoint({ outline, stage: 'content', checkpoint: body,
      modelFingerprint: baseline.modelFingerprint, inputFingerprint: body.inputFingerprint });
    const bodyContent = stageSlideContent(body);
    const scene = scenes.get(outline.id);
    if (!bodyPayload || !bodyContent || scene?.content?.type !== 'slide' || !narrationPayload
      || typeof narrationPayload !== 'object' || !('teachingNarration' in narrationPayload)
      || !narrationPayload.teachingNarration || typeof narrationPayload.teachingNarration !== 'object'
      || !('pageId' in narrationPayload.teachingNarration) || narrationPayload.teachingNarration.pageId !== outline.id
      || !('segments' in narrationPayload.teachingNarration) || !Array.isArray(narrationPayload.teachingNarration.segments)) return null;
    const segments = narrationPayload.teachingNarration.segments;
    if (!segments.length || segments.some((segment) => !segment || typeof segment.id !== 'string'
      || typeof segment.text !== 'string' || !segment.text.trim())) return null;
    const originalSpeech = (scene.actions ?? []).flatMap((action) => action.type === 'speech'
      ? [{ id: action.id, text: action.text }] : []);
    if (fingerprintGenerationValue(segments.map((segment) => ({ id: segment.id, text: segment.text })))
      !== fingerprintGenerationValue(originalSpeech)) return null;
    // The finalization may have attached accepted image/video bytes. Only the
    // existing same-resource media promotion can explain a body difference.
    const authoredScene = { ...scene, content: { ...scene.content, canvas: { ...scene.content.canvas,
      elements: bodyContent.elements, background: bodyContent.background } } } as Scene;
    const promoted = reusePersistedSceneAssets(authoredScene, scene);
    if (promoted.content.type !== 'slide' || fingerprintSourceContent({ elements: promoted.content.canvas.elements,
      background: promoted.content.canvas.background } as GeneratedSlideContent)
      !== fingerprintSourceContent({ elements: scene.content.canvas.elements,
        background: scene.content.canvas.background } as GeneratedSlideContent)) return null;
  }
  return baseline as SourceNarrationBaselineCheckpoint;
}

export function createSourceNarrationBaselineCheckpoint(input: {
  finalization: unknown;
  request: PersistedCourseGenerationRequest;
  preparedOutlines: readonly SceneOutline[];
  stageCheckpoints: readonly SceneStageCheckpointSnapshot[];
  sourceContextFingerprint: string;
}): SourceNarrationBaselineCheckpoint | null {
  const finalization = restoreCourseFinalizationCheckpoint(input.finalization, input.request, input.preparedOutlines);
  if (!finalization) return null;
  const ids = new Set(finalization.generated.assetContext.outlines.filter((outline) => outline.type === 'slide'
    && outline.generationPurpose === 'knowledge-teaching').map((outline) => outline.id));
  const narrationStages = input.stageCheckpoints.filter((stage) => stage.stage === 'narration' && ids.has(stage.pageKey));
  const bodyStages = input.stageCheckpoints.filter((stage) => stage.stage === 'content' && ids.has(stage.pageKey));
  const candidate = { schemaVersion: 1, planningPolicy: SOURCE_NARRATION_BASELINE_POLICY,
    requestFingerprint: fingerprintCourseFinalizationRequest(input.request),
    sourceContextFingerprint: input.sourceContextFingerprint,
    modelFingerprint: narrationStages[0]?.modelFingerprint, finalization, narrationStages, bodyStages };
  const restored = restoreSourceNarrationBaselineCheckpoint(candidate, input.request, input.preparedOutlines,
    input.sourceContextFingerprint);
  return restored ? structuredClone(restored) : null;
}

/** Recover the original section context only from complete, matching technical
 * checkpoints. Teaching-content judgment belongs to the final teacher review. */
export function sourceNarrationBaselineInputFingerprints(
  baseline: SourceNarrationBaselineCheckpoint,
  contracts: readonly FigureSequenceContract[],
): Readonly<Record<string, readonly string[]>> {
  void contracts; // Retained for historical callers; content is reviewed only by the teacher.
  const outlines = baseline.finalization.generated.assetContext.outlines;
  const scenes = new Map(baseline.finalization.generated.scenes.map((scene) => [scene.outlineId, scene]));
  const bySection = new Map<string, SceneOutline[]>();
  for (const page of outlines.filter((outline) => outline.type === 'slide' && outline.generationPurpose === 'knowledge-teaching')) {
    const sectionId = sourceTeachingSectionId(page);
    bySection.set(sectionId, [...(bySection.get(sectionId) ?? []), page]);
  }
  const result: Record<string, readonly string[]> = {};
  for (const [sectionId, pages] of bySection) {
    const stages = pages.map((page) => baseline.narrationStages.find((stage) => stage.pageKey === page.id));
    const fingerprints = new Set(stages.map((stage) => stage?.inputFingerprint));
    if (stages.some((stage) => !stage) || fingerprints.size !== 1 || !stages[0]?.inputFingerprint) continue;
    const contentPages = pages.flatMap((outline) => {
      const scene = scenes.get(outline.id);
      return scene?.content?.type === 'slide' ? [{ outline,
        content: { elements: scene.content.canvas.elements, background: scene.content.canvas.background } as GeneratedSlideContent,
        speech: (scene.actions ?? []).flatMap((action) => action.type === 'speech' ? [action.text] : []) }] : [];
    });
    if (contentPages.length !== pages.length) continue;
    result[sectionId] = [stages[0].inputFingerprint];
  }
  return result;
}

/** The caller already audited the complete immutable envelope. Reuse only an
 * exact old narration input and identical current body; accepted insertion
 * output for this current source identity always wins over the old baseline. */
export function restoreSourceNarrationBaselineStage(input: {
  baseline: SourceNarrationBaselineCheckpoint | null | undefined;
  outline: SceneOutline;
  stage: SceneGenerationCheckpointStage;
  modelFingerprint: string;
  inputFingerprint?: string;
  bodyCheckpoint: SceneStageCheckpointSnapshot | undefined;
  sourceCheckpoint?: unknown;
  sourceIdentity?: Parameters<typeof restoreSourceContentCheckpoint>[1];
}): unknown | null {
  const { baseline, outline, sourceIdentity } = input;
  if (!baseline || input.stage !== 'narration' || baseline.modelFingerprint !== input.modelFingerprint
    || !sourceIdentity || sourceIdentity.sectionId !== sourceTeachingSectionId(outline)
    || sourceIdentity.modelFingerprint !== input.modelFingerprint) return null;
  const sourceCheckpoint = restoreSourceContentCheckpoint(input.sourceCheckpoint, sourceIdentity);
  if (sourceCheckpoint?.authoringMode === 'insertion-v1' && sourceCheckpoint.status === 'accepted') return null;
  const body = baseline.bodyStages.find((stage) => stage.pageKey === outline.id);
  const currentBody = input.bodyCheckpoint;
  if (!restoreSceneStageCheckpoint({ outline, stage: 'content', checkpoint: body,
    modelFingerprint: input.modelFingerprint, inputFingerprint: body?.inputFingerprint })
    || !restoreSceneStageCheckpoint({ outline, stage: 'content', checkpoint: currentBody,
      modelFingerprint: input.modelFingerprint, inputFingerprint: currentBody?.inputFingerprint })) return null;
  const oldContent = stageSlideContent(body);
  const currentContent = stageSlideContent(currentBody);
  if (!oldContent || !currentContent || fingerprintSourceContent(oldContent) !== fingerprintSourceContent(currentContent)) return null;
  return restoreSceneStageCheckpoint({ outline, stage: 'narration',
    checkpoint: baseline.narrationStages.find((stage) => stage.pageKey === outline.id),
    modelFingerprint: input.modelFingerprint, inputFingerprint: input.inputFingerprint });
}

/** Evaluate the previous classroom and its generation scope before replacing the link. */
export function applyGeneratedClassroomRun(current: Course, request: PersistedCourseGenerationRequest,
  generated: Pick<GeneratedClassroomSnapshot, 'teacherReviewItems' | 'teacherReviewSummary' | 'teacherReviewVersion'>
    & { assetContext: Pick<GeneratedClassroomSnapshot['assetContext'], 'outlines'> },
  classroomId: string, versionedOutlines?: SceneOutline[]): Course {
  const generatedOutlineIds = generated.assetContext.outlines.map((outline) => outline.id);
  const previous = current.content.classroomGenerationRun;
  const scope = request.generationScope ?? 'full-course';
  const fullOutlineCount = request.fullSceneCount ?? generatedOutlineIds.length;
  const alreadyApplied = (current.aiLearningClassroomId || current.content._openmaicClassroomId) === classroomId
    && previous?.status === 'completed' && previous.scope === scope && previous.fullOutlineCount === fullOutlineCount
    && previous.enableInteractiveWhiteboard === request.enableInteractiveWhiteboard
    && previous.teachingAnimationPolicy === request.teachingAnimationPolicy
    && previous.teachingAnimationAuthoringVersion === request.teachingAnimationAuthoringVersion
    && (previous.testLesson === request.testLesson
      || fingerprintGenerationValue(previous.testLesson ?? null) === fingerprintGenerationValue(request.testLesson ?? null))
    && previous.generatedOutlineIds.length === generatedOutlineIds.length
    && previous.generatedOutlineIds.every((id, index) => id === generatedOutlineIds[index]);
  const content = versionedOutlines
    ? applyVersionedOutlinePlanToCourseContent(current.content, versionedOutlines) : current.content;
  if (alreadyApplied) return content === current.content ? current : { ...current, content };
  const generatedOutlineIdSet = new Set(generatedOutlineIds);
  return {
    ...current,
    content: {
      ...content,
      lessonOutline: versionedOutlines ? content.lessonOutline
        : content.lessonOutline.filter((outline) => generatedOutlineIdSet.has(outline.id)),
      knowledgeLectureSections: versionedOutlines ? content.knowledgeLectureSections
        : deriveKnowledgeLectureSectionsFromOutlines(
          generated.assetContext.outlines as unknown as import("@/lib/session/types").OpenMaicSceneOutlineSnapshot[],
        ),
      classroomGenerationRun: {
        scope,
        status: "completed",
        ...(request.enableInteractiveWhiteboard !== undefined ? { enableInteractiveWhiteboard: request.enableInteractiveWhiteboard } : {}),
        ...(request.teachingAnimationPolicy ? { teachingAnimationPolicy: request.teachingAnimationPolicy } : {}),
        ...(request.teachingAnimationAuthoringVersion ? { teachingAnimationAuthoringVersion: request.teachingAnimationAuthoringVersion } : {}),
        generatedOutlineIds,
        fullOutlineCount,
        ...(request.testLesson ? { testLesson: request.testLesson } : {}),
        generatedAt: new Date().toISOString(),
      },
      teacherReviewItems: generated.teacherReviewItems,
      teacherReviewSummary: generated.teacherReviewSummary,
      teacherReviewVersion: generated.teacherReviewVersion,
      designWorkspaceRevision: {
        schemaVersion: 1,
        revision: (current.content.designWorkspaceRevision?.revision ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        sections: Object.fromEntries(COURSE_DESIGN_WORKSPACE_SECTIONS.map((section) => [section.key, {
          status: "ready" as const,
          revision: (current.content.designWorkspaceRevision?.revision ?? 0) + 1,
          manuallyEdited: current.content.designWorkspaceRevision?.sections[section.key]?.manuallyEdited ?? false,
          updatedAt: new Date().toISOString(),
        }])),
        pendingUpdates: [],
        candidateUpdates: [],
      },
    },
  };
}

/** Finalized output belongs to the submitted teaching input, not its expanded pages. */
export function fingerprintCourseFinalizationRequest(request: PersistedCourseGenerationRequest): string {
  const teachingRequest = { ...request };
  delete teachingRequest.managedRecoveryCount;
  delete teachingRequest.generationRecovery;
  return fingerprintGenerationValue({ policy: "course-finalization-v2", request: teachingRequest });
}

export function restoreCourseFinalizationCheckpoint(
  value: unknown,
  request: PersistedCourseGenerationRequest,
  preparedOutlines: readonly SceneOutline[],
): CourseFinalizationCheckpoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const checkpoint = value as Partial<CourseFinalizationCheckpoint>;
  if (checkpoint.schemaVersion !== 1) return null;
  if (!checkpoint.generated || !Array.isArray(checkpoint.generated.scenes)
    || !checkpoint.generated.stage || typeof checkpoint.generated.stage.id !== "string") return null;
  if (checkpoint.split && (typeof checkpoint.split.studentClassroomId !== "string"
    || !Array.isArray(checkpoint.split.studentScenes)
    || !Array.isArray(checkpoint.split.teacherScenes))) return null;
  const matchesCurrentRequest = checkpoint.inputFingerprint === fingerprintCourseFinalizationRequest(request);

  // Legacy hashes included mutable recovery bookkeeping and the current
  // preparation result. Accept only a reconstructable hash of this request,
  // then verify the generated output covers exactly its selected parent pages.
  const originalRequest = { ...request };
  delete originalRequest.managedRecoveryCount;
  const variants = [request, originalRequest, { ...originalRequest, managedRecoveryCount: 0 }];
  const outlineVariants = [request.sceneOutlines ?? [], preparedOutlines];
  const matchingInput = variants.some((candidate) => outlineVariants.some((outlines) =>
    checkpoint.inputFingerprint === fingerprintGenerationValue({ request: candidate, outlines }),
  ));
  if (!matchesCurrentRequest && !matchingInput) return null;
  const selectedIds = request.generationScope === "test-lesson"
    ? request.testLesson?.sceneOutlineIds ?? [] : undefined;
  const select = (pages: readonly SceneOutline[]) => resolveGenerationOutlineSelection(pages, selectedIds);
  const actual = checkpoint.generated.assetContext?.outlines;
  if (!Array.isArray(actual) || !actual.length) return null;
  // Free-form generation has no submitted outlines; its unchanged request hash
  // and latest preparation are the canonical recovery boundary instead.
  const expected = select(request.sceneOutlines?.length ? request.sceneOutlines
    : preparedOutlines.length ? preparedOutlines : matchesCurrentRequest ? actual : []);
  if (!expected?.length) return null;
  if (selectedIds && select(actual)?.length !== actual.length) return null;
  if (!hasCompatibleOutlinePlan(expected, actual)) return null;
  // The request remains stable while a section is replanned. Its old hash alone
  // must not revive content or narration authored for an earlier section plan.
  const prepared = select(preparedOutlines.length ? preparedOutlines : expected);
  if (!prepared || !hasCompleteGenerationOutlineCoverage(prepared, actual)) return null;
  const versionedSections = new Set([...prepared, ...actual]
    .filter((outline) => outline.sectionPlanVersion !== undefined)
    .map((outline) => outline.lectureSectionId));
  if (versionedSections.size) {
    const current = prepared.filter((outline) => versionedSections.has(outline.lectureSectionId));
    const restored = actual.filter((outline) => versionedSections.has(outline.lectureSectionId));
    const currentById = new Map(current.map((outline) => [outline.id, fingerprintSceneOutline(outline)]));
    if (current.length !== restored.length || restored.some((outline) =>
      currentById.get(outline.id) !== fingerprintSceneOutline(outline))) return null;
  }
  const sceneOutlines = new Set(checkpoint.generated.scenes.map((scene) => scene.outlineId));
  if (checkpoint.generated.scenes.length !== actual.length || sceneOutlines.size !== actual.length
    || actual.some((outline) => !sceneOutlines.has(outline.id))) return null;
  return checkpoint as CourseFinalizationCheckpoint;
}

/** Promotion retains only the linked, completed trial. Its original plan and
 * immutable paid request/stages identify narration that can be restored under
 * the ordinary exact page, model and input gates. */
export function restoreCompletedTestLessonContext(input: {
  request: PersistedCourseGenerationRequest;
  run: CourseContent['classroomGenerationRun'];
  classroomId: string | undefined;
  finalization: unknown;
  /** Current persisted classroom; completed resources can be newer than the checkpoint. */
  previousScenes?: ReadonlyMap<string, Scene>;
  authoringHistory?: readonly StoredCheckpointState['authoringHistory'][number][];
  sources?: Pick<GenerateClassroomOptions, 'sourceEvidence' | 'sourceKnowledgePoints' | 'sourceSequenceContracts'>;
}): (NonNullable<GenerateClassroomOptions['completedTestLesson']>
  & { narrationBaseline?: GenerateClassroomOptions['sourceNarrationBaseline'];
    narrationStages?: readonly SceneStageCheckpointSnapshot[] }) | undefined {
  const { request, run, classroomId } = input;
  if (request.generationScope !== 'full-course' || request.updateTarget
    || run?.scope !== 'test-lesson' || run.status !== 'completed' || !run.testLesson
    || !classroomId || !input.finalization || typeof input.finalization !== 'object') return undefined;
  const saved = input.finalization as Partial<CourseFinalizationCheckpoint>;
  const generated = saved.generated;
  const outlines = generated?.assetContext?.outlines;
  if (saved.schemaVersion !== 1 || !Array.isArray(outlines) || !outlines.length
    || (saved.split?.studentClassroomId ?? generated?.id) !== classroomId
    || !Array.isArray(generated?.scenes)) return undefined;
  const selected = resolveGenerationOutlineSelection(outlines, run.testLesson.sceneOutlineIds);
  const sceneIds = new Set(generated.scenes.map((scene) => scene.outlineId));
  if (selected?.length !== outlines.length
    || !outlines.every((page) => page.lectureSectionId === run.testLesson!.sectionId)
    || run.generatedOutlineIds.length !== outlines.length
    || run.generatedOutlineIds.some((id, index) => id !== outlines[index]?.id)
    || generated.scenes.length !== outlines.length || sceneIds.size !== outlines.length
    || outlines.some((page) => !sceneIds.has(page.id))) return undefined;
  const firstSectionExpansion = request.testLessonPlanning === 'first-section-v1';
  if (firstSectionExpansion && (!hasCompletedTestLessonPrefix(request.sceneOutlines ?? [], outlines, run.testLesson)
    || request.fullSceneCount !== new Set((request.sceneOutlines ?? []).flatMap(getOutlineSourcePageIds)).size)) return undefined;
  const persistedTrialScenes = firstSectionExpansion ? generated.scenes.flatMap((scene) => {
    const persisted = input.previousScenes?.get(scene.id);
    if (!persisted || persisted.outlineId !== scene.outlineId) return [];
    const promoted = reusePersistedSceneAssets(scene, persisted);
    const teaching = (value: Scene) => ({ content: value.content, actions: value.actions,
      teachingAnimations: value.teachingAnimations, teachingToolPlan: value.teachingToolPlan });
    return fingerprintGenerationValue(teaching(promoted)) === fingerprintGenerationValue(teaching(persisted)) ? [persisted] : [];
  }) : undefined;
  if (firstSectionExpansion && (!saved.assetsCompletedAt
    || !hasCompletedTestLessonScenes(outlines, persistedTrialScenes, request))) return undefined;
  const context = { target: run.testLesson, outlines,
    progression: generated.assetContext.narrationProgression,
    ...(firstSectionExpansion ? { classroomId, scenes: persistedTrialScenes } : {}) };
  if (!input.sources || !input.authoringHistory?.length) return firstSectionExpansion ? undefined : context;
  const pages = outlines.filter((page) => page.type === 'slide' && page.generationPurpose === 'knowledge-teaching');
  if (!pages.length && !firstSectionExpansion) return context;
  // New trials keep the actual hydrated source identity. Earlier paid trials
  // can also prove it through the immutable request's complete book passages,
  // but only where every adopted item belongs to its single primary textbook.
  const { sourceEvidence, sourceKnowledgePoints } = input.sources;
  const sourceFingerprint = firstSectionExpansion
    ? fingerprintTestLessonSources(input.sources, outlines) : fingerprintGenerationValue(input.sources);
  const formattedEvidence = formatCourseEvidenceContext(sourceEvidence);
  const mappedIds = new Set(sourceEvidence?.mappings.flatMap((mapping) => mapping.evidenceItemIds));
  const primary = sourceEvidence?.selections;
  const requestedPoints = request.knowledgePoints as typeof sourceKnowledgePoints;
  const requestedSources = requestedPoints?.map((point) => ({ id: point.id,
    ...(point.evidenceItemIds !== undefined ? { evidenceItemIds: [...point.evidenceItemIds] } : {}) }));
  const adoptedIds = pages.flatMap((page) => (page.knowledgePointIds ?? []).flatMap((id) => {
    const point = sourceKnowledgePoints?.find((candidate) => candidate.id === id);
    return point?.evidenceItemIds ?? sourceEvidence?.mappings.filter((mapping) =>
      mapping.sourceKnowledgePointId === id && mapping.status !== 'none').flatMap((mapping) => mapping.evidenceItemIds) ?? [];
  }));
  const legacySourceWitness = Boolean(formattedEvidence && request.teachingSourceContext?.includes(formattedEvidence)
    && primary?.length === 1 && primary[0]?.primary
    && sourceEvidence?.items.filter((item) => mappedIds.has(item.id))
      .every((item) => item.source.revisionId === primary[0]!.revisionId)
    && adoptedIds.length && adoptedIds.every((id) => mappedIds.has(id))
    && requestedSources && fingerprintGenerationValue(requestedSources) === fingerprintGenerationValue(sourceKnowledgePoints));
  if (generated.assetContext.narrationSourceFingerprint
    ? generated.assetContext.narrationSourceFingerprint !== sourceFingerprint : firstSectionExpansion || !legacySourceWitness) return firstSectionExpansion ? undefined : context;
  const promotionIdentity = (value: PersistedCourseGenerationRequest) => {
    const identity = { ...value };
    delete identity.generationScope;
    delete identity.testLesson;
    delete identity.authoringRequestId;
    delete identity.managedRecoveryCount;
    if (firstSectionExpansion) {
      // These envelope fields grow only after the exact accepted prefix and
      // its adopted media are checked below. All teaching/model inputs stay strict.
      delete identity.sceneOutlines;
      delete identity.fullSceneCount;
      delete identity.textbookImages;
      delete identity.designHandoffId;
    }
    return fingerprintGenerationValue(identity);
  };
  const currentIdentity = promotionIdentity(request);
  const scenes = new Map(generated.scenes.map((scene) => [scene.outlineId, scene]));
  let verifiedFirstSectionIdentity = false;
  for (const history of input.authoringHistory) {
    if (!history.request || typeof history.request !== 'object' || Array.isArray(history.request)) continue;
    const original = history.request as PersistedCourseGenerationRequest;
    if (original.generationScope !== 'test-lesson' || original.courseId !== request.courseId || !original.testLesson
      || fingerprintGenerationValue(original.testLesson) !== fingerprintGenerationValue(run.testLesson)
      || promotionIdentity(original) !== currentIdentity) continue;
    if (firstSectionExpansion) {
      const originalOutlines = original.sceneOutlines ?? [];
      if (original.testLessonPlanning !== 'first-section-v1' || !originalOutlines.length
        || originalOutlines.some((page) => page.lectureSectionId !== run.testLesson!.sectionId
          || !isOutlineWithinSourceSelection(page, new Set(run.testLesson!.sceneOutlineIds)))
        || original.fullSceneCount !== new Set(originalOutlines.flatMap(getOutlineSourcePageIds)).size
        || original.fullSceneCount !== run.fullOutlineCount
        || !hasCompatibleOutlinePlan(originalOutlines, outlines)) continue;
      const imagesForPrefix = (candidate: PersistedCourseGenerationRequest) => {
        const images = candidate.textbookImages ?? [];
        if (new Set(images.map((image) => image.id)).size !== images.length) return null;
        const adopted = new Map(outlines.flatMap((page) => textbookImagesForOutline(page, images))
          .map((image) => [image.id, image]));
        return [...adopted.values()].sort((left, right) => left.id.localeCompare(right.id));
      };
      const originalImages = imagesForPrefix(original), currentImages = imagesForPrefix(request);
      if (!originalImages || !currentImages
        || fingerprintGenerationValue(originalImages) !== fingerprintGenerationValue(currentImages)) continue;
      verifiedFirstSectionIdentity = true;
    }
    const stages = history.stages as SceneStageCheckpointSnapshot[];
    const narrations = pages.map((page) => stages.find((stage) => stage?.pageKey === page.id && stage.stage === 'narration'));
    const fingerprints = new Set(narrations.map((stage) => stage?.inputFingerprint));
    const modelFingerprint = narrations[0]?.modelFingerprint;
    const fingerprint = narrations[0]?.inputFingerprint;
    if (!modelFingerprint || !fingerprint || !/^[a-f0-9]{64}$/u.test(fingerprint) || fingerprints.size !== 1) continue;
    const exactStages = pages.every((outline, index) => {
      const narration = narrations[index];
      const body = stages.find((stage) => stage?.pageKey === outline.id && stage.stage === 'content');
      const payload = restoreSceneStageCheckpoint({ outline, stage: 'narration', checkpoint: narration,
        modelFingerprint, inputFingerprint: fingerprint });
      const content = stageSlideContent(body);
      const scene = scenes.get(outline.id);
      if (!payload || typeof payload !== 'object' || !('teachingNarration' in payload)
        || !payload.teachingNarration || typeof payload.teachingNarration !== 'object'
        || !('pageId' in payload.teachingNarration) || payload.teachingNarration.pageId !== outline.id
        || !('segments' in payload.teachingNarration) || !Array.isArray(payload.teachingNarration.segments)
        || !content || scene?.content.type !== 'slide'
        || !restoreSceneStageCheckpoint({ outline, stage: 'content', checkpoint: body,
          modelFingerprint, inputFingerprint: body?.inputFingerprint })) return false;
      const segments = payload.teachingNarration.segments;
      const speech = (scene.actions ?? []).flatMap((action) => action.type === 'speech'
        ? [{ id: action.id, text: action.text }] : []);
      if (!segments.length || segments.some((segment) => !segment || typeof segment.id !== 'string'
        || typeof segment.text !== 'string' || !segment.text.trim())
        || fingerprintGenerationValue(segments.map((segment) => ({ id: segment.id, text: segment.text })))
          !== fingerprintGenerationValue(speech)) return false;
      const authored = { ...scene, content: { ...scene.content, canvas: { ...scene.content.canvas,
        elements: content.elements, background: content.background } } } as Scene;
      const promoted = reusePersistedSceneAssets(authored, scene);
      return promoted.content.type === 'slide'
        && fingerprintGenerationValue({ elements: promoted.content.canvas.elements, background: promoted.content.canvas.background })
          === fingerprintGenerationValue({ elements: scene.content.canvas.elements, background: scene.content.canvas.background });
    });
    if (exactStages) return { ...context, narrationStages: narrations.filter((stage): stage is SceneStageCheckpointSnapshot => Boolean(stage)),
      narrationBaseline: { scenes: generated.scenes, outlines,
      narrationInputFingerprints: { [run.testLesson.sectionId]: [fingerprint] } } };
  }
  return firstSectionExpansion && !verifiedFirstSectionIdentity ? undefined : context;
}

/** A missing accepted-prefix identity is a conflict, never permission to buy
 * the trial again. A valid full finalization can resume after the handoff. */
export function assertTestLessonExpansionCanResume(input: {
  request: PersistedCourseGenerationRequest;
  preparedOutlines: readonly SceneOutline[];
  finalization: unknown;
  completedTestLesson: GenerateClassroomOptions['completedTestLesson'];
}): void {
  if (input.request.testLessonPlanning !== 'first-section-v1'
    || input.request.generationScope !== 'full-course' || input.request.updateTarget
    || input.completedTestLesson && hasCompletedTestLessonScenes(input.completedTestLesson.outlines,
      input.completedTestLesson.scenes, input.request)
    || restoreCourseFinalizationCheckpoint(input.finalization, input.request, input.preparedOutlines)) return;
  throw Object.assign(new Error('已验收首小节的来源、页面或生成配置已变化，无法无损续生成。已保留原课堂与检查点，本次不会重新生成首小节。'), {
    code: 'TEST_LESSON_REUSE_IDENTITY_CHANGED', isRetryable: false,
  });
}

/** The resume boundary must be resolved before any content model is invoked. */
export async function restoreOrGenerateFinalizedClassroom(input: {
  checkpoint: unknown;
  request: PersistedCourseGenerationRequest;
  preparedOutlines: readonly SceneOutline[];
  /** Capacity and spatial compilation can adopt a newer plan during generation. */
  getPreparedOutlines?: () => readonly SceneOutline[];
  generate: (rejectedSourceOutput?: GeneratedClassroomSnapshot,
    sourceNarrationBaseline?: SourceNarrationBaselineCheckpoint) => Promise<GeneratedClassroomSnapshot>;
  sourceNarrationBaseline?: unknown;
  sourceContextFingerprint?: string;
  teachingManuscripts?: readonly TeachingManuscript[];
  stageCheckpoints?: readonly SceneStageCheckpointSnapshot[];
  onSourceNarrationBaseline?: (baseline: SourceNarrationBaselineCheckpoint) => Promise<unknown> | unknown;
  previousScenes?: ReadonlyMap<string, Scene>;
  sourceSequenceContracts?: readonly FigureSequenceContract[];
}) {
  const inputFingerprint = fingerprintCourseFinalizationRequest(input.request);
  const candidate = restoreCourseFinalizationCheckpoint(input.checkpoint, input.request, input.preparedOutlines);
  const selectedIds = input.request.generationScope === 'test-lesson' ? input.request.testLesson?.sceneOutlineIds ?? [] : undefined;
  const currentPlan = input.preparedOutlines.length ? input.preparedOutlines : input.request.sceneOutlines ?? [];
  const currentOutlines = resolveGenerationOutlineSelection(currentPlan, selectedIds) ?? [];
  const hasSpoken = (outlines: readonly SceneOutline[]) => outlines.some((outline) => outline.teachingBrief?.manuscript);
  const assertManuscripts = (outlines: readonly SceneOutline[]) => {
    for (const outline of outlines) if (outline.teachingBrief?.manuscript) {
      if (!input.sourceContextFingerprint) throw new Error('已保存口播缺少当前来源与正文身份，不能复用终稿');
      // Quiz references delimit its taught scope rather than its own speech,
      // but every referenced paragraph must still exist in the current source.
      bindTeachingManuscript(outline, input.teachingManuscripts ?? []);
    }
  };
  assertManuscripts(currentOutlines);
  const requiresSpokenIdentity = hasSpoken(currentOutlines)
    || Boolean(candidate && hasSpoken(candidate.generated.assetContext.outlines));
  if (requiresSpokenIdentity && !input.sourceContextFingerprint) {
    throw new Error('已保存口播缺少当前来源与正文身份，不能复用终稿');
  }
  // Reuse is guarded by request, page and model identities. Content quality
  // is reviewed by the teacher after generation, never a reason to discard
  // the original finalization or purchase another authoring call.
  const restoredFinalization = candidate && (!requiresSpokenIdentity
    || Boolean(input.sourceContextFingerprint && candidate.sourceContextFingerprint === input.sourceContextFingerprint))
    ? candidate : null;
  if (restoredFinalization) assertManuscripts(restoredFinalization.generated.assetContext.outlines);
  const authored = restoredFinalization?.generated ?? await input.generate();
  // A grouped page can be rebuilt from stage checkpoints without passing through
  // loadSceneCheckpoint. Promote its accepted assets at the common finalization
  // boundary, before the new classroom is split and its media is generated.
  const generated = input.previousScenes?.size ? {
    ...authored,
    scenes: authored.scenes.map((scene) => reusePersistedSceneAssets(scene, input.previousScenes?.get(scene.id))),
  } : authored;
  if (!generated.scenes.length) throw new Error('No scenes were generated');
  const actual = generated.assetContext.outlines;
  assertManuscripts(actual);
  const latest = input.getPreparedOutlines?.();
  const plan = latest?.length ? latest : input.preparedOutlines.length ? input.preparedOutlines
    : input.request.sceneOutlines?.length ? input.request.sceneOutlines : actual;
  const expected = resolveGenerationOutlineSelection(plan,
    input.request.generationScope === 'test-lesson' ? input.request.testLesson?.sceneOutlineIds ?? [] : undefined);
  const sceneIds = new Set(generated.scenes.map((scene) => scene.outlineId));
  if (!expected || !hasCompleteGenerationOutlineCoverage(expected, actual)
    || !hasCompatibleOutlineSourceIdentity(expected, actual)
    || generated.scenes.length !== actual.length || sceneIds.size !== actual.length
    || actual.some((outline) => !sceneIds.has(outline.id))) {
    throw new Error('课堂页面未完整覆盖当前采用的页面计划，不能交付遗漏页面的课堂。');
  }
  const sourceContentIssues = findClassroomSourceContentIssues(generated.assetContext.outlines,
    generated.scenes, input.sourceSequenceContracts ?? []);
  return { inputFingerprint, sourceContextFingerprint: input.sourceContextFingerprint, restoredFinalization, generated, sourceContentIssues,
    qualityDiagnostics: sourceContentDiagnosticWarnings(sourceContentIssues) };
}

function stageCheckpointKey(pageKey: string, stage: SceneGenerationCheckpointStage): string {
  return `${pageKey}:${stage}`;
}

export function hasExactTestLessonBudget(
  outlines: readonly SceneOutline[],
  testLesson: { sceneOutlineIds: readonly string[]; durationSeconds: number } | undefined,
  fullSceneCount: number | undefined,
): boolean {
  if (!testLesson) return false;
  const requested = new Set(testLesson.sceneOutlineIds);
  const fullParents = new Set(outlines.flatMap((outline) => [...getOutlineSourcePageIds(outline)]));
  const selected = resolveGenerationOutlineSelection(outlines, testLesson.sceneOutlineIds);
  if (!selected) return false;
  const selectedParents = new Set(selected.flatMap((outline) => [...getOutlineSourcePageIds(outline)]));
  return requested.size > 0
    && requested.size === testLesson.sceneOutlineIds.length
    && selectedParents.size === requested.size
    && selected.every((outline) => isOutlineWithinSourceSelection(outline, requested))
    && fullParents.size === fullSceneCount
    && new Set(selected.map((outline) => outline.id)).size === selected.length
    && hasExactKnowledgeLecturePageBudget(selected, testLesson.durationSeconds / 60);
}

export function hasExactUpdateTargetBudget(
  outlines: readonly SceneOutline[],
  confirmedOutlines: readonly SceneOutline[],
  affectedOutlineIds: readonly string[],
): boolean {
  const affected = new Set(affectedOutlineIds);
  const expected = confirmedOutlines.filter((outline) => affected.has(outline.id));
  const selectedSources = new Set(expected.flatMap((outline) => [...getOutlineSourcePageIds(outline)]));
  return affected.size === affectedOutlineIds.length
    && expected.length === affected.size
    && outlines.every((outline) => isOutlineWithinSourceSelection(outline, selectedSources))
    && hasCompatibleOutlinePlan(expected, outlines)
    && hasExactKnowledgeLecturePageBudget(
      outlines,
      expected.reduce(
        (sum, outline) => sum + (outline.targetDurationSec ?? outline.estimatedDuration ?? 0),
        0,
      ) / 60,
    );
}

/** Request/page identity remains a technical boundary. Time conservation is
 * inspected separately, so a quality warning cannot discard a playable draft. */
export function hasCompatibleOutlineSourceIdentity(
  expected: readonly GenerationPlanIdentity[], actual: readonly GenerationPlanIdentity[],
): boolean {
  const identity = (outline: GenerationPlanIdentity) => ({ ...outline, targetDurationSec: 0, estimatedDuration: 0,
    plannedTiming: { narrationSec: 0, learnerActivitySec: 0, transitionSec: 0 } });
  return hasCompatibleOutlinePlan(expected.map(identity), actual.map(identity));
}

function hasExactTestLessonSourceScope(outlines: readonly SceneOutline[],
  target: PersistedCourseGenerationRequest['testLesson'], fullSceneCount: number | undefined): boolean {
  if (!target) return false;
  const requested = new Set(target.sceneOutlineIds);
  const fullIds = new Set(outlines.flatMap((outline) => [...getOutlineSourcePageIds(outline)]));
  const selected = resolveGenerationOutlineSelection(outlines, target.sceneOutlineIds);
  if (!selected) return false;
  const selectedIds = new Set(selected.flatMap((outline) => [...getOutlineSourcePageIds(outline)]));
  return requested.size > 0 && requested.size === target.sceneOutlineIds.length
    && selectedIds.size === requested.size && fullIds.size === fullSceneCount
    && selected.every((outline) => isOutlineWithinSourceSelection(outline, requested))
    && new Set(selected.map((outline) => outline.id)).size === selected.length;
}

async function loadCheckpointState(jobId: string): Promise<StoredCheckpointState> {
  const stored = await loadGenerationCheckpoints(jobId, { responseMode: 'metadata' });
  const rawOutlines = stored.preparedOutlines;
  const checkpointRows = stored.pages as unknown as PageCheckpointSnapshot[];
  const preparedOutlines = Array.isArray(rawOutlines)
    ? rawOutlines as unknown as SceneOutline[]
    : [];
  const checkpoints = new Map<string, PageCheckpointSnapshot>();
  for (const row of checkpointRows) {
    checkpoints.set(row.pageKey, {
      pageKey: row.pageKey,
      outlineFingerprint: row.outlineFingerprint,
      modelFingerprint: row.modelFingerprint,
      inputFingerprint: row.inputFingerprint,
      scene: row.scene as unknown as Scene,
    });
  }
  const stageCheckpoints = new Map<string, SceneStageCheckpointSnapshot>();
  for (const row of stored.stages as unknown as SceneStageCheckpointSnapshot[]) {
    if (!row || typeof row.pageKey !== "string" || typeof row.stage !== "string") continue;
    stageCheckpoints.set(stageCheckpointKey(row.pageKey, row.stage), row);
  }
  const { stageAttemptCheckpoints, authoringResponses } = indexSceneStageAuthoringCheckpoints({
    stageAttempts: stored.stageAttempts, authoringResponses: stored.authoringResponses ?? [],
  });
  const teachingSectionCheckpoints = new Map<string, TeachingSectionCheckpointSnapshot>();
  const auxiliaryAuthoringStates: StoredCheckpointState['auxiliaryAuthoringStates'] = new Map();
  for (const row of stored.auxiliaryAuthoringStates ?? []) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const saved = row as Record<string, unknown>;
    if (saved.schemaVersion === 1 && typeof saved.key === 'string' && typeof saved.modelFingerprint === 'string'
      && typeof saved.inputFingerprint === 'string' && typeof saved.attemptsStarted === 'number') {
      auxiliaryAuthoringStates.set(saved.key, { modelFingerprint: saved.modelFingerprint,
        inputFingerprint: saved.inputFingerprint, attemptsStarted: saved.attemptsStarted,
        ...(typeof saved.complete === 'boolean' ? { complete: saved.complete } : {}),
        ...(typeof saved.rawResponse === 'string' ? { rawResponse: saved.rawResponse } : {}),
        ...(typeof saved.deferredResponseStep === 'string' ? { deferredResponseStep: saved.deferredResponseStep } : {}) });
    }
  }
  for (const row of stored.teachingSections as unknown as TeachingSectionCheckpointSnapshot[]) {
    if (!row || row.schemaVersion !== 1 || typeof row.sectionKey !== "string") continue;
    teachingSectionCheckpoints.set(row.sectionKey, row);
  }
  const sectionCapacityCheckpoints = new Map<string, SectionCapacityRecoveryCheckpoint>();
  for (const row of stored.sectionCapacities ?? []) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const checkpoint = row as unknown as SectionCapacityRecoveryCheckpoint;
    if (typeof checkpoint.sectionId !== "string") continue;
    const restored = restoreSectionCapacityCheckpoint(checkpoint, checkpoint);
    if (restored) sectionCapacityCheckpoints.set(restored.sectionId, restored);
  }
  const sourceContentCheckpoints = new Map<string, SourceContentRecoveryCheckpoint>();
  for (const row of stored.sourceContents ?? []) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const checkpoint = row as unknown as SourceContentRecoveryCheckpoint;
    if (typeof checkpoint.sectionId !== "string") continue;
    const restored = restoreSourceContentCheckpoint(checkpoint, checkpoint);
    if (restored) sourceContentCheckpoints.set(restored.sectionId, restored);
  }
  return {
    preparedOutlines,
    checkpoints,
    stageCheckpoints,
    stageAttemptCheckpoints,
    authoringResponses,
    auxiliaryAuthoringStates,
    teachingSectionCheckpoints,
    sectionCapacityCheckpoints,
    sourceContentCheckpoints,
    courseFinalization: stored.courseFinalization,
    sourceNarrationBaseline: stored.sourceNarrationBaseline,
    authoringHistory: stored.authoringHistory ?? [],
  };
}

/** Adopt only explicitly revised sections; unrelated teacher edits stay untouched. */
export function applyVersionedOutlinePlanToCourseContent(
  content: CourseContent,
  outlines: readonly SceneOutline[],
): CourseContent {
  const revisedSections = new Set(outlines.filter((outline) => outline.sectionPlanVersion)
    .map((outline) => outline.lectureSectionId));
  if (!revisedSections.size) return content;
  if (revisedSections.has(undefined)) throw new Error("重规划页面缺少所属小节，不能同步课程大纲。");
  if (content.teachingBlueprint && [...revisedSections].some((id) =>
    !content.teachingBlueprint!.sections.some((section) => section.id === id))) {
    throw new Error("重规划页面不属于已确认的教学蓝图小节，不能同步课程大纲。");
  }
  const existing = content._openmaicSceneOutlines ?? [];
  const revised = outlines.filter((outline) => revisedSections.has(outline.lectureSectionId));
  const storedRevised = revised.map((outline): OpenMaicSceneOutlineSnapshot => ({ ...outline }));
  const qualityDiagnostics: string[] = [];
  for (const sectionId of revisedSections) {
    const current = existing.filter((outline) => outline.lectureSectionId === sectionId);
    const incoming = revised.filter((outline) => outline.lectureSectionId === sectionId);
    if (!hasCompatibleOutlineSourceIdentity(current.length ? current : incoming, incoming)) {
      throw new Error(`小节 ${sectionId} 的重规划来源不完整，不能同步课程大纲。`);
    }
    if (!hasCompatibleOutlinePlan(current.length ? current : incoming, incoming)) {
      qualityDiagnostics.push(`小节 ${sectionId} 的实际重规划时长与原计划不一致，已保留实际页面与时长待核对。`);
    }
  }
  const emitted = new Set<string | undefined>();
  const merged = existing.flatMap<OpenMaicSceneOutlineSnapshot>((outline) => {
    const sectionId = outline.lectureSectionId;
    if (!revisedSections.has(sectionId)) return [outline];
    if (emitted.has(sectionId)) return [];
    emitted.add(sectionId);
    return storedRevised.filter((page) => page.lectureSectionId === sectionId);
  });
  for (const sectionId of revisedSections) {
    if (!emitted.has(sectionId)) merged.push(...storedRevised.filter((page) => page.lectureSectionId === sectionId));
  }
  const ordered = merged.map((outline, order) => outline.order === order ? outline : { ...outline, order });
  const sourceIds = new Set([...existing, ...revised]
    .filter((outline) => revisedSections.has(outline.lectureSectionId))
    .flatMap((outline) => [outline.id, ...getOutlineSourcePageIds(outline)]));
  const previousLessons = new Map(content.lessonOutline.map((lesson) => [lesson.id, lesson]));
  const lessonFor = (outline: typeof merged[number]): LessonOutlineSection => {
    const targetDurationSec = outline.targetDurationSec ?? outline.estimatedDuration ?? 60;
    return {
      id: outline.id, title: outline.title, stageKey: outline.stageKey ?? "ai-learning",
      objectives: outline.keyPoints ?? [], activities: [outline.description || outline.title],
      durationMin: Math.max(1, Math.round(targetDurationSec / 60)), targetDurationSec,
      parentActivityId: outline.parentActivityId, detailKind: outline.detailKind,
      knowledgePointIds: outline.knowledgePointIds, resourceTypes: outline.resourceTypes,
      segmentIndex: outline.segmentIndex, segmentCount: outline.segmentCount,
      segmentRole: outline.segmentRole, segmentGroupId: outline.segmentGroupId,
      ttsPolicy: outline.ttsPolicy, timingPlan: outline.timingPlan,
      narrationMode: outline.narrationMode, teachingToolPlan: outline.teachingToolPlan,
    };
  };
  const teachingBlueprint = content.teachingBlueprint ? {
    ...content.teachingBlueprint,
    sections: content.teachingBlueprint.sections.map((section) => {
      if (!revisedSections.has(section.id)) return section;
      const incoming = revised.filter((outline) => outline.lectureSectionId === section.id);
      const pages = incoming.filter((outline) => outline.type === "slide" || outline.type === "interactive")
        .map((outline): TeachingBlueprintPage => {
          const ids = new Set(getOutlineSourcePageIds(outline));
          const sources = section.pages.filter((page) => ids.has(page.outlineId ?? page.id)
            || (page as TeachingBlueprintPage & { sourcePageIds?: string[] }).sourcePageIds?.some((id) => ids.has(id)));
          if (!sources.length) throw new Error(`页面 ${outline.id} 缺少同小节的蓝图来源，不能同步教学责任。`);
          const plan = outline.teachingBrief?.teachingPlan;
          const imageIds = (outline.visualIntent?.resourceRefs ?? [])
            .filter((resource) => resource.kind.includes('image')).map((resource) => resource.resourceId);
          const ownsImage = (source: TeachingBlueprintPage) => source.caseObservation?.imageWouldHelp
            && [...(source.caseObservation.resourceIds ?? []),
              ...existing.filter((original) => original.id === (source.outlineId ?? source.id))
                .flatMap((original) => (original.visualIntent?.resourceRefs ?? [])
                  .filter((resource) => resource.kind.includes('image')).map((resource) => resource.resourceId))]
              .some((id) => imageIds.includes(id));
          // Several measured siblings share sourcePageIds. The actual image
          // owner keeps its source observation; an earlier text-only sibling's
          // kind:none record cannot replace the original visible explanation.
          const sourceObservation = (imageIds.length
            ? sources.find(ownsImage) ?? sources.find((source) => source.caseObservation?.imageWouldHelp)
            : undefined)?.caseObservation ?? sources.find((source) => source.caseObservation)?.caseObservation;
          let caseObservation = sourceObservation;
          if (sourceObservation?.imageWouldHelp && !imageIds.length) {
            const originalImageIds = new Set(sources.flatMap((source) => [
              ...(source.caseObservation?.resourceIds ?? []),
              ...existing.filter((original) => original.id === (source.outlineId ?? source.id))
                .flatMap((original) => (original.visualIntent?.resourceRefs ?? [])
                  .filter((resource) => resource.kind.includes('image')).map((resource) => resource.resourceId)),
            ]));
            const observationPages = incoming.filter((candidate) => (candidate.visualIntent?.resourceRefs ?? [])
              .some((resource) => resource.kind.includes('image') && originalImageIds.has(resource.resourceId)));
            const retainedImages = new Set(observationPages.flatMap((candidate) => (candidate.visualIntent?.resourceRefs ?? [])
              .filter((resource) => resource.kind.includes('image')).map((resource) => resource.resourceId)));
            if (!originalImageIds.size || [...originalImageIds].some((id) => !retainedImages.has(id))) {
              qualityDiagnostics.push(`页面 ${outline.id} 的案例观察配图未完整保留，实际分页与原观察要求已保存待核对。`);
            } else {
              // A text-only sibling references another page only when its image
              // really remains there; never claim an absent image exists.
              caseObservation = { kind: 'none', imageWouldHelp: false, observableDifference: '',
                reason: `本页承担文字讲解；原案例观察配图及判定完整保留于同小节页面：${observationPages.map((page) => page.title).join('、')}。` };
            }
          }
          const page: TeachingBlueprintPage & {
            sourcePageIds: string[]; sectionPlanVersion?: string;
            plannedTiming?: SceneOutline["plannedTiming"]; targetDurationSec?: number;
            teachingBrief?: SceneOutline["teachingBrief"];
          } = {
            ...sources[0]!, id: outline.id, outlineId: outline.id, title: outline.title,
            type: outline.type as "slide" | "interactive", description: outline.description,
            keyPoints: [...outline.keyPoints], teachingObjective: outline.teachingObjective ?? plan?.purpose ?? sources[0]!.teachingObjective,
            displayGroups: outline.displayGroups ?? plan?.displayGroups,
            interactionPlan: outline.type === 'interactive' ? outline.interactionPlan ?? outline.teachingBrief?.interactionPlan : undefined,
            presentationItems: plan?.presentationItems?.map((item) => ({ ...item, nodeIds: [...item.nodeIds] })),
            unitIds: outline.teachingUnitIds ?? [...new Set(sources.flatMap((source) => source.unitIds))],
            knowledgePointIds: outline.knowledgePointIds ?? [...new Set(sources.flatMap((source) => source.knowledgePointIds))],
            introducesNodeIds: plan?.introduces ?? [], deepensNodeIds: plan?.deepens ?? [], referencesNodeIds: plan?.references ?? [],
            entryPoint: plan?.entryPoint, visualRelationship: plan?.visualRelationship, taskConnection: plan?.taskConnection,
            resourceNeeds: outline.teachingBrief?.resourceNeeds, learningTask: outline.teachingBrief?.pageTask,
            widgetType: outline.widgetType, widgetOutline: outline.widgetOutline,
            reviewItems: outline.teachingBrief?.reviewItems,
            caseObservation,
            estimatedTeachingWeight: outline.plannedTiming?.narrationSec ?? sources[0]!.estimatedTeachingWeight,
            sourcePageIds: [...ids], sectionPlanVersion: outline.sectionPlanVersion,
            plannedTiming: outline.plannedTiming, targetDurationSec: outline.targetDurationSec,
            teachingBrief: outline.teachingBrief,
          };
          return page;
        });
      return { ...section, pages, quizOutlineId: incoming.find((outline) => outline.type === "quiz")?.id ?? section.quizOutlineId };
    }),
  } : undefined;
  if (qualityDiagnostics.length) {
    log.warn('Replanned course content retained with quality diagnostics', qualityDiagnostics);
    if (teachingBlueprint) teachingBlueprint.qualityDiagnostics = [...new Set([
      ...(teachingBlueprint.qualityDiagnostics ?? []), ...qualityDiagnostics,
    ])];
  }
  return {
    ...content,
    _openmaicSceneOutlines: ordered,
    _openmaicScenesCount: ordered.length,
    lessonOutline: [
      ...ordered.map((outline) => !revisedSections.has(outline.lectureSectionId) && previousLessons.has(outline.id)
        ? previousLessons.get(outline.id)! : lessonFor(outline)),
      ...content.lessonOutline.filter((lesson) => !sourceIds.has(lesson.id) && !merged.some((outline) => outline.id === lesson.id)),
    ],
    knowledgeLectureSections: deriveKnowledgeLectureSectionsFromOutlines(ordered),
    ...(teachingBlueprint ? { teachingBlueprint } : {}),
  };
}

async function persistPreparedOutlines(jobId: string, executionId: string, outlines: SceneOutline[], courseId?: string): Promise<void> {
  await saveGenerationCheckpoint(jobId, "prepared-outlines", outlines, { executionId });
  if (courseId && outlines.some((outline) => outline.sectionPlanVersion)) {
    await updateCourse(courseId, (course) => ({ ...course,
      content: applyVersionedOutlinePlanToCourseContent(course.content, outlines) }));
  }
}

async function persistSceneCheckpoint(
  jobId: string,
  outline: SceneOutline,
  scene: Scene,
  modelFingerprint: string,
  inputFingerprint: string,
  executionId: string,
): Promise<PageCheckpointSnapshot> {
  const checkpoint: PageCheckpointSnapshot = {
    pageKey: outline.id,
    outlineFingerprint: fingerprintSceneOutline(outline),
    modelFingerprint,
    inputFingerprint,
    scene,
  };
  await saveGenerationCheckpoint(jobId, `page:${checkpoint.pageKey}`, checkpoint, { executionId });
  return checkpoint;
}

async function persistSceneStageCheckpoint(input: {
  jobId: string;
  outline: SceneOutline;
  stage: SceneGenerationCheckpointStage;
  modelFingerprint: string;
  inputFingerprint?: string;
  payload: unknown;
  executionId: string;
}): Promise<SceneStageCheckpointSnapshot> {
  const checkpoint: SceneStageCheckpointSnapshot = {
    schemaVersion: SCENE_STAGE_CHECKPOINT_VERSION,
    pageKey: input.outline.id,
    stage: input.stage,
    outlineFingerprint: fingerprintSceneOutline(input.outline),
    modelFingerprint: input.modelFingerprint,
    inputFingerprint: input.inputFingerprint,
    payload: input.payload,
  };
  await saveGenerationCheckpoint(
    input.jobId,
    `stage:${input.outline.id}:${input.stage}`,
    checkpoint,
    { executionId: input.executionId },
  );
  return checkpoint;
}

async function persistSceneStageAttempt(input: {
  jobId: string;
  outline: SceneOutline;
  stage: SceneGenerationCheckpointStage;
  attemptsStarted: number;
  modelFingerprint: string;
  inputFingerprint?: string;
  executionId: string;
  status: NonNullable<SceneStageAttemptSnapshot["status"]>;
  interruptedReplays: number;
  requestIdentity?: SceneStageRequestIdentity;
}): Promise<SceneStageAttemptSnapshot> {
  const checkpoint: SceneStageAttemptSnapshot = {
    schemaVersion: SCENE_STAGE_CHECKPOINT_VERSION,
    pageKey: input.outline.id,
    stage: input.stage,
    outlineFingerprint: fingerprintSceneOutline(input.outline),
    modelFingerprint: input.modelFingerprint,
    inputFingerprint: input.inputFingerprint,
    attemptsStarted: input.attemptsStarted,
    status: input.status,
    executionId: input.executionId,
    interruptedReplays: input.interruptedReplays,
    requestScoped: true,
    ...(input.requestIdentity ? { requestIdentity: input.requestIdentity } : {}),
  };
  await saveGenerationCheckpoint(
    input.jobId,
    `stage-attempt:${sceneStageRequestCheckpointKey(input.outline.id, input.stage, input.inputFingerprint)}`,
    checkpoint,
    { executionId: input.executionId },
  );
  return checkpoint;
}

/** Initial drafts and their sole local repair have independent receipts. Old
 * singleton slots remain readable and retain their conservative spent budget. */
export function sceneStageAuthoringCheckpointCallbacks(jobId: string, executionId: string,
  state: Pick<StoredCheckpointState, 'stageAttemptCheckpoints' | 'authoringResponses'>,
  options: { deferResponses?: boolean; signal?: AbortSignal } = {}):
  Pick<GenerateClassroomOptions, 'loadStageAuthoringResponse' | 'onStageAuthoringResponse' | 'onStageAuthoringValidated' | 'previousStageAuthoringPrompts'
    | 'loadSceneStageAttemptCount' | 'onSceneStageAttempt' | 'onSceneStageAttemptSettled'> {
  const requestKey = sceneStageRequestCheckpointKey;
  const attemptFor = (outline: SceneOutline, stage: SceneGenerationCheckpointStage, inputFingerprint?: string) => {
    const exact = state.stageAttemptCheckpoints.get(requestKey(outline.id, stage, inputFingerprint));
    const legacy = state.stageAttemptCheckpoints.get(stageCheckpointKey(outline.id, stage));
    return exact ?? (legacy?.inputFingerprint === inputFingerprint ? legacy : undefined);
  };
  return {
    previousStageAuthoringPrompts: async (outline, stage, modelFingerprint) => {
      options.signal?.throwIfAborted();
      const matching = [...state.authoringResponses.values()].filter(saved =>
        saved.pageKey === outline.id && saved.stage === stage && saved.modelFingerprint === modelFingerprint
        && saved.outlineFingerprint === fingerprintSceneOutline(outline) && saved.complete === true
        && typeof saved.inputFingerprint === 'string'
        && ('deferredResponseStep' in saved ? saved.deferredPublishedPrompt
          : typeof saved.system === 'string' && typeof saved.prompt === 'string')).slice(0, 16);
      const requests: IndexedAuthoringResponseCheckpoint[] = [];
      for (const saved of matching) {
        if (!('deferredResponseStep' in saved)) { requests.push(saved); continue; }
        const row = await loadGenerationCheckpoint(jobId, saved.deferredResponseStep,
          { requestOnly: true, signal: options.signal });
        if (!row) throw Object.assign(new Error('已保存的模型请求元数据缺失，不能重新购买该请求'),
          { code: 'GENERATION_CHECKPOINT_RESPONSE_MISSING', isRetryable: false });
        requests.push(row as unknown as AuthoringResponseCheckpoint);
      }
      return previousStageAuthoringPrompts(outline, stage, modelFingerprint, requests);
    },
    loadStageAuthoringResponse: async (outline, stage, modelFingerprint, inputFingerprint) => {
      options.signal?.throwIfAborted();
      let checkpoint = state.authoringResponses.get(requestKey(outline.id, stage, inputFingerprint))
        ?? state.authoringResponses.get(stageCheckpointKey(outline.id, stage));
      if (checkpoint && 'deferredResponseStep' in checkpoint
        && checkpoint.pageKey === outline.id && checkpoint.stage === stage && checkpoint.modelFingerprint === modelFingerprint
        && checkpoint.outlineFingerprint === fingerprintSceneOutline(outline) && checkpoint.inputFingerprint === inputFingerprint) {
        const saved = await loadGenerationCheckpoint(jobId, checkpoint.deferredResponseStep, { signal: options.signal });
        if (!saved) throw Object.assign(new Error('已保存的模型首稿缺失，不能重新购买该请求'),
          { code: 'GENERATION_CHECKPOINT_RESPONSE_MISSING', isRetryable: false });
        checkpoint = saved as unknown as AuthoringResponseCheckpoint;
      }
      return restoreAuthoringResponse({ outline, stage, modelFingerprint, inputFingerprint, checkpoint });
    },
    onStageAuthoringResponse: async ({ outline, stage, modelFingerprint, inputFingerprint, source, system, prompt, text, complete, headersTimedOut, outputBudgetPolicy, maxOutputTokens }) => {
      const checkpoint: AuthoringResponseCheckpoint = { schemaVersion: 1, requestScoped: true,
        contractVersion: COURSE_FIRST_PASS_CONTRACT_VERSION, pageKey: outline.id, stage,
        outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint, inputFingerprint,
        source, text, complete, ...(headersTimedOut ? { headersTimedOut } : {}), systemCharacters: system.length, promptCharacters: prompt.length,
        ...(outputBudgetPolicy ? { outputBudgetPolicy } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(stage === 'content' && outline.visualIntent?.diagram
          && (source === 'scene-content' || source.startsWith('slide-visual-')) ? { system, prompt } : {}) };
      const key = requestKey(outline.id, stage, inputFingerprint);
      await saveGenerationCheckpoint(jobId, `${AUTHORING_RESPONSE_PREFIX}${key}`, checkpoint, { executionId });
      state.authoringResponses.set(key, options.deferResponses
        ? deferAuthoringResponse(checkpoint, `${AUTHORING_RESPONSE_PREFIX}${key}`) : checkpoint);
    },
    onStageAuthoringValidated: async ({ outline, stage, modelFingerprint, inputFingerprint, accepted, issues }) => {
      await saveGenerationCheckpoint(jobId, `authoring-acceptance:${requestKey(outline.id, stage, inputFingerprint)}`, {
        schemaVersion: 1, requestScoped: true, contractVersion: COURSE_FIRST_PASS_CONTRACT_VERSION, pageKey: outline.id, stage,
        outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint, inputFingerprint,
        accepted, issues: issues ?? [],
      }, { executionId });
    },
    loadSceneStageAttemptCount: async (outline, stage, modelFingerprint, inputFingerprint, legacyInputFingerprint, requestIdentity) => {
      const legacy = state.stageAttemptCheckpoints.get(stageCheckpointKey(outline.id, stage));
      let checkpoint = attemptFor(outline, stage, inputFingerprint);
      const migrated = migrateSceneStageAttemptInputFingerprint({ outline, stage, modelFingerprint,
        inputFingerprint, legacyInputFingerprint, checkpoint: checkpoint ?? legacy });
      if (migrated) {
        checkpoint = { ...migrated, requestScoped: true };
        const key = requestKey(outline.id, stage, inputFingerprint);
        await saveGenerationCheckpoint(jobId, `stage-attempt:${key}`, checkpoint, { executionId });
        state.stageAttemptCheckpoints.set(key, checkpoint);
      }
      const attempts = restoreSceneStageAttemptCount({ outline, checkpoint, stage, modelFingerprint, inputFingerprint, executionId });
      const family = [...state.stageAttemptCheckpoints.values()].filter((saved) => {
        if (saved.pageKey !== outline.id || saved.stage !== stage) return false;
        if (!requestIdentity) return true;
        if (saved.requestIdentity?.kind === 'local-repair')
          return saved.requestIdentity.parentInputFingerprint === requestIdentity.parentInputFingerprint;
        // An unidentified old request cannot grant a new paid repair. An
        // exact known parent is the one old singleton this child may ignore.
        return !saved.requestScoped && saved.inputFingerprint !== requestIdentity.parentInputFingerprint;
      });
      return Math.max(attempts, ...family.map((saved) => Number.isInteger(saved.attemptsStarted) ? saved.attemptsStarted : 0), 0);
    },
    onSceneStageAttempt: async (outline, stage, attemptsStarted, modelFingerprint, inputFingerprint, requestIdentity) => {
      const prior = attemptFor(outline, stage, inputFingerprint);
      const previous = prior?.outlineFingerprint === fingerprintSceneOutline(outline)
        && prior.modelFingerprint === modelFingerprint && prior.inputFingerprint === inputFingerprint ? prior : undefined;
      const interruptedReplay = canReplayInterruptedSceneStageAttempt(previous, executionId)
        && attemptsStarted <= previous!.attemptsStarted;
      const checkpoint = await persistSceneStageAttempt({ jobId, outline, stage, attemptsStarted, modelFingerprint,
        inputFingerprint, executionId, status: 'started', requestIdentity,
        interruptedReplays: (previous?.interruptedReplays ?? 0) + (interruptedReplay ? 1 : 0) });
      state.stageAttemptCheckpoints.set(requestKey(outline.id, stage, inputFingerprint), checkpoint);
    },
    onSceneStageAttemptSettled: async (outline, stage, attemptsStarted, outcome, modelFingerprint, inputFingerprint, requestIdentity) => {
      const previous = attemptFor(outline, stage, inputFingerprint);
      if (!previous || previous.executionId !== executionId || previous.attemptsStarted !== attemptsStarted
        || previous.outlineFingerprint !== fingerprintSceneOutline(outline)
        || previous.modelFingerprint !== modelFingerprint || previous.inputFingerprint !== inputFingerprint) return;
      const checkpoint = await persistSceneStageAttempt({ jobId, outline, stage, attemptsStarted, modelFingerprint, inputFingerprint,
        executionId, status: outcome, requestIdentity: requestIdentity ?? previous.requestIdentity,
        interruptedReplays: previous.interruptedReplays ?? 0 });
      state.stageAttemptCheckpoints.set(requestKey(outline.id, stage, inputFingerprint), checkpoint);
    },
  };
}

export async function resetCourseGenerationCheckpoints(jobId: string): Promise<void> {
  await resetGenerationCheckpoints(jobId);
}

export async function prepareCourseGenerationCheckpointsForFullPromotion(jobId: string): Promise<void> {
  await resetPreparedOutlinesCheckpoint(jobId);
}

export type PersistedCourseGenerationRequest = GenerateClassroomInput & {
  generationRecovery?: import('./recovery-policy').GenerationRecoveryState;
  authoringRequestId?: string;
  /** Stable design-to-content delivery receipt, retained across worker recovery. */
  designHandoffId?: string;
  /** Exact explicit retry that may remeasure unstarted pages after capacity failure. */
  capacityReplanRequestId?: string;
  courseId: string;
  generationScope?: ClassroomGenerationScope;
  /** Count of pages in the confirmed full outline before a test selection. */
  fullSceneCount?: number;
  testLesson?: TestLessonGenerationTarget;
  systemMode?: "new";
  generationContractVersion?: 2 | 3;
  assessmentMode?: AssessmentMode;
  courseTitle?: string;
  moduleTimingPlan?: unknown;
  resourcePackageIdentity?: { id: string; revision: number };
  preparationIdentity?: PreparationIdentity;
  adaptiveBranchCount?: number;
  /** Internal checkpoint-recovery state; never supplied by the teacher UI. */
  managedRecoveryCount?: number;
  /** Bounded post-generation update. It produces a candidate classroom and never replaces the live draft automatically. */
  updateTarget?: {
    kind?: 'teaching-animation';
    insertAfterOutlineId?: string;
    baseDesignRevision: number;
    baseClassroomId: string;
    baseClassroomRevision?: number;
    baseBlueprintFingerprint?: string;
    baseSourceFingerprint?: string;
    affectedSectionIds: string[];
    affectedOutlineIds: string[];
  };
};

/** A bounded update owns separate files while retries keep the same destination. */
export function courseGenerationResourceClassroomId(jobId: string,
  request: PersistedCourseGenerationRequest, sourceEvidence: unknown): string {
  return `gen-${fingerprintGenerationValue({ jobId,
    preparationIdentity: request.preparationIdentity, resourcePackageIdentity: request.resourcePackageIdentity,
    model: request.generationModelString, sourceEvidence,
    ...(request.updateTarget ? { updateTarget: request.updateTarget,
      authoringRequestId: request.authoringRequestId } : {}),
  }).slice(0, 20)}`;
}

/** A test update carries the full-course count but executes only its adopted section. */
export function testLessonGenerationEnvelopeSceneCount(request: PersistedCourseGenerationRequest,
  course: Course, outlines: readonly SceneOutline[]): number | undefined {
  if (request.generationScope !== 'test-lesson' || !request.updateTarget) return request.fullSceneCount;
  const update = request.updateTarget, run = course.content.classroomGenerationRun;
  const target = request.testLesson;
  if (run?.scope !== 'test-lesson' || !target || run.status !== 'completed'
    || fingerprintGenerationValue(target) !== fingerprintGenerationValue(run.testLesson)
    || request.fullSceneCount !== run.fullOutlineCount
    || update.baseDesignRevision !== course.content.designWorkspaceRevision?.revision
    || update.baseClassroomId !== (course.aiLearningClassroomId || course.content._openmaicClassroomId)
    || !update.baseBlueprintFingerprint
    || update.baseBlueprintFingerprint !== fingerprintGenerationValue(course.content.teachingBlueprint)
    || !update.affectedSectionIds.length || update.affectedSectionIds.some((id) => id !== target.sectionId)
    || update.affectedOutlineIds.length !== target.sceneOutlineIds.length
    || update.affectedOutlineIds.some((id) => !target.sceneOutlineIds.includes(id))
    || outlines.some((outline) => outline.lectureSectionId !== target.sectionId
      || !isOutlineWithinSourceSelection(outline, new Set(target.sceneOutlineIds)))) {
    throw new Error('测试小节的局部更新来源或版本已变化，不能采用其它范围的请求。');
  }
  return new Set(outlines.flatMap((outline) => [...getOutlineSourcePageIds(outline)])).size;
}

export type CourseGenerationJobEvent = {
  step: string;
  progress: number;
  message: string;
  scenesGenerated: number;
  totalScenes: number;
  ts: number;
  assetPhaseStatus?: ClassroomAssetGenerationProgress["status"];
  assetCompleted?: number;
  assetTotal?: number;
  activePages?: ClassroomGenerationProgress["activePages"];
  stageProgress?: ClassroomGenerationProgress["stageProgress"];
  stageDetail?: ClassroomGenerationProgress["stage"];
};

let workerStarted = false;
let stopping = false;
const activeControllers = new Map<string, { courseId: string; controller: AbortController }>();
const activeRuns = new Set<Promise<void>>();

class CourseGenerationExecutionLostError extends Error {
  constructor() {
    super("Course generation execution lease was lost");
    this.name = "CourseGenerationExecutionLostError";
  }
}

function leaseDeadline(now = Date.now()): Date {
  return new Date(now + LEASE_DURATION_MS);
}

async function assertCourseGenerationExecution(job: CourseGenerationJob): Promise<void> {
  if (!job.executionId) throw new CourseGenerationExecutionLostError();
  const current = await contentGenerationJobs.findUnique({ where: { id: job.id } });
  if (current?.status !== "running" || current.executionId !== job.executionId) {
    throw new CourseGenerationExecutionLostError();
  }
}

function asEvents(value: Prisma.JsonValue): CourseGenerationJobEvent[] {
  return Array.isArray(value)
    ? value.filter((item): item is CourseGenerationJobEvent => Boolean(item && typeof item === "object"))
    : [];
}

function localizedProgress(progress: ClassroomGenerationProgress): string {
  switch (progress.step) {
    case "initializing": return "正在初始化课程生成环境";
    case "researching": return "正在整理课程资料与教学要求";
    case "generating_outlines":
      return progress.message.startsWith("正在生成分小节教学设计")
        || progress.message === "正在检查分小节教学设计"
        ? progress.message
        : "正在生成课程结构与页面安排";
    case "generating_scenes":
      return progress.stage || progress.activePages?.length
        ? progress.message
        : progress.message.startsWith("正在制作第 ")
        ? progress.message
        : progress.scenesGenerated > 0 && progress.totalScenes
        ? `已完成 ${progress.scenesGenerated} / ${progress.totalScenes} 个课堂页面`
        : "正在制作课堂页面与讲授内容";
    case "generating_media": return "正在补充课程图片与媒体资源";
    case "generating_tts": return "正在生成课堂语音";
    case "persisting": return "正在保存并检查课程内容";
    case "completed": return "课程内容已生成完成";
  }
}

export function estimatePersistedCourseGenerationSeconds(input: {
  totalScenes: number;
  adaptiveBranchCount?: number;
  enableImageGeneration?: boolean;
  enableVideoGeneration?: boolean;
  enableTTS?: boolean;
}): number {
  const scenes = Math.max(input.totalScenes, 6);
  const classroomSeconds = 120 + scenes * 35;
  const adaptiveSeconds = Math.ceil(
    Math.max(0, Math.round(input.adaptiveBranchCount ?? 0)) / ADAPTIVE_RESOURCE_CONCURRENCY,
  ) * 90;
  // Media and speech run concurrently after the page bodies are durable. Use
  // the slower expected branch instead of summing both branches.
  const mediaSeconds = (input.enableImageGeneration === false ? 0 : scenes * 5)
    + (input.enableVideoGeneration === true ? scenes * 20 : 0);
  const speechSeconds = input.enableTTS === false ? 0 : scenes * 6;
  const coverSeconds = 45;
  return Math.max(5 * 60, classroomSeconds + adaptiveSeconds + Math.max(mediaSeconds, speechSeconds) + coverSeconds);
}

async function persistProgress(
  job: CourseGenerationJob,
  progress: ClassroomGenerationProgress,
  scenePhaseStartedAt: number | null,
  scenePhaseInitialGenerated: number,
): Promise<void> {
  const message = localizedProgress(progress);
  const event: CourseGenerationJobEvent = {
    step: progress.step,
    // The primary classroom owns 0-90. Splitting, adaptive resources and the
    // final durable save own the remaining range.
    progress: Math.max(job.progress, Math.min(90, progress.progress)),
    message,
    scenesGenerated: Math.max(job.scenesGenerated, progress.scenesGenerated),
    totalScenes: progress.totalScenes ?? job.totalScenes,
    ts: Date.now(),
    activePages: progress.activePages,
    stageProgress: progress.stageProgress,
    stageDetail: progress.stage,
  };
  const events = [...asEvents(job.events), event].slice(-MAX_STORED_EVENTS);
  const remaining = estimateRemainingSeconds({
    startedAt: job.startedAt ?? job.createdAt,
    scenePhaseStartedAt,
    scenePhaseInitialGenerated,
    scenesGenerated: event.scenesGenerated,
    totalScenes: event.totalScenes,
    progress: event.progress,
    step: event.step,
    baselineSeconds: estimatePersistedCourseGenerationSeconds({
      totalScenes: event.totalScenes,
      adaptiveBranchCount: (job.request as unknown as Partial<PersistedCourseGenerationRequest>).adaptiveBranchCount,
      enableImageGeneration: (job.request as unknown as Partial<PersistedCourseGenerationRequest>).enableImageGeneration,
      enableVideoGeneration: (job.request as unknown as Partial<PersistedCourseGenerationRequest>).enableVideoGeneration,
      enableTTS: (job.request as unknown as Partial<PersistedCourseGenerationRequest>).enableTTS,
    }),
  });
  if (!job.executionId) throw new CourseGenerationExecutionLostError();
  const updated = await contentGenerationJobs.updateProgress({
    id: job.id, executionId: job.executionId,
    data: {
      step: event.step,
      progress: event.progress,
      message,
      scenesGenerated: event.scenesGenerated,
      totalScenes: event.totalScenes,
      estimatedRemainingSeconds: remaining,
      activePages: (progress.activePages ?? []) as unknown as Prisma.JsonValue,
      stageProgress: (progress.stageProgress ?? job.stageProgress ?? []) as unknown as Prisma.JsonValue,
      currentStage: progress.stage ?? null,
      events: events as unknown as Prisma.JsonValue,
      lastHeartbeatAt: new Date(),
      leaseExpiresAt: leaseDeadline(),
    },
  });
  Object.assign(job, updated);
}

async function persistAdaptiveProgress(
  job: CourseGenerationJob,
  input: { completed: number; total: number; overallProgress: number; title: string },
): Promise<void> {
  const combined = Math.max(0, Math.min(1, input.overallProgress));
  const progress = Math.max(job.progress, Math.min(98, 90 + Math.round(combined * 8)));
  const message = `正在生成分层学习资源：${input.title}（已完成 ${input.completed} / ${input.total}）`;
  const event: CourseGenerationJobEvent = {
    step: "generating_adaptive_resources",
    progress,
    message,
    scenesGenerated: job.scenesGenerated,
    totalScenes: job.totalScenes,
    ts: Date.now(),
  };
  const events = [...asEvents(job.events), event].slice(-MAX_STORED_EVENTS);
  const updated = await contentGenerationJobs.update({
    where: { id: job.id, status: "running", executionId: job.executionId },
    data: {
      step: event.step,
      progress,
      message,
      estimatedRemainingSeconds: Math.max(
        30,
        Math.ceil((input.total - input.completed) / ADAPTIVE_RESOURCE_CONCURRENCY) * 90,
      ),
      events: events as unknown as Prisma.InputJsonValue,
      lastHeartbeatAt: new Date(),
      leaseExpiresAt: leaseDeadline(),
      version: { increment: 1 },
    },
  });
  Object.assign(job, updated);
}

async function persistWorkerPhase(
  job: CourseGenerationJob,
  input: {
    step: string;
    progress: number;
    message: string;
    estimatedRemainingSeconds?: number;
    assetPhaseStatus?: ClassroomAssetGenerationProgress["status"];
    assetCompleted?: number;
    assetTotal?: number;
  },
): Promise<void> {
  const event: CourseGenerationJobEvent = {
    step: input.step,
    progress: Math.max(job.progress, input.progress),
    message: input.message,
    scenesGenerated: job.scenesGenerated,
    totalScenes: job.totalScenes,
    ts: Date.now(),
    assetPhaseStatus: input.assetPhaseStatus,
    assetCompleted: input.assetCompleted,
    assetTotal: input.assetTotal,
  };
  const updated = await contentGenerationJobs.update({
    where: { id: job.id, status: "running", executionId: job.executionId },
    data: {
      step: input.step,
      progress: event.progress,
      message: input.message,
      estimatedRemainingSeconds: input.estimatedRemainingSeconds ?? job.estimatedRemainingSeconds,
      events: [...asEvents(job.events), event].slice(-MAX_STORED_EVENTS) as unknown as Prisma.InputJsonValue,
      lastHeartbeatAt: new Date(),
      leaseExpiresAt: leaseDeadline(),
      version: { increment: 1 },
    },
  });
  Object.assign(job, updated);
}

function assetPhaseStep(progress: ClassroomAssetGenerationProgress): string {
  if (progress.phase === "media") return "generating_media_assets";
  if (progress.phase === "tts") return "generating_tts_assets";
  return "persisting_assets";
}

async function generateAndPersistCourseCover(
  job: CourseGenerationJob,
  courseId: string,
  signal: AbortSignal,
  serializeWrite: <T>(work: () => Promise<T>) => Promise<T>,
  reportPhase = true,
  validateCourse?: (course: Course) => void,
): Promise<"ready" | "failed"> {
  const course = await getCourse(courseId);
  if (!course) return "failed";
  if (course.coverImageUrl) return "ready";
  await assertCourseGenerationExecution(job);
  validateCourse?.(course);
  if (reportPhase) await serializeWrite(() => persistWorkerPhase(job, {
    step: "generating_course_cover",
    progress: 99,
    message: `正在生成课程封面：${course.name}`,
    estimatedRemainingSeconds: 45,
  }));
  try {
    const coverImageUrl = await generateCourseCoverImageOnServer(
      course,
      `${TEMPLATE_COVER_MEDIA_PREFIX}${courseId}`,
      signal,
    );
    await assertCourseGenerationExecution(job);
    await updateCourse(courseId, (current) => {
      if (current.coverImageUrl) return current;
      validateCourse?.(current);
      if (validateCourse && buildCourseCoverPlanningInput(current) !== buildCourseCoverPlanningInput(course)) {
        throw new Error('封面生成期间课程来源已改变，候选未被采用');
      }
      return { ...current, coverImageUrl };
    });
    if (reportPhase) await serializeWrite(() => persistWorkerPhase(job, {
      step: "course_cover_ready",
      progress: 99,
      message: `课程封面已生成并保存（${COURSE_COVER_GENERATION_SPEC.width}×${COURSE_COVER_GENERATION_SPEC.height}）`,
      estimatedRemainingSeconds: 10,
    }));
    return "ready";
  } catch (coverError) {
    if (signal.aborted || isAbortError(coverError) || coverError instanceof CourseGenerationExecutionLostError) throw coverError;
    log.error("Automatic quick-course cover generation failed", coverError);
    if (reportPhase) await serializeWrite(() => persistWorkerPhase(job, {
      step: "course_cover_failed",
      progress: 99,
      message: "课程封面生成未完成，可在课程设计稿中重新生成",
      estimatedRemainingSeconds: 10,
    }));
    return "failed";
  }
}

async function persistAdaptiveBranchResource(
  courseId: string,
  branchId: string,
  preparedResource: AdaptivePreparedBranchResource,
  expectedSourceFingerprint?: string,
): Promise<void> {
  await updateCourse(courseId, (current) => {
    const currentPlan = current.content.adaptiveLearningPlan;
    const branch = currentPlan?.branches.find(candidate => candidate.id === branchId);
    if (expectedSourceFingerprint && (!branch || adaptiveResourceSourceFingerprint(current, branch) !== expectedSourceFingerprint)) {
      throw Object.assign(new Error('个性化资源确认来源已变化，旧结果不会覆盖当前资源。'), { code: 'ADAPTIVE_RESOURCE_SOURCE_CHANGED' });
    }
    if (!currentPlan) return current;
    return {
      ...current,
      content: {
        ...current.content,
        adaptiveLearningPlan: {
          ...currentPlan,
          updatedAt: new Date().toISOString(),
          branches: currentPlan.branches.map((branch) => (
            branch.id === branchId ? { ...branch, preparedResource } : branch
          )),
        },
      },
    };
  });
}

export async function generateAdaptiveBranchResource(
  courseId: string,
  branchId: string,
  signal: AbortSignal,
  reportProgress: (progress: number) => Promise<void> = async () => undefined,
): Promise<AdaptivePreparedBranchResource> {
  const course = await getCourse(courseId);
  const plan = course?.content.adaptiveLearningPlan;
  const branch = plan?.branches.find((candidate) => candidate.id === branchId);
  if (!course || !plan || !branch || branch.enabled === false || branch.status !== "teacher-confirmed") {
    throw new Error("个性化学习资源不存在或尚未确认");
  }
  if (branch.preparedResource?.status === 'ready' && branch.preparedResource.classroomId
    && branch.preparedResource.sourceSignature === adaptiveBranchGenerationSignature(branch)
    && await readClassroom(branch.preparedResource.classroomId)) return branch.preparedResource;
  const durable = await durableAdaptiveResource(course, branch);
  await persistAdaptiveBranchResource(courseId, branch.id, {
    status: "generating",
    generatedAt: new Date().toISOString(),
  }, durable?.sourceFingerprint);

  try {
    return await (async () => {
      const teachingContext = buildAdaptiveBranchTeachingContext(course, branch, plan, durable?.generationMode);
      const sceneOutline = ensureTeachingToolPlans([buildAdaptiveBranchSceneOutline(branch, teachingContext)],
        teachingContext.teachingAnimationPolicy)[0];
      const generated = await durable?.loadGenerated() ?? await generateClassroom({
        courseTitle: `${course.name} · ${branch.title}`,
        ...teachingContext,
        ...(durable ? { generationModelString: durable.generationModelString, ...durable.policyPins } : {}),
        sceneOutlines: [sceneOutline],
        enableTTS: true,
      }, {
        ...durable?.options,
        signal,
        onProgress: (progress) => reportProgress(progress.progress / 100),
      });
      if (durable) await durable.saveGenerated(generated);
      const split = await durable?.loadSplit() ?? await splitGeneratedClassroom({
        stage: generated.stage,
        scenes: generated.scenes,
        courseName: `${course.name} · ${branch.title}`,
        pblMode: false,
        signal,
      });
      if (durable) await durable.saveSplit(split);
      await durable?.assertCurrent();
      // Relative same-origin media URLs work both locally and behind a reverse
      // proxy. PUBLIC_BASE_URL remains optional and is only used when present.
      const baseUrl = process.env.PUBLIC_BASE_URL?.trim() || "";
      await generateClassroomAssets({
        ...generated.assetContext,
        baseUrl,
        studentClassroomId: split.studentClassroomId,
        studentScenes: split.studentScenes,
        teacherClassroomId: split.teacherClassroomId || undefined,
        teacherScenes: split.teacherScenes,
        signal,
      });
      const speechWithoutConfiguredAudio = split.studentScenes.some((scene) =>
        (scene.actions ?? []).some((action) =>
          action.type === "speech" && action.text.trim().length > 0 && !action.audioUrl,
        ),
      );
      if (speechWithoutConfiguredAudio) {
        const error = new Error("个性化学习资源仍有语音未生成") as Error & { isRetryable: boolean };
        error.isRetryable = false;
        throw error;
      }
      const preparedResource: AdaptivePreparedBranchResource = {
        status: "ready",
        classroomId: split.studentClassroomId,
        scenesCount: split.studentSceneCount,
        generatedAt: new Date().toISOString(),
        sourceSignature: adaptiveBranchGenerationSignature(branch),
      };
      await durable?.assertCurrent();
      await persistAdaptiveBranchResource(courseId, branch.id, preparedResource, durable?.sourceFingerprint);
      return preparedResource;
    })();
  } catch (error) {
    if (signal.aborted || isAbortError(error) || isStrictAdaptiveResourceError(error)) throw error;
    await persistAdaptiveBranchResource(courseId, branch.id, {
      status: "failed",
      generatedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    }, durable?.sourceFingerprint);
    throw error;
  }
}

function isStrictAdaptiveResourceError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  return /GENERATION_JOB_EXECUTION_LOST|SOURCE_CHANGED|PERSISTENCE|ADAPTIVE_RESOURCE_|CLASSROOM_TTS_|CLASSROOM_MEDIA_RESULT_UNKNOWN|ENOSPC|EACCES|EROFS|EIO|^P10|^P20|^P30/u.test(code)
    || error instanceof Error && (/GENERATION_JOB_EXECUTION_LOST/u.test(error.message)
      || error.cause instanceof Error && isStrictAdaptiveResourceError(error.cause));
}

async function prepareAdaptiveResources(
  job: CourseGenerationJob,
  courseId: string,
  signal: AbortSignal,
  serializeProgress: (work: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const course = await getCourse(courseId);
  const plan = course?.content.adaptiveLearningPlan;
  if (
    !course
    || !plan?.enabled
    || plan.status !== "teacher-confirmed"
  ) return;
  const branches = selectAdaptiveBranchesForGeneration(plan.branches);
  if (branches.length === 0) return;

  const results = await runAdaptiveResourcePool(
    branches,
    (branch, _index, reportProgress) =>
      generateAdaptiveBranchResource(courseId, branch.id, signal, reportProgress),
    {
      signal,
      onProgress: (progress) => serializeProgress(() => persistAdaptiveProgress(job, {
        completed: progress.completed,
        total: progress.total,
        overallProgress: progress.overallProgress,
        title: branches[progress.itemIndex]?.title ?? "学习分支",
      })),
    },
  );
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("Course generation cancelled");
  }
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      if (isStrictAdaptiveResourceError(result.reason)) throw result.reason;
      log.error(`Adaptive resource branch ${branches[index]?.id ?? index} failed`, result.reason);
    }
  });
}

async function claimNextJob(exclusions: import("@/lib/course-generation/job-storage").JobWhere[] = []): Promise<CourseGenerationJob | null> {
  const now = new Date();
  const candidate = await contentGenerationJobs.findWorkerCandidate({
    where: {
      AND: exclusions,
      OR: [
        { status: "queued", OR: [{ retryAt: null }, { retryAt: { lte: now } }] },
        { status: "running", OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
      ],
    },
    orderBy: { createdAt: "asc" },
  });
  if (!candidate) return null;
  return claimCourseGenerationJob(candidate, now);
}

async function claimCourseGenerationJob(
  candidate: import("./job-storage").WorkerClaimCandidate,
  now = new Date(),
): Promise<CourseGenerationJob | null> {
  const executionId = randomUUID();
  const recovering = candidate.status === "running";
  const claimed = await contentGenerationJobs.updateMany({
    where: {
      id: candidate.id,
      version: candidate.version,
      ...(recovering
        ? { status: "running", executionId: candidate.executionId, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }
        : { status: "queued", OR: [{ retryAt: null }, { retryAt: { lte: now } }] }),
    },
    data: {
      status: "running",
      retryAt: null,
      step: recovering || candidate.step === "waiting_for_admission" ? "recovering_scenes" : "initializing",
      message: recovering || candidate.step === "waiting_for_admission" ? "正在从已保存进度继续生成" : "正在启动课程生成任务",
      startedAt: candidate.startedAt ?? now,
      lastHeartbeatAt: now,
      executionId,
      executionOwner: WORKER_ID,
      leaseExpiresAt: leaseDeadline(now.getTime()),
      error: null,
      attempt: { increment: 1 },
      version: { increment: 1 },
    },
  });
  return claimed.count === 1
    ? contentGenerationJobs.findUnique({ where: { id: candidate.id, status: 'running', executionId } })
    : null;
}

/**
 * Starts the already-persisted classroom job in request-bound workstation
 * environments. The durable queue remains the source of truth, so the quick
 * generator and the detailed generator still execute the exact same job.
 */
export async function startQueuedCourseGeneration(courseId: string): Promise<CourseGenerationJob | null> {
  const candidate = await contentGenerationJobs.findUnique({ where: { courseId } });
  if (!candidate || candidate.status !== "queued") return candidate;
  const job = await claimCourseGenerationJob(candidate);
  if (job) void runJob(job);
  return job;
}

/**
 * Request-bound fallback for environments without the polling worker. The
 * Route Handler registers this with Next.js `after()`, so the execution is
 * explicitly retained for the route duration instead of becoming an orphaned
 * promise after the response is sent.
 */
export async function runQueuedCourseGenerationToCompletion(
  courseId: string,
): Promise<CourseGenerationJob | null> {
  const candidate = await contentGenerationJobs.findUnique({ where: { courseId } });
  if (!candidate || candidate.status !== "queued") return candidate;
  const job = await claimCourseGenerationJob(candidate);
  if (job) await runJob(job);
  return contentGenerationJobs.findUnique({ where: { id: candidate.id } });
}

/** Legacy read endpoint: recovery now requires explicit continuation. */
export async function resumeRecoverableCourseGenerationJob(courseId: string): Promise<CourseGenerationJob | null> {
  return contentGenerationJobs.findUnique({ where: { courseId } });
}

/**
 * Continue saved work without replaying a paid request. A teacher can instead
 * explicitly authorize a new draft of unaccepted stages; transaction history
 * preserves the original response and cost before only those stages reset.
 */
export async function requeueCourseGenerationFromCheckpoints(
  courseId: string,
  options: { regenerateFailedStages?: boolean; expectedVersion?: number;
    generationRecovery?: import('./recovery-policy').GenerationRecoveryState } = {},
): Promise<CourseGenerationJob | null> {
  const job = await contentGenerationJobs.findUnique({ where: { courseId } });
  if (!job || (job.status !== "failed" && job.status !== "cancelled")) return job;
  if (options.expectedVersion !== undefined && options.expectedVersion !== job.version) {
    throw Object.assign(new Error('任务已更新，请重新读取生成状态。'), { code: 'GENERATION_JOB_CONFLICT', status: 409 });
  }
  const completedPageCount = await countGenerationPageCheckpoints(job.id);
  const message = options.regenerateFailedStages
    ? `正在重生成失败阶段，保留 ${completedPageCount} 个已完成页面`
    : `正在复用已保存首稿与 ${completedPageCount} 个已完成页面`;
  const request = job.request as unknown as PersistedCourseGenerationRequest;
  const resetSteps: string[] = [];
  if (options.regenerateFailedStages) {
    const saved = await loadGenerationRecoveryCheckpoints(job.id, 'content');
    for (const value of saved.auxiliaryAuthoringStates ?? []) {
      const state = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
      if (typeof state?.key !== 'string' || !['freeform-outlines', 'agent-profiles', 'search-query'].includes(state.key)) continue;
      if ((!options.generationRecovery || options.generationRecovery.current?.artifactId === `aux:${state.key}`)
        && ((typeof state.attemptsStarted === 'number' && state.attemptsStarted > 0 && typeof state.rawResponse !== 'string' && state.recoveryHasRawResponse !== true)
        || job.error?.includes(`辅助阶段 ${state.key}`))) resetSteps.push(`aux-authoring:${state.key}`);
    }
    const replacement = planFailedStageRegeneration({ saved, request, reviewContent: false });
    if (replacement.needsExplicitSourceEdit) throw Object.assign(new Error(replacement.issues.join('；')),
      { code: 'COURSE_SOURCE_EDIT_REQUIRED', isRetryable: false });
    const target = options.generationRecovery?.current;
    resetSteps.push(...replacement.resetSteps.filter((step) => !target || ['stage-attempt:', AUTHORING_RESPONSE_PREFIX,
      'authoring-acceptance:', 'stage:'].some((prefix) => step === `${prefix}${target.artifactId}:${target.stage}`
        || step.startsWith(`${prefix}${target.artifactId}:${target.stage}:`))));
  }
  const queued = await contentGenerationJobs.replace({
    where: { id: job.id, status: job.status, version: job.version },
    checkpointPolicy: { steps: resetSteps },
    data: {
      status: "queued",
      step: "recovering_scenes",
      message,
      // Stage counters are presentation state, not durable page evidence.
      // Rebuild them from the retained stage/page checkpoints on this run.
      activePages: [],
      stageProgress: [],
      currentStage: null,
      currentCall: Prisma.JsonNull,
      request: {
        ...request,
        managedRecoveryCount: 0,
        ...(options.generationRecovery ? { generationRecovery: options.generationRecovery } : {}),
        ...(options.regenerateFailedStages ? explicitFailedStageRequestIdentity(job.error) : {}),
      } as unknown as Prisma.InputJsonValue,
      error: null,
      completedAt: null,
      estimatedRemainingSeconds: 600,
      lastHeartbeatAt: new Date(),
      executionId: null,
      executionOwner: null,
      leaseExpiresAt: null,
      version: { increment: 1 },
    },
  });
  // An open canonical preview has stopped polling a failed job. Publish the
  // normal course-version invalidation only after the guarded requeue commits,
  // so that preview can discover the new active lifecycle without a focus event.
  // The identity updater preserves every adopted teaching field and classroom ID.
  if (queued.status === "queued") await updateCourse(courseId, (current) => current);
  return contentGenerationJobs.findUnique({ where: { id: job.id } });
}

function runJob(job: CourseGenerationJob): Promise<void> {
  const usageRecorder = createCourseGenerationUsageRecorder({ jobId: job.id, executionId: job.executionId ?? '' });
  const runRequest = job.request as unknown as PersistedCourseGenerationRequest;
  const execution = runWithCourseGenerationLlmContext(
    () => runWithGenerationExecution({ jobId: job.id, queueTicketId: job.queueTicketId, courseId: job.courseId, executionId: job.executionId ?? '',
      designHandoffId: runRequest?.updateTarget ? undefined : runRequest?.designHandoffId,
      recovery: runRequest?.generationRecovery?.current },
      () => runWithGenerationPerformance(() => runJobWithCourseGenerationContext(job), {
        executionId: job.executionId ?? '', queuedAt: job.createdAt.getTime(),
        onSnapshot: snapshot => saveGenerationCheckpoint(job.id, `performance:v1:${job.executionId}`, snapshot),
        onWriteError: error => log.warn('Could not save generation performance', error),
      })),
    { courseId: job.courseId, teacherId: job.requestedBy ?? undefined, onCallUsage: usageRecorder.onCallUsage },
  );
  activeRuns.add(execution);
  return execution.finally(async () => {
    await usageRecorder.flush(); activeRuns.delete(execution);
    await withTeacherOrganizationAi(job.requestedBy, () =>
      import('./recovery').then(({ continueAuthorizedGenerationRecovery }) => continueAuthorizedGenerationRecovery('content', job.courseId, job.id, job.attempt)))
      .catch((error) => log.warn('Automatic local recovery could not be queued; saved failure remains available', error));
  });
}

async function runJobWithCourseGenerationContext(job: CourseGenerationJob): Promise<void> {
  if (!job.executionId) throw new CourseGenerationExecutionLostError();
  const executionId = job.executionId;
  const request = job.request as unknown as PersistedCourseGenerationRequest;
  // Resolve absence only at the durable-job boundary. Do not mutate request:
  // finalization and saved source identities belong to its original JSON.
  const generationInput = { ...request, ...resolveCourseGenerationPolicyPins(request, 'saved-job') };
  const courseId = generationInput.courseId;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).courseId;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).generationScope;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).fullSceneCount;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).testLesson;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).systemMode;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).generationContractVersion;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).authoringRequestId;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).designHandoffId;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).assessmentMode;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).moduleTimingPlan;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).resourcePackageIdentity;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).preparationIdentity;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).adaptiveBranchCount;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).managedRecoveryCount;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).generationRecovery;
  delete (generationInput as Partial<PersistedCourseGenerationRequest>).updateTarget;
  const controller = new AbortController();
  activeControllers.set(executionId, { courseId, controller });
  const stopWatching = watchGenerationCancellation(job, controller);
  let scenePhaseStartedAt: number | null = null;
  let scenePhaseInitialGenerated = job.scenesGenerated;
  let workerWriteChain = Promise.resolve();
  let earlyCover: Promise<'ready' | 'failed'> | undefined;
  let earlyMindMap: Promise<CourseMindMapDraft> | undefined;
  const qualityDiagnostics: string[] = [];
  const recordQualityDiagnostic = (detail: string) => {
    if (!qualityDiagnostics.includes(detail)) qualityDiagnostics.push(detail);
    log.warn('Course generation retained with quality diagnostic', detail);
  };
  const serializeWorkerWrite = <T>(work: () => Promise<T>): Promise<T> => {
    const result = workerWriteChain.then(work, work);
    workerWriteChain = result.then(() => undefined, () => undefined);
    return result;
  };
  const progressWriter = createGenerationProgressWriter<ClassroomGenerationProgress>(progress =>
    serializeWorkerWrite(() => persistProgress(job, progress, scenePhaseStartedAt, scenePhaseInitialGenerated)));
  const heartbeatTimer = setInterval(() => {
    const now = new Date();
    void assertGenerationCourseActive(courseId).then(() =>
      contentGenerationJobs.renewLease(job.id, executionId, now, leaseDeadline(now.getTime()), ["RUNNING"])
    ).then((count) => {
      if (count === 0 && !controller.signal.aborted) {
        controller.abort(new CourseGenerationExecutionLostError());
      }
    }).catch((error) => {
      if (error instanceof CourseGenerationInactiveError) controller.abort(error);
      else log.warn("Unable to renew course-generation lease", error);
    });
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  async function execute() {
    await assertGenerationCourseActive(courseId);
    const insertAfter = request.updateTarget?.insertAfterOutlineId;
    if (insertAfter) Object.assign(generationInput, { generationMode: 'deep-interaction',
      // Pre-migration supplement jobs were always authored as v2, even
      // when the parent course itself was a lecture with no interaction pin.
      interactiveGenerationPolicy: isOpenMaicInteractivePolicy(request.interactiveGenerationPolicy)
        ? request.interactiveGenerationPolicy : INTERACTIVE_GENERATION_POLICY, enableTTS: true,
      enableImageGeneration: false, enableVideoGeneration: false, enableWebSearch: false });
    Object.assign(generationInput, withOrganizationMediaPermissions(generationInput));
    if (request.updateTarget?.kind === 'teaching-animation') {
      await import('./teaching-animation-resource-repair').then(({ runTeachingAnimationResourceRepair }) =>
        runTeachingAnimationResourceRepair(job, controller.signal));
      return;
    }
    if (request.generationRecovery?.current) {
      await import('./source-diagram-recovery').then(({ repairInvalidSourceDiagrams }) => repairInvalidSourceDiagrams(job, generationInput, controller.signal));
      await import('./source-widget-recovery').then(({ repairInvalidSourceWidgets }) => repairInvalidSourceWidgets(job, generationInput, controller.signal));
      Object.assign(request, job.request);
    }
    const checkpointState = await withGenerationResource('preparation', () => loadCheckpointState(job.id), { signal: controller.signal });
    if (request.resourcePipelineVersion === 'section-resource-pipeline-v1') await reconcileKnownGenerationProviderQuota(job.id);
    const course = await getCourse(courseId);
    let supplementalPage: Awaited<ReturnType<typeof import('./interactive-supplement').planInteractiveSupplement>> | undefined;
    if (insertAfter) {
      const target = request.updateTarget!;
      const original = course?.content._openmaicSceneOutlines as SceneOutline[] | undefined;
      const anchor = original?.find(page => page.id === insertAfter);
      const base = await readClassroom(target.baseClassroomId);
      if (!anchor || !course || !base || (course.aiLearningClassroomId || course.content._openmaicClassroomId) !== base.id
        || (base.revision ?? 0) !== target.baseClassroomRevision || fingerprintGenerationValue(anchor) !== target.baseSourceFingerprint
        || (course.content.designWorkspaceRevision?.revision ?? 0) !== target.baseDesignRevision) {
        throw new Error('互动页采用的来源或课堂版本已更新，请重新选择页面。');
      }
      if (!generationInput.enableTTS) throw new Error('当前组织未配置可用语音，无法生成带配音的互动页。');
      const { planInteractiveSupplement } = await import('./interactive-supplement');
      supplementalPage = await planInteractiveSupplement({ request, anchor, jobId: job.id, executionId,
        neighbours: original!.filter(page => page.lectureSectionId === anchor.lectureSectionId),
        outlineId: target.affectedOutlineIds[0]!, signal: controller.signal });
      generationInput.sceneOutlines = [supplementalPage];
    }
    generationInput.teachingExplanationNodes = course?.content.teachingBlueprint?.sections
      .flatMap((section) => section.units.flatMap((unit) => unit.explanationNodes ?? []));
    const textbookResources = scopeCourseTextbookFigures(await resolveCourseTextbookFigures(course?.content.courseEvidence, course?.content.knowledgePoints),
      checkpointState.preparedOutlines.length ? checkpointState.preparedOutlines : generationInput.sceneOutlines ?? []);
    assertRequiredTextbookFiguresAvailable(textbookResources);
    const sourceEvidence = course?.content.courseEvidence ? { ...course.content.courseEvidence,
      items: await hydrateCourseEvidenceFigureReferences(course.content.courseEvidence.items,
        { includeAncestorIntroductions: true, includeSectionContext: true }) } : undefined;
    const { sourceKnowledgePoints, teachingAuthoringKnowledge } = buildCourseGenerationKnowledgeContext(course?.content.knowledgePoints,
      ['v15', 'v16', 'v17'].includes(nativePromptVersionForPolicy(generationInput.generationPolicyVersion)) ? 'selected-materials-v1' : undefined);
    const sourceSequenceContracts = scopeSourceSequenceContracts(sourceEvidence
      ? resolveCourseSourceSequenceContracts(sourceEvidence, course!.content.knowledgePoints)
      : [], generationInput.sceneOutlines ?? checkpointState.preparedOutlines);
    const sourceContentContracts: FigureSequenceContract[] = [...sourceSequenceContracts,
      ...textbookResources.filter((resource) => resource.required && resource.orderedSteps?.length).map((resource) => ({
        resourceId: resource.id, required: true, knowledgePointIds: resource.knowledgePointIds,
        orderedSteps: resource.orderedSteps, scope: 'single-page' as const, sequenceSemantics: 'ordered-steps' as const,
      }))];
    const availableImages = textbookResources.flatMap((resource) => resource.status === "available" && resource.assetId && resource.src
      ? [{ ...resource, assetId: resource.assetId, src: resource.src, textbookRelation: resource.relation }]
      : []);
    generationInput.textbookImages = availableImages;
    if (generationInput.sceneOutlines?.length) {
      const selectedPoints = new Set(generationInput.sceneOutlines.flatMap((outline) => outline.knowledgePointIds ?? []));
      generationInput.sceneOutlines = bindRequiredTextbookFiguresToOutlines(generationInput.sceneOutlines,
        textbookResources.filter((resource) => !resource.required
          || resource.knowledgePointIds.some((id) => selectedPoints.has(id))),
        sourceSequenceContracts.filter((contract) => contract.knowledgePointIds.some((id) => selectedPoints.has(id))));

    }
    if (checkpointState.preparedOutlines.length) {
      const selectedPoints = new Set(checkpointState.preparedOutlines.flatMap((outline) => outline.knowledgePointIds ?? []));
      checkpointState.preparedOutlines = bindRequiredTextbookFiguresToOutlines(checkpointState.preparedOutlines,
        textbookResources.filter((resource) => !resource.required
          || resource.knowledgePointIds.some((id) => selectedPoints.has(id))),
        sourceSequenceContracts.filter((contract) => contract.knowledgePointIds.some((id) => selectedPoints.has(id))));

    }
    const effectiveRequest = { ...request,
      sceneOutlines: generationInput.sceneOutlines,
      textbookImages: availableImages };
    const currentPackage = course ? activeCourseResourcePackage(course) : undefined;
    if (!course) throw new Error("课程不存在");
    assertCurrentPreparationSource(course, request.preparationIdentity);
    if (request.resourcePackageIdentity
      ? !currentPackage?.confirmedAt || currentPackage.id !== request.resourcePackageIdentity.id || currentPackage.revision !== request.resourcePackageIdentity.revision
      : Boolean(currentPackage)) {
      throw new Error("资源包已更换或重新编辑，请按最新确认的教案重新生成，旧课堂检查点不会应用到新包。");
    }
    const timing = course?.content.moduleTimingPlan;
    const outlines = checkpointState.preparedOutlines.length ? checkpointState.preparedOutlines : generationInput.sceneOutlines ?? [];
    const isTestLesson = request.generationScope === "test-lesson";
    const envelopeSceneCount = testLessonGenerationEnvelopeSceneCount(request, course, outlines);
    const testLessonIdsMatch = Boolean(supplementalPage) || !isTestLesson || hasExactTestLessonBudget(
      outlines, request.testLesson, envelopeSceneCount,
    );
    const updateBudgetMatches = !request.updateTarget || hasExactUpdateTargetBudget(
      outlines,
      supplementalPage ? [supplementalPage] : course?.content._openmaicSceneOutlines as SceneOutline[] ?? [],
      request.updateTarget.affectedOutlineIds,
    );
    if (!course) throw new Error('课程不存在，无法生成课堂。');
    if ((isTestLesson && !supplementalPage && !hasExactTestLessonSourceScope(outlines, request.testLesson, envelopeSceneCount))
      || (request.updateTarget && !hasCompatibleOutlineSourceIdentity(
        (supplementalPage ? [supplementalPage] : course.content._openmaicSceneOutlines as SceneOutline[] ?? [])
          .filter((outline) => request.updateTarget!.affectedOutlineIds.includes(outline.id)), outlines))) {
      throw new Error('课程生成范围或页面来源不匹配，不能采用其它页面的检查点。');
    }
    for (const diagnostic of course.content.teachingBlueprint?.qualityDiagnostics ?? []) recordQualityDiagnostic(diagnostic);
    if (!isNewSystemAiTimingPlan(timing, course.hours, course.content.stagePlan)
      || !testLessonIdsMatch
      || !updateBudgetMatches
      || (!request.updateTarget && (!timing || !hasCompatibleKnowledgeLecturePageBudget(outlines, timing)))) {
      recordQualityDiagnostic('知识讲授页面的实际时长与已确认课程预算不一致，原页面与实际时长已保留待核对。');
    }
    const previousClassroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
    const previousClassroom = previousClassroomId ? await readClassroom(previousClassroomId) : null;
    const previousScenes = new Map(previousClassroom?.scenes.map((scene) => [scene.id, scene]) ?? []);
    let retainedAssessmentTeaching: GenerateClassroomOptions['retainedAssessmentTeaching'];
    const update = request.updateTarget;
    if (update && outlines.some(page => page.type === 'quiz' && page.assessmentPlacement === 'lecture-end')) {
      if (!previousClassroom || previousClassroomId !== update.baseClassroomId
        || (update.baseClassroomRevision !== undefined && update.baseClassroomRevision !== (previousClassroom.revision ?? 0)))
        throw new Error('已采用课堂发生变化，请重新加载后更新综合检测。');
      const baseScenes = new Map(previousClassroom.scenes.map(scene => [scene.outlineId ?? scene.id, scene]));
      const selected = new Set(update.affectedOutlineIds);
      retainedAssessmentTeaching = (course.content._openmaicSceneOutlines ?? []).flatMap(page => {
        if (selected.has(page.id) || page.type === 'quiz' || page.assessmentPlacement !== 'lecture-end') return [];
        const speech = baseScenes.get(page.id)?.actions?.flatMap(action => action.type === 'speech' ? [{ text: action.text }] : []);
        if (!speech?.some(segment => segment.text.trim())) throw new Error(`综合检测缺少已采用页面“${page.title}”的实际讲稿。`);
        return [{ outline: page as SceneOutline, speech }];
      });
    }
    const completedTestLesson = restoreCompletedTestLessonContext({ request,
      run: course.content.classroomGenerationRun, classroomId: previousClassroomId,
      finalization: checkpointState.courseFinalization, previousScenes, authoringHistory: checkpointState.authoringHistory,
      sources: { sourceEvidence, sourceKnowledgePoints, sourceSequenceContracts: sourceContentContracts } });
    assertTestLessonExpansionCanResume({ request: effectiveRequest, preparedOutlines: outlines,
      finalization: checkpointState.courseFinalization, completedTestLesson });
    const sourceCheckpointIdentities = new Map<string, Parameters<typeof restoreSourceContentCheckpoint>[1]>();
    const canonicalManuscripts = teachingManuscripts(course?.content.teachingBlueprint);
    const earlyResources = usesParallelInteractiveMicrocourse(request.hostMicrocoursePolicy)
      && request.resourcePipelineVersion === 'section-resource-pipeline-v1' && !isTestLesson && !request.updateTarget;
    // Image materialization replaces src only. The concept-map source uses
    // visible content and canonical speech, with audio binding after assets.
    const parallelPptMap = request.pageGuidancePolicy === 'bound-page-guidance-v1' && !request.hostMicrocoursePolicy
      && request.resourcePipelineVersion === 'section-resource-pipeline-v1' && request.enableInteractiveWhiteboard === false
      && !request.enableVideoGeneration && !isTestLesson && !request.updateTarget && Boolean(request.preparationIdentity);
    const mindMapOptions = {
      modelString: generationInput.generationModelString,
      ...(request.hostMicrocoursePolicy === INTERACTIVE_HOST_MICROCOURSE_POLICY ? { omitEmptyTextbookEvidence: true } : {}),
      ...(usesPlayerManagedInteractiveMicrocourse(request.hostMicrocoursePolicy)
        ? { thinking: { mode: 'enabled' as const, enabled: true, effort: 'low' as const } } : {}),
      signal: controller.signal,
      assertExecution: () => assertCourseGenerationExecution(job),
      saveCheckpoint: (state: CourseMindMapCheckpoint) => saveGenerationCheckpoint(job.id, COURSE_MIND_MAP_STEP, state, { executionId }),
      onUnavailable: (error: unknown) => {
        log.warn('Supplementary mind map unavailable; saved classroom continues without another authoring call', error);
        recordQualityDiagnostic('课程思维导图尚未生成，原响应和请求状态已保留，课程主体继续完成。');
      },
    };
    const loadMindMapCheckpoint = async () => {
      const saved = await loadGenerationCheckpoint(job.id, COURSE_MIND_MAP_STEP, { signal: controller.signal });
      return saved && typeof saved === 'object' ? saved as unknown as CourseMindMapCheckpoint : undefined;
    };
    if (earlyResources || request.resourcePipelineVersion === 'section-resource-pipeline-v1'
      && !isTestLesson && !request.updateTarget && request.preparationIdentity) {
      earlyCover = generateAndPersistCourseCover(job, courseId, controller.signal, serializeWorkerWrite, false,
        current => assertCurrentPreparationSource(current, request.preparationIdentity));
      void earlyCover.catch(() => undefined);
    }
    const { inputFingerprint: finalizationFingerprint, sourceContextFingerprint: finalizationSourceFingerprint, restoredFinalization, generated,
      sourceContentIssues, qualityDiagnostics: sourceDiagnostics } = await restoreOrGenerateFinalizedClassroom({
      checkpoint: checkpointState.courseFinalization,
      sourceNarrationBaseline: checkpointState.sourceNarrationBaseline,
      sourceContextFingerprint: fingerprintGenerationValue({ sourceEvidence, sourceKnowledgePoints, sourceContentContracts,
        ...(course?.content.teachingBlueprint?.sections.some((section) => section.contentMode === 'spoken')
          ? { manuscripts: canonicalManuscripts } : {}) }),
      teachingManuscripts: canonicalManuscripts,
      stageCheckpoints: [...checkpointState.stageCheckpoints.values()],
      onSourceNarrationBaseline: async (baseline) => {
        const stored = await saveSourceNarrationBaselineCheckpoint(job.id, baseline, { executionId });
        checkpointState.sourceNarrationBaseline = stored;
        return stored;
      },
      request: effectiveRequest,
      preparedOutlines: outlines,
      getPreparedOutlines: () => checkpointState.preparedOutlines,
      previousScenes,
      sourceSequenceContracts: sourceContentContracts,
      generate: (rejectedSourceOutput, baseline) => generateClassroom(generationInput, {
      signal: controller.signal,
      loadTextbookImages: async images => await hydrateTextbookFigureBytes(images, controller.signal) ?? [],
      withTextbookImageSession: work => withGenerationResource('preparation', work, { signal: controller.signal }),
      ...(request.resourcePipelineVersion === 'section-resource-pipeline-v1' ? {
        resourceClassroomId: courseGenerationResourceClassroomId(job.id, request, sourceEvidence),
      } : {}),
      ...nativeRenderRepairCheckpointCallbacks(job.id, executionId, fingerprintGenerationValue(effectiveRequest)),
      allowUnstartedCapacityReplan: Boolean(request.authoringRequestId
        && request.capacityReplanRequestId === request.authoringRequestId),
      sourceSequenceContracts: sourceContentContracts,
      sourceEvidence,
      sourceKnowledgePoints,
      teachingAuthoringKnowledge,
      teachingManuscripts: canonicalManuscripts,
      retainedAssessmentTeaching,
      sourceRecoveryScenes: rejectedSourceOutput?.scenes,
      completedTestLesson,
      sourceNarrationBaseline: baseline ? { scenes: baseline.finalization.generated.scenes,
        outlines: baseline.finalization.generated.assetContext.outlines,
        narrationInputFingerprints: sourceNarrationBaselineInputFingerprints(baseline, sourceContentContracts) }
        : completedTestLesson?.narrationBaseline,
      hasSceneContentCheckpoint: (outline, modelFingerprint) => {
        const body = checkpointState.stageCheckpoints.get(stageCheckpointKey(outline.id, "content"));
        const payload = restoreSceneStageCheckpoint({ outline, stage: "content", checkpoint: body,
          modelFingerprint, inputFingerprint: body?.inputFingerprint });
        if (payload && typeof payload === "object" && "content" in payload && payload.content
          && typeof payload.content === "object" && "elements" in payload.content
          && Array.isArray(payload.content.elements)) return true;
        const page = checkpointState.checkpoints.get(outline.id);
        return Boolean(page && restoreSceneCheckpoint(outline, page, page.scene.stageId, modelFingerprint, page.inputFingerprint));
      },
      initialStageProgress: Array.isArray(job.stageProgress)
        ? job.stageProgress as unknown as NonNullable<ClassroomGenerationProgress["stageProgress"]>
        : undefined,
      generationOutlineIds: supplementalPage ? [supplementalPage.id] : isTestLesson ? request.testLesson?.sceneOutlineIds : undefined,
      preparedOutlines: supplementalPage ? [supplementalPage] : checkpointState.preparedOutlines,
      validateReplannedOutlines: async (candidate) => {
        const latestCourse = await getCourse(courseId);
        const latestPackage = latestCourse ? activeCourseResourcePackage(latestCourse) : undefined;
        if (!latestCourse || !hasCurrentPreparationSource(latestCourse, request.preparationIdentity) || (request.resourcePackageIdentity
          ? !latestPackage?.confirmedAt || latestPackage.id !== request.resourcePackageIdentity.id
            || latestPackage.revision !== request.resourcePackageIdentity.revision
          : Boolean(latestPackage))
          || latestCourse.content.courseEvidence?.fingerprint !== course.content.courseEvidence?.fingerprint
          || fingerprintGenerationValue(latestCourse.content.textbookSelections ?? [])
            !== fingerprintGenerationValue(course.content.textbookSelections ?? [])
          || fingerprintGenerationValue(latestCourse.content.knowledgePoints)
            !== fingerprintGenerationValue(course.content.knowledgePoints)) {
          throw new Error("课程来源已更新，容量修复不会覆盖新确认的教材或资源包。");
        }
        if (!hasCompatibleOutlineSourceIdentity(generationInput.sceneOutlines ?? [], candidate)) {
          throw new Error('容量修复改变了已确认的页面来源或生成范围。');
        }
        if (!hasCompatibleOutlinePlan(generationInput.sceneOutlines ?? [], candidate)
          || (isTestLesson && !supplementalPage && !hasExactTestLessonBudget(candidate, request.testLesson,
            testLessonGenerationEnvelopeSceneCount(request, latestCourse, candidate)))
          || (request.updateTarget && !hasExactUpdateTargetBudget(candidate,
            supplementalPage ? [supplementalPage] : latestCourse.content._openmaicSceneOutlines as SceneOutline[] ?? [], request.updateTarget.affectedOutlineIds))
          || (!request.updateTarget && (!timing || !hasCompatibleKnowledgeLecturePageBudget(candidate, timing)))) {
          recordQualityDiagnostic('容量修复后的实际时长与已确认预算不一致，已保留实际页面与时长待核对。');
        }
      },
      loadSectionCapacityCheckpoint: (sectionId, sourceFingerprint, inputFingerprint, modelFingerprint) =>
        restoreSectionCapacityCheckpoint(checkpointState.sectionCapacityCheckpoints.get(sectionId),
          { sectionId, sourceFingerprint, inputFingerprint, modelFingerprint }),
      onSectionCapacityCheckpoint: async (checkpoint) => {
        await saveGenerationCheckpoint(job.id, `${SECTION_CAPACITY_CHECKPOINT_PREFIX}${checkpoint.sectionId}`,
          checkpoint, { executionId });
        checkpointState.sectionCapacityCheckpoints.set(checkpoint.sectionId, checkpoint);
      },
      loadSourceContentCheckpoint: (sectionId, sourceFingerprint, inputFingerprint, modelFingerprint) => {
        const identity = { sectionId, sourceFingerprint, inputFingerprint, modelFingerprint };
        sourceCheckpointIdentities.set(sectionId, identity);
        return restoreSourceContentCheckpoint(checkpointState.sourceContentCheckpoints.get(sectionId), identity);
      },
      onSourceContentCheckpoint: async (checkpoint) => {
        await saveGenerationCheckpoint(job.id, `${SOURCE_CONTENT_CHECKPOINT_PREFIX}${checkpoint.sectionId}`,
          checkpoint, { executionId });
        checkpointState.sourceContentCheckpoints.set(checkpoint.sectionId, checkpoint);
      },
      onOutlinesPrepared: async (outlines) => {
        await persistPreparedOutlines(job.id, executionId, outlines, request.updateTarget ? undefined : courseId);
        checkpointState.preparedOutlines = outlines;
      },
      onPageCapacityPrepared: async (result) => {
        await saveGenerationCheckpoint(job.id, 'page-capacity-preflight', {
          schemaVersion: 1, status: 'accepted', ...result,
          requestFingerprint: fingerprintGenerationValue(request),
        }, { executionId });
      },
      loadTeachingSectionCheckpoint: (sectionKey, inputFingerprint, modelFingerprint) => {
        const checkpoint = checkpointState.teachingSectionCheckpoints.get(sectionKey);
        if (
          !checkpoint
          || checkpoint.inputFingerprint !== inputFingerprint
          || checkpoint.modelFingerprint !== modelFingerprint
          || !Array.isArray(checkpoint.briefs)
        ) return null;
        return checkpoint.briefs;
      },
      onTeachingSectionCompleted: async (sectionKey, inputFingerprint, modelFingerprint, briefs) => {
        const checkpoint: TeachingSectionCheckpointSnapshot = {
          schemaVersion: 1,
          sectionKey,
          inputFingerprint,
          modelFingerprint,
          briefs,
        };
        await saveGenerationCheckpoint(job.id, `teaching-section:${sectionKey}`, checkpoint, { executionId });
        checkpointState.teachingSectionCheckpoints.set(sectionKey, checkpoint);
      },
      loadSceneCheckpoint: (outline, _index, stageId, modelFingerprint, inputFingerprint) => {
        const restored = restoreSceneCheckpoint(
          outline, checkpointState.checkpoints.get(outline.id), stageId, modelFingerprint, inputFingerprint,
        );
        return restored ? reusePersistedSceneAssets(restored, previousScenes.get(restored.id)) : null;
      },
      loadSceneStageCheckpoint: (outline, stage, modelFingerprint, inputFingerprint) =>
        (request.authoringRequestId ? null : restoreSourceNarrationBaselineStage({ baseline, outline, stage, modelFingerprint, inputFingerprint,
          bodyCheckpoint: checkpointState.stageCheckpoints.get(stageCheckpointKey(outline.id, 'content')),
          sourceCheckpoint: checkpointState.sourceContentCheckpoints.get(sourceTeachingSectionId(outline)),
          sourceIdentity: sourceCheckpointIdentities.get(sourceTeachingSectionId(outline)) }))
        ?? restoreSceneStageCheckpoint({
          outline,
          checkpoint: checkpointState.stageCheckpoints.get(stageCheckpointKey(outline.id, stage)),
          stage,
          modelFingerprint,
          inputFingerprint,
        }) ?? (stage === 'narration' ? restoreSceneStageCheckpoint({ outline, stage, modelFingerprint, inputFingerprint,
          checkpoint: completedTestLesson?.narrationStages?.find((saved) => saved.pageKey === outline.id) }) : null),
      onSceneStageCompleted: async (outline, stage, payload, modelFingerprint, inputFingerprint) => {
        const checkpoint = await persistSceneStageCheckpoint({
          jobId: job.id,
          outline,
          stage,
          payload,
          modelFingerprint,
          inputFingerprint,
          executionId,
        });
        checkpointState.stageCheckpoints.set(stageCheckpointKey(outline.id, stage), checkpoint);
      },
      ...sceneStageAuthoringCheckpointCallbacks(job.id, executionId, checkpointState,
        { deferResponses: true, signal: controller.signal }),
      ...((parallelPptMap || (earlyResources && !request.enableImageGeneration && !request.enableVideoGeneration)) ? {
        onMindMapSourceReady: (scenes: Scene[]) => {
          if (earlyMindMap) return;
          const { studentScenes } = classifyScenes(scenes, { pblMode: false });
          if (!studentScenes.length || request.enableTTS && studentScenes.some(scene => scene.timingPlan?.providerId
            && scene.timingPlan.providerId !== 'qwen-tts')) return;
          earlyMindMap = (async () => prepareCourseMindMap({ ...mindMapOptions, course, scenes: studentScenes,
            checkpoint: await loadMindMapCheckpoint() }))();
          void earlyMindMap.catch(() => undefined);
        },
      } : {}),
      loadAuxiliaryAuthoringState: async ({ key }) => {
        controller.signal.throwIfAborted();
        const saved = checkpointState.auxiliaryAuthoringStates.get(key);
        if (!saved?.deferredResponseStep) return saved ?? null;
        const row = await loadGenerationCheckpoint(job.id, saved.deferredResponseStep, { signal: controller.signal });
        if (!row) throw Object.assign(new Error('辅助阶段已保存响应缺失，不能重新购买该请求'),
          { code: 'GENERATION_CHECKPOINT_RESPONSE_MISSING', isRetryable: false });
        return row as unknown as NonNullable<typeof saved>;
      },
      onAuxiliaryAuthoringAttempt: async ({ key, modelFingerprint, inputFingerprint, attemptsStarted }) => {
        const checkpoint = { schemaVersion: 1, contractVersion: COURSE_FIRST_PASS_CONTRACT_VERSION,
          key, modelFingerprint, inputFingerprint, attemptsStarted };
        await saveGenerationCheckpoint(job.id, `aux-authoring:${key}`, checkpoint, { executionId });
        checkpointState.auxiliaryAuthoringStates.set(key, checkpoint);
      },
      onAuxiliaryAuthoringResponse: async ({ key, modelFingerprint, inputFingerprint, source, system, prompt, text, complete }) => {
        const checkpoint = { schemaVersion: 1, contractVersion: COURSE_FIRST_PASS_CONTRACT_VERSION,
          key, modelFingerprint, inputFingerprint,
          attemptsStarted: checkpointState.auxiliaryAuthoringStates.get(key)?.attemptsStarted ?? 1,
          rawResponse: text, complete, source, systemCharacters: system.length, promptCharacters: prompt.length };
        await saveGenerationCheckpoint(job.id, `aux-authoring:${key}`, checkpoint, { executionId });
        checkpointState.auxiliaryAuthoringStates.set(key,
          { ...checkpoint, rawResponse: undefined, deferredResponseStep: `aux-authoring:${key}` });
      },
      onSceneCompleted: async (outline, scene, _index, modelFingerprint, inputFingerprint) => {
        const checkpoint = await persistSceneCheckpoint(
          job.id,
          outline,
          scene,
          modelFingerprint,
          inputFingerprint,
          executionId,
        );
        checkpointState.checkpoints.set(outline.id, checkpoint);
        markGenerationMilestone('first-resource');
        if (isStudentAiLearningScene(scene) || (!hasPblRoutingMetadata(scene) && scene.audience !== 'teacher')) markGenerationMilestone('first-preview');
      },
      onProgress: async (progress) => {
        if (progress.step === "generating_scenes" && scenePhaseStartedAt === null) {
          scenePhaseStartedAt = Date.now();
          scenePhaseInitialGenerated = job.scenesGenerated;
        }
        if (request.resourcePipelineVersion === 'section-resource-pipeline-v1') await progressWriter.push(progress);
        else await serializeWorkerWrite(() => persistProgress(job, progress, scenePhaseStartedAt, scenePhaseInitialGenerated));
      },
      }),
    });
    await progressWriter.flush();
    sourceDiagnostics.forEach(recordQualityDiagnostic);
    const finalQualityReport = () => ({ ...generated.qualityReport,
      warnings: [...new Set([...(generated.qualityReport?.warnings ?? []), ...qualityDiagnostics])],
      ...(qualityDiagnostics.length ? { ok: false, disposition: 'needs-review' as const } : {}),
    });
    await saveGenerationCheckpoint(job.id, 'quality-diagnostics', {
      schemaVersion: 1, warnings: qualityDiagnostics, sourceContentIssues,
    }, { executionId });
    if (!restoredFinalization) {
      await saveGenerationCheckpoint(job.id, COURSE_FINALIZATION_STEP, {
        schemaVersion: 1,
        inputFingerprint: finalizationFingerprint,
        sourceContextFingerprint: finalizationSourceFingerprint,
        generated,
      } satisfies CourseFinalizationCheckpoint, { executionId });
    }
    await serializeWorkerWrite(() => persistWorkerPhase(job, {
      step: "separating_classrooms",
      progress: 91,
      message: "正在拆分学生课堂与教师授课资源",
      estimatedRemainingSeconds: 180,
    }));
    const split = restoredFinalization?.split ?? await splitGeneratedClassroom({
      stage: generated.stage,
      scenes: generated.scenes,
      courseName: request.courseTitle,
      pblMode: false,
      signal: controller.signal,
    });
    // Asset writes are newer than pre-asset finalization checkpoints. Reuse
    // their durable scenes instead of replacing successful clips on resume.
    if (restoredFinalization?.split) {
      const student = await readClassroom(split.studentClassroomId);
      if (student) split.studentScenes = student.scenes;
      if (split.teacherClassroomId) {
        const teacher = await readClassroom(split.teacherClassroomId);
        if (teacher) split.teacherScenes = teacher.scenes;
      }
    }
    if (!restoredFinalization?.split) {
      await saveGenerationCheckpoint(job.id, COURSE_FINALIZATION_STEP, {
        schemaVersion: 1,
        inputFingerprint: finalizationFingerprint,
        sourceContextFingerprint: finalizationSourceFingerprint,
        generated,
        split,
      } satisfies CourseFinalizationCheckpoint, { executionId });
    }
    if (request.updateTarget) {
      await assertCourseGenerationExecution(job);
      const baseUrl = process.env.PUBLIC_BASE_URL?.trim() || "";
      const assetInput = {
        ...generated.assetContext,
        baseUrl,
        studentClassroomId: split.studentClassroomId,
        studentScenes: split.studentScenes,
        teacherClassroomId: split.teacherClassroomId || undefined,
        teacherScenes: split.teacherScenes,
        signal: controller.signal,
        onProgress: (progress: ClassroomAssetGenerationProgress) => serializeWorkerWrite(() => persistWorkerPhase(job, {
          step: assetPhaseStep(progress),
          progress: progress.status === "completed" ? 99 : 96,
          message: progress.message,
          estimatedRemainingSeconds: progress.phase === "persisting" ? 20 : 60,
          assetPhaseStatus: progress.status,
          assetCompleted: progress.completed,
          assetTotal: progress.total,
        })),
      };
      await generateClassroomAssets(assetInput);
      const candidateClassroom = await readClassroom(split.studentClassroomId);
      if (!previousClassroom || !candidateClassroom) {
        throw new Error("局部更新课堂文件缺失，不能验收候选页面。");
      }
      const addition = candidateClassroom.scenes[0];
      if (supplementalPage) {
        if (candidateClassroom.scenes.length !== 1 || !isCompleteSupplementScene(addition, supplementalPage.id)) {
          throw new Error('互动页、原生模拟、讲稿或配音尚未完整生成。');
        }
      }
      const mergedScenes = supplementalPage && addition ? insertClassroomSupplement(previousClassroom.scenes, insertAfter!, addition) : mergeCourseDesignClassroomScenes({
        outlineIds: course.content._openmaicSceneOutlines?.map((outline) => outline.id) ?? [],
        affectedOutlineIds: request.updateTarget.affectedOutlineIds,
        baseScenes: previousClassroom.scenes,
        candidateScenes: candidateClassroom.scenes,
      });
      if (!mergedScenes) throw new Error("局部更新候选页面不完整，不能验收课堂。");
      const candidateAudit = await auditCourseGeneratedResources(courseId, {
        course: { ...course, aiLearningClassroomId: candidateClassroom.id,
          content: { ...course.content, _openmaicClassroomId: candidateClassroom.id } },
        classroom: { ...candidateClassroom, stage: previousClassroom.stage, scenes: mergedScenes },
      }, { reviewContent: false });
      if (supplementalPage && addition && candidateAudit.issues.some(issue => issue.id.startsWith(`tts:${addition.id}:`))) {
        throw new Error('互动候选的音频文件未通过完整性检查。');
      }
      const missingOriginals = candidateAudit.issues.filter((issue) =>
        issue.id.startsWith("media:source-image:"));
      if (missingOriginals.length) {
        recordQualityDiagnostic(`局部更新的教材原图展示待核对：${missingOriginals.map((issue) => issue.detail).join("；")}`);
      }
      await saveGenerationCheckpoint(job.id, 'quality-diagnostics', {
        schemaVersion: 1, warnings: finalQualityReport().warnings, sourceContentIssues,
        resourceIssues: candidateAudit.issues,
      }, { executionId });
      const candidateId = `candidate-${job.id}-${Date.now()}`;
      await updateCourse(courseId, (current) => {
      assertCurrentPreparationSource(current, request.preparationIdentity);
        const revision = current.content.designWorkspaceRevision;
        const currentClassroomId = current.aiLearningClassroomId || current.content._openmaicClassroomId;
        if ((revision?.revision ?? 0) !== request.updateTarget!.baseDesignRevision
          || currentClassroomId !== request.updateTarget!.baseClassroomId) {
          throw new Error("局部更新完成前课程设计已经变化，候选结果未被采用，请按最新内容重新生成。");
        }
        const previousCandidates = revision?.candidateUpdates ?? [];
        return {
          ...current,
          content: {
            ...current.content,
            designWorkspaceRevision: {
              ...(revision ?? {
                schemaVersion: 1 as const,
                revision: 0,
                updatedAt: new Date().toISOString(),
                sections: {},
                pendingUpdates: [],
              }),
              candidateUpdates: [
                ...previousCandidates.filter((candidate) => candidate.target !== "classroom"),
                {
                  id: candidateId,
                  target: "classroom" as const,
                  classroomId: split.studentClassroomId,
                  baseClassroomId: request.updateTarget!.baseClassroomId,
                  baseRevision: request.updateTarget!.baseDesignRevision,
                  ...(request.updateTarget!.baseClassroomRevision !== undefined
                    ? { baseClassroomRevision: request.updateTarget!.baseClassroomRevision } : {}),
                  ...(supplementalPage ? { supplementalPage: { after: insertAfter!, outline: supplementalPage }, baseSourceFingerprint: request.updateTarget!.baseSourceFingerprint } : {}),
                  affectedSectionIds: request.updateTarget!.affectedSectionIds,
                  affectedOutlineIds: request.updateTarget!.affectedOutlineIds,
                  generatedAt: new Date().toISOString(),
                },
              ],
            },
          },
        };
      });
      const completedAt = new Date();
      const message = `已生成 ${split.studentSceneCount} 个页面的局部更新候选，等待教师确认采用`;
      await contentGenerationJobs.update({
        where: { id: job.id, status: "running", executionId },
        data: {
          status: "completed",
          step: "candidate_ready",
          progress: 100,
          message,
          scenesGenerated: split.studentSceneCount,
          totalScenes: split.studentSceneCount,
          estimatedRemainingSeconds: 0,
          result: {
            id: split.studentClassroomId,
            candidateId,
            updateTarget: request.updateTarget,
            resourceIssues: candidateAudit.issues,
          } as unknown as Prisma.InputJsonValue,
          qualityReport: finalQualityReport() as unknown as Prisma.InputJsonValue,
          events: [...asEvents(job.events), {
            step: "candidate_ready",
            progress: 100,
            message,
            scenesGenerated: split.studentSceneCount,
            totalScenes: split.studentSceneCount,
            ts: completedAt.getTime(),
          }].slice(-MAX_STORED_EVENTS) as unknown as Prisma.InputJsonValue,
          completedAt,
          lastHeartbeatAt: completedAt,
          leaseExpiresAt: null,
          executionId: null,
          executionOwner: null,
          version: { increment: 1 },
        },
      });
      return;
    }
    await serializeWorkerWrite(() => persistWorkerPhase(job, {
      step: "saving_classrooms",
      progress: 93,
      message: "正在关联并保存学生课堂与教师资源",
      estimatedRemainingSeconds: 150,
    }));
    await assertCourseGenerationExecution(job);
    const versionedOutlines = checkpointState.preparedOutlines.some((outline) => outline.sectionPlanVersion)
      ? checkpointState.preparedOutlines
      : generated.assetContext.outlines.some((outline) => outline.sectionPlanVersion)
        ? generated.assetContext.outlines : undefined;
    await linkClassroomToCourse(courseId, split.studentClassroomId, {
      scenesCount: split.studentSceneCount,
      stageName: generated.stage.name,
      teacherClassroomId: split.teacherClassroomId,
      teacherResourceScenes: split.teacherResourceScenes,
      // Versioned sections are merged against the current course below.
      sceneOutlines: versionedOutlines ? undefined : generated.assetContext.outlines,
      systemMode: "new",
    }, {
      signal: controller.signal,
      validateCourse: current => assertCurrentPreparationSource(current, request.preparationIdentity),
      prepareCourse: current => applyGeneratedClassroomRun(current, request, generated, split.studentClassroomId, versionedOutlines),
    });
    await saveGenerationCheckpoint(job.id, COURSE_FINALIZATION_STEP, {
      schemaVersion: 1,
      inputFingerprint: finalizationFingerprint,
      sourceContextFingerprint: finalizationSourceFingerprint,
      generated,
      split,
      courseLinkedAt: restoredFinalization?.courseLinkedAt ?? new Date().toISOString(),
    } satisfies CourseFinalizationCheckpoint, { executionId });
    markGenerationMilestone('core-complete', { requires: 'core-prepared' });
    await serializeWorkerWrite(() => persistWorkerPhase(job, {
      step: "checking_adaptive_resources",
      progress: 94,
      message: "正在检查个性化学习分支资源",
      estimatedRemainingSeconds: 120,
    }));
    const result = {
      id: split.studentClassroomId,
      scenesCount: split.studentSceneCount,
      studentSceneCount: split.studentSceneCount,
      teacherSceneCount: split.teacherSceneCount,
      teacherClassroomId: split.teacherClassroomId,
      teacherResourceScenes: split.teacherResourceScenes,
      pblCoverage: split.pblCoverage,
      qualityReport: finalQualityReport(),
      teacherReviewItems: generated.teacherReviewItems,
      teacherReviewSummary: generated.teacherReviewSummary,
      teacherReviewVersion: generated.teacherReviewVersion,
      stage: { id: generated.stage.id, name: generated.stage.name },
      generationScope: request.generationScope ?? "full-course",
      ...(request.testLesson ? { testLesson: request.testLesson } : {}),
    };
    const baseUrl = process.env.PUBLIC_BASE_URL?.trim() || "";
    const adaptivePromise = prepareAdaptiveResources(
      job,
      courseId,
      controller.signal,
      serializeWorkerWrite,
    );
    // Old completed markers did not guarantee complete speech assets. Always
    // resume the idempotent asset pipeline, which reuses files and alignment cache.
    const assetPromise = (async () => {
      const assetInput = {
        ...generated.assetContext,
        baseUrl,
        studentClassroomId: split.studentClassroomId,
        studentScenes: split.studentScenes,
        teacherClassroomId: split.teacherClassroomId || undefined,
        teacherScenes: split.teacherScenes,
        signal: controller.signal,
        onProgress: (progress: ClassroomAssetGenerationProgress) => serializeWorkerWrite(() => persistWorkerPhase(job, {
          step: assetPhaseStep(progress),
          progress: progress.status === "completed" ? 99 : 98,
          message: progress.message,
          estimatedRemainingSeconds: progress.phase === "persisting" ? 20 : 60,
          assetPhaseStatus: progress.status,
          assetCompleted: progress.completed,
          assetTotal: progress.total,
        })),
      };
      return await generateClassroomAssets(assetInput);
    })();
    const finishMindMap = async (waitForAudio?: () => Promise<unknown>) => {
      const draft = await earlyMindMap;
      const courseMindMap = await generateAndSaveCourseMindMap({
        ...mindMapOptions, courseId, classroomId: split.studentClassroomId, draft, waitForAudio,
        checkpoint: await loadMindMapCheckpoint(),
      });
      courseMindMap?.diagnostics.forEach((diagnostic) => recordQualityDiagnostic(`思维导图：${diagnostic}`));
    };
    const parallelResources = Boolean(request.hostMicrocoursePolicy);
    const parallelMap = (parallelPptMap || (parallelResources && !request.enableImageGeneration && !request.enableVideoGeneration))
      && (!request.enableTTS || generated.assetContext.ttsTimingSelection.providerId === 'qwen-tts'
        && split.studentScenes.every(scene => !scene.timingPlan?.providerId || scene.timingPlan.providerId === 'qwen-tts'));
    const background = await Promise.allSettled([
      adaptivePromise,
      assetPromise,
      parallelMap ? finishMindMap(() => assetPromise) : undefined,
      earlyCover ?? (parallelResources ? generateAndPersistCourseCover(job, courseId, controller.signal, serializeWorkerWrite, false) : undefined),
    ] as const);
    const failedBackground = background.find((item): item is PromiseRejectedResult => item.status === 'rejected');
    if (failedBackground) throw failedBackground.reason;
    const teachingTimingAudit = background[1].status === 'fulfilled' ? background[1].value : undefined;
    if (teachingTimingAudit) {
      await assertCourseGenerationExecution(job);
      await updateCourse(courseId, (current) => {
      assertCurrentPreparationSource(current, request.preparationIdentity);
        return { ...current, content: { ...current.content, teachingTimingAudit } };
      });
    }
    await saveGenerationCheckpoint(job.id, COURSE_FINALIZATION_STEP, {
      schemaVersion: 1,
      inputFingerprint: finalizationFingerprint,
      sourceContextFingerprint: finalizationSourceFingerprint,
      generated,
      split,
      courseLinkedAt: restoredFinalization?.courseLinkedAt ?? new Date().toISOString(),
      assetsCompletedAt: new Date().toISOString(),
      teachingTimingAudit,
    } satisfies CourseFinalizationCheckpoint, { executionId });
    if (!parallelMap) {
      await serializeWorkerWrite(() => persistWorkerPhase(job, {
        step: 'generating_mind_map', progress: 99,
        message: '正在组织课程概念层级并绑定讲解片段', estimatedRemainingSeconds: 120,
      }));
      await finishMindMap();
    }
    const backgroundCover = background[3].status === 'fulfilled' ? background[3].value : undefined;
    const coverStatus = backgroundCover ?? await generateAndPersistCourseCover(
      job,
      courseId,
      controller.signal,
      serializeWorkerWrite,
    );
    await serializeWorkerWrite(() => persistWorkerPhase(job, {
      step: "auditing_resources",
      progress: 99,
      message: "正在确认课程资源已保存并可用",
      estimatedRemainingSeconds: 15,
    }));
    const resourceAudit = await auditCourseGeneratedResources(courseId, undefined, { reviewContent: false });
    const missingTextbookImages = resourceAudit.issues.filter((issue) =>
      issue.id.startsWith("media:source-image:"));
    if (missingTextbookImages.length) {
      recordQualityDiagnostic(`教材原图展示待核对：${missingTextbookImages.map((issue) => issue.detail).join("；")}`);
    }
    await saveGenerationCheckpoint(job.id, 'quality-diagnostics', {
      schemaVersion: 1, warnings: finalQualityReport().warnings, sourceContentIssues,
      resourceIssues: resourceAudit.issues,
    }, { executionId });
    const requiredMediaFailures = mediaFailuresFromAudit(resourceAudit.issues).filter((failure) =>
      failure.type === "image"
        ? generationInput.enableImageGeneration !== false
        : generationInput.enableVideoGeneration === true,
    );
    const {
      missingRequiredImageCount,
      missingRequiredVideoCount,
      coverNeedsAttention,
    } = summarizeGeneratedMediaReadiness({
      failures: requiredMediaFailures,
      enableImageGeneration: generationInput.enableImageGeneration !== false,
      enableVideoGeneration: generationInput.enableVideoGeneration === true,
      coverStatus,
    });
    if (missingRequiredImageCount > 0 || missingRequiredVideoCount > 0) {
      log.warn(
        `Course content completed with unresolved media [courseId=${courseId}, images=${missingRequiredImageCount}, videos=${missingRequiredVideoCount}]`,
      );
    }
    if (request.resourcePipelineVersion === 'section-resource-pipeline-v1') {
      assertRequiredClassroomResources({ issues: resourceAudit.issues,
        enableImageGeneration: generationInput.enableImageGeneration !== false,
        enableVideoGeneration: generationInput.enableVideoGeneration === true,
        enableTTS: generationInput.enableTTS === true });
      if (usesFirstPassInteractiveMicrocourse(request.hostMicrocoursePolicy) && !isTestLesson && !request.updateTarget) {
        const classroom = await readClassroom(split.studentClassroomId);
        if (!classroom?.scenes.length || classroom.assetGeneration?.status === 'running') {
          throw new Error('课堂首稿尚未保存为可播放的版本。');
        }
        await assertCourseGenerationExecution(job);
        await updateCourse(courseId, (current) => {
          assertCurrentPreparationSource(current, request.preparationIdentity);
          const resourcePackage = activeCourseResourcePackage(current);
          const run = current.content.classroomGenerationRun;
          if (!request.resourcePackageIdentity || resourcePackage?.id !== request.resourcePackageIdentity.id
            || resourcePackage.revision !== request.resourcePackageIdentity.revision
            || (current.aiLearningClassroomId || current.content._openmaicClassroomId) !== classroom.id
            || run?.scope !== 'full-course' || run.status !== 'completed') {
            throw new Error('课程生成后，当前来源或课堂版本已变更。');
          }
          return { ...current,
            ...(current.status === 'draft' || current.status === 'preparing' ? { status: 'ready' as const } : {}),
            content: { ...current.content, classroomGenerationRun: {
              ...run, firstPassDelivery: signFirstPassCourseDelivery(current, classroom),
            } },
          };
        });
      }
      markGenerationMilestone('core-complete');
    }
    await serializeWorkerWrite(() => persistWorkerPhase(job, {
      step: "generation_resources_ready",
      progress: 99,
      message: resourceAudit.issues.length > 0
        ? `课程主体已经完成，仍有 ${resourceAudit.issues.length} 项资源在自动重试后未就绪`
        : coverNeedsAttention
          ? "课堂资源已经就绪，课程封面需要稍后补充"
          : "课程封面、个性化学习资源与课堂素材已经就绪",
      estimatedRemainingSeconds: 20,
    }));

    const finalEvent: CourseGenerationJobEvent = {
      step: "completed",
      progress: 100,
      message: isTestLesson
        ? resourceAudit.issues.length > 0
          ? `测试小节已由正式链路生成，${resourceAudit.issues.length} 项配套资源需要在预览页继续处理`
          : "测试小节已由正式课堂链路完整生成，可开始验收"
        : resourceAudit.issues.length > 0
          ? `课程主体已生成，${resourceAudit.issues.length} 项配套资源需要在预览页继续处理`
          : coverNeedsAttention
            ? "课程内容已完整生成，课程封面可稍后补充"
            : "课程内容与配套资源已完整生成",
      scenesGenerated: split.studentSceneCount,
      totalScenes: Math.max(job.totalScenes, split.studentSceneCount),
      ts: Date.now(),
    };
    await assertCourseGenerationExecution(job);
    await contentGenerationJobs.update({
      where: { id: job.id, status: "running", executionId },
      data: {
        status: "completed",
        step: "completed",
        progress: 100,
        message: finalEvent.message,
        scenesGenerated: finalEvent.scenesGenerated,
        totalScenes: finalEvent.totalScenes,
        estimatedRemainingSeconds: 0,
        result: {
          ...result,
          qualityReport: finalQualityReport(),
          resourceIssues: resourceAudit.issues,
        } as unknown as Prisma.InputJsonValue,
        qualityReport: finalQualityReport() as unknown as Prisma.InputJsonValue,
        events: [...asEvents(job.events), finalEvent].slice(-MAX_STORED_EVENTS) as unknown as Prisma.InputJsonValue,
        completedAt: new Date(),
        lastHeartbeatAt: new Date(),
        leaseExpiresAt: null,
        executionId: null,
        executionOwner: null,
        version: { increment: 1 },
      },
    });
    markGenerationMilestone('all-complete');
  }

  try {
    await withTeacherOrganizationAi(job.requestedBy, execute);
  } catch (error) {
    const interruptedByShutdown = stopping && (controller.signal.aborted || isAbortError(error));
    if (earlyCover || earlyMindMap) {
      controller.abort(error);
      await Promise.allSettled([earlyCover, earlyMindMap]);
    }
    await progressWriter.flush().catch(progressError => log.warn('Could not drain generation display progress', progressError));
    const currentStatus = await contentGenerationJobs.findUnique({ where: { id: job.id } });
    const inactive = error instanceof CourseGenerationInactiveError || controller.signal.reason instanceof CourseGenerationInactiveError;
    if (inactive || currentStatus?.status === "cancelling"
      || currentStatus?.status === "cancelled") {
      await contentGenerationJobs.updateMany({
        where: { id: job.id, status: { in: ["running", "cancelling"] }, executionId },
        data: {
          status: "cancelled",
          step: "cancelled",
          message: inactive ? "课程已归档或删除，生成已停止" : "课程生成已中断",
          error: null,
          estimatedRemainingSeconds: null,
          completedAt: new Date(),
          lastHeartbeatAt: new Date(),
          leaseExpiresAt: null,
          executionId: null,
          executionOwner: null,
          version: { increment: 1 },
        },
      });
      return;
    }
    if (error instanceof CourseGenerationExecutionLostError
      || currentStatus?.executionId !== executionId) {
      return;
    }
    if (error instanceof TeachingPagePreflightError) {
      await saveGenerationCheckpoint(job.id, 'page-capacity-preflight', {
        schemaVersion: 1, status: 'rejected', outlines: error.outlines, assessments: error.assessments,
        requestFingerprint: fingerprintGenerationValue(request),
      }, { executionId });
    }
    if (interruptedByShutdown) {
      await contentGenerationJobs.updateMany({
        where: { id: job.id, status: "running", executionId },
        data: {
          status: "queued",
          step: "queued",
          message: "等待服务器继续生成",
          lastHeartbeatAt: new Date(),
          leaseExpiresAt: null,
          executionId: null,
          executionOwner: null,
        },
      });
      return;
    }
    if (await deferUnsentCourseGeneration('content', job, error)) return;
    log.error(`Course generation job ${job.id} failed`, error);
    await import('./failure-metadata').then(({ saveGenerationFailureMetadata }) => saveGenerationFailureMetadata(job.id, executionId, error))
      .catch((failure) => log.warn('Could not save structured generation failure; original error retained', failure));
    await contentGenerationJobs.updateMany({
      where: { id: job.id, status: "running", executionId },
      data: {
        status: "failed",
        step: "failed",
        message: "课程生成未完成",
        error: serializeCourseGenerationFailure(error),
        estimatedRemainingSeconds: null,
        completedAt: new Date(),
        lastHeartbeatAt: new Date(),
        leaseExpiresAt: null,
        executionId: null,
        executionOwner: null,
        version: { increment: 1 },
      },
    });
  } finally {
    progressWriter.close();
    stopWatching();
    clearInterval(heartbeatTimer);
    activeControllers.delete(executionId);
  }
}

export async function cancelCourseGeneration(courseId: string): Promise<CourseGenerationJob | null> {
  if (isExternalCourseGenerationWorkerEnabled()) {
    const { cancelCourseResourceRepair } = await import('./resource-repair-queue');
    await cancelCourseResourceRepair(courseId);
  }
  const job = await contentGenerationJobs.findUnique({ where: { courseId } });
  if (!job || ["completed", "failed", "cancelled"].includes(job.status)) return job;
  if (job.status === "queued") {
    return contentGenerationJobs.update({
      where: { id: job.id, status: "queued", version: job.version },
      data: {
        status: "cancelled",
        step: "cancelled",
        message: "课程生成已中断",
        completedAt: new Date(),
        estimatedRemainingSeconds: null,
        leaseExpiresAt: null,
        executionId: null,
        executionOwner: null,
        version: { increment: 1 },
      },
    });
  }
  const cancelling = await contentGenerationJobs.update({
    where: { id: job.id, status: job.status, version: job.version },
    data: {
      status: "cancelling",
      message: "正在安全中断课程生成",
      version: { increment: 1 },
    },
  });
  if (job.executionId) {
    activeControllers.get(job.executionId)?.controller.abort(new Error("Course generation cancelled"));
  }
  return cancelling;
}


export async function startCourseGenerationWorker(): Promise<void> {
  if (workerStarted) return;
  workerStarted = true;
  stopping = false;
  await contentGenerationJobs.updateMany({
    where: { status: "cancelling" },
    data: {
      status: "cancelled",
      step: "cancelled",
      message: "课程生成已中断",
      completedAt: new Date(),
      leaseExpiresAt: null,
      executionId: null,
      executionOwner: null,
    },
  });
  courseWorkerScheduler.register("content", {
    claim: claimNextJob,
    run: job => runJob(job as CourseGenerationJob),
  });
}

export async function stopCourseGenerationWorker(): Promise<void> {
  stopping = true;
  await courseWorkerScheduler.unregister("content");
  for (const active of activeControllers.values()) active.controller.abort(new Error("Server shutting down"));
  await Promise.allSettled([...activeRuns]);
  await courseWorkerScheduler.drain("content");
  workerStarted = false;
}
