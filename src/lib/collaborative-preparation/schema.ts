import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { lectureSectionTimingIssue, RESOURCE_PACKAGE_STAGE_KEYS } from "@/lib/resource-package/types";
import { courseGenerationSettingsSchema } from "@/lib/teacher/course-generation-draft";
import type { PreparationModelResult, PreparationPlan, PreparationQuestion, PreparationSessionSnapshot } from "./types";

const text = z.string().trim().min(1);
const strings = z.array(text);
const stageSchema = z.object({
  key: z.enum(RESOURCE_PACKAGE_STAGE_KEYS), title: text, durationMin: z.number().int().positive(),
  requirements: text, outputs: text, teacherActions: text, aiActions: z.string(),
  checkpoints: strings.optional(), observationPoints: strings.optional(),
});
const stagePlanSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]), source: z.literal("collaborative-preparation"),
  stageMode: z.enum(["default", "explicit"]).optional(),
  drivingQuestion: z.string().trim().optional(), projectTask: z.string().trim().optional(), totalMinutes: z.number().int().positive(),
  lessonCount: z.number().int().positive().nullable(), minutesPerLesson: z.number().int().positive().nullable(),
  stages: z.array(stageSchema).min(1).max(RESOURCE_PACKAGE_STAGE_KEYS.length),
  evaluationCriteria: z.string().trim().default(""), reflectionQuestions: strings.default([]),
  lectureSections: z.array(z.object({
    title: text, durationMin: z.number().int().positive().nullable(), knowledgePointIds: strings.optional(),
  })).min(1).optional(),
  finalDeliverables: z.array(z.object({ id: text, name: text, format: text, requirements: text, required: z.boolean() })).optional(),
  aiUsagePolicy: z.string().optional(),
  evaluationRubric: z.object({ id: text, version: z.number().int().positive(), dimensions: z.array(z.object({ id: text, name: text, weight: z.number().positive(), description: text })).min(1), sourceWeights: z.object({ teacher: z.number().nonnegative(), ai: z.number().nonnegative() }) }).optional(),
  reflectionQuestionSet: z.object({ id: text, version: z.number().int().positive(), questions: z.array(z.object({ id: text, prompt: text, required: z.boolean() })) }).optional(),
  showcasePlan: z.object({ presenterCount: z.number().int().positive().optional(), presentationSec: z.number().positive().optional(), discussionSec: z.number().nonnegative().optional(), transitionSec: z.number().nonnegative().optional() }).optional(),
});
const planFields = {
  courseName: text, subject: text, grade: text, totalMinutes: z.number().int().positive(), learnerContext: text,
  learningObjectives: strings.min(1),
  knowledgePoints: z.array(z.object({ id: text, name: text, depth: text, teachingApproach: text })).min(1),
  teachingApproach: text, teacherRequirements: strings,
  stagePlan: stagePlanSchema,
  teachingHighlights: strings.optional(), teachingDifficulties: strings.optional(),
};

function preparationTimeConflicts({ stagePlan, totalMinutes }: Partial<PreparationPlan>) {
  if (!stagePlan) return [];
  const conflicts: Array<{ path: string[]; message: string }> = [];
  const stageMinutes = stagePlan.stages.reduce((sum, stage) => sum + (stage.durationMin ?? 0), 0);
  if (stageMinutes !== stagePlan.totalMinutes) {
    conflicts.push({ path: ["stagePlan", "totalMinutes"], message: stagePlan.stageMode === "explicit"
      ? "所选阶段分钟数之和须等于课程总时长。" : "五阶段分钟数之和须等于课程总时长。" });
  }
  if (totalMinutes !== undefined && stagePlan.totalMinutes !== totalMinutes) {
    conflicts.push({ path: ["stagePlan"], message: "阶段计划总时长须与课程总时长一致。" });
  }
  if (stagePlan.lessonCount && stagePlan.minutesPerLesson && stagePlan.lessonCount * stagePlan.minutesPerLesson !== stagePlan.totalMinutes) {
    conflicts.push({ path: ["stagePlan", "lessonCount"], message: "课次数与每次时长须和总时长一致。" });
  }
  const lecture = stagePlan.stages.find(({ key }) => key === "ai-learning");
  const timingIssue = lectureSectionTimingIssue(stagePlan.lectureSections, lecture?.durationMin);
  if (timingIssue) conflicts.push({ path: ["stagePlan", "lectureSections"], message: timingIssue });
  return conflicts;
}

export const preparationPlanSchema = z.object(planFields).superRefine((value, ctx) => {
  const { stagePlan } = value;
  const issue = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const stageIssue = (field: string, message: string) => issue(["stagePlan", field], message);
  const explicit = stagePlan.stageMode === "explicit";
  const stageKeys = stagePlan.stages.map(({ key }) => key);
  const expectedKeys = explicit ? RESOURCE_PACKAGE_STAGE_KEYS.filter((key) => stageKeys.includes(key)) : RESOURCE_PACKAGE_STAGE_KEYS;
  if (stageKeys.length !== expectedKeys.length || expectedKeys.some((key, index) => stageKeys[index] !== key)) {
    stageIssue("stages", explicit ? "所选阶段须按课堂顺序排列，每个阶段只使用一次。" : "请按项目启动、知识讲授、项目实践、成果展示、反思评价排列五阶段。");
  }
  if (!stageKeys.includes("ai-learning")) stageIssue("stages", "教学安排须包含知识讲授。");
  for (const conflict of preparationTimeConflicts(value)) issue(conflict.path, conflict.message);
  if (!explicit && (!stagePlan.drivingQuestion || !stagePlan.projectTask)) stageIssue("projectTask", "请明确驱动问题与项目任务。");
  if (stageKeys.includes("reflection") && (!stagePlan.evaluationCriteria || !stagePlan.reflectionQuestions.length)) {
    stageIssue("evaluationCriteria", "请明确反思评价的标准和反思问题。");
  }
  if (stagePlan.evaluationRubric) {
    const { dimensions, sourceWeights } = stagePlan.evaluationRubric;
    if (Math.abs(dimensions.reduce((sum, d) => sum + d.weight, 0) - 100) > 0.01 || Math.abs(sourceWeights.teacher + sourceWeights.ai - 100) > 0.01) {
      stageIssue("evaluationRubric", "评价权重之和须为 100%。");
    }
  }
  const pointIds = new Set(value.knowledgePoints.map((point) => point.id));
  if (pointIds.size !== value.knowledgePoints.length) issue(["knowledgePoints"], "知识点标识不能重复。");
  const sectionPointIds = (stagePlan.lectureSections ?? []).flatMap(({ knowledgePointIds }) => knowledgePointIds ?? []);
  if (sectionPointIds.some((id) => !pointIds.has(id)) || new Set(sectionPointIds).size !== sectionPointIds.length) {
    stageIssue("lectureSections", "讲授分段只能引用方案中的知识点，同一个知识点只分配到一个主要讲授分段。");
  }
});
export const preparationDraftSchema = z.object(planFields).partial();
export const preparationQuestionSchema = z.object({ id: text, prompt: text, reason: z.string().optional(), options: z.array(z.object({ id: text, label: text, description: text })).min(2).max(4) }).superRefine((value, ctx) => {
  if (new Set(value.options.map((option) => option.id)).size !== value.options.length) ctx.addIssue({ code: "custom", path: ["options"], message: "选项标识不能重复。" });
});
export const preparationModelResultSchema = z.object({
  message: text, question: preparationQuestionSchema.nullable(), plan: preparationDraftSchema,
  fieldOrigins: z.record(z.string(), z.enum(["teacher-stated", "ai-proposed"])).default({}),
  readyToConfirm: z.boolean().default(false), suggestions: z.array(z.string()).default([]),
});
const legacyPreparationModelResultSchema = preparationModelResultSchema.extend({
  plan: preparationDraftSchema.omit({ teachingHighlights: true, teachingDifficulties: true }),
});
const fieldLabels: Record<string, string> = { courseName: "课程主题", subject: "学科", grade: "学段或年级", totalMinutes: "课程总分钟数", learnerContext: "学情", learningObjectives: "学习目标", knowledgePoints: "知识范围与深度", teachingApproach: "教学方式", teacherRequirements: "教师要求", stagePlan: "教学阶段与时间安排", teachingHighlights: "教学重点", teachingDifficulties: "教学难点" };
export function preparationMissingFields(plan: Partial<PreparationPlan>): string[] {
  const result = preparationPlanSchema.safeParse(plan);
  return result.success ? [] : [...new Set(result.error.issues.map((issue) => issue.code === "custom" ? issue.message : fieldLabels[String(issue.path[0])] ?? "课程方案") )];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function continuePreparationPlan(previous: Partial<PreparationPlan>, update: Record<string, unknown>) {
  const plan = { ...previous, ...update };
  if (update.stagePlan === null) delete plan.stagePlan;
  const stageUpdate = asRecord(update.stagePlan);
  if (!stageUpdate) return plan;

  const stagePlan = { ...previous.stagePlan, ...stageUpdate };
  if (stageUpdate.lectureSections === null) delete stagePlan.lectureSections;
  // A supplied list sets the order and membership. Within its retained rows,
  // an update only changes the fields actually present in the model reply.
  if (Array.isArray(stageUpdate.stages)) {
    const previousStages = new Map(previous.stagePlan?.stages.map((stage) => [stage.key as string, stage]));
    stagePlan.stages = stageUpdate.stages.map((row) => {
      const stage = asRecord(row);
      return stage && typeof stage.key === "string" ? { ...previousStages.get(stage.key), ...stage } : row;
    });
  }
  if (Array.isArray(stageUpdate.lectureSections)) {
    const previousSections = new Map(previous.stagePlan?.lectureSections?.map((section) => [section.title, section]));
    stagePlan.lectureSections = stageUpdate.lectureSections.map((row) => {
      const section = asRecord(row);
      return section && typeof section.title === "string" ? { ...previousSections.get(section.title.trim()), ...section } : row;
    });
  }
  return { ...plan, stagePlan };
}

function timingClarification(reason: string): PreparationQuestion {
  return {
    id: "confirm-preparation-timing", prompt: "课程和讲授各段的时间怎样协调？", reason,
    options: [
      { id: "keep-total", label: "以整课时长为准", description: "优先沿用整课时长，调整可分配时段。需要改动教师指定的分钟数时先提出可选方案。" },
      { id: "keep-parts", label: "以教师指定的各段为准", description: "保留已指定的各段分钟数，重新核算整课总时长及其他阶段安排。" },
    ],
  };
}

function teacherCanceledShowcase(message?: string): boolean {
  const choices = message?.match(/[^\n，,。；;！？!?]+[？?]?/gu)?.flatMap((part) => {
    if (/[？?]$/u.test(part.trim())) return [];
    const choice = /^(?:(?:补充|我选择|我决定)[：:]?\s*|请\s*|本节课\s*)*(取消|去掉|省略|不安排|不设|不保留|保留|恢复|不取消|重新安排)\s*(?:集中\s*)?(?:成果\s*)?展示(?:阶段|环节)?(?=$|\s|[（(])/u.exec(part.trim())?.[1];
    return choice ? [choice] : [];
  });
  const latestChoice = choices?.at(-1);
  return latestChoice !== undefined && ["取消", "去掉", "省略", "不安排", "不设", "不保留"].includes(latestChoice);
}

/** A model's readiness flag can never replace the executable plan contract. */
export function normalizePreparationResult(input: unknown, options?: {
  previous?: Pick<PreparationSessionSnapshot, "plan" | "fieldOrigins">;
  legacyReceipt?: boolean;
  teacherMessage?: string;
}): PreparationModelResult {
  const previous = options?.previous;
  // Some responses close plan after the response metadata. Recover only these
  // misplaced envelope fields before Zod strips them; explicit root values win.
  let normalized = input;
  const rawEnvelope = asRecord(input);
  const planUpdate = asRecord(rawEnvelope?.plan);
  if (rawEnvelope) {
    const envelope = { ...rawEnvelope };
    if (planUpdate) {
      for (const key of ["fieldOrigins", "readyToConfirm", "suggestions"] as const) {
        if (!Object.hasOwn(envelope, key) && Object.hasOwn(planUpdate, key)) envelope[key] = planUpdate[key];
      }
      if (previous) {
        envelope.plan = continuePreparationPlan(previous.plan, planUpdate);
        if (!Object.hasOwn(envelope, "question")) envelope.question = null;
      }
    }
    normalized = envelope;
  }
  // Earlier replies treated unrecognized priority fields as extra data. Their
  // normalized result must stay identical when matching a saved repair prompt.
  const schema = options?.legacyReceipt ? legacyPreparationModelResultSchema : preparationModelResultSchema;
  const parsed = schema.parse(normalized) as PreparationModelResult;
  const stageUpdate = asRecord(planUpdate?.stagePlan);
  const stagePlan = parsed.plan.stagePlan;
  const stagesWithoutShowcase = RESOURCE_PACKAGE_STAGE_KEYS.filter((key) => key !== "showcase");
  // Repair the omitted mode at the confirmation boundary. Existing accepted
  // drafts and their saved repair fingerprints still use the original plan.
  if (previous && !options?.legacyReceipt && parsed.readyToConfirm && !parsed.question
    && stageUpdate && !Object.hasOwn(stageUpdate, "stageMode") && Array.isArray(stageUpdate.stages)
    && stagePlan && isDeepStrictEqual(stagePlan.stages.map(({ key }) => key), stagesWithoutShowcase)
    && teacherCanceledShowcase(options?.teacherMessage)) {
    parsed.plan.stagePlan = { ...stagePlan, stageMode: "explicit" };
  }
  const timeConflicts = previous ? preparationTimeConflicts(parsed.plan) : [];
  const readyToConfirm = parsed.readyToConfirm && !timeConflicts.length && preparationMissingFields(parsed.plan).length === 0;
  const timeConflictReason = timeConflicts.map(({ message }) => message).join("");
  const clarification = !parsed.question && timeConflictReason ? timingClarification(timeConflictReason) : null;
  const question = parsed.question ?? clarification;
  if (!readyToConfirm && !question) throw new Error("备课回答缺少下一步问题，请重试本轮。");
  const fieldOrigins = Object.fromEntries(Object.entries(parsed.plan).map(([field, value]) => {
    const origin = !previous || (planUpdate && Object.hasOwn(planUpdate, field)) ? parsed.fieldOrigins[field] : undefined;
    const unchanged = previous && isDeepStrictEqual(previous.plan[field as keyof PreparationPlan], value);
    return [field, origin === "teacher-stated" ? origin
      : (unchanged ? previous.fieldOrigins[field] : origin) ?? "ai-proposed"];
  }));
  return { ...parsed, ...(clarification ? { message: timeConflictReason, question } : {}), fieldOrigins, readyToConfirm };
}
const selectionSchema = z.object({ revisionId: z.string().uuid(), primary: z.boolean(), sectionIds: z.array(z.string().uuid()).max(200) });
export const preparationMutationSchema = z.object({
  action: z.enum(["revise", "continue", "confirm", "retry", "regenerate"]).optional(), revision: z.number().int().nonnegative(), requestId: z.string().min(1).max(100),
  message: z.string().trim().max(12000).optional(), selectedOptionId: z.string().min(1).max(200).optional(),
  generationSettings: courseGenerationSettingsSchema.optional(),
  referenceIds: z.array(z.string().uuid()).max(3).optional(), textbookSelections: z.array(selectionSchema).max(5).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.textbookSelections?.length && (value.textbookSelections.filter((s) => s.primary).length !== 1 || new Set(value.textbookSelections.map((s) => s.revisionId)).size !== value.textbookSelections.length)) ctx.addIssue({ code: "custom", path: ["textbookSelections"], message: "请选择且只选择一本主教材，教材版本不能重复。" });
  if ((!value.action || value.action === "revise") && !value.message && !value.selectedOptionId) ctx.addIssue({ code: "custom", path: ["message"], message: "请描述需求或选择一个方案。" });
});
