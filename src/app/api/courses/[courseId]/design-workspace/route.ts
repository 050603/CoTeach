import { isCompleteSupplementScene } from '@/lib/course-generation/interactive-supplement-plan';
import { insertClassroomSupplement } from '@/lib/course-design/workspace';
import { applyInteractionModeToOutlines } from '@/lib/openmaic/generation/interaction-mode-policy';
import { isCourseMindMapSourceFingerprintCurrent } from '@/lib/course-mind-map/source';
import { newInteractiveGenerationPins } from '@/lib/openmaic/generation/interactive-generation-policy';
import { newCourseGenerationExecutionPins, resolveCourseGenerationPolicyPins } from '@/lib/openmaic/generation/course-generation-policy';
import { IMAGE_GUIDANCE_VERSION } from '@/lib/openmaic/generation/image-grounded-guidance';
import { animationResourceSourceFingerprint } from '@/lib/course-generation/teaching-animation-resource-state';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { z } from "zod";
import { authorizeTemplateRequest } from "@/lib/platform/template-access";
import {
  getPblTemplatePublicationState,
  loadPblTemplateCourse,
} from "@/lib/platform/pbl-template-repository";
import { updateCourse } from "@/lib/session/server-store";
import type {
  Course,
  CourseDesignWorkspaceSectionKey,
  KnowledgeGraph,
  KnowledgePoint,
  KnowledgeScopePlan,
  TeachingBlueprint,
} from "@/lib/session/types";
import { resourcePackageStageTimingIssues, type CourseStagePlan } from "@/lib/resource-package/types";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";
import type { PblModuleTimingPlan } from "@/lib/pbl-time-model";
import {
  COURSE_DESIGN_WORKSPACE_SECTIONS,
  courseDesignWorkspaceStatuses,
  mergeCourseDesignClassroomScenes,
  recordCourseDesignEdit,
  resolveCourseDesignUpdate,
} from "@/lib/course-design/workspace";
import {
  teachingBlueprintToOutlines,
  validateTeachingBlueprintBudget,
} from "@/lib/course-design/teaching-blueprint";
import { ZH_CN_COURSE_LANGUAGE_DIRECTIVE } from "@/lib/openmaic/generation/course-language";
import { PPT_PAGE_PLANNING_VERSION } from "@/lib/course-design/ppt-page-planning-contract";
import { reconcileReviewedTeachingMaterials } from "@/lib/course-design/page-teaching-materials";
import { reconcileReviewedTeachingSelections } from "@/lib/course-design/teaching-material-selection";
import { deriveKnowledgeLectureSectionsFromOutlines } from "@/lib/knowledge-lecture";
import { buildNewSystemAiTeachingOutline } from "@/lib/classroom/new-system-course";
import { recalculateKnowledgeLectureContentBudget } from "@/lib/classroom/knowledge-lecture-budget";
import { contentGenerationJobs, designGenerationJobs } from "@/lib/course-generation/job-storage";
import { classifyGenerationRecoveryFailure } from "@/lib/course-generation/recovery-policy";
import { teacherGenerationFailureMessage } from "@/lib/course-generation/teacher-generation-feedback";
import {
  estimatePersistedCourseGenerationSeconds,
  runQueuedCourseGenerationToCompletion,
  type PersistedCourseGenerationRequest,
} from "@/lib/course-generation/job-runner";
import { isBackgroundCourseGenerationEnabled } from "@/lib/course-generation/capability";
import {
  readClassroom,
  updatePersistedClassroomForEditing,
} from "@/lib/openmaic/server/classroom-storage";
import { collectGeneratedTeacherReviewItems, teacherReviewSummary } from "@/lib/course-generation/teacher-review-items";
import type { SceneOutline } from "@/lib/openmaic/types/generation";
import { summarizeTeachingTimingAudit } from "@/lib/openmaic/server/classroom-asset-generation";
import {
  buildCourseTeachingConstraints,
  buildPblCourseRequirement,
} from "@/lib/openmaic/pbl/course-request";
import { buildCourseTeachingRequirements } from "@/lib/course-design/teaching-requirements";
import { hydrateCourseEvidenceFigureReferences, resolveCourseTextbookFigures } from "@/lib/textbook/course-evidence";
import type { CourseTextbookFigureResource, CourseSourceSequenceContract } from "@/lib/textbook/course-evidence-types";
import { resolveCourseSourceSequenceContracts } from "@/lib/textbook/course-evidence-types";
import { assertRequiredTextbookFiguresAvailable, bindRequiredTextbookFiguresToBlueprint,
  findBlueprintFigureSequenceIssues, assertSourceSequencesInOutlines } from "@/lib/textbook/course-visual-binding";
import { auditCourseGeneratedResources } from "@/lib/course-generation/resource-audit-server";
import { summarizeCourseGenerationInput } from "@/lib/course-design/generation-input-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ courseId: string }> };

const sectionKeySchema = z.enum(["materials", "stage-plan", "knowledge", "timing", "blueprint", "classroom"]);
const saveSchema = z.object({
  action: z.literal("save"),
  section: sectionKeySchema,
  expectedVersion: z.number().int().positive(),
  data: z.unknown(),
}).strict();
const confirmSchema = z.object({
  action: z.literal("confirm-current"),
  target: sectionKeySchema,
  expectedVersion: z.number().int().positive(),
}).strict();
const generateCandidateSchema = z.object({
  action: z.literal("generate-classroom-candidate"),
  expectedVersion: z.number().int().positive(),
  sectionIds: z.array(z.string().min(1).max(200)).min(1).max(50),
}).strict();
const candidateDecisionSchema = z.object({
  action: z.enum(["adopt-classroom-candidate", "discard-classroom-candidate"]),
  expectedVersion: z.number().int().positive(),
  candidateId: z.string().min(1).max(300),
}).strict();
const supplementSchema = z.object({ action: z.literal('generate-interactive-supplement'),
  expectedVersion: z.number().int().positive(), anchorId: z.string().min(1).max(200) }).strict();
const requestSchema = z.union([saveSchema, confirmSchema, generateCandidateSchema, candidateDecisionSchema, supplementSchema]);

const materialsSchema = z.object({
  name: z.string().trim().min(1).max(160),
  subject: z.string().trim().min(1).max(100),
  grade: z.string().trim().min(1).max(100),
  hours: z.number().positive().max(100),
  summary: z.string().trim().max(4_000),
  drivingQuestion: z.string().trim().max(2_000),
  expectedOutcome: z.string().trim().max(4_000),
  learningObjectives: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  learnerProfile: z.object({
    priorKnowledge: z.string().trim().max(2_000).optional(),
    learningNeeds: z.string().trim().max(2_000).optional(),
    familiarContexts: z.string().trim().max(2_000).optional(),
  }).strict().optional(),
}).strict();

class WorkspaceInputError extends Error {
  constructor(message: string, readonly code = "INVALID_DESIGN_WORKSPACE_INPUT", readonly status = 400) {
    super(message);
  }
}

function stagePlanFrom(value: unknown): CourseStagePlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkspaceInputError("教学阶段安排格式无效。");
  const plan = structuredClone(value) as CourseStagePlan;
  if (!Array.isArray(plan.stages)
    || plan.stages.some((stage) => !stage || typeof stage !== "object")
    || (plan.stageMode !== undefined && !["explicit", "default", "configurable"].includes(plan.stageMode))) {
    throw new WorkspaceInputError("教学阶段安排格式无效。");
  }
  if (!Number.isInteger(plan.totalMinutes) || plan.totalMinutes <= 0) {
    throw new WorkspaceInputError("教学阶段总时长必须为正整数。");
  }
  const timingIssues = resourcePackageStageTimingIssues(plan);
  if (timingIssues.length) throw new WorkspaceInputError(timingIssues.map((issue) => issue.message).join("\n"));
  for (const stage of plan.stages) {
    for (const field of ["title", "requirements", "outputs", "teacherActions", "aiActions"] as const) {
      if (typeof stage[field] !== "string" || (((plan.stageMode !== "explicit" && plan.stageMode !== "configurable") || field === "title") && !stage[field].trim())) {
        throw new WorkspaceInputError(`请补充“${stage.title || stage.key}”的${field}。`);
      }
    }
  }
  if (plan.evaluationRubric && plan.stageMode !== "configurable") {
    const dimensions = plan.evaluationRubric.dimensions;
    if (!dimensions.length || dimensions.some((item) => !item.id?.trim() || !item.name?.trim() || !Number.isFinite(item.weight) || item.weight <= 0)
      || new Set(dimensions.map((item) => item.id)).size !== dimensions.length
      || Math.abs(dimensions.reduce((sum, item) => sum + item.weight, 0) - 100) > 0.01) {
      throw new WorkspaceInputError("评价量规需要完整且不重复的维度，维度权重合计必须为 100%。");
    }
    const sourceWeight = plan.evaluationRubric.sourceWeights;
    if (!Number.isFinite(sourceWeight.teacher) || !Number.isFinite(sourceWeight.ai)
      || sourceWeight.teacher < 0 || sourceWeight.ai < 0
      || Math.abs(sourceWeight.teacher + sourceWeight.ai - 100) > 0.01) {
      throw new WorkspaceInputError("教师与 AI 的评价来源权重合计必须为 100%。");
    }
  }
  if (plan.reflectionQuestionSet && plan.stageMode !== "configurable") {
    const questions = plan.reflectionQuestionSet.questions;
    if (questions.some((item) => !item.id?.trim() || !item.prompt?.trim())
      || new Set(questions.map((item) => item.id)).size !== questions.length) {
      throw new WorkspaceInputError("反思题需要完整且不重复的题目标识和题目内容。");
    }
  }
  return plan;
}

function knowledgeFrom(value: unknown): { knowledgePoints: KnowledgePoint[]; knowledgeGraph: KnowledgeGraph; knowledgeScopePlan?: KnowledgeScopePlan } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkspaceInputError("知识结构格式无效。");
  const data = structuredClone(value) as { knowledgePoints?: KnowledgePoint[]; knowledgeGraph?: KnowledgeGraph; knowledgeScopePlan?: KnowledgeScopePlan };
  if (!Array.isArray(data.knowledgePoints) || !data.knowledgePoints.length
    || data.knowledgePoints.some((point) => !point.id?.trim() || !point.name?.trim() || !point.description?.trim())) {
    throw new WorkspaceInputError("每个知识点都需要名称和说明。");
  }
  if (new Set(data.knowledgePoints.map((point) => point.id)).size !== data.knowledgePoints.length) {
    throw new WorkspaceInputError("知识点标识重复，请刷新后重试。");
  }
  if (!data.knowledgeGraph || !Array.isArray(data.knowledgeGraph.nodes) || !Array.isArray(data.knowledgeGraph.edges)) {
    throw new WorkspaceInputError("知识图谱节点或关系缺失。");
  }
  const nodeIds = new Set(data.knowledgeGraph.nodes.map((node) => node.id));
  if (data.knowledgePoints.some((point) => !nodeIds.has(point.id))
    || data.knowledgeGraph.edges.some((edge) => !nodeIds.has(edge.source) || !nodeIds.has(edge.target))) {
    throw new WorkspaceInputError("知识图谱必须覆盖全部课程知识点，且关系两端必须指向已有节点。");
  }
  return {
    knowledgePoints: data.knowledgePoints,
    knowledgeGraph: { ...data.knowledgeGraph, semanticReview: undefined },
    knowledgeScopePlan: data.knowledgeScopePlan,
  };
}

function timingFrom(value: unknown, course: Course): PblModuleTimingPlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkspaceInputError("讲授时间规划格式无效。");
  const plan = structuredClone(value) as PblModuleTimingPlan;
  if (!Number.isFinite(plan.totalMinutes) || plan.totalMinutes <= 0 || !Array.isArray(plan.allocations) || !plan.allocations.length) {
    throw new WorkspaceInputError("请至少保留一个有效的知识簇时间分配。");
  }
  const knownIds = new Set(course.content.knowledgePoints.map((point) => point.id));
  if (plan.allocations.some((item) => !item.id?.trim() || !Number.isFinite(item.durationMin) || item.durationMin <= 0
    || (item.knowledgePointIds ?? []).some((id) => !knownIds.has(id)))) {
    throw new WorkspaceInputError("时间分配包含无效时长或不存在的知识点。");
  }
  const allocated = plan.allocations.reduce((sum, item) => sum + item.durationMin, 0);
  if (Math.abs(allocated - plan.totalMinutes) > 0.001) throw new WorkspaceInputError("知识簇时长合计必须等于知识讲授总时长。");
  const stageBudget = course.content.stagePlan?.stages.find((stage) => stage.key === "ai-learning")?.durationMin;
  if (stageBudget && Math.abs(stageBudget - plan.totalMinutes) > 0.001) {
    throw new WorkspaceInputError(`知识讲授总时长必须等于教案中的 ${stageBudget} 分钟。`);
  }
  const savedContentBudget = course.content.moduleTimingPlan?.knowledgeLectureContentBudget ?? plan.knowledgeLectureContentBudget;
  let contentBudget: PblModuleTimingPlan["knowledgeLectureContentBudget"];
  if (savedContentBudget !== undefined) {
    try { contentBudget = recalculateKnowledgeLectureContentBudget(plan.totalMinutes * 60, savedContentBudget); }
    catch { throw new WorkspaceInputError("学生机动时间预算无效，请重新读取时间规划后再保存。"); }
  }
  return { ...plan,
    ...(contentBudget ? { knowledgeLectureContentBudget: contentBudget } : {}),
    status: "confirmed", recommendationSource: "teacher", confirmedAt: new Date().toISOString() };
}

function blueprintFrom(value: unknown, course: Course, figures: readonly CourseTextbookFigureResource[],
  sourceSequences: readonly CourseSourceSequenceContract[] = resolveCourseSourceSequenceContracts(course.content.courseEvidence,
    course.content.knowledgePoints)): { blueprint: TeachingBlueprint; outlines: ReturnType<typeof teachingBlueprintToOutlines> } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkspaceInputError("教学蓝图格式无效。");
  const blueprint = structuredClone(value) as TeachingBlueprint;
  if (![1, 2, 3].includes(blueprint.schemaVersion) || !Array.isArray(blueprint.sections) || !blueprint.sections.length) {
    throw new WorkspaceInputError("教学蓝图至少需要一个知识小节。");
  }
  const savedBlueprint = course.content.teachingBlueprint;
  const savedSections = new Map(savedBlueprint?.sections.map((section) => [section.id, section]));
  if (savedBlueprint?.sections.some((section) => section.contentMode === "spoken")
    && (blueprint.inputFingerprint !== savedBlueprint.inputFingerprint
      || blueprint.lectureEndAssessmentSectionId !== savedBlueprint.lectureEndAssessmentSectionId
      || savedBlueprint.sections.some((section) => section.contentMode === "spoken"
        && !blueprint.sections.some((candidate) => candidate.id === section.id && candidate.contentMode === "spoken")))) {
    throw new WorkspaceInputError("讲稿来源或小节身份已改变，请重新加载后编辑。", "BLUEPRINT_SOURCE_CONFLICT", 409);
  }
  const knownPointIds = new Set(course.content.knowledgePoints.map((point) => point.id));
  for (const section of blueprint.sections) {
    if (!Array.isArray(section.units) || !section.units.length || !Array.isArray(section.pages) || !section.pages.length
      || !Array.isArray(section.knowledgePointIds)) throw new WorkspaceInputError('教学蓝图缺少可执行的讲授单元或页面。');
    if (section.units.some((unit) => !unit.id?.trim() || !Array.isArray(unit.knowledgePointIds))
      || section.pages.some((page) => !page.id?.trim() || !page.title?.trim()
        || !Array.isArray(page.unitIds) || !Array.isArray(page.knowledgePointIds) || !Array.isArray(page.keyPoints))) {
      throw new WorkspaceInputError('教学蓝图的页面身份或正文格式无效。');
    }
    if (blueprint.lectureEndAssessmentSectionId && section.id !== blueprint.lectureEndAssessmentSectionId
      && section.assessmentDurationSec !== 0) throw new WorkspaceInputError("讲授结束后统一检测，前面小节的检测时间应为零。");
    if (section.contentMode === "spoken") {
      const savedSection = savedSections.get(section.id);
      if (savedSection?.contentMode !== "spoken") {
        throw new WorkspaceInputError("讲稿来源或小节身份已改变，请重新加载后编辑。", "BLUEPRINT_SOURCE_CONFLICT", 409);
      }
      if (section.pptPlanningVersion !== savedSection.pptPlanningVersion || section.sectionLecturePolicy !== savedSection.sectionLecturePolicy) {
        throw new WorkspaceInputError("页面规划合同已改变，请重新加载后编辑。", "BLUEPRINT_SOURCE_CONFLICT", 409);
      }
      const savedNodes = new Map(savedSection.units.flatMap((unit) => unit.explanationNodes ?? []).map((node) => [node.id, node]));
      const nodes = section.units.flatMap((unit) => unit.explanationNodes ?? []);
      if (nodes.length !== savedNodes.size || new Set(nodes.map((node) => node.id)).size !== savedNodes.size
        || nodes.some((node) => !savedNodes.has(node.id) || typeof node.content !== "string" || !node.content.trim())) {
        throw new WorkspaceInputError("讲稿段落缺失、重复或正文为空，请保留完整讲稿后保存。");
      }
      for (const node of nodes) {
        const saved = savedNodes.get(node.id)!;
        for (const field of ["sourceBindings", "provenance", "claimRefs", "quoteDuties"] as const) {
          if (JSON.stringify(node[field]) !== JSON.stringify(saved[field])) {
            throw new WorkspaceInputError("讲稿来源身份不能随正文编辑改变，请重新加载后编辑。", "BLUEPRINT_SOURCE_CONFLICT", 409);
          }
        }
      }
      for (const page of section.pages) {
        if (section.pptPlanningVersion === PPT_PAGE_PLANNING_VERSION) {
          if (typeof page.description !== "string" || !page.description.trim()
            || !page.keyPoints.length || page.keyPoints.some((point) => typeof point !== "string" || !point.trim())) {
            throw new WorkspaceInputError("页面说明与页面要点不能为空，请保留完整页面职责后保存。");
          }
          // Native pages own these two fields directly. A stale client may
          // still send a display projection; it cannot overwrite that plan.
          delete page.presentationItems;
          continue;
        }
        if (!Array.isArray(page.presentationItems) || page.presentationItems.some((item) => typeof item.text !== "string"
          || !Array.isArray(item.nodeIds) || item.nodeIds.some((id) => !savedNodes.has(id))
          || !["heading", "key-point", "comparison", "process-label", "case-observation"].includes(item.role))) {
          throw new WorkspaceInputError("页面展示内容或讲稿关联格式无效。");
        }
        page.keyPoints = page.presentationItems.map((item) => item.text).filter((text) => text.trim());
      }
    }
    const unitIds = new Set(section.units.map((unit) => unit.id));
    const referencedKnowledge = [
      ...section.knowledgePointIds,
      ...section.units.flatMap((unit) => unit.knowledgePointIds),
      ...section.pages.flatMap((page) => page.knowledgePointIds),
    ];
    if (referencedKnowledge.some((id) => !knownPointIds.has(id))) {
      throw new WorkspaceInputError(`小节“${section.title}”引用了已经移除的知识点，请重新关联后保存。`);
    }
    if (section.pages.some((page) => page.unitIds.some((id) => !unitIds.has(id)))) {
      throw new WorkspaceInputError(`小节“${section.title}”的页面引用了不存在的讲授单元。`);
    }
  }
  const reviewedBlueprint = savedBlueprint ? reconcileReviewedTeachingMaterials(blueprint, savedBlueprint) : blueprint;
  const boundBlueprint = bindRequiredTextbookFiguresToBlueprint(reviewedBlueprint, figures, sourceSequences);
  const qualityDiagnostics = [...(boundBlueprint.qualityDiagnostics ?? [])];
  const sequenceIssues = findBlueprintFigureSequenceIssues(boundBlueprint, [
    ...figures.map((figure) => ({ resourceId: figure.id, required: figure.required,
      knowledgePointIds: figure.knowledgePointIds, orderedSteps: figure.orderedSteps })), ...sourceSequences,
  ]);
  qualityDiagnostics.push(...sequenceIssues.map((issue) => `教材步骤待核对 [${issue.pageId}]：${issue.detail}`));
  let outlines: ReturnType<typeof teachingBlueprintToOutlines>;
  try {
    outlines = teachingBlueprintToOutlines(boundBlueprint, ZH_CN_COURSE_LANGUAGE_DIRECTIVE);
  } catch (error) {
    throw new WorkspaceInputError(error instanceof Error ? error.message : "教学蓝图无法编译为可执行页面。");
  }
  try {
    assertSourceSequencesInOutlines(outlines, sourceSequences, figures);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('教材完整步骤 ')) throw error;
    qualityDiagnostics.push(error.message);
  }
  const issues = validateTeachingBlueprintBudget(boundBlueprint, outlines);
  qualityDiagnostics.push(...issues);
  if (qualityDiagnostics.length) boundBlueprint.qualityDiagnostics = [...new Set(qualityDiagnostics)];
  return { blueprint: boundBlueprint, outlines };
}

function syncResourcePackage(course: Course, patch: Partial<{
  materials: z.infer<typeof materialsSchema>;
  stagePlan: CourseStagePlan;
}>): Course["content"]["resourcePackage"] {
  const current = course.content.resourcePackage;
  if (!current) return undefined;
  const draft = { ...current.draft };
  if (patch.materials) Object.assign(draft, {
    courseName: patch.materials.name,
    subject: patch.materials.subject,
    grade: patch.materials.grade,
    drivingQuestion: patch.materials.drivingQuestion,
    learningObjectives: patch.materials.learningObjectives,
    expectedOutcome: patch.materials.expectedOutcome,
    learnerContext: [patch.materials.learnerProfile?.priorKnowledge, patch.materials.learnerProfile?.learningNeeds, patch.materials.learnerProfile?.familiarContexts].filter(Boolean).join("；"),
    totalMinutes: Math.round(patch.materials.hours * 60),
  });
  if (patch.stagePlan) Object.assign(draft, {
    stageMode: patch.stagePlan.stageMode,
    totalMinutes: patch.stagePlan.totalMinutes,
    lessonCount: patch.stagePlan.lessonCount,
    minutesPerLesson: patch.stagePlan.minutesPerLesson,
    stages: patch.stagePlan.stages,
    lectureSections: patch.stagePlan.lectureSections,
    evaluationCriteria: patch.stagePlan.evaluationCriteria,
    reflectionQuestions: patch.stagePlan.reflectionQuestions,
    evaluationRubric: patch.stagePlan.evaluationRubric,
    reflectionQuestionSet: patch.stagePlan.reflectionQuestionSet,
    finalDeliverables: patch.stagePlan.finalDeliverables,
    aiUsagePolicy: patch.stagePlan.aiUsagePolicy,
  });
  return { ...current, draft, revision: current.revision + 1, confirmedAt: new Date().toISOString() };
}

function invalidateReview(course: Course): Course {
  return {
    ...course,
    status: "preparing",
    content: {
      ...course.content,
      teacherReview: undefined,
      renderReview: undefined,
      qualityReview: undefined,
    },
  };
}

function applySectionSave(course: Course, section: CourseDesignWorkspaceSectionKey, value: unknown,
  figures: readonly CourseTextbookFigureResource[] = [], sourceSequences?: readonly CourseSourceSequenceContract[]): Course {
  let next = invalidateReview(course);
  let changedKnowledgePointIds: string[] = [];
  let impactTargets: CourseDesignWorkspaceSectionKey[] | undefined;
  if (section === "materials") {
    const data = materialsSchema.parse(value);
    next = {
      ...next,
      ...data,
      content: { ...next.content, resourcePackage: syncResourcePackage(course, { materials: data }) },
    };
  } else if (section === "stage-plan") {
    const stagePlan = stagePlanFrom(value);
    const previousStageKey = course.stages[course.currentStageIndex]?.key;
    const stages = getStagesForCourseStagePlan(stagePlan, course.evaluationContractVersion ?? 1);
    const previousKnowledgeStage = course.content.stagePlan?.stages.find((stage) => stage.key === "ai-learning");
    const nextKnowledgeStage = stagePlan.stages.find((stage) => stage.key === "ai-learning");
    const knowledgeGenerationInputChanged = course.content.stagePlan?.totalMinutes !== stagePlan.totalMinutes
      || JSON.stringify(previousKnowledgeStage) !== JSON.stringify(nextKnowledgeStage)
      || JSON.stringify(course.content.stagePlan?.lectureSections) !== JSON.stringify(stagePlan.lectureSections);
    impactTargets = knowledgeGenerationInputChanged ? undefined : [];
    next = {
      ...next,
      hours: stagePlan.totalMinutes / 60,
      stages,
      currentStageIndex: Math.max(0, stages.findIndex((stage) => stage.key === previousStageKey)),
      content: {
        ...next.content,
        stagePlan,
        resourcePackage: syncResourcePackage(course, { stagePlan }),
      },
    };
  } else if (section === "knowledge") {
    const data = knowledgeFrom(value);
    data.knowledgePoints = reconcileReviewedTeachingSelections(data.knowledgePoints, course.content.knowledgePoints);
    const previous = new Map(course.content.knowledgePoints.map((point) => [point.id, JSON.stringify(point)]));
    changedKnowledgePointIds = data.knowledgePoints.filter((point) => previous.get(point.id) !== JSON.stringify(point)).map((point) => point.id);
    for (const point of course.content.knowledgePoints) if (!data.knowledgePoints.some((item) => item.id === point.id)) changedKnowledgePointIds.push(point.id);
    next = { ...next, content: { ...next.content, ...data } };
  } else if (section === "timing") {
    const moduleTimingPlan = timingFrom(value, next);
    next = {
      ...next,
      content: {
        ...next.content,
        moduleTimingPlan,
        teachingOutline: buildNewSystemAiTeachingOutline(moduleTimingPlan, next.content.knowledgePoints),
      },
    };
  } else if (section === "blueprint") {
    const { blueprint, outlines: fullOutlines } = blueprintFrom(value, next, figures, sourceSequences);
    const run = next.content.classroomGenerationRun;
    let outlines = fullOutlines;
    let classroomGenerationRun = run ? { ...run, fullOutlineCount: fullOutlines.length } : undefined;
    if (run?.scope === "test-lesson") {
      const selectedId = run.testLesson?.sectionId;
      const selectedSections = typeof selectedId === "string" && selectedId.trim()
        ? blueprint.sections.filter((candidate) => candidate.id === selectedId) : [];
      const selectedOutlines = fullOutlines.filter((outline) => outline.lectureSectionId === selectedId);
      if (selectedSections.length !== 1 || !selectedOutlines.length) {
        throw new WorkspaceInputError("已选择的测试小节不在当前完整蓝图中，请重新加载后核对，原测试课已保留。", "TEST_LESSON_SCOPE_CONFLICT", 409);
      }
      outlines = selectedOutlines;
      classroomGenerationRun = { ...run, fullOutlineCount: fullOutlines.length,
        testLesson: { ...run.testLesson!, sectionTitle: selectedSections[0]!.title,
          sceneOutlineIds: selectedOutlines.map((outline) => outline.id) } };
    }
    next = {
      ...next,
      content: {
        ...next.content,
        teachingBlueprint: blueprint,
        ...(classroomGenerationRun ? { classroomGenerationRun } : {}),
        _openmaicSceneOutlines: outlines,
        _openmaicScenesCount: outlines.length,
        lessonOutline: outlines.map((outline) => ({
          id: outline.id,
          stageKey: outline.stageKey ?? "ai-learning",
          title: outline.title,
          objectives: outline.teachingObjective ? [outline.teachingObjective] : [],
          activities: outline.keyPoints ?? [],
          durationMin: Math.max(1, Math.round((outline.targetDurationSec ?? outline.estimatedDuration ?? 60) / 60)),
          parentActivityId: outline.parentActivityId,
          knowledgePointIds: outline.knowledgePointIds,
          resourceTypes: outline.resourceTypes,
          targetDurationSec: outline.targetDurationSec,
        })),
        knowledgeLectureSections: deriveKnowledgeLectureSectionsFromOutlines(outlines),
      },
    };
  } else {
    throw new WorkspaceInputError("课堂内容请在课堂编辑器中修改。", "CLASSROOM_EDITOR_REQUIRED", 409);
  }
  if (section === "materials" || section === "stage-plan") {
    const teacherBrief = course.content.teachingRequirements?.items
      .filter((item) => item.kind === "teacher-directive")
      .map((item) => item.text).join("\n") ?? "";
    next.content.teachingRequirements = buildCourseTeachingRequirements({
      resourcePackage: next.content.resourcePackage,
      teacherBrief,
    });
  }
  next.content.designWorkspaceRevision = recordCourseDesignEdit(next, section, {
    changedKnowledgePointIds,
    impactTargets,
  });
  return next;
}

function jobSummary(job: { status: string; step: string; message: string; progress: number; error?: string | null } | null) {
  if (!job) return null;
  const error = job.status === "failed"
    ? teacherGenerationFailureMessage({ category: classifyGenerationRecoveryFailure(job.error ?? null) }) : null;
  return { status: job.status, step: job.step, message: error ? "课程生成未完成" : job.message, progress: job.progress, error };
}

async function responsePayload(course: Course) {
  const [designJob, contentJob, publication] = await Promise.all([
    designGenerationJobs.findUnique({ where: { courseId: course.id }, select: { status: true, step: true, message: true, progress: true, error: true, request: true } }),
    contentGenerationJobs.findUnique({ where: { courseId: course.id }, select: { status: true, step: true, message: true, progress: true, error: true } }),
    getPblTemplatePublicationState(course.id),
  ]);
  return {
    course,
    sections: COURSE_DESIGN_WORKSPACE_SECTIONS,
    statuses: courseDesignWorkspaceStatuses(course),
    pendingUpdates: course.content.designWorkspaceRevision?.pendingUpdates ?? [],
    publication,
    generationInput: summarizeCourseGenerationInput(course, designJob),
    jobs: { design: jobSummary(designJob), classroom: jobSummary(contentJob) },
  };
}

function assertExpectedVersion(course: Course, expectedVersion: number | undefined) {
  if (expectedVersion !== undefined && course.version !== expectedVersion) {
    throw new WorkspaceInputError("课程已在其他页面更新，请刷新后再操作。", "VERSION_CONFLICT", 409);
  }
}

async function queueClassroomCandidate(
  course: Course,
  sectionIds: string[],
  anchorId?: string,
): Promise<void> {
  const revision = course.content.designWorkspaceRevision;
  const baseClassroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
  if ((!revision && !anchorId) || !baseClassroomId) {
    throw new WorkspaceInputError("课程尚未生成完整课堂，请先完成一次课程生成。", "FULL_GENERATION_REQUIRED", 409);
  }
  const fullOutlines = course.content._openmaicSceneOutlines ?? [];
  const run = course.content.classroomGenerationRun;
  const testLesson = run?.scope === "test-lesson" ? run.testLesson : undefined;
  if (run?.scope === "test-lesson" && (!testLesson?.sectionId || !testLesson.sceneOutlineIds.length
    || sectionIds.some((id) => id !== testLesson.sectionId)
    || fullOutlines.some((outline) => outline.lectureSectionId !== testLesson.sectionId)
    || testLesson.sceneOutlineIds.some((id) => !fullOutlines.some((outline) => outline.id === id))
    || fullOutlines.some((outline) => !testLesson.sceneOutlineIds.includes(outline.id)))) {
    throw new WorkspaceInputError("局部更新必须保留当前测试小节的范围，请重新加载后核对。", "TEST_LESSON_SCOPE_CONFLICT", 409);
  }
  const anchor = anchorId ? fullOutlines.find(page => page.id === anchorId && page.type === 'slide') : undefined;
  if (anchorId && (!anchor || !anchor.lectureSectionId)) throw new WorkspaceInputError('请选择一个已生成的讲授页。', 'INVALID_UPDATE_TARGET', 400);
  const additionId = anchor ? `explore-${fingerprintGenerationValue(anchor.id).slice(0, 24)}` : undefined;
  if (additionId && fullOutlines.some(page => page.id === additionId)) throw new WorkspaceInputError('该知识页已补充互动模拟。', 'SUPPLEMENT_EXISTS', 409);
  const sectionIdSet = new Set(sectionIds);
  const affected = anchor ? [anchor] : fullOutlines.filter((outline) => outline.lectureSectionId && sectionIdSet.has(outline.lectureSectionId));
  if (!affected.length || sectionIds.some((id) => !affected.some((outline) => outline.lectureSectionId === id))) {
    throw new WorkspaceInputError("选择的知识小节不存在，请刷新后重试。", "INVALID_UPDATE_TARGET", 400);
  }
  const job = await contentGenerationJobs.findUnique({ where: { courseId: course.id } });
  if (!job) throw new WorkspaceInputError("没有找到正式课程生成配置，请先重新生成整门课程。", "FULL_GENERATION_REQUIRED", 409);
  const lastTarget = (job.request as unknown as PersistedCourseGenerationRequest).updateTarget;
  if (anchorId && lastTarget?.insertAfterOutlineId === anchorId && lastTarget?.baseClassroomId === baseClassroomId
    && (['queued', 'running'].includes(job.status) || revision?.candidateUpdates?.some(item => item.supplementalPage?.after === anchorId))) return;
  if ((anchorId || revision?.candidateUpdates?.some(item => item.supplementalPage)) && revision?.candidateUpdates?.length) {
    throw new WorkspaceInputError('请先采用或撤回当前候选，再生成新的互动页。', 'CANDIDATE_PENDING', 409);
  }
  if (["queued", "running", "cancelling"].includes(job.status)) {
    throw new WorkspaceInputError("课程内容正在生成，请等待当前任务结束。", "GENERATION_BUSY", 409);
  }
  const previous = job.request as unknown as PersistedCourseGenerationRequest;
  if (!previous.requirement || !previous.generationModelString) {
    throw new WorkspaceInputError("历史生成配置不完整，请重新生成整门课程。", "FULL_GENERATION_REQUIRED", 409);
  }
  const baseClassroom = await readClassroom(baseClassroomId);
  if (!baseClassroom) throw new WorkspaceInputError("原课堂资源已失效，请重新加载后核对。", "CANDIDATE_RESOURCE_MISSING", 409);
  if (job.status === 'failed' && anchor && lastTarget?.insertAfterOutlineId === anchor.id
    && lastTarget.baseClassroomId === baseClassroomId && lastTarget.baseClassroomRevision === (baseClassroom.revision ?? 0)
    && lastTarget.baseDesignRevision === (revision?.revision ?? 0) && lastTarget.baseSourceFingerprint === fingerprintGenerationValue(anchor)) {
    throw new WorkspaceInputError('这页已有中断的互动生成任务，请在生成进度中恢复该任务。', 'SUPPLEMENT_RECOVERY_REQUIRED', 409);
  }
  const affectedIds = new Set(affected.map(outline => outline.id));
  const retainsInteraction = previous.demoInteractionPolicy && baseClassroom.scenes.some(scene =>
    scene.type === 'interactive' && !affectedIds.has(scene.outlineId ?? scene.id));
  const candidateOutlines = previous.demoInteractionPolicy
    ? applyInteractionModeToOutlines(fullOutlines as SceneOutline[], {
      ...previous, generationMode: retainsInteraction ? 'standard' : previous.generationMode,
    }).filter(outline => affectedIds.has(outline.id)) : affected as SceneOutline[];
  if (anchor && !baseClassroom.scenes.some(scene => (scene.outlineId ?? scene.id) === anchor.id)) {
    throw new WorkspaceInputError('课堂中找不到所选讲授页。', 'INVALID_UPDATE_TARGET', 409);
  }
  const request: PersistedCourseGenerationRequest = {
    ...previous, generationRecovery: undefined,
    generationPolicyVersion: resolveCourseGenerationPolicyPins().generationPolicyVersion,
    ...newCourseGenerationExecutionPins(),
    ...newInteractiveGenerationPins({ generationMode: anchor ? 'deep-interaction' : previous.generationMode }),
    imageGuidanceVersion: IMAGE_GUIDANCE_VERSION,
    courseId: course.id,
    authoringRequestId: randomUUID(),
    courseTitle: course.name,
    requirement: buildPblCourseRequirement(course, course.content, candidateOutlines),
    teachingConstraints: buildCourseTeachingConstraints(course, course.content),
    generationScope: testLesson ? "test-lesson" : "full-course",
    fullSceneCount: testLesson ? run!.fullOutlineCount : fullOutlines.length,
    testLesson,
    sceneOutlines: candidateOutlines,
    knowledgePoints: course.content.knowledgePoints,
    moduleTimingPlan: course.content.moduleTimingPlan,
    updateTarget: {
      baseDesignRevision: revision?.revision ?? 0,
      ...(anchor ? { insertAfterOutlineId: anchor.id, baseSourceFingerprint: fingerprintGenerationValue(anchor) } : {}),
      baseClassroomId,
      baseClassroomRevision: baseClassroom.revision ?? 0,
      ...(course.content.teachingBlueprint ? { baseBlueprintFingerprint: fingerprintGenerationValue(course.content.teachingBlueprint) } : {}),
      affectedSectionIds: sectionIds,
      affectedOutlineIds: additionId ? [additionId] : affected.map((outline) => outline.id),
    },
  };
  const estimate = estimatePersistedCourseGenerationSeconds({
    totalScenes: affected.length,
    adaptiveBranchCount: 0,
    enableImageGeneration: request.enableImageGeneration,
    enableVideoGeneration: request.enableVideoGeneration,
    enableTTS: Boolean(anchor) || request.enableTTS,
  });
  try {
    await contentGenerationJobs.replace({
      where: { id: job.id, version: job.version, status: job.status },
      checkpointPolicy: "all",
      data: {
        status: "queued",
        step: "queued",
        progress: 0,
        message: anchor ? "等待生成互动模拟、讲稿和配音" : `等待更新 ${sectionIds.length} 个知识小节`,
        scenesGenerated: 0,
        totalScenes: affected.length,
        estimatedRemainingSeconds: estimate,
        tokenUsage: 0,
        tokenUsageCalls: 0,
        request: request as unknown as Prisma.InputJsonValue,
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
  } catch {
    throw new WorkspaceInputError("课程内容任务已经被其他操作更新，请刷新后重试。", "VERSION_CONFLICT", 409);
  }
  if (!isBackgroundCourseGenerationEnabled()) {
    after(() => runQueuedCourseGenerationToCompletion(course.id));
  }
}

async function adoptClassroomCandidate(
  course: Course,
  candidateId: string,
  teacherId: string,
): Promise<Course> {
  const workspace = course.content.designWorkspaceRevision;
  const candidate = workspace?.candidateUpdates?.find((item) => item.id === candidateId);
  if (!workspace || !candidate) throw new WorkspaceInputError("局部更新候选不存在或已经处理。", "CANDIDATE_NOT_FOUND", 404);
  if (workspace.revision !== candidate.baseRevision) {
    throw new WorkspaceInputError("课程设计在候选生成后已经修改，请丢弃候选并重新生成。", "CANDIDATE_STALE", 409);
  }
  const currentClassroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
  if (currentClassroomId !== candidate.baseClassroomId) {
    throw new WorkspaceInputError("课堂内容在候选生成后已经变化，请重新生成局部更新。", "CANDIDATE_STALE", 409);
  }
  const run = course.content.classroomGenerationRun;
  if (run?.scope === "test-lesson" && (!run.testLesson?.sectionId
    || candidate.affectedSectionIds.some((id) => id !== run.testLesson!.sectionId)
    || (candidate.supplementalPage ? !run.testLesson.sceneOutlineIds.includes(candidate.supplementalPage.after) : candidate.affectedOutlineIds.some((id) => !run.testLesson!.sceneOutlineIds.includes(id)))
    || (course.content._openmaicSceneOutlines ?? []).some((outline) => (
      outline.lectureSectionId !== run.testLesson!.sectionId || !run.testLesson!.sceneOutlineIds.includes(outline.id)
    )))) {
    throw new WorkspaceInputError("候选页面超出当前测试小节，原测试课已保留。", "TEST_LESSON_SCOPE_CONFLICT", 409);
  }
  const [base, generated, job] = await Promise.all([
    readClassroom(candidate.baseClassroomId),
    readClassroom(candidate.classroomId),
    contentGenerationJobs.findUnique({ where: { courseId: course.id } }),
  ]);
  if (!base || !generated) throw new WorkspaceInputError("局部更新课堂资源已失效，请重新生成。", "CANDIDATE_RESOURCE_MISSING", 409);
  if (candidate.baseClassroomRevision !== undefined && (base.revision ?? 0) !== candidate.baseClassroomRevision
    || candidate.baseSourceFingerprint !== undefined && (candidate.affectedOutlineIds.length !== 1
      || (candidate.supplementalPage
        ? fingerprintGenerationValue(course.content._openmaicSceneOutlines?.find(page => page.id === candidate.supplementalPage!.after))
        : animationResourceSourceFingerprint(course, candidate.affectedOutlineIds[0]!)) !== candidate.baseSourceFingerprint)) {
    throw new WorkspaceInputError('原课堂或动画采用的来源已经修改，请重新生成候选。', 'CANDIDATE_STALE', 409);
  }
  const supplement = candidate.supplementalPage;
  const previousOutlines = course.content._openmaicSceneOutlines ?? [];
  const outlines = supplement ? insertClassroomSupplement(previousOutlines, supplement.after, supplement.outline) : previousOutlines;
  if (!outlines) throw new WorkspaceInputError('所选页面已变化，请重新生成互动候选。', 'CANDIDATE_STALE', 409);
  const fullOutlineIds = outlines.map(outline => outline.id);
  const addition = generated.scenes.find(scene => scene.outlineId === supplement?.outline.id);
  if (supplement && !isCompleteSupplementScene(addition, supplement.outline.id)) {
    throw new WorkspaceInputError('互动模拟或配音不完整，不能采用。', 'CANDIDATE_INCOMPLETE', 409);
  }
  const merged = supplement ? (addition ? insertClassroomSupplement(base.scenes, supplement.after, addition) : null) : mergeCourseDesignClassroomScenes({
    outlineIds: fullOutlineIds,
    affectedOutlineIds: candidate.affectedOutlineIds,
    baseScenes: base.scenes,
    candidateScenes: generated.scenes,
  });
  if (!merged) {
    throw new WorkspaceInputError("候选页面不完整，原课堂保持不变，请重新生成。", "CANDIDATE_INCOMPLETE", 409);
  }
  const stage = { ...base.stage, id: candidate.classroomId };
  const mergedScenes = merged.map((scene, index) => ({ ...scene, stageId: stage.id, ...(supplement ? { order: index } : {}) }));
  const audit = await auditCourseGeneratedResources(course.id, {
    course: { ...course, aiLearningClassroomId: candidate.classroomId,
      content: { ...course.content, _openmaicClassroomId: candidate.classroomId } },
    classroom: { ...generated, stage, scenes: mergedScenes },
  });
  if (supplement && addition && audit.issues.some(issue => issue.id.startsWith(`tts:${addition.id}:`))) {
    throw new WorkspaceInputError('互动页配音文件不完整，请恢复该页资源。', 'CANDIDATE_INCOMPLETE', 409);
  }
  const missingOriginals = audit.issues.filter((issue) =>
    issue.id.startsWith("media:source-image:") || issue.id.startsWith("content:source-sequence:"));
  const persisted = await updatePersistedClassroomForEditing(
    candidate.classroomId,
    { stage, scenes: mergedScenes },
    generated.revision ?? 1,
  );
  const reviewItems = collectGeneratedTeacherReviewItems({ outlines: outlines as SceneOutline[], scenes: mergedScenes });
  const request = job?.request as unknown as Partial<PersistedCourseGenerationRequest> | undefined;
  const timingAudit = summarizeTeachingTimingAudit({
    outlines: outlines as SceneOutline[],
    studentScenes: mergedScenes,
    enableTTS: Boolean(supplement) || request?.enableTTS !== false,
  });
  const state = await updateCourse(course.id, (current) => {
    const currentWorkspace = current.content.designWorkspaceRevision;
    const liveCandidate = currentWorkspace?.candidateUpdates?.find((item) => item.id === candidateId);
    if (current.version !== course.version || !currentWorkspace || !liveCandidate
      || currentWorkspace.revision !== candidate.baseRevision
      || (current.aiLearningClassroomId || current.content._openmaicClassroomId) !== candidate.baseClassroomId) {
      throw new WorkspaceInputError("课程已在其他页面更新，候选未被采用。", "VERSION_CONFLICT", 409);
    }
    const resolved = resolveCourseDesignUpdate(current.content, "classroom");
    return {
      ...current,
      status: "preparing",
      aiLearningClassroomId: candidate.classroomId,
      content: {
        ...current.content,
        teacherReview: undefined,
        renderReview: undefined,
        qualityReview: undefined,
        courseMindMap: current.content.courseMindMap
          && isCourseMindMapSourceFingerprintCurrent(current.content.courseMindMap.sourceFingerprint, current, mergedScenes)
          ? current.content.courseMindMap : undefined,
        ...(current.content.teachingBlueprint && missingOriginals.length ? {
          teachingBlueprint: { ...current.content.teachingBlueprint, qualityDiagnostics: [...new Set([
            ...(current.content.teachingBlueprint.qualityDiagnostics ?? []),
            ...missingOriginals.map((issue) => `${issue.title}：${issue.detail}`),
          ])] },
        } : {}),
        teachingTimingAudit: timingAudit,
        teachingRevisionState: undefined,
        teacherReviewItems: reviewItems,
        teacherReviewSummary: teacherReviewSummary(reviewItems),
        teacherReviewVersion: {
          generationPolicyVersion: "bounded-classroom-update-v1",
          classroomId: candidate.classroomId,
          classroomRevision: persisted.revision,
          generatedAt: new Date().toISOString(),
        },
        _openmaicClassroomId: candidate.classroomId,
        _openmaicScenesCount: mergedScenes.length,
        ...(supplement ? { _openmaicSceneOutlines: outlines.map((page, order) => ({ ...page, order })) } : {}),
        classroomGenerationRun: {
          ...(current.content.classroomGenerationRun ?? {}),
          ...(request?.teachingAnimationPolicy ? { teachingAnimationPolicy: request.teachingAnimationPolicy } : {}),
          ...(request?.teachingAnimationAuthoringVersion ? { teachingAnimationAuthoringVersion: request.teachingAnimationAuthoringVersion } : {}),
          ...(request?.enableInteractiveWhiteboard !== undefined ? { enableInteractiveWhiteboard: request.enableInteractiveWhiteboard } : {}),
          scope: current.content.classroomGenerationRun?.scope ?? "full-course",
          status: "completed",
          generatedOutlineIds: fullOutlineIds,
          fullOutlineCount: current.content.classroomGenerationRun?.scope === "test-lesson"
            ? current.content.classroomGenerationRun.fullOutlineCount + (supplement ? 1 : 0) : fullOutlineIds.length,
          ...(supplement && run?.scope === 'test-lesson' && run.testLesson ? { testLesson: {
            ...run.testLesson, sceneOutlineIds: fullOutlineIds, durationSeconds: run.testLesson.durationSeconds + (supplement.outline.targetDurationSec ?? 0) } } : {}),
          generatedAt: new Date().toISOString(),
        },
        designWorkspaceRevision: {
          ...resolved,
          candidateUpdates: (resolved.candidateUpdates ?? []).filter((item) => item.id !== candidateId),
        },
      },
    };
  }, { actor: { id: teacherId, role: "teacher" } });
  const updated = state.courses.find((item) => item.id === course.id);
  if (!updated) throw new WorkspaceInputError("课程不存在。", "COURSE_NOT_FOUND", 404);
  return updated;
}

export async function GET(request: Request, context: Context) {
  const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
  if (requestedBy instanceof Response) return requestedBy;
  const course = await loadPblTemplateCourse(courseId);
  if (!course) return Response.json({ error: "COURSE_NOT_FOUND", message: "课程不存在。" }, { status: 404 });
  return Response.json(await responsePayload(course), { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request, context: Context) {
  const { courseId } = await context.params;
  const requestedBy = await authorizeTemplateRequest(request, courseId);
  if (requestedBy instanceof Response) return requestedBy;
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "INVALID_DESIGN_WORKSPACE_INPUT", message: "保存内容格式无效。" }, { status: 400 });
  const operation = parsed.data;
  try {
    if (operation.action === "generate-classroom-candidate" || operation.action === "generate-interactive-supplement") {
      const course = await loadPblTemplateCourse(courseId);
      if (!course) throw new WorkspaceInputError("课程不存在。", "COURSE_NOT_FOUND", 404);
      assertExpectedVersion(course, operation.expectedVersion);
      if (operation.action === 'generate-interactive-supplement') {
        const section = course.content._openmaicSceneOutlines?.find(page => page.id === operation.anchorId)?.lectureSectionId;
        if (!section) throw new WorkspaceInputError('找不到所选知识页。', 'INVALID_UPDATE_TARGET', 400);
        await queueClassroomCandidate(course, [section], operation.anchorId);
      } else await queueClassroomCandidate(course, operation.sectionIds);
      return Response.json(await responsePayload(course), { status: 202 });
    }
    if (operation.action === "adopt-classroom-candidate") {
      const course = await loadPblTemplateCourse(courseId);
      if (!course) throw new WorkspaceInputError("课程不存在。", "COURSE_NOT_FOUND", 404);
      assertExpectedVersion(course, operation.expectedVersion);
      const updated = await adoptClassroomCandidate(course, operation.candidateId, requestedBy);
      return Response.json(await responsePayload(updated));
    }
    const sourceContracts = operation.action === "save" && operation.section === "blueprint"
      ? await (async () => {
        const course = await loadPblTemplateCourse(courseId);
        if (!course) throw new WorkspaceInputError("课程不存在。", "COURSE_NOT_FOUND", 404);
        const evidence = course.content.courseEvidence ? { ...course.content.courseEvidence,
          items: await hydrateCourseEvidenceFigureReferences(course.content.courseEvidence.items) } : undefined;
        const resources = await resolveCourseTextbookFigures(evidence, course.content.knowledgePoints);
        assertRequiredTextbookFiguresAvailable(resources);
        return { figures: resources, sequences: resolveCourseSourceSequenceContracts(evidence, course.content.knowledgePoints) };
      })() : { figures: [], sequences: [] };
    const state = await updateCourse(courseId, (current) => {
      assertExpectedVersion(current, operation.expectedVersion);
      if (operation.action === "save") return applySectionSave(current, operation.section, operation.data,
        sourceContracts.figures, sourceContracts.sequences);
      if (operation.action === "discard-classroom-candidate") {
        const workspace = current.content.designWorkspaceRevision;
        if (!workspace?.candidateUpdates?.some((item) => item.id === operation.candidateId)) {
          throw new WorkspaceInputError("局部更新候选不存在或已经处理。", "CANDIDATE_NOT_FOUND", 404);
        }
        return {
          ...current,
          content: {
            ...current.content,
            designWorkspaceRevision: {
              ...workspace,
              candidateUpdates: workspace.candidateUpdates.filter((item) => item.id !== operation.candidateId),
            },
          },
        };
      }
      if (operation.action !== "confirm-current") {
        throw new WorkspaceInputError("不支持的课程设计操作。");
      }
      const target = operation.target;
      return {
        ...invalidateReview(current),
        content: {
          ...invalidateReview(current).content,
          designWorkspaceRevision: resolveCourseDesignUpdate(current.content, target),
        },
      };
    }, { actor: { id: requestedBy, role: "teacher" } });
    const course = state.courses.find((item) => item.id === courseId);
    if (!course) throw new WorkspaceInputError("课程不存在。", "COURSE_NOT_FOUND", 404);
    return Response.json(await responsePayload(course));
  } catch (error) {
    if (error instanceof z.ZodError) return Response.json({ error: "INVALID_DESIGN_WORKSPACE_INPUT", message: error.issues[0]?.message ?? "保存内容格式无效。" }, { status: 400 });
    if (error instanceof WorkspaceInputError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    console.error("[design-workspace] save failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ error: "DESIGN_WORKSPACE_SAVE_FAILED", message: "课程设计保存失败，请重试。" }, { status: 503 });
  }
}
