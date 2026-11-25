import type {
  PblModuleTimingPlan,
  PblTimingRecommendationConfidence,
} from "@/lib/pbl-time-model";
import type { Course, KnowledgePoint, OpenMaicSceneOutlineSnapshot, TeachingOutlineSection } from "@/lib/session/types";
import { allocateLectureBudget, isKnowledgeLectureBudgetInRange, knowledgeLectureContentBudget, recalculateKnowledgeLectureContentBudget } from "./knowledge-lecture-budget";
import { getEnabledResourcePackageStages, isConfigurableResourcePackageStagePlan, resourcePackageStageTimingIssues, type CourseStagePlan } from "@/lib/resource-package/types";
import { hasPendingCourseDesignUpdates } from "@/lib/course-design/workspace";
import { hasCourseAudioPublicationIdentity, hasCourseWordingPublicationIdentity, hasFirstPassCourseDelivery } from "@/lib/course-quality-review/teacher-review";
import { resourcesForStage } from "./stage-resources";

export const NEW_SYSTEM_AI_TIMING_POLICY_VERSION = "shared-knowledge-cluster-budget-v3-learning-boundary";

export const NEW_SYSTEM_STAGE_KEYS = [
  "launch",
  "ai-learning",
  "make",
  "showcase",
  "reflection",
] as const;

export type NewSystemReadinessCheck = {
  id: string;
  label: string;
  ok: boolean;
  message: string;
};

export type NewSystemAiDurationRecommendation = {
  demoInteractionTarget?: PblModuleTimingPlan['demoInteractionTarget'];
  qualityDiagnostics?: string[];
  durationMin: number;
  rationale: string;
  confidence: PblTimingRecommendationConfidence;
  teachingClusterBudgets: Array<{
    clusterId: string;
    title: string;
    knowledgePointIds: string[];
    durationMin: number;
    rationale: string;
    requirementIds?: string[];
    difficultyStrategies?: Array<{
      requirementId: string;
      learnerObstacle: string;
      teachingApproach: string;
      understandingEvidence: string;
    }>;
  }>;
  evidence: string[];
  assumptions: string[];
  scopeWarning?: string;
};

function distributeIntegerMinutes(totalMinutes: number, weights: readonly number[]): number[] {
  const unit = weights.length > totalMinutes ? 60 : 1;
  return allocateLectureBudget(totalMinutes * unit, weights).map((value) => value / unit);
}

function teachingStrategyClause(value: string): string {
  return value.trim().replace(/[。．.；;]+$/u, '');
}

export function buildNewSystemAiTimingPlan(
  recommendation: NewSystemAiDurationRecommendation,
  knowledgePoints: readonly KnowledgePoint[],
  generatedAt: string = new Date().toISOString(),
  studentTimeReservePercent?: number,
): PblModuleTimingPlan {
  const totalMinutes = Math.max(1, Math.round(recommendation.durationMin));
  const knownPointIds = new Set(knowledgePoints.map((point) => point.id));
  const clusterBudgets = recommendation.teachingClusterBudgets.flatMap((budget) => {
    const knowledgePointIds = [...new Set(budget.knowledgePointIds.filter((id) => knownPointIds.has(id)))];
    return knowledgePointIds.length ? [{ ...budget, knowledgePointIds }] : [];
  });
  const weights = clusterBudgets.map((budget) => budget.durationMin);
  const distributed = distributeIntegerMinutes(totalMinutes, weights);
  const recommendedStageTotals = {
    launch: 0,
    knowledge: totalMinutes,
    proposal: 0,
    practice: 0,
    showcase: 0,
    reflection: 0,
    other: 0,
  };
  return {
    schemaVersion: 1,
    totalMinutes,
    ...(recommendation.demoInteractionTarget !== undefined ? { demoInteractionTarget: recommendation.demoInteractionTarget } : {}),
    knowledgeLectureContentBudget: knowledgeLectureContentBudget(totalMinutes * 60, studentTimeReservePercent),
    status: "confirmed",
    allocations: clusterBudgets.map((budget, index) => ({
      id: `new-system-ai-learning-${budget.clusterId}`,
      title: budget.title,
      stageKey: "ai-learning",
      activityKind: "knowledge",
      durationMin: distributed[index] ?? 1,
      recommendedDurationMin: distributed[index] ?? 1,
      knowledgePointIds: budget.knowledgePointIds,
      requirementIds: budget.requirementIds,
      difficultyStrategies: budget.difficultyStrategies,
      notes: [
        budget.rationale,
        ...(budget.difficultyStrategies ?? []).map((strategy) => (
          `难点策略：${teachingStrategyClause(strategy.learnerObstacle)}；${teachingStrategyClause(strategy.teachingApproach)}；理解证据：${strategy.understandingEvidence.trim()}`
        )),
      ].filter(Boolean).join("\n"),
    })),
    recommendedStageTotals,
    recommendationSource: "llm",
    planningPolicyVersion: NEW_SYSTEM_AI_TIMING_POLICY_VERSION,
    confidence: recommendation.confidence,
    rationaleByStage: {
      "ai-learning": recommendation.rationale,
    },
    assumptions: recommendation.assumptions,
    evidence: [
      ...recommendation.evidence,
      ...(recommendation.scopeWarning ? [`范围提醒：${recommendation.scopeWarning}`] : []),
      ...clusterBudgets.map((budget, index) => {
        const pointNames = budget.knowledgePointIds
          .map((id) => knowledgePoints.find((point) => point.id === id)?.name)
          .filter(Boolean)
          .join("、");
        return `${budget.title}：${distributed[index] ?? 1} 分钟，覆盖${pointNames}${budget.rationale ? `（${budget.rationale}）` : ""}`;
      }),
    ],
    generatedAt,
    confirmedAt: generatedAt,
  };
}

/** A changed reserve reuses the adopted cluster shares without another model call. */
export function applyKnowledgeLectureStudentTimeReserve(timing: PblModuleTimingPlan, studentTimeReservePercent: number): PblModuleTimingPlan {
  const expected = knowledgeLectureContentBudget(timing.totalMinutes * 60, studentTimeReservePercent);
  const saved = timing.knowledgeLectureContentBudget;
  if (saved && Object.entries(expected).every(([key, value]) => saved[key as keyof typeof saved] === value)) return timing;
  return { ...timing, knowledgeLectureContentBudget: expected };
}

/** Deterministic compatibility helper used only when no model judgment exists. */
export function buildNewSystemTimingPlan(
  aiDurationMinutes: number,
  generatedAt: string = new Date().toISOString(),
): PblModuleTimingPlan {
  const plan = buildNewSystemAiTimingPlan({
    durationMin: aiDurationMinutes,
    rationale: "按当前知识结构为知识讲授预留分节讲解、练习与节末小测时间。",
    confidence: "medium",
    teachingClusterBudgets: [{
      clusterId: "all-knowledge",
      title: "知识讲授",
      knowledgePointIds: ["all-knowledge"],
      durationMin: aiDurationMinutes,
      rationale: "尚未提供知识分组，使用单一共享讲授预算。",
    }],
    evidence: ["知识讲授总时长"],
    assumptions: ["该计划只描述第二阶段知识讲授，不分配其他 PBL 阶段时间。"],
  }, [{
    id: "all-knowledge",
    name: "知识讲授",
    description: "当前课程的分节知识讲授内容",
    level: "core",
  }], generatedAt);
  return {
    ...plan,
    recommendationSource: "deterministic-fallback",
  };
}

export function isNewSystemAiTimingPlan(
  timing: PblModuleTimingPlan | null | undefined,
  courseHours?: number,
  stagePlan?: CourseStagePlan,
): timing is PblModuleTimingPlan {
  if (!timing || timing.status !== "confirmed"
    || timing.planningPolicyVersion !== NEW_SYSTEM_AI_TIMING_POLICY_VERSION) return false;
  const aiAllocations = timing.allocations.filter(
    (allocation) => allocation.stageKey === "ai-learning",
  );
  const aiMinutes = aiAllocations.reduce(
    (sum, allocation) => sum + Math.max(0, allocation.durationMin),
    0,
  );
  return aiAllocations.length > 0
    && timing.allocations.length === aiAllocations.length
    && Math.abs(timing.totalMinutes - aiMinutes) < 0.000001
    && aiMinutes > 0
    && ((courseHours === undefined && !stagePlan) || isKnowledgeLectureBudgetInRange(timing.totalMinutes, courseHours ?? 0, stagePlan));
}

export function buildNewSystemAiTeachingOutline(
  timingPlan: PblModuleTimingPlan,
  knowledgePoints: readonly KnowledgePoint[],
): TeachingOutlineSection[] {
  const durationMin = timingPlan.allocations
    .filter((allocation) => allocation.stageKey === "ai-learning")
    .reduce((sum, allocation) => sum + allocation.durationMin, 0) || 1;
  return [{
    id: "new-system-ai-learning",
    stageKey: "ai-learning",
    title: "知识讲授",
    durationMin,
    teachingGoal: "帮助学生理解完成项目所需的核心知识，并通过互动练习确认掌握情况。",
    teacherRole: "巡视学习进展，对共性困难进行现场补充讲解。",
    platformRole: "呈现分节讲授内容、节末小测、AI 助教讲解与学习进度。",
    aiRole: "讲解核心知识，提供针对性练习并反馈学生作答。",
    studentActivity: "按顺序完成知识学习、互动练习和阶段检测。",
    activityKind: "knowledge",
    knowledgePointIds: knowledgePoints.map((point) => point.id),
    openMaicUse: "student-ai-learning",
    resourceTypes: ["ppt", "interactive-demo"],
    notes: "新版备课阶段唯一需要生成的课堂内容。",
  }];
}

export function hasExactKnowledgeLecturePageBudget(
  outlines: ReadonlyArray<Pick<OpenMaicSceneOutlineSnapshot, "targetDurationSec" | "estimatedDuration">>,
  minutes: number,
): boolean {
  const durations = outlines.map((outline) => outline.targetDurationSec ?? outline.estimatedDuration);
  return durations.length > 0 && durations.every((seconds) => typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0)
    && Math.abs(durations.reduce<number>((sum, seconds) => sum + (seconds ?? 0), 0) - minutes * 60) < 0.001;
}

/** Both historical and configurable content plans retain their adopted student reserve. */
export function hasCompatibleKnowledgeLecturePageBudget(
  outlines: ReadonlyArray<Pick<OpenMaicSceneOutlineSnapshot, "targetDurationSec" | "estimatedDuration">>,
  timing: PblModuleTimingPlan,
): boolean {
  if (!Number.isFinite(timing.totalMinutes) || timing.totalMinutes <= 0) return false;
  const budget = timing.knowledgeLectureContentBudget;
  if (budget !== undefined) {
    let expected: ReturnType<typeof knowledgeLectureContentBudget>;
    try { expected = recalculateKnowledgeLectureContentBudget(timing.totalMinutes * 60, budget); }
    catch { return false; }
    if (budget.policyVersion !== expected.policyVersion
      || budget.totalDurationSec !== expected.totalDurationSec
      || budget.contentDurationSec !== expected.contentDurationSec
      || budget.studentReserveDurationSec !== expected.studentReserveDurationSec
      || budget.contentRatio !== expected.contentRatio) return false;
    return hasExactKnowledgeLecturePageBudget(outlines, expected.contentDurationSec / 60);
  }
  // Only plans without the new policy marker may retain the old full-stage
  // allocation. Never stretch or rewrite their completed pages to retrofit it.
  return hasExactKnowledgeLecturePageBudget(outlines, knowledgeLectureContentBudget(timing.totalMinutes * 60).contentDurationSec / 60)
    || hasExactKnowledgeLecturePageBudget(outlines, timing.totalMinutes);
}

function sameStageKeys(keys: readonly string[], expected: readonly string[] = NEW_SYSTEM_STAGE_KEYS): boolean {
  return keys.length === expected.length
    && keys.every((key, index) => key === expected[index]);
}

export function getNewSystemCourseReadiness(
  course: Course,
): NewSystemReadinessCheck[] {
  const stagePlan = course.content.stagePlan;
  const explicit = stagePlan?.stageMode === "explicit";
  const configurable = isConfigurableResourcePackageStagePlan(stagePlan);
  const expectedStageKeys = stagePlan && (explicit || configurable) ? getEnabledResourcePackageStages(stagePlan).map((stage) => stage.key) : NEW_SYSTEM_STAGE_KEYS;
  const hasAiTeaching = expectedStageKeys.includes("ai-learning");
  const usesTeacherLectureBudget = Boolean(stagePlan && (!configurable
    || (stagePlan.stages.find((stage) => stage.key === "ai-learning")?.durationMin ?? 0) > 0));
  const stageTimingValid = !stagePlan || (Number.isInteger(stagePlan.totalMinutes)
    && stagePlan.totalMinutes > 0
    && resourcePackageStageTimingIssues(stagePlan).length === 0
    && Math.abs(course.hours * 60 - stagePlan.totalMinutes) < 0.000001);
  const selectedStagesValid = sameStageKeys(course.stages.map((stage) => stage.key), expectedStageKeys) && stageTimingValid;
  const timing = course.content.moduleTimingPlan;
  const outlines = course.content._openmaicSceneOutlines ?? [];
  const aiOnlyOutlines = outlines.length > 0 && outlines.every(
    (outline) =>
      outline.stageKey === "ai-learning"
      && outline.audience !== "teacher",
  );
  const lectureSections = course.content.knowledgeLectureSections ?? [];
  const blueprintMode = course.content.teachingBlueprint?.assessmentMode;
  const timingAudit = course.content.teachingTimingAudit;
  // Natural narration can differ from its planning estimate. Preserve the
  // measured deviation for teacher review, but only missing/incomplete audio
  // evidence blocks readiness; a duration preference must not force rewrites.
  const blueprintTimingAuditValid = !blueprintMode || Boolean(
    timingAudit?.complete
    && Number.isFinite(timingAudit.substantiveTeachingDurationSec)
    && timingAudit.substantiveTeachingDurationSec > 0
    && (timingAudit.narrationDurationSource === "estimated-script"
      || (timingAudit.narrationDurationSource === "actual-audio"
        && Number.isInteger(timingAudit.narrationSegmentCount)
        && timingAudit.narrationSegmentCount > 0
        && timingAudit.measuredSegmentCount === timingAudit.narrationSegmentCount)),
  );
  const timingPlanValid = isNewSystemAiTimingPlan(timing, course.hours, course.content.stagePlan);
  const pageBudgetValid = Boolean(timing && (!lectureSections.length
    || hasCompatibleKnowledgeLecturePageBudget(outlines, timing)));
  const timingCheckMessage = timingPlanValid && pageBudgetValid && blueprintTimingAuditValid
    ? "知识讲授计划和音频时长已核查。"
    : !timingPlanValid
    ? usesTeacherLectureBudget
      ? "知识讲授计划须采用教师确认的教案预算，请在课程设计工作台核对。"
      : `知识讲授计划须占整课的 20%–40%（${Math.ceil(course.hours * 60 * 0.2)}–${Math.floor(course.hours * 60 * 0.4)} 分钟），请核对计划。`
    : !pageBudgetValid
      ? "页面计划时长合计与已确认的知识讲授内容预算不一致，请在课程设计工作台核对页面时长。"
      : !timingAudit
        ? "课堂编辑后需要重新核查全部音频时长，请在发布中心点击“重新核查全部音频”。"
        : !timingAudit.complete || timingAudit.measuredSegmentCount !== timingAudit.narrationSegmentCount
          ? `已核查 ${timingAudit.measuredSegmentCount}/${timingAudit.narrationSegmentCount} 段音频，请补齐缺失音频后重新核查。`
          : "讲授音频时长无效，请检查课堂音频并重新核查。";
  const assessmentSections = lectureSections.filter(section => section.quizOutlineId);
  const blueprintQuizConfigs = assessmentSections.flatMap((section) => {
    const quiz = outlines.find((outline) => outline.id === section.quizOutlineId);
    return quiz?.quizConfig && typeof quiz.quizConfig === "object"
      ? [quiz.quizConfig as { questionCount?: number; questionTypes?: string[]; minShortAnswerQuestions?: number; maxShortAnswerQuestions?: number }]
      : [];
  });
  const blueprintCourseAssessmentValid = !blueprintMode
    || (blueprintQuizConfigs.length === assessmentSections.length
      && (blueprintMode === "constructed-response"
        ? blueprintQuizConfigs.every((config) => config.questionCount === 1
          && (config.questionTypes ?? []).length === 1
          && config.questionTypes?.[0] === "short_answer"
          && config.minShortAnswerQuestions === 1
          && config.maxShortAnswerQuestions === 1)
        : blueprintQuizConfigs.every((config) => (config.questionCount ?? 0) >= 2
          && (config.questionCount ?? 0) <= 4
          && (config.minShortAnswerQuestions ?? 0) === 0
          && (config.maxShortAnswerQuestions ?? 0) === 0)));
  const finalQuiz = outlines.find(page => page.type === 'quiz' && page.assessmentPlacement === 'lecture-end');
  const finalQuizCoversTeaching = finalQuiz && outlines.at(-1)?.id === finalQuiz.id
    && assessmentSections.length === 1 && outlines.filter(page => page.type === 'quiz').length === 1
    && lectureSections.some(section => section.sceneOutlineIds.length)
    && lectureSections.every(section => section.knowledgePointIds.every(id => finalQuiz.knowledgePointIds?.includes(id)));
  const hasSectionChecks = assessmentSections.length > 0 && assessmentSections.every((section) => {
    const quiz = outlines.find((outline) => outline.id === section.quizOutlineId);
    const quizConfig = quiz?.quizConfig as { questionCount?: number; questionTypes?: string[]; minShortAnswerQuestions?: number; maxShortAnswerQuestions?: number } | undefined;
    const questionTypes = quizConfig?.questionTypes ?? [];
    const blueprintCheck = blueprintMode
      ? (quizConfig?.questionCount ?? 0) >= 1
        && questionTypes.length > 0
        && (blueprintMode === "constructed-response"
          ? quizConfig?.questionCount === 1
            && questionTypes.every((type) => type === "short_answer")
          : (quizConfig?.questionCount ?? 0) >= 2
            && (quizConfig?.questionCount ?? 0) <= 4
            && questionTypes.every((type) => ["single", "multiple", "matching", "true_false", "fill_blank"].includes(type))
            && (quizConfig?.minShortAnswerQuestions ?? 0) === 0
            && (quizConfig?.maxShortAnswerQuestions ?? 0) === 0)
      : (quizConfig?.questionCount ?? 0) >= 2
        && (quizConfig?.questionCount ?? 0) <= 3
        && questionTypes.every((type) => type === "short_answer");
    return (finalQuiz ? finalQuizCoversTeaching && quiz?.id === finalQuiz.id
      : section.sceneOutlineIds.length > 0 && assessmentSections.length === lectureSections.length)
      && quiz?.type === "quiz"
      && blueprintCheck;
  }) && blueprintCourseAssessmentValid;

  return [
    ...(course.content.designWorkspaceRevision ? [{
      id: "design-workspace-freshness",
      label: "课程设计依赖",
      ok: !hasPendingCourseDesignUpdates(course),
      message: "课程设计仍有受上游修改影响的内容，请在课程设计工作台完成或确认相关更新。",
    }] : []),
    ...(course.content.classroomGenerationRun ? [{
      id: "full-classroom-generation",
      label: "完整课程生成",
      ok: course.content.classroomGenerationRun.scope === "full-course"
        && course.content.classroomGenerationRun.status === "completed",
      message: course.content.classroomGenerationRun.scope === "test-lesson"
        ? "当前是正式链路生成的单节测试样本；确认效果后，请返回生成完整课程再发布。"
        : "完整课程仍在生成，请等待全部课堂页面保存完成。",
    }] : []),
    ...((hasAiTeaching && !course.platformContext?.libraryReuse && !hasFirstPassCourseDelivery(course)
      && (course.content.qualityReviewRequired || Number(course.content.resourcePackage?.schemaVersion ?? 0) >= 2 || Number(course.content.stagePlan?.schemaVersion ?? 0) >= 2)) ? [{
      id: "teacher-review",
      label: "教师终审",
      ok: Boolean(course.content.teacherReview?.signature
        && (course.content.teacherReview.classroomId === (course.aiLearningClassroomId || course.content._openmaicClassroomId)
          || hasCourseAudioPublicationIdentity(course) || hasCourseWordingPublicationIdentity(course))),
      message: hasCourseWordingPublicationIdentity(course)
        ? "已完成授权的局部措辞修订，保留原终审依据。"
        : hasCourseAudioPublicationIdentity(course)
        ? "已沿用原内容终审，音频已更新并重新同步页面动作。"
        : "请在预览发布页面确认当前版本可以授课。",
    }] : []),
    {
      id: "basics",
      label: "课程基本信息",
      ok: Boolean(course.name.trim() && course.subject.trim() && course.grade.trim() && course.hours > 0),
      message: "课程名称、学科、年级和课时需要完整。",
    },
    {
      id: "stages",
      label: "课堂阶段安排",
      ok: selectedStagesValid,
      message: configurable
        ? "课堂阶段须与当前开启的教学配置一致；知识讲授必须开启。"
        : explicit
        ? "课堂阶段、顺序及总时长须与已确认教案一致，各阶段不得重复。"
        : "课堂须依次包含项目启动、知识讲授、项目实践、成果展示和反思评价。",
    },
    ...((explicit || configurable) && stagePlan?.source !== "collaborative-preparation" && expectedStageKeys.includes("launch") ? [{
      id: "launch-resources",
      label: "项目启动资料",
      ok: resourcesForStage(course.resources, "launch").some((resource) => Boolean(resource.url?.trim() || resource.previewUrl?.trim())),
      message: "已安排项目启动，请先上传可访问的启动资料。",
    }] : []),
    ...(!hasAiTeaching ? [{
      id: "stage-content",
      label: "教学阶段内容",
      ok: Boolean(stagePlan?.stages.every((stage) => stage.key === "launch"
        || [stage.requirements, stage.outputs, stage.teacherActions, stage.aiActions].some((text) => text.trim()))),
      message: "请补充已安排阶段的任务或教学活动。",
    }] : []),
    ...(hasAiTeaching ? [{
      id: "timing",
      label: usesTeacherLectureBudget ? "知识讲授时长（教案预算）" : "知识讲授时长（整课 20%–40%）",
      ok: timingPlanValid && pageBudgetValid && blueprintTimingAuditValid,
      message: timingCheckMessage,
    },
    {
      id: "ai-outline",
      label: "知识讲授内容",
      // Existing published courses predate the section manifest and must stay
      // teachable; every newly generated course writes the manifest and is
      // held to the stricter section-check contract above.
      ok: aiOnlyOutlines && (!lectureSections.length || hasSectionChecks),
      message: "请核对知识讲授页面与对应的学习检测。",
    },
    {
      id: "ai-classroom",
      label: "知识讲授课堂",
      ok: Boolean(course.aiLearningClassroomId ?? course.content._openmaicClassroomId),
      message: "知识讲授课堂尚未生成完成。",
    }] : []),
  ];
}

export function isNewSystemCourseReady(course: Course): boolean {
  return getNewSystemCourseReadiness(course).every((check) => check.ok);
}
