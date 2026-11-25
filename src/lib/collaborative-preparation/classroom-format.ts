import type { PreparationPlan, PreparationQuestion } from "./types";

export const PREPARATION_CLASSROOM_FORMAT = "学生一人一组，全程使用电脑，与 AI 伙伴协作并提交个人成果。";

// Match explicit logistics in activities and choices. Names and definitions of
// teaching methods are outside this check, as are descriptions of cases to study.
const unsupportedActivities = [
  /全班同步(?:开展|进行|做)?短实验|换站|轮站|站点轮换|轮换(?:实验|操作)站/gu,
  /(?:真人|线下)分组|(?:[二两三四五六七八九十][一二三四五六七八九十]*|[2-9]|\d{2,})\s*人一组/gu,
  /每(?:个小)?组\s*(?:[二两三四五六七八九十]|[2-9]|\d{2,})\s*(?:名)?(?:人|学生)|(?:选出|选取|推选|指定)(?:一名)?(?:小组|组)代表/gu,
  /(?:将|把)(?:全班|学生)分(?:为|成).{1,8}(?:个|支)(?:真人|学生)?小组/gu,
  /(?:小组|组内)(?:共同|一起)(?:完成|制作|提交|整理)|(?:小组|组内|分组)(?:讨论|对照观察|共写|汇报)|(?:向|与|和)其他小组(?:交流|分享|说明|展示)/gu,
  /离座(?:操作|实验)|离开(?:电脑|座位)|(?:领取|分发)(?:实验)?器材|(?:前往|到)(?:实验台|实验站|各站)|(?:开展|进行|完成|做)(?:一项)?实物实验/gu,
  /(?:打开|进入|使用|登录)(?:平台(?:内置)?的?)?(?:虚拟实验室|在线实验台|仿真实验平台)/gu,
];
const commentaryOnActivity = /(?:不(?:能|要|再|必|用|做|组织|安排|采用|要求|开展|考虑|建议)|无需|避免|取消|省去|放弃|停用|课前(?:录制|拍摄|准备)|观察|观看|阅读|介绍|比较|对比|分析|辨析|讨论|回顾|讲解|说明|描述|解释|展示|呈现).{0,18}$/u;
const negatedActivityList = /^(?:本课|课堂|本阶段)?(?:不安排|不组织|不采用|禁止|无需)[^、]*、/u;
const resumesActivity = /(?:但|而是|改为|改成|转而|仍然|然后|之后|再让|可以)/u;
const activityRuledOut = /^.{0,24}?(?:不(?:适合|支持|采用|纳入|安排|可行)|改为|改成|替换为|调整为)/u;
const groupingQuestion = /(?:这[节门]课|本课|课堂|班级|全班|学生).{0,10}(?:怎么|怎样|如何)分组|(?:选择|确定|采用|哪种|什么|哪一种).{0,12}(?:小组(?:的)?组织形式|学生分组方式|班级分组方案)|^(?:小组组织形式|班级分组方式|分组方式)[？?：:\s]*$/u;
const projectWorkspaceAction = /(?:在|打开|进入|回到|使用)(?:自己的|电脑端?的?|本平台的|学生端的)?(?:个人(?:项目)?空间|个人文档|项目空间|(?:文档|代码)工作[台区]).{0,12}?(?:写|填|记|编辑|修改|保存|上传|提交|运行|制作)/gu;
const laterProjectActivity = /(?:随后|稍后|后续|接下来|项目实践时|项目实践阶段|进入项目实践后|第三阶段|提前项目).{0,14}$/u;

function hasActivity(value: string, patterns: readonly RegExp[], allowedContext?: RegExp): boolean {
  return value.split(/[，,。；;！!？?\n]/u).some((clause) =>
    patterns.some((pattern) => [...clause.matchAll(pattern)].some((match) => {
      const context = clause.slice(0, match.index);
      const after = clause.slice(match.index + match[0].length);
      const excluded = /(?:不|未)$/u.test(context)
        || negatedActivityList.test(context) && !resumesActivity.test(context);
      return !excluded && !commentaryOnActivity.test(context)
        && !allowedContext?.test(context) && !activityRuledOut.test(after);
    })),
  );
}

export function needsClassroomAdaptation(value: string): boolean {
  return hasActivity(value, unsupportedActivities);
}

function needsActivityAdaptation(path: string, value: string): boolean {
  if (needsClassroomAdaptation(value)) return true;
  const outsideProjectStage = path.startsWith("stagePlan.stages.") && !path.startsWith("stagePlan.stages.make.");
  return outsideProjectStage && hasActivity(value, [projectWorkspaceAction], laterProjectActivity);
}

export function usablePreparationQuestion(question: PreparationQuestion | null): PreparationQuestion | null {
  if (!question || groupingQuestion.test(question.prompt) || needsClassroomAdaptation(question.prompt)
    || (question.reason && needsClassroomAdaptation(question.reason))) return null;
  const options = question.options.filter(({ label, description }) => !needsClassroomAdaptation(label) && !needsClassroomAdaptation(description));
  return options.length >= 2 ? { ...question, options } : null;
}

type MapActivity = (path: string, text: string) => string;

function mapActivityFields<T extends object>(record: T, path: string, fields: readonly (keyof T & string)[], map: MapActivity): T {
  const mapped = fields.flatMap<[string, string | string[]]>((key) => {
    const value = record[key];
    const field = path ? `${path}.${key}` : key;
    if (typeof value === "string") return [[key, map(field, value)]];
    if (Array.isArray(value)) return [[key, value.map((text: string, index) => map(`${field}.${index}`, text))]];
    return [];
  });
  return { ...record, ...Object.fromEntries(mapped) };
}

function mapPreparationActivities(plan: Partial<PreparationPlan>, map: MapActivity): Partial<PreparationPlan> {
  const mapped = mapActivityFields(plan, "", ["teachingApproach", "teacherRequirements", "learningObjectives"], map);
  if (plan.knowledgePoints) mapped.knowledgePoints = plan.knowledgePoints.map((point, index) =>
    mapActivityFields(point, `knowledgePoints.${index}`, ["teachingApproach"], map));
  if (plan.stagePlan) {
    mapped.stagePlan = mapActivityFields(plan.stagePlan, "stagePlan", ["projectTask", "evaluationCriteria"], map);
    mapped.stagePlan.stages = plan.stagePlan.stages.map((stage) => mapActivityFields(stage, `stagePlan.stages.${stage.key}`,
      ["title", "requirements", "outputs", "teacherActions", "aiActions", "checkpoints", "observationPoints"], map));
    if (plan.stagePlan.finalDeliverables) mapped.stagePlan.finalDeliverables = plan.stagePlan.finalDeliverables.map((item, index) =>
      mapActivityFields(item, `stagePlan.finalDeliverables.${index}`, ["name", "format", "requirements"], map));
  }
  return mapped;
}

export function preparationClassroomConflicts(plan: Partial<PreparationPlan>): Record<string, string> {
  const conflicts: Record<string, string> = {};
  mapPreparationActivities(plan, (path, text) => {
    if (needsActivityAdaptation(path, text)) conflicts[path] = text;
    return text;
  });
  return conflicts;
}

export function replacePreparationActivities(plan: Partial<PreparationPlan>, replacements: Record<string, string>): Partial<PreparationPlan> {
  return mapPreparationActivities(plan, (path, text) => Object.hasOwn(replacements, path) && needsActivityAdaptation(path, text) ? replacements[path] : text);
}

export const PREPARATION_CLASSROOM_ADJUSTMENT = "这份草稿还有活动需要按平台的阶段调整。可以沿用已有教学目标，继续细化学生在哪里看材料、做判断和提交个人成果。";

function classroomFollowUp(experiment: boolean): PreparationQuestion {
  if (experiment) return {
    id: "screen-experiment",
    prompt: "这节课的实验适合怎样在电脑上呈现？",
    reason: "实验材料的呈现顺序决定学生先形成预测，还是先从现象中找规律。",
    options: [
      { id: "compare-results", label: "并排比较实验材料", description: "在课件上呈现几组实验的条件、现象或数据，让学生独立比较并写出依据。" },
      { id: "predict-then-observe", label: "先预测，再呈现实验结果", description: "先给出问题和实验条件，让学生各自写下预测，再逐步呈现结果，请学生用观察证据修正判断。" },
    ],
  };
  return {
    id: "personal-classroom-activity",
    prompt: "这节课要优先明确哪一项电脑端学习安排？",
    options: [
      { id: "learning-materials", label: "先明确学生要观察和判断什么", description: "确定课件要提供的材料及一个学生能独立回答的关键问题。" },
      { id: "personal-deliverable", label: "先明确学生要提交什么", description: "确定一个个人作品及可观察的完成标准，再倒推需要的知识与支持。" },
    ],
  };
}

export function projectPreparationDecision(input: {
  question: PreparationQuestion | null;
  plan: Partial<PreparationPlan>;
  readyToConfirm: boolean;
}) {
  const conflicts = Object.values(preparationClassroomConflicts(input.plan));
  const readyToConfirm = input.readyToConfirm && !conflicts.length;
  const question = usablePreparationQuestion(input.question);
  const needsFollowUp = !readyToConfirm && Boolean(input.question || conflicts.length);
  return {
    readyToConfirm,
    question: question ?? (needsFollowUp ? classroomFollowUp([
      ...conflicts,
      input.question?.prompt,
      ...(input.question?.options.flatMap(({ label, description }) => [label, description]) ?? []),
    ].some((value) => value?.includes("实验"))) : null),
  };
}
