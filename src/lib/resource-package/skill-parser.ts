import { ResourcePackageError, normalizePackageStructure, stablePackageId, type MarkdownResourceDocument, type MarkdownPackageParseResult } from "./parser";
import { emptyResourcePackageDraft, type ResourcePackageRole, type ResourcePackageSource, type ResourcePackageStageKey } from "./types";

const title = (line: string) => line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
const clean = (text: string) => text.replace(/<br\s*\/?\s*>/gi, "\n").replace(/\*\*(.*?)\*\*/g, "$1").trim();
const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((cell) => clean(cell.replace(/\\\|/g, "|")));
const numberedTitle = (value: string) => value.replace(/^(?:[一二三四五六七八九十百]+[、.．]|\d+(?:\.\d+)*[.、．]?\s*)\s*/, "");

function section(document: MarkdownResourceDocument, name: string) {
  const start = document.lines.findIndex((line) => title(line)?.[2] === name);
  if (start < 0) return [];
  const level = title(document.lines[start])![1].length;
  let end = document.lines.findIndex((line, index) => index > start && (title(line)?.[1].length ?? 99) <= level);
  if (end < 0) end = document.lines.length;
  return document.lines.slice(start + 1, end).map((text, offset) => ({ text, index: start + offset + 1 }));
}

function source(role: ResourcePackageRole, document: MarkdownResourceDocument, index: number, quote = document.lines[index]): ResourcePackageSource {
  return { documentRole: role, locator: `第${index + 1}行`, quote: quote.slice(0, 16000), archivePath: document.archivePath };
}

/** Read the exported lesson as data. SKILL.md is never an executable agent skill. */
export function parseSkillResourcePackageDraft(knowledge: MarkdownResourceDocument, lesson: MarkdownResourceDocument): MarkdownPackageParseResult {
  if (lesson.metadata.handoffFormatVersion !== 2 || knowledge.metadata.handoffFormatVersion !== 2) throw new ResourcePackageError("请使用新版教案交接包：SKILL.md 与知识点使用普通 Markdown，可附带 YAML name 和 description。", "HANDOFF_METADATA_INVALID", 422);
  const basics = section(lesson, "教学基本信息").filter(({ text }) => /^\s*\|/.test(text));
  const process = section(lesson, "教学过程设计").filter(({ text }) => /^\s*\|/.test(text));
  if (!basics.length) throw new ResourcePackageError("SKILL.md 缺少教学基本信息表。", "RESOURCE_PACKAGE_INVALID_LESSON_PLAN", 422);
  const draft = emptyResourcePackageDraft();
  draft.parsingVersion = 2;
  draft.sourceEvidence = {};
  const fact = (labels: string[], field?: string) => {
    const row = basics.find(({ text }) => labels.includes(cells(text)[0]));
    if (!row) return "";
    if (field) draft.sourceEvidence![field] = [source("lessonPlan", lesson, row.index)];
    return cells(row.text)[1] ?? "";
  };
  draft.courseName = fact(["授课主题"], "courseName") || lesson.lines.find((line) => /^#\s/.test(line))?.replace(/^#\s+/, "").trim() || fact(["课程名称"], "courseName");
  draft.subject = fact(["课程名称", "课程", "学科"], "subject");
  draft.grade = fact(["授课对象", "教学对象", "专业与年级", "年级"], "grade");
  draft.teachingScope = fact(["教学范围"], "teachingScope") || undefined;
  draft.textbookReference = fact(["教材依据"], "textbookReference") || undefined;
  draft.aiUsagePolicy = fact(["AI定位", "AI 定位", "AI使用原则"], "aiUsagePolicy");
  draft.drivingQuestion = fact(["驱动问题", "项目学习驱动问题"], "drivingQuestion");
  draft.projectTask = fact(["项目任务"], "projectTask") || undefined;
  draft.expectedOutcome = fact(["成果形式", "项目成果", "成果要求"], "expectedOutcome");
  const duration = fact(["教学时长", "授课时间", "课时安排"], "totalMinutes");
  draft.lessonCount = Number(duration.match(/(\d+)\s*(?:课时|课次|节课)/)?.[1]) || null;
  draft.minutesPerLesson = Number(duration.match(/每(?:课时|课次|节课)\s*(\d+)\s*分钟/)?.[1]) || null;
  draft.totalMinutes = Number(duration.match(/(?:共|总计|合计)\s*(\d+)\s*分钟/)?.[1]) || (draft.lessonCount && draft.minutesPerLesson ? draft.lessonCount * draft.minutesPerLesson : null);
  const prose = (heading: string, field: string) => {
    const rows = section(lesson, heading).filter(({ text }) => text.trim() && !title(text));
    if (rows.length) draft.sourceEvidence![field] = [...(draft.sourceEvidence![field] ?? []), ...rows.map(({ index }) => source("lessonPlan", lesson, index))];
    return rows.map(({ text }) => clean(text.replace(/^\s*(?:[-*+]\s+|\d+[.、]\s*)/, "")));
  };
  draft.learningObjectives = prose("教学目标", "learningObjectives");
  draft.learnerContext = prose("学情分析", "learnerContext").join("\n");
  draft.evaluationCriteria = ["评价安排", "教学评价", "评价标准"].flatMap((name) => prose(name, "evaluationCriteria")).join("\n");
  draft.reflectionQuestions = ["学生反思", "反思问题"].flatMap((name) => prose(name, "reflectionQuestions"));
  if (draft.reflectionQuestions.length) draft.reflectionQuestionSet = { id: stablePackageId("reflection", draft.courseName), version: 1,
    questions: draft.reflectionQuestions.map((prompt, index) => ({ id: stablePackageId("question", `${index}:${prompt}`), prompt, required: true })) };
  const dimensions = draft.evaluationCriteria.split("\n").flatMap((item) => {
    const match = item.match(/^(.+?)[（(](\d+(?:\.\d+)?)%[）)]\s*[：:]\s*(.+)$/);
    return match ? [{ id: stablePackageId("dimension", match[1]), name: match[1].trim(), weight: Number(match[2]), description: match[3].trim() }] : [];
  });
  if (dimensions.length) draft.evaluationRubric = { id: stablePackageId("rubric", draft.courseName), version: 1, dimensions, scoringMode: "teacher-final", sourceWeights: { teacher: 100, ai: 0 } };
  if (draft.expectedOutcome) draft.finalDeliverables = [{ id: stablePackageId("deliverable", draft.expectedOutcome), name: draft.expectedOutcome.split(/[；;]/)[0], format: /PPT|幻灯片/i.test(draft.expectedOutcome) ? "pptx" : /报告|教案|文档/.test(draft.expectedOutcome) ? "document" : "other", requirements: draft.expectedOutcome, required: true }];
  draft.teachingContent = prose("教学内容与重难点", "teachingContent").join("\n") || undefined;
  const emphasisTable = section(lesson, "教学重点与难点分析").filter(({ text }) => /^\s*\|/.test(text));
  for (const [field, label] of [["teachingHighlights", "教学重点"], ["teachingDifficulties", "教学难点"]] as const) {
    const explicit = prose(label, field);
    const rows = emphasisTable.filter(({ text }) => cells(text)[0] === label && cells(text)[1]);
    const inline = draft.teachingContent?.match(new RegExp(`${label}(?:为|是|[：:])\\s*([^。]+[。]?)`))?.[1];
    if (explicit.length) draft[field] = explicit;
    else if (rows.length) {
      draft[field] = rows.map(({ text }) => cells(text)[1]);
      draft.sourceEvidence[field] = rows.map(({ index }) => source("lessonPlan", lesson, index));
    } else if (inline) {
      draft[field] = [inline];
      draft.sourceEvidence[field] = draft.sourceEvidence.teachingContent;
    }
  }
  const headers = process.length ? cells(process[0].text) : [];
  draft.stageMode = "configurable";
  draft.stages = draft.stages.map((stage) => ({ ...stage, enabled: stage.key === "ai-learning" }));
  const column = (row: string[], labels: RegExp) => row[headers.findIndex((header) => labels.test(header))] ?? "";
  draft.teachingSchedule = process.slice(1).filter(({ text }) => !cells(text).every((cell) => /^:?-+:?$/.test(cell))).map(({ text, index }) => {
    const row = cells(text);
    const label = row[0];
    const range = label.match(/第?\s*(\d+)\s*[—–－\-~～至]\s*(\d+)\s*分钟/);
    return { stageKey: undefined as ResourcePackageStageKey | undefined, title: label, startMinute: range ? Number(range[1]) : null, endMinute: range ? Number(range[2]) : null,
      teacherActions: column(row, /教师活动/), studentActions: column(row, /学生活动/), aiActions: column(row, /AI\s*活动/i), resources: column(row, /资源支持/), designIntent: column(row, /设计意图/), source: source("lessonPlan", lesson, index) };
  });
  if (process.length && !draft.teachingSchedule.length) throw new ResourcePackageError("教学过程设计表没有活动内容。", "RESOURCE_PACKAGE_INVALID_LESSON_PLAN", 422);
  const durationsByStage = new Map<ResourcePackageStageKey, Array<number | null>>();
  for (const period of draft.teachingSchedule) {
    // Only explicit semantic matches enter the existing five-stage editor. A teacher
    // summary is retained in teachingSchedule, never relabelled as another activity.
    let key: ResourcePackageStageKey | undefined;
    if (/知识讲授|AI.*(?:讲授|讲师|学习)|跟随AI/i.test(period.title)) key = "ai-learning";
    else if (/实践|项目制作/.test(period.title)) key = "make";
    else if (/展示|汇报/.test(period.title)) key = "showcase";
    else if (/反思|评价/.test(period.title)) key = "reflection";
    else if (/导入|启动|框架梳理|学习过程梳理/.test(period.title)) key = "launch";
    if (!key) continue;
    period.stageKey = key;
    const stage = draft.stages.find((item) => item.key === key)!;
    stage.enabled = true;
    stage.title = period.title.replace(/^第?\s*\d+\s*[—–－\-~～至]\s*\d+\s*分钟[：:]?\s*/, "");
    const explicitMinutes = Number(period.title.match(/(\d+)\s*分钟/)?.[1]) || null;
    const minutes = period.startMinute !== null && period.endMinute !== null
      ? period.endMinute > period.startMinute ? period.endMinute - period.startMinute : null
      : explicitMinutes;
    const durations = [...(durationsByStage.get(key) ?? []), minutes];
    durationsByStage.set(key, durations);
    stage.durationMin = durations.every((value) => value !== null) ? durations.reduce<number>((sum, value) => sum + value!, 0) : null;
    stage.requirements = [stage.requirements, period.studentActions].filter(Boolean).join("\n");
    stage.teacherActions = [stage.teacherActions, period.teacherActions].filter(Boolean).join("\n");
    stage.aiActions = [stage.aiActions, period.aiActions].filter(Boolean).join("\n");
    draft.sourceEvidence[`stages.${key}`] = [...(draft.sourceEvidence[`stages.${key}`] ?? []), period.source!];
  }
  const groups = knowledge.lines.flatMap((line, index) => title(line)?.[1].length === 2 ? [index] : []);
  for (let position = 0; position < groups.length; position++) {
    const start = groups[position], end = groups[position + 1] ?? knowledge.lines.length;
    const name = numberedTitle(title(knowledge.lines[start])![2]);
    const id = stablePackageId("group", name);
    const childStarts = knowledge.lines.flatMap((line, index) => index > start && index < end && title(line)?.[1].length === 3 ? [index] : []);
    const descriptionEnd = childStarts[0] ?? end;
    const body = (from: number, to: number) => knowledge.lines.slice(from, to).filter((line) => line.trim()).join("\n").trim();
    const children = childStarts.map((childStart, childPosition) => {
      const childEnd = childStarts[childPosition + 1] ?? end;
      const childName = numberedTitle(title(knowledge.lines[childStart])![2]);
      return { id: stablePackageId("knowledge", `${id}:${childName}`), name: childName, description: body(childStart + 1, childEnd), source: source("knowledge", knowledge, childStart, body(childStart, childEnd)) };
    });
    draft.knowledgePoints.push({ id, name, description: body(start + 1, descriptionEnd), subPoints: children.map((child) => `${child.name}：${child.description}`), children, source: source("knowledge", knowledge, start, body(start, descriptionEnd)) });
  }
  if (!draft.knowledgePoints.length) throw new ResourcePackageError("references/知识点.md 未找到二级知识主题。", "RESOURCE_PACKAGE_INVALID_KNOWLEDGE", 422);
  const planningIssues: MarkdownPackageParseResult["planningIssues"] = [];
  const unmatched = draft.teachingSchedule.filter((period) => !period.stageKey);
  if (unmatched.length) planningIssues.push({ id: "source-teaching-schedule", kind: "duration", severity: "info", requiresAcknowledgement: false,
    summary: "已保留教案中的其他教学环节", detail: `以下环节未单独映射课堂阶段：${unmatched.map((period) => period.title).join("；")}。原始时段、活动与职责已完整保留；知识讲授仍按其自身安排生成。`, suggestion: "可在课程详情中调整项目启动、项目实践、成果展示和反思评价的开关与活动安排。", evidence: unmatched.map((period) => period.source!) });
  return { draft: normalizePackageStructure(draft), handoff: { handoffFormatVersion: 2, name: lesson.metadata.name, description: lesson.metadata.description,
    rootPath: lesson.archivePath?.slice(0, lesson.archivePath.lastIndexOf("/") + 1) ?? "", documents: { knowledge: knowledge.metadata, lessonPlan: lesson.metadata } }, planningIssues };
}
