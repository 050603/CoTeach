import type { AssessmentMode, SceneOutline } from "@openmaic/lib/types/generation";
import { buildPblAssessmentPlan, type PblAssessmentPlan, type PblQuizQuestionType } from '@/lib/pbl-time-estimation';

export const SECTION_QUIZ_FORMATS = ["single", "multiple", "true_false", "matching", "fill_blank"] as const;
export const SECTION_QUIZ_COUNT_RANGE = { min: 2, max: 4 } as const;

/** A malformed planning field is a diagnostic, never permission to discard
 * complete teaching or to silently reduce its assessment responsibilities. */
export function compileSectionAssessmentPlan(raw: unknown, mode: AssessmentMode,
  fallbackQuestionCount = 2): { plan: PblAssessmentPlan; diagnostics: string[] } {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  const aliases: Record<string, PblQuizQuestionType> = { single: 'single', single_choice: 'single',
    multiple: 'multiple', multiple_choice: 'multiple', true_false: 'true_false',
    matching: 'matching', fill_blank: 'fill_blank', short_answer: 'short_answer' };
  const supplied = Array.isArray(value?.questionTypes) ? value.questionTypes : [];
  const types = supplied.map(type => typeof type === 'string' ? aliases[type] : undefined);
  const constructed = mode === 'constructed-response';
  const valid = constructed ? types.length === 1 && types[0] === 'short_answer'
    : types.length >= 2 && types.length <= 4 && types.every(type => type !== undefined
      && (SECTION_QUIZ_FORMATS as readonly string[]).includes(type));
  const fallbackCount = Number.isFinite(fallbackQuestionCount) ? Math.max(2, Math.min(4, Math.round(fallbackQuestionCount))) : 2;
  const fallback = constructed ? ['short_answer' as const]
    : Array.from({ length: fallbackCount }, (_, index) => index % 2 ? 'multiple' as const : 'single' as const);
  return { plan: buildPblAssessmentPlan(valid ? types as PblQuizQuestionType[] : fallback),
    diagnostics: valid ? [] : ['节末测验缺少有效的首轮题型时间计划，已保留完整教学并按既有检测模式估算需求；未声明时间全部适配'] };
}

/** Keep an adopted workload in step with explicit teacher edits. This does not
 * extend the approved budget or change the teaching content. */
export function alignSectionAssessmentPlan(plan: PblAssessmentPlan,
  config: Pick<NonNullable<SceneOutline['quizConfig']>, 'questionCount' | 'difficulty' | 'questionTypes' | 'questionTypePlan'>): PblAssessmentPlan {
  const count = Math.max(1, Math.round(config.questionCount));
  const allowed = config.questionTypes.length ? config.questionTypes : plan.questionTypes;
  const explicit = config.questionTypePlan;
  const ordered = explicit?.length === count && explicit.every(type => allowed.includes(type))
    ? explicit : plan.questionTypes.filter(type => allowed.includes(type));
  const candidates = ordered.length ? ordered : allowed;
  const types = Array.from({ length: count }, (_, index) => candidates[index % candidates.length] ?? 'single');
  return buildPblAssessmentPlan(types, config.difficulty === 'hard' ? 'advanced'
    : config.difficulty === 'easy' ? 'introductory' : 'standard');
}

/** Reapply current authoring rules only when an older section is explicitly regenerated. */
export function refreshSectionQuizForGeneration(
  outline: SceneOutline,
  assessmentMode?: AssessmentMode,
): SceneOutline {
  if (outline.type !== 'quiz' || outline.quizConfig?.coveragePolicy !== 'section-synthesis') return outline;
  const constructed = assessmentMode === 'constructed-response'
    || (assessmentMode === undefined && outline.quizConfig.questionCount === 1
      && outline.quizConfig.questionTypes.length === 1
      && outline.quizConfig.questionTypes[0] === 'short_answer');
  const config = outline.quizConfig;
  if (outline.assessmentPlan?.policy === 'workload-first-v1') {
    const modeChanged = constructed ? config.questionTypes.some(type => type !== 'short_answer')
      : config.questionTypes.some(type => !(SECTION_QUIZ_FORMATS as readonly string[]).includes(type));
    const adoptedConfig = modeChanged ? { ...config,
      questionCount: constructed ? 1 : Math.max(2, Math.min(4, config.questionCount)),
      questionTypes: constructed ? ['short_answer' as const] : [...SECTION_QUIZ_FORMATS],
      questionTypePlan: constructed ? ['short_answer' as const] : undefined,
      minShortAnswerQuestions: constructed ? 1 : 0, maxShortAnswerQuestions: constructed ? 1 : 0,
    } : config;
    const plan = alignSectionAssessmentPlan(outline.assessmentPlan, adoptedConfig);
    return { ...outline, assessmentPlan: plan, quizConfig: { ...adoptedConfig,
      questionCount: plan.questionTypes.length, questionTypePlan: [...plan.questionTypes],
      ...(constructed ? { questionCountRange: undefined }
        : { questionCountRange: { min: plan.questionTypes.length, max: plan.questionTypes.length } }),
    } };
  }
  const current = constructed
    ? config.questionCount === 1 && config.questionCountRange === undefined
      && config.questionTypes.length === 1 && config.questionTypes[0] === 'short_answer'
      && config.minShortAnswerQuestions === 1 && config.maxShortAnswerQuestions === 1
    : config.questionCount >= 2 && config.questionCount <= 4
      && config.questionCountRange !== undefined
      && config.questionCountRange.min >= 2 && config.questionCountRange.max <= 4
      && config.questionCountRange.min <= config.questionCountRange.max
      && config.questionCount >= config.questionCountRange.min
      && config.questionCount <= config.questionCountRange.max
      && config.questionTypePlan === undefined
      && config.questionTypes.length > 0
      && config.questionTypes.every((type) => (SECTION_QUIZ_FORMATS as readonly string[]).includes(type))
      && config.minShortAnswerQuestions === 0 && config.maxShortAnswerQuestions === 0;
  if (config.qualityContract === 'grounded-v1' && current) return outline;
  const briefs = outline.teachingBrief;
  const keyPoints = outline.keyPoints.some((point) => /^第\s*\d+\s*题/.test(point))
    ? [...new Set([
        ...(briefs?.assessmentFocus.split(/[；;\n]/).map((point) => point.trim()).filter(Boolean) ?? []),
        ...(briefs?.understandingCriteria?.goals ?? []),
        ...(briefs?.understandingCriteria?.answerEssentials ?? []),
        ...outline.keyPoints.flatMap((point) => point.replace(/^第\s*\d+\s*题(?:综合考查)?[：:]?\s*/, '')
          .split(/[；;\n]/).map((part) => part.trim()).filter(Boolean)),
      ])]
    : outline.keyPoints;
  return {
    ...outline,
    keyPoints: keyPoints.length ? keyPoints : outline.keyPoints,
    quizConfig: {
      ...outline.quizConfig,
      questionCount: constructed ? 1 : Math.max(2, Math.min(4, outline.quizConfig.questionCount)),
      ...(constructed ? { questionCountRange: undefined, questionTypePlan: ['short_answer' as const] }
        : { questionCountRange: { ...SECTION_QUIZ_COUNT_RANGE }, questionTypePlan: undefined }),
      qualityContract: 'grounded-v1',
      questionTypes: constructed ? ['short_answer'] : [...SECTION_QUIZ_FORMATS],
      minShortAnswerQuestions: constructed ? 1 : 0,
      maxShortAnswerQuestions: constructed ? 1 : 0,
    },
  };
}

function isStudentKnowledgeScene(outline: SceneOutline): boolean {
  return (
    outline.stageKey === "ai-learning" && outline.audience === "student"
  ) || (!outline.stageKey && !outline.audience);
}

function unique(values: readonly string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}

function normalizeSectionQuiz(
  anchor: SceneOutline,
  quiz: SceneOutline | undefined,
  knowledgePointIds: string[],
  sectionIndex: number,
  assessmentMode: AssessmentMode,
): SceneOutline {
  const constructedResponse = assessmentMode === "constructed-response";
  if (quiz?.assessmentPlan?.policy === 'workload-first-v1') {
    return { ...refreshSectionQuizForGeneration(quiz, assessmentMode), knowledgePointIds,
      teachingToolPlan: undefined };
  }
  const questionCount = constructedResponse
    ? 1
    : Math.max(2, Math.min(4, knowledgePointIds.length >= 3 ? 3 : 2));
  const plannedSeconds = quiz?.targetDurationSec ?? quiz?.estimatedDuration;
  const targetDurationSec = typeof plannedSeconds === "number" && Number.isFinite(plannedSeconds)
    ? Math.max(120, Math.min(300, Math.round(plannedSeconds)))
    : questionCount === 3 ? 240 : 180;
  return {
    ...(quiz ?? anchor),
    id: quiz?.id || `section-${sectionIndex + 1}-check-${anchor.id || "knowledge"}`,
    type: "quiz",
    title: `第 ${sectionIndex + 1} 节 · 节末小测`,
    description: constructedResponse
      ? `围绕本小节设置 1 道综合简答题，要求学生给出结论与理由，预计 ${Math.round(targetDurationSec / 60)} 分钟完成。`
      : `围绕本小节设置 2–4 道单选、多选、判断、填空或拖拽配对题，不出简答题；按知识目标选择题型，全部题目合计覆盖本小节所有知识点，预计 ${Math.round(targetDurationSec / 60)} 分钟完成。`,
    keyPoints: unique([...(quiz?.keyPoints ?? []), ...(anchor.keyPoints ?? [])]),
    teachingObjective: "形成小节级知识点理解证据，并在提交后进入 AI 助教逐题讲解。",
    detailKind: "other",
    knowledgePointIds,
    targetDurationSec,
    estimatedDuration: targetDurationSec,
    ttsPolicy: "target-duration",
    quizConfig: {
      difficulty: quiz?.quizConfig?.difficulty ?? "medium",
      questionTypes: constructedResponse
        ? ["short_answer"]
        : [...SECTION_QUIZ_FORMATS],
      questionCount,
      ...(constructedResponse ? {} : { questionCountRange: { ...SECTION_QUIZ_COUNT_RANGE } }),
      qualityContract: 'grounded-v1',
      coveragePolicy: "section-synthesis",
      minShortAnswerQuestions: constructedResponse ? 1 : 0,
      maxShortAnswerQuestions: constructedResponse ? 1 : 0,
    },
    widgetType: undefined,
    widgetOutline: undefined,
    interactiveConfig: undefined,
    mediaGenerations: undefined,
    suggestedImageIds: undefined,
    // A generated quiz may inherit from the preceding teaching page when the
    // model omitted an assessment. Page-level teaching tools belong to that
    // source page and cannot be fulfilled by quiz action generation.
    teachingToolPlan: undefined,
  };
}

/**
 * Keeps generated knowledge sections intact and guarantees that each section
 * ends with the selected assessment mode. Older outlines with no section
 * markers remain one section for backward compatibility.
 */
export function ensureTerminalMasteryAssessment(
  outlines: readonly SceneOutline[],
  assessmentMode: AssessmentMode = "adaptive",
): SceneOutline[] {
  const studentKnowledge = outlines.filter(isStudentKnowledgeScene);
  if (studentKnowledge.length === 0) return [...outlines];

  const generatedSections: Array<{ teaching: SceneOutline[]; quiz?: SceneOutline }> = [];
  let teaching: SceneOutline[] = [];
  for (const outline of studentKnowledge) {
    if (outline.type === "quiz") {
      if (teaching.length) {
        generatedSections.push({ teaching, quiz: outline });
        teaching = [];
      }
      continue;
    }
    teaching.push(outline);
  }
  if (teaching.length) generatedSections.push({ teaching });
  if (!generatedSections.length) return [...outlines];

  const normalizedStudent = generatedSections.flatMap((section, sectionIndex) => {
    const knowledgePointIds = unique(section.teaching.flatMap((outline) => outline.knowledgePointIds ?? []));
    if (!knowledgePointIds.length) return section.teaching;
    const anchor = section.teaching.at(-1)!;
    return [
      ...section.teaching,
      normalizeSectionQuiz(anchor, section.quiz, knowledgePointIds, sectionIndex, assessmentMode),
    ];
  });

  let inserted = false;
  const result: SceneOutline[] = [];
  for (const outline of outlines) {
    if (isStudentKnowledgeScene(outline)) {
      if (!inserted) {
        result.push(...normalizedStudent);
        inserted = true;
      }
      continue;
    }
    result.push(outline);
  }
  return result.map((outline, index) => ({ ...outline, order: index }));
}
