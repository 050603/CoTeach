/** Shared, browser-safe contract for the external teaching resource package. */
export const RESOURCE_PACKAGE_STAGE_KEYS = ["launch", "ai-learning", "make", "showcase", "reflection"] as const;
export type ResourcePackageStageKey = typeof RESOURCE_PACKAGE_STAGE_KEYS[number];
export type ResourcePackageStageMode = "configurable" | "explicit" | "default";
export const RESOURCE_PACKAGE_STAGE_LABELS: Record<ResourcePackageStageKey, string> = {
  launch: "项目启动", "ai-learning": "知识讲授", make: "项目实践", showcase: "成果展示", reflection: "反思评价",
};
export type ResourcePackageRole = "knowledge" | "lessonPlan" | "launchPresentation";
export type ResourcePackageDocumentFormat = "markdown" | "docx" | "pptx" | "pdf";
export type ResourcePackageFile = { id: string; fileName: string; url: string; sha256?: string; format?: ResourcePackageDocumentFormat };
export type ResourcePackageSource = { documentRole: ResourcePackageRole; locator: string; quote: string; archivePath?: string };
export type HandoffDocumentMetadata = {
  handoffFormatVersion: 1 | 2;
  name?: string;
  description?: string;
  projectId?: string;
  resourceType: "KNOWLEDGE" | "LESSON_PLAN";
  resourceVersion?: number;
  packageId?: string;
  presentationVersion?: number;
};
export type ResourcePackageHandoffMetadata = {
  handoffFormatVersion: 1 | 2;
  name?: string;
  description?: string;
  rootPath?: string;
  projectId?: string;
  packageId?: string;
  presentationVersion?: number;
  documents: { knowledge: HandoffDocumentMetadata; lessonPlan: HandoffDocumentMetadata };
};
export type ResourcePackageEvaluationRubric = {
  scoringMode?: "teacher-final" | "legacy-weighted";
  id: string; version: number; dimensions: { id: string; name: string; weight: number; description: string }[];
  sourceWeights: { teacher: number; ai: number }; confirmedAt?: string;
};
export type ResourcePackageReflectionQuestionSet = { id: string; version: number; questions: { id: string; prompt: string; required: boolean }[] };
export type ResourcePackageDeliverable = { id: string; name: string; format: string; requirements: string; required: boolean };
export type ResourcePackageShowcasePlan = {
  /** Number of students the lesson plan asks the teacher to select for live reporting. */
  presenterCount?: number;
  /** Per-student live reporting time, excluding discussion and hand-off time. */
  presentationSec?: number;
  discussionSec?: number;
  transitionSec?: number;
};
export type ResourcePackageConflict = { id: string; kind: "organization" | "evaluation" | "presentation"; summary: string; reason: string; suggestion: string; evidence: ResourcePackageSource[] };
export type ResourcePackageStage = {
  key: ResourcePackageStageKey;
  /** Configurable plans always retain five slots; this controls classroom availability. */
  enabled?: boolean;
  title: string;
  durationMin: number | null;
  requirements: string;
  outputs: string;
  teacherActions: string;
  aiActions: string;
  checkpoints?: string[];
  observationPoints?: string[];
};
export type TeacherLectureSection = {
  title: string;
  /** Nominal classroom minutes. Null lets generation allocate the remaining time. */
  durationMin: number | null;
  knowledgePointIds?: string[];
};
export type ResourcePackageKnowledge = { id?: string; name: string; description: string; subPoints: string[]; source?: ResourcePackageSource;
  evidenceStatus?: "SUPPORTED" | "PARTIAL" | "UNSUPPORTED"; evidenceGap?: string; taskAssociation?: string; sources?: string[];
  children?: { id: string; name: string; description: string; taskAssociation?: string; sources?: string[]; source?: ResourcePackageSource }[] };
export type ResourcePackagePlanningIssue = {
  id: string;
  kind: "duration" | "organization" | "evidence" | "metadata";
  severity: "info" | "warning";
  requiresAcknowledgement: boolean;
  summary: string;
  detail: string;
  suggestion: string;
  evidence: ResourcePackageSource[];
};
export type ResourcePackageTeachingPeriod = {
  title: string;
  /** A source activity is matched only when it clearly belongs to an existing classroom stage. */
  stageKey?: ResourcePackageStageKey;
  startMinute: number | null;
  endMinute: number | null;
  teacherActions: string;
  studentActions: string;
  aiActions: string;
  resources: string;
  designIntent: string;
  source?: ResourcePackageSource;
};
export type ResourcePackageDraft = {
  courseName: string;
  subject: string;
  grade: string;
  drivingQuestion: string;
  projectTask?: string;
  learningObjectives: string[];
  expectedOutcome: string;
  learnerContext: string;
  teachingScope?: string;
  textbookReference?: string;
  teachingContent?: string;
  teachingSchedule?: ResourcePackageTeachingPeriod[];
  lectureSections?: TeacherLectureSection[];
  /** New imports retain five configurable slots; explicit is the legacy subset format. */
  stageMode?: ResourcePackageStageMode;
  lessonCount: number | null;
  minutesPerLesson: number | null;
  totalMinutes: number | null;
  knowledgePoints: ResourcePackageKnowledge[];
  stages: ResourcePackageStage[];
  evaluationCriteria: string;
  reflectionQuestions: string[];
  parsingVersion?: 2;
  evaluationRubric?: ResourcePackageEvaluationRubric;
  reflectionQuestionSet?: ResourcePackageReflectionQuestionSet;
  finalDeliverables?: ResourcePackageDeliverable[];
  sourceEvidence?: Record<string, ResourcePackageSource[]>;
  originalEvaluationSources?: string;
  preClassPreparation?: string[];
  organizationRequirements?: string[];
  aiUsagePolicy?: string;
  teachingHighlights?: string[];
  teachingDifficulties?: string[];
  facilitatorReference?: string[];
  showcasePlan?: ResourcePackageShowcasePlan;
  knowledgeEvidenceSummary?: { overallStatus: "SUPPORTED" | "PARTIAL" | "UNSUPPORTED"; gaps: string[] };
};
/** Teacher-only authoring metadata. Never send this field in student snapshots. */
export type CourseResourcePackage = {
  schemaVersion: 1 | 2;
  id: string;
  revision: number;
  source: ResourcePackageFile;
  documents: Partial<Record<ResourcePackageRole, ResourcePackageFile>>;
  draft: ResourcePackageDraft;
  launchResourceId?: string;
  confirmedAt?: string;
  confirmedBy?: string;
  conflicts?: ResourcePackageConflict[];
  conflictVersion?: string;
  adaptation?: { sourceRevision: number; conflictVersion: string; authorizedBy: string; authorizedAt: string; draftSignature: string; changes: string[] };
  classroomPresentation?: ResourcePackageFile;
  handoff?: ResourcePackageHandoffMetadata;
  planningIssues?: ResourcePackagePlanningIssue[];
  planningIssueVersion?: string;
  planningAcknowledgement?: { sourceRevision: number; issueVersion: string; issueIds: string[]; acknowledgedBy: string; acknowledgedAt: string };
};
/** Teaching requirements safe to project into a student's classroom. */
export type CourseStagePlan = {
  schemaVersion: 1 | 2;
  source: "resource-package" | "collaborative-preparation" | "teacher-input";
  stageMode?: ResourcePackageStageMode;
  drivingQuestion?: string;
  projectTask?: string;
  totalMinutes: number;
  lessonCount: number | null;
  minutesPerLesson: number | null;
  stages: ResourcePackageStage[];
  lectureSections?: TeacherLectureSection[];
  evaluationCriteria: string;
  reflectionQuestions: string[];
  evaluationRubric?: ResourcePackageEvaluationRubric;
  reflectionQuestionSet?: ResourcePackageReflectionQuestionSet;
  finalDeliverables?: ResourcePackageDeliverable[];
  aiUsagePolicy?: string;
  showcasePlan?: ResourcePackageShowcasePlan;
};
export type ResourcePackageJobSnapshot = {
  id: string;
  status: string;
  step?: string;
  message: string;
  error?: string | null;
  progress: number;
  candidates?: Partial<Record<ResourcePackageRole, string[]>>;
  package?: CourseResourcePackage | null;
};

export type ResourcePackageDraftIssueSection = "overview" | "schedule" | "knowledge" | "stages" | "assessment";
export type ResourcePackageDraftIssue = {
  id: string;
  section: ResourcePackageDraftIssueSection;
  message: string;
};

export function emptyResourcePackageDraft(): ResourcePackageDraft {
  return {
    courseName: "", subject: "", grade: "", drivingQuestion: "", learningObjectives: [],
    expectedOutcome: "", learnerContext: "", lessonCount: null, minutesPerLesson: null, totalMinutes: null,
    stageMode: "default", knowledgePoints: [], stages: RESOURCE_PACKAGE_STAGE_KEYS.map((key) => ({ key, title: RESOURCE_PACKAGE_STAGE_LABELS[key],
      durationMin: null, requirements: "", outputs: "", teacherActions: "", aiActions: "" })),
    evaluationCriteria: "", reflectionQuestions: [],
  };
}

export function isConfigurableResourcePackageStagePlan(plan: { stageMode?: ResourcePackageStageMode } | undefined): boolean {
  return plan?.stageMode === "configurable";
}

/** Knowledge teaching is mandatory in configurable plans; other slots are opt-in. */
export function getEnabledResourcePackageStages(plan: Pick<CourseStagePlan, "stageMode" | "stages">): ResourcePackageStage[] {
  return isConfigurableResourcePackageStagePlan(plan)
    ? plan.stages.filter((stage) => stage.key === "ai-learning" || stage.enabled === true)
    : plan.stages;
}

export function lectureSectionGroupId(index: number): string {
  return `teacher-lecture-section-${index + 1}`;
}

export function lectureSectionTimingIssue(sections: TeacherLectureSection[] | undefined, lectureMinutes: number | null | undefined): string | undefined {
  if (sections === undefined) return;
  if (!Array.isArray(sections) || !sections.length || sections.some((section) => !section
    || typeof section.title !== "string" || !section.title.trim()
    || (section.durationMin !== null && (!Number.isInteger(section.durationMin) || section.durationMin <= 0))
    || (section.knowledgePointIds !== undefined && (!Array.isArray(section.knowledgePointIds)
      || section.knowledgePointIds.some((id) => typeof id !== "string" || !id.trim()))))) {
    return "讲授分段须有明确主题，指定时长须为正整数分钟。";
  }
  if (new Set(sections.map((section) => section.title.trim())).size !== sections.length) return "讲授分段主题不能重复。";
  if (!lectureMinutes) return "请确认知识讲授总时长，再分配各讲授分段。";
  const specifiedMinutes = sections.reduce((sum, section) => sum + (section.durationMin ?? 0), 0);
  const unspecifiedCount = sections.filter((section) => section.durationMin === null).length;
  if (unspecifiedCount ? specifiedMinutes + unspecifiedCount > lectureMinutes : specifiedMinutes !== lectureMinutes) {
    return `讲授分段须共同安排在知识讲授的 ${lectureMinutes} 分钟内，请核对各段分钟数和待分配时间。`;
  }
}

/** The timing contract is shared by package confirmation, generation and classroom scheduling. */
export function resourcePackageStageTimingIssues(plan: Pick<CourseStagePlan, "stageMode" | "stages" | "lectureSections"> & { totalMinutes: number | null }): ResourcePackageDraftIssue[] {
  const issues: ResourcePackageDraftIssue[] = [];
  const add = (id: string, message: string) => issues.push({ id, section: "stages" as const, message });
  const lectureSectionIssue = lectureSectionTimingIssue(plan.lectureSections, plan.stages.find((stage) => stage.key === "ai-learning")?.durationMin);
  if (lectureSectionIssue) add("lecture-section-timing", lectureSectionIssue);
  if (isConfigurableResourcePackageStagePlan(plan)) {
    if (plan.stages.length !== RESOURCE_PACKAGE_STAGE_KEYS.length
      || RESOURCE_PACKAGE_STAGE_KEYS.some((key, index) => plan.stages[index]?.key !== key)) {
      add("stage-structure", "教学配置须保留项目启动、知识讲授、项目实践、成果展示、反思评价五个阶段，并保持原有顺序。");
    }
    const aiStage = plan.stages.find((stage) => stage.key === "ai-learning");
    if (aiStage?.enabled === false) add("ai-stage-required", "知识讲授阶段必须开启。");
    if (aiStage && aiStage.durationMin !== null && (!Number.isInteger(aiStage.durationMin) || aiStage.durationMin < 0
      || (plan.totalMinutes !== null && aiStage.durationMin > plan.totalMinutes))) {
      add("ai-stage-duration", "知识讲授时长须为不超过课程总分钟数的非负整数；未明确时可留空，由系统规划。");
    }
    return issues;
  }
  const explicit = plan.stageMode === "explicit";
  if (explicit) {
    if (!plan.stages.length || plan.stages.length > RESOURCE_PACKAGE_STAGE_KEYS.length
      || plan.stages.some((stage) => !RESOURCE_PACKAGE_STAGE_KEYS.includes(stage.key))
      || new Set(plan.stages.map((stage) => stage.key)).size !== plan.stages.length) {
      add("stage-structure", "教学安排须从项目启动、知识讲授、项目实践、成果展示、反思评价中选择实际涉及的阶段，每个阶段只能出现一次。");
    }
  } else if (plan.stages.length !== RESOURCE_PACKAGE_STAGE_KEYS.length
    || RESOURCE_PACKAGE_STAGE_KEYS.some((key) => plan.stages.filter((stage) => stage.key === key).length !== 1)) {
    add("stage-structure", "教案必须包含完整的五阶段安排。");
  }
  if (plan.stages.some((stage) => !Number.isInteger(stage.durationMin) || (stage.durationMin ?? 0) <= 0)) {
    add("stage-durations", explicit ? "请填写各教学阶段的正整数分钟数。" : "请填写五个阶段的正整数分钟数。");
  } else if (plan.stages.reduce((sum, stage) => sum + (stage.durationMin ?? 0), 0) !== plan.totalMinutes) {
    add("stage-duration-total", explicit ? "教学阶段时长之和必须等于课程总分钟数，请修正教案时间。" : "五阶段时长之和必须等于课程总分钟数，请修正教案时间。");
  }
  return issues;
}

export function resourcePackageDraftIssues(draft: ResourcePackageDraft): ResourcePackageDraftIssue[] {
  const issues: ResourcePackageDraftIssue[] = [];
  const add = (id: string, section: ResourcePackageDraftIssueSection, message: string) => issues.push({ id, section, message });
  const validateOptionalStageMaterials = !isConfigurableResourcePackageStagePlan(draft);
  if (!draft.courseName.trim()) add("course-name", "overview", "请补充课程名称。");
  if (!draft.grade.trim()) add("grade", "overview", "请补充教学对象 / 学段。");
  if ((!draft.stageMode || draft.stageMode === "default") && !draft.drivingQuestion.trim()) add("driving-question", "overview", "请补充项目学习驱动问题。");
  if (!draft.learningObjectives.some((item) => item.trim())) add("learning-objectives", "overview", "请补充学习目标。");
  if ((!draft.stageMode || draft.stageMode === "default") && !draft.expectedOutcome.trim()) add("expected-outcome", "overview", "请补充项目成果要求。");
  if (!draft.knowledgePoints.length || draft.knowledgePoints.some((item) => !item.name.trim())) add("knowledge-points", "knowledge", "请补充课程必须覆盖的知识点。");
  if (validateOptionalStageMaterials && draft.finalDeliverables?.some((item) => !item.name?.trim() || !item.requirements?.trim() || !item.format?.trim())) add("final-deliverables", "assessment", "请填写每项最终交付物的名称、格式与具体要求。");
  if (validateOptionalStageMaterials && draft.reflectionQuestionSet?.questions.some((item) => !item.id.trim() || !item.prompt.trim())) add("reflection-questions", "assessment", "请补充完整的反思题目。");
  if (validateOptionalStageMaterials && draft.reflectionQuestionSet && new Set(draft.reflectionQuestionSet.questions.map((item) => item.id)).size !== draft.reflectionQuestionSet.questions.length) add("reflection-question-ids", "assessment", "反思题标识重复，请重新添加重复题目。");
  if (validateOptionalStageMaterials && draft.evaluationRubric && new Set(draft.evaluationRubric.dimensions.map((item) => item.id)).size !== draft.evaluationRubric.dimensions.length) add("evaluation-dimension-ids", "assessment", "评价维度标识重复，请重新添加重复维度。");
  if (validateOptionalStageMaterials && draft.evaluationRubric) {
    const rubric = draft.evaluationRubric;
    if (rubric.dimensions.some((item) => !item.name.trim() || !Number.isFinite(item.weight) || item.weight <= 0)
      || Math.abs(rubric.dimensions.reduce((sum, item) => sum + item.weight, 0) - 100) > 0.01) add("evaluation-dimension-weights", "assessment", "评价维度权重之和必须为100%。");
    if (rubric.scoringMode !== "teacher-final" && ([rubric.sourceWeights.teacher, rubric.sourceWeights.ai].some((weight) => !Number.isFinite(weight) || weight < 0)
      || Math.abs(rubric.sourceWeights.teacher + rubric.sourceWeights.ai - 100) > 0.01)) add("evaluation-source-weights", "assessment", "教师和AI评价来源权重之和必须为100%。");
  }
  if (!Number.isInteger(draft.totalMinutes) || (draft.totalMinutes ?? 0) <= 0) add("total-minutes", "schedule", "请填写有效的课程总分钟数。");
  issues.push(...resourcePackageStageTimingIssues(draft));
  if (draft.stageMode === "explicit" && draft.teachingSchedule?.length) {
    const completedKeys = new Set<ResourcePackageStageKey>();
    let previousKey: ResourcePackageStageKey | undefined;
    draft.teachingSchedule.forEach((period, index) => {
      if (!period.stageKey || !RESOURCE_PACKAGE_STAGE_KEYS.includes(period.stageKey)) {
        add(`unsupported-stage-${index}`, "stages", `教案环节“${period.title}”无法匹配现有教学阶段。请调整原教案，使用项目启动、知识讲授、项目实践、成果展示或反思评价后重新上传。`);
        return;
      }
      if (period.stageKey !== previousKey && completedKeys.has(period.stageKey)) {
        add(`repeated-stage-${index}`, "stages", `教案中的“${period.title}”与前文同类阶段穿插，无法在保留原顺序的同时合并。请调整原教案后重新上传。`);
      }
      if (previousKey && previousKey !== period.stageKey) completedKeys.add(previousKey);
      previousKey = period.stageKey;
    });
  }
  if (draft.lessonCount !== null && (!Number.isInteger(draft.lessonCount) || draft.lessonCount <= 0)) add("lesson-count", "schedule", "课次数必须为正整数。");
  if (draft.minutesPerLesson !== null && (!Number.isInteger(draft.minutesPerLesson) || draft.minutesPerLesson <= 0)) add("minutes-per-lesson", "schedule", "每课次分钟数必须为正整数。");
  if (draft.lessonCount && draft.minutesPerLesson && draft.lessonCount * draft.minutesPerLesson !== draft.totalMinutes) add("lesson-duration-total", "schedule", "课次数乘以每课次分钟数必须等于课程总分钟数。");
  return issues;
}

export function resourcePackageDraftErrors(draft: ResourcePackageDraft): string[] {
  return resourcePackageDraftIssues(draft).map((issue) => issue.message);
}

export function stagePlanFromResourcePackage(draft: ResourcePackageDraft): CourseStagePlan {
  const errors = resourcePackageDraftErrors(draft);
  if (errors.length) throw new Error(errors.join("\n"));
  return { schemaVersion: draft.parsingVersion === 2 ? 2 : 1, source: "resource-package", stageMode: draft.stageMode, drivingQuestion: draft.drivingQuestion, projectTask: draft.projectTask, totalMinutes: draft.totalMinutes!,
    lessonCount: draft.lessonCount, minutesPerLesson: draft.minutesPerLesson,
    stages: draft.stages.map((stage) => draft.parsingVersion === 2 ? { ...stage } : ({ ...stage,
      requirements: adaptPersonalProjectText(stage.requirements), outputs: adaptPersonalProjectText(stage.outputs),
      teacherActions: adaptPersonalProjectText(stage.teacherActions), aiActions: adaptPersonalProjectText(stage.aiActions),
    })), ...(draft.lectureSections ? { lectureSections: draft.lectureSections.map((section) => ({ ...section })) } : {}),
    evaluationCriteria: draft.parsingVersion === 2 ? draft.evaluationCriteria : adaptPersonalProjectText(draft.evaluationCriteria),
    reflectionQuestions: draft.reflectionQuestionSet?.questions.map((question) => question.prompt) ?? draft.reflectionQuestions.map(adaptPersonalProjectText),
    evaluationRubric: draft.evaluationRubric, reflectionQuestionSet: draft.reflectionQuestionSet, finalDeliverables: draft.finalDeliverables,
    aiUsagePolicy: draft.aiUsagePolicy, showcasePlan: draft.showcasePlan ?? inferResourcePackageShowcasePlan(draft.stages.find((stage) => stage.key === "showcase")) };
}

const CHINESE_NUMERALS: Record<string, number> = { "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };

function packageNumber(value: string): number | undefined {
  if (/^\d+$/.test(value)) return Number(value);
  if (value === "十") return 10;
  if (value.startsWith("十")) return 10 + (CHINESE_NUMERALS[value.slice(1)] ?? 0);
  if (value.endsWith("十")) return (CHINESE_NUMERALS[value.slice(0, -1)] ?? 0) * 10;
  const tens = value.match(/^([一二两三四五六七八九])十([一二两三四五六七八九])$/);
  if (tens) return (CHINESE_NUMERALS[tens[1]] ?? 0) * 10 + (CHINESE_NUMERALS[tens[2]] ?? 0);
  return CHINESE_NUMERALS[value];
}

function durationSeconds(text: string, expressions: RegExp[], maximum: number): number | undefined {
  for (const expression of expressions) {
    const match = text.match(expression);
    if (!match) continue;
    const amount = Number(match[1]);
    const seconds = match[2] === "分钟" ? amount * 60 : amount;
    if (Number.isFinite(seconds) && seconds >= 0 && seconds <= maximum) return seconds;
  }
  return undefined;
}

/** Extract only explicit fourth-stage logistics; absent values stay absent instead of being invented. */
export function inferResourcePackageShowcasePlan(stage?: ResourcePackageStage): ResourcePackageShowcasePlan | undefined {
  if (!stage) return undefined;
  const text = [stage.requirements, stage.teacherActions, stage.aiActions, stage.outputs].filter(Boolean).join("\n");
  const countMatch = text.match(/(?:随机)?(?:抽取|选取|选择|邀请|安排|点名|推荐)\s*(?:约)?\s*([\d一二两三四五六七八九十]+)\s*(?:名|位|个)\s*(?:学生|同学|代表|个人|作品|小组)/)
    ?? text.match(/([\d一二两三四五六七八九十]+)\s*(?:名|位)\s*(?:学生|同学|代表).{0,12}(?:展示|汇报|陈述)/);
  const presenterCount = countMatch ? packageNumber(countMatch[1]) : undefined;
  const presentationSec = durationSeconds(text, [
    /(?:每(?:名|位)?(?:学生|同学|人|组)|每人|每组).{0,12}?(?:展示|汇报|陈述|限时|用时|时长).{0,8}?(\d+)\s*(分钟|秒)/,
    /(?:展示|汇报|陈述)(?:时长|时间)?\s*(?:为|控制在|不超过|约|共|：|:)?\s*(\d+)\s*(分钟|秒)/,
  ], 3600);
  const discussionSec = durationSeconds(text, [/(?:提问|问答|答疑|讨论|交流|点评)(?:时长|时间)?\s*(?:为|控制在|不超过|约|共|：|:)?\s*(\d+)\s*(分钟|秒)/], 1800);
  const transitionSec = durationSeconds(text, [/(?:衔接|换场|切换)(?:时长|时间)?\s*(?:为|控制在|不超过|约|共|：|:)?\s*(\d+)\s*(分钟|秒)/], 600);
  const plan = {
    ...(presenterCount && presenterCount <= 500 ? { presenterCount } : {}),
    ...(presentationSec === undefined ? {} : { presentationSec }),
    ...(discussionSec === undefined ? {} : { discussionSec }),
    ...(transitionSec === undefined ? {} : { transitionSec }),
  };
  return Object.keys(plan).length ? plan : undefined;
}

/** Upstream sample group logistics are never instructions to create real teams. */
export function adaptPersonalProjectText(text: string): string {
  return text
    .replace(/(?:将(?:全班|学生))?分成\s*[\d一二三四五六七八九十]+\s*(?:个)?(?:小)?组/g, '每位学生建立个人 AI 协作空间')
    .replace(/(?:建议)?每组(?:约)?\s*[\d一二三四五六七八九十]+(?:\s*[-—～~至]\s*[\d一二三四五六七八九十]+)?\s*(?:名)?(?:学生|人)|[\d一二三四五六七八九十]+(?:\s*[-—～~至]\s*[\d一二三四五六七八九十]+)?\s*人一组/g, '每位学生与自己的 AI 伙伴协作')
    .replace(/共\s*\d+\s*组/g, '每人一个 AI 协作空间')
    .replace(/(?:每组必须)?全员上台(?:或指定代表配合讲解)?/g, '学生独立展示并说明 AI 协作过程')
    .replace(/记录组员姓名及联系方式/g, '明确个人任务与 AI 伙伴职责')
    .replace(/组建小组|小组组建|完成分组/g, '建立个人 AI 协作空间')
    .replace(/分组过程中的冷场或冲突/g, '个人任务理解与 AI 协作中的困难')
    .replace(/小组共同讨论|小组内部讨论|小组讨论|分组讨论/g, '学生与 AI 伙伴讨论，由学生作出决定')
    .replace(/其他组/g, '其他学生').replace(/各小组|每个小组|各组|每组|全组/g, '每位学生')
    .replace(/(AI\s*虚拟小组)|本组|小组/g, (_match, preserved: string | undefined) => preserved ?? '个人与 AI 伙伴')
    .replace(/组员姓名|组员/g, 'AI 伙伴');
}
