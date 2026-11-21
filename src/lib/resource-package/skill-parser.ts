import { ResourcePackageError, normalizePackageStructure, stablePackageId, type MarkdownResourceDocument, type MarkdownPackageParseResult } from "./parser";
import { emptyResourcePackageDraft, lectureSectionTimingIssue, RESOURCE_PACKAGE_STAGE_LABELS, type ResourcePackageDraft, type ResourcePackageRole, type ResourcePackageSource, type ResourcePackageStageKey, type TeacherLectureSection } from "./types";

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
  const metadataLineCount = document.text.slice(0, document.text.length - document.body.length).split("\n").length - 1;
  return { documentRole: role, locator: `第${metadataLineCount + index + 1}行`, quote: quote.slice(0, 16000), archivePath: document.archivePath };
}

const DURATION = String.raw`(?:(?:\d+(?:\.\d+)?|一(?:个)?半|半|一|两|二)\s*(?:个\s*)?小时(?:\s*(?:半|\d+\s*(?:分钟|分)))?|\d+\s*分钟)`;
const RANGE = /(?<![\d.])(?:第\s*)?(\d+)\s*(?:分钟\s*)?[—–－\-~～至到]\s*(?:第\s*)?(\d+)\s*分钟/gu;
const PHASE_COLUMN = /^(?:教学阶段|阶段|教学环节|环节|阶段[／/]环节)(?:[（(].*[）)])?$/u;
const ACTIVITY_COLUMN = /^(?:教学安排|教学活动|教学内容|教学主题|活动|活动名称|活动主题|活动内容|讲授主题|知识点|主题)(?:[（(].*[）)])?$/u;
const TIMING_COLUMN = /^(?:时间|时间段|时段|时长|教学时长|教学时间|时间安排|时间分配|用时|持续时间|分钟数|时间[／/与]时长)(?:[（(].*[）)])?$/u;

function minutesFromDuration(value: string): number | null {
  const duration = value.trim().replace(/^约\s*/u, "");
  const hours = duration.match(/^(.+?)\s*小时(?:\s*(半|\d+\s*(?:分钟|分)))?$/u);
  let minutes: number;
  if (hours) {
    const amount = hours[1].replace(/[个\s]/gu, "");
    const commonAmounts: Record<string, number> = { 一: 1, 两: 2, 二: 2, 半: 0.5, 一半: 1.5 };
    minutes = (commonAmounts[amount] ?? Number(amount)) * 60
      + (hours[2] === "半" ? 30 : Number(hours[2]?.match(/^\d+/u)?.[0] ?? 0));
  } else {
    minutes = Number(duration.match(/^(\d+)\s*分钟$/u)?.[1]);
  }
  return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
}

type ParsedTiming = { label: string; ranges: Array<readonly [number, number]>; durations: number[]; invalid: boolean };

function parseTimingLabel(raw: string, minutesColumn = false): ParsedTiming {
  const ranges: ParsedTiming["ranges"] = [];
  const durations: number[] = [];
  let invalid = false;
  // An explicitly minute-labelled column can use numbers without adding a unit to every cell.
  const value = minutesColumn && /^\s*(?:第?\s*\d+\s*[—–－\-~～至到]\s*第?\s*)?\d+\s*$/u.test(raw) ? `${raw.trim()}分钟` : raw;
  const collectDuration = (_match: string, token: string) => {
    const duration = minutesFromDuration(token);
    if (duration === null) invalid = true;
    else durations.push(duration);
    return "";
  };
  let label = value.replace(RANGE, (_match, start, end) => {
    const from = Number(start), to = Number(end);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from) invalid = true;
    else ranges.push([from, to]);
    return "";
  });
  label = label
    .replace(new RegExp(String.raw`[（(]\s*(?:约\s*)?(${DURATION})\s*[）)]`, "gu"), collectDuration)
    .replace(new RegExp(String.raw`^\s*(?:约\s*)?(${DURATION})(?=\s|[：:，,；;·]|$)`, "u"), collectDuration)
    .replace(new RegExp(String.raw`(?<![\d.])(?:约\s*)?(${DURATION})\s*$`, "u"), collectDuration)
    .replace(/[（(]\s*[）)]/gu, "")
    .replace(/^[\s：:，,；;·]+|[\s：:，,；;·]+$/gu, "");
  return { label, ranges, durations, invalid };
}

function resolveTiming(labels: ParsedTiming[]) {
  const ranges = new Map(labels.flatMap(({ ranges }) => ranges).map((range) => [range.join(":"), range]));
  const range = ranges.size === 1 ? ranges.values().next().value! : undefined;
  const durations = new Set(labels.flatMap((timing) => [...timing.durations, ...timing.ranges.map(([start, end]) => end - start)]));
  const conflict = ranges.size > 1 || durations.size > 1 || labels.some(({ invalid }) => invalid);
  return { range, durationMin: !conflict && durations.size === 1 ? durations.values().next().value! : null, conflict };
}

function stageForTitle(value: string): ResourcePackageStageKey | undefined {
  if (/知识讲授|^讲授$|AI.*(?:讲授|讲师|学习)|跟随\s*AI/i.test(value)) return "ai-learning";
  if (/实践|项目制作/.test(value)) return "make";
  if (/展示|汇报/.test(value)) return "showcase";
  if (/反思|评价/.test(value)) return "reflection";
  if (/导入|启动|框架梳理|学习过程梳理/.test(value)) return "launch";
}

type LessonLine = { text: string; index: number };

function scheduleRows(lines: LessonLine[]) {
  const rows: Array<{ line: LessonLine; headers: string[]; values: string[]; heading?: LessonLine }> = [];
  const headings: Array<LessonLine & { level: number }> = [];
  let headers: string[] | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const heading = title(line.text);
    if (heading) {
      const level = heading[1].length;
      while (headings.length && headings.at(-1)!.level >= level) headings.pop();
      headings.push({ ...line, text: heading[2], level });
      headers = undefined;
      continue;
    }
    if (!line.text.includes("|")) { headers = undefined; continue; }
    const values = cells(line.text);
    const separator = lines[i + 1] && cells(lines[i + 1].text);
    if (separator && separator.length === values.length && separator.every((value) => /^:?-+:?$/u.test(value))) {
      headers = values;
      i++;
      continue;
    }
    if (!headers) {
      // Older imports accepted an explicit pipe-delimited header without a divider.
      if (/^\s*\|/u.test(line.text) && values.some((value) => PHASE_COLUMN.test(value) || ACTIVITY_COLUMN.test(value))) headers = values;
      continue;
    }
    const phaseHeading = headings.findLast(({ text }) => stageForTitle(parseTimingLabel(text).label));
    rows.push({ line, headers, values, heading: phaseHeading });
  }
  return rows;
}

function canFitPeriods(periods: Array<{ durationMin: number | null }>, total: number): boolean {
  const known = periods.reduce((sum, period) => sum + (period.durationMin ?? 0), 0);
  const pending = periods.filter((period) => period.durationMin === null).length;
  return pending ? known + pending <= total : known === total;
}

function readTeachingSchedule(draft: ResourcePackageDraft, lesson: MarkdownResourceDocument,
  lectureTotal: number | null, planningIssues: MarkdownPackageParseResult["planningIssues"]) {
  const rows = scheduleRows(section(lesson, "教学过程设计"));
  if (!rows.length && section(lesson, "教学过程设计").some(({ text }) => /^\s*\|/u.test(text))) {
    throw new ResourcePackageError("教学过程设计表没有活动内容。", "RESOURCE_PACKAGE_INVALID_LESSON_PLAN", 422);
  }
  draft.stageMode = "configurable";
  draft.stages = draft.stages.map((stage) => ({ ...stage, enabled: stage.key === "ai-learning" }));
  const parsed = rows.map(({ line, headers, values, heading }) => {
    const column = (pattern: RegExp) => values[headers.findIndex((header) => pattern.test(header))] ?? "";
    const phase = column(PHASE_COLUMN);
    const activity = column(ACTIVITY_COLUMN) || (!phase && !TIMING_COLUMN.test(headers[0]) ? values[0] : "");
    const phaseLabel = parseTimingLabel(phase);
    const activityLabel = parseTimingLabel(activity);
    const headingLabel = heading && parseTimingLabel(heading.text);
    const headingKey = headingLabel && stageForTitle(headingLabel.label);
    const stageKey = stageForTitle(phaseLabel.label) ?? headingKey ?? stageForTitle(activityLabel.label);
    const timingCells = headers.flatMap((header, index) => TIMING_COLUMN.test(header) && values[index] ? [{ header, value: values[index] }] : []);
    const rowTiming = resolveTiming([phaseLabel, activityLabel, ...timingCells.map(({ value, header }) => parseTimingLabel(value, /分钟/u.test(header)))]);
    const name = activityLabel.label || phaseLabel.label || headingLabel?.label || activity || phase;
    const title = [phase, activity].filter((item, index, all) => item && all.indexOf(item) === index).join("：") || heading?.text || name;
    const timingText = timingCells.map(({ value }) => value).join("；");
    const period = {
      stageKey, title: timingText ? `${title}（${timingText}）` : title,
      startMinute: rowTiming.range?.[0] ?? null, endMinute: rowTiming.range?.[1] ?? null,
      teacherActions: column(/教师活动/u), studentActions: column(/学生活动/u), aiActions: column(/AI\s*活动/i),
      resources: column(/资源支持/u), designIntent: column(/设计意图/u), source: source("lessonPlan", lesson, line.index),
    };
    return { period, name, ...rowTiming, ...(heading && headingKey === stageKey ? { heading } : {}) };
  });
  draft.teachingSchedule = parsed.map(({ period }) => period);
  for (const stage of draft.stages) {
    const periods = parsed.filter(({ period }) => period.stageKey === stage.key);
    const declaredTotal = stage.key === "ai-learning" ? lectureTotal : null;
    if (!periods.length) {
      stage.durationMin = declaredTotal;
      continue;
    }
    stage.enabled = true;
    stage.title = periods.length === 1 ? periods[0].name : RESOURCE_PACKAGE_STAGE_LABELS[stage.key];
    stage.requirements = periods.map(({ period }) => period.studentActions).filter(Boolean).join("\n");
    stage.teacherActions = periods.map(({ period }) => period.teacherActions).filter(Boolean).join("\n");
    stage.aiActions = periods.map(({ period }) => period.aiActions).filter(Boolean).join("\n");
    const groups = new Map<number | undefined, typeof periods>();
    for (const period of periods) {
      const headingIndex = period.heading?.index;
      groups.set(headingIndex, [...(groups.get(headingIndex) ?? []), period]);
    }
    const evidence = [...(draft.sourceEvidence![`stages.${stage.key}`] ?? []), ...[...groups.values()].flatMap((group) => {
      const heading = group[0].heading;
      return [...(heading ? [source("lessonPlan", lesson, heading.index)] : []), ...group.map(({ period }) => period.source)];
    })];
    draft.sourceEvidence![`stages.${stage.key}`] = evidence;
    const overlapping = periods.some((period) => parsed.some((other) => other !== period && period.range && other.range
      && period.range[0] < other.range[1] && other.range[0] < period.range[1]));
    let conflict = overlapping || periods.some((period) => period.conflict);
    const durationParts = [...groups.values()].map((group) => {
      const heading = group[0].heading;
      const headingTiming = heading && resolveTiming([parseTimingLabel(heading.text)]);
      if (headingTiming?.conflict) conflict = true;
      if (headingTiming?.durationMin != null) {
        if (!canFitPeriods(group, headingTiming.durationMin)) conflict = true;
        if (group.length === 1 && group[0].durationMin === null) group[0].durationMin = headingTiming.durationMin;
        return headingTiming.durationMin;
      }
      return group.every((period) => period.durationMin !== null) ? group.reduce((sum, period) => sum + period.durationMin!, 0) : null;
    });
    const completeTotal = durationParts.every((value) => value !== null) ? durationParts.reduce<number>((sum, value) => sum + value!, 0) : null;
    if (declaredTotal && (!canFitPeriods(periods, declaredTotal) || (completeTotal !== null && completeTotal !== declaredTotal))) conflict = true;
    stage.durationMin = conflict ? null : declaredTotal ?? completeTotal;
    const report = (kind: string, detail: string) => planningIssues.push({ id: `${kind}-${stage.key}`, kind: "duration", severity: "warning", requiresAcknowledgement: false,
      summary: `请核对${RESOURCE_PACKAGE_STAGE_LABELS[stage.key]}时间`, detail,
      suggestion: "可在确认页修正阶段时长；如需保留分段，请在原教案中明确各段的主题与时间后重新导入。", evidence });
    if (conflict) {
      report("source-stage-timing", overlapping
        ? "原教案有重叠时段，已保留原始记录，待教师核对后确定该阶段时长。"
        : "教案给出的时段、分钟数或阶段合计相互冲突，已保留原始记录，待教师核对后确定该阶段时长。");
      continue;
    }
    if (stage.key !== "ai-learning" || periods.length < 2) continue;
    const lectureSections: TeacherLectureSection[] = periods.map(({ name, durationMin }) => ({
      title: name.replace(/^(?:AI\s*)?(?:知识讲授|讲授)\s*[：:·—–-]\s*/iu, "").trim(), durationMin,
    }));
    const incompleteGroups = [...groups.values()].filter((group) => group.some((period) => period.durationMin === null)).length;
    const sectionIssue = incompleteGroups > 1 ? "多个阶段标题下仍有未明确的分段时长，请分别核对。" : lectureSectionTimingIssue(lectureSections, stage.durationMin);
    if (sectionIssue) report("source-lecture-sections", sectionIssue);
    else draft.lectureSections = lectureSections;
  }
}

/** Read the exported lesson as data. SKILL.md is never an executable agent skill. */
export function parseSkillResourcePackageDraft(knowledge: MarkdownResourceDocument, lesson: MarkdownResourceDocument): MarkdownPackageParseResult {
  if (lesson.metadata.handoffFormatVersion !== 2 || knowledge.metadata.handoffFormatVersion !== 2) throw new ResourcePackageError("请使用新版教案交接包：SKILL.md 与知识点使用普通 Markdown，可附带 YAML name 和 description。", "HANDOFF_METADATA_INVALID", 422);
  const basics = section(lesson, "教学基本信息").filter(({ text }) => /^\s*\|/.test(text));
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
  const totalDuration = duration.match(new RegExp(String.raw`(?:共计|共|总计|合计)\s*(${DURATION})`, "u"))?.[1] ?? duration;
  draft.totalMinutes = minutesFromDuration(totalDuration) ?? (draft.lessonCount && draft.minutesPerLesson ? draft.lessonCount * draft.minutesPerLesson : null);
  const lectureTotal = minutesFromDuration(fact(["知识讲授时长", "知识讲授时间", "AI讲授时长", "AI 讲授时长"], "stages.ai-learning"));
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
  const planningIssues: MarkdownPackageParseResult["planningIssues"] = [];
  readTeachingSchedule(draft, lesson, lectureTotal, planningIssues);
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
  const unmatched = (draft.teachingSchedule ?? []).filter((period) => !period.stageKey);
  if (unmatched.length) planningIssues.push({ id: "source-teaching-schedule", kind: "duration", severity: "info", requiresAcknowledgement: false,
    summary: "已保留教案中的其他教学环节", detail: `以下环节未单独映射课堂阶段：${unmatched.map((period) => period.title).join("；")}。原始时段、活动与职责已完整保留；知识讲授仍按其自身安排生成。`, suggestion: "可在课程详情中调整项目启动、项目实践、成果展示和反思评价的开关与活动安排。", evidence: unmatched.map((period) => period.source!) });
  return { draft: normalizePackageStructure(draft), handoff: { handoffFormatVersion: 2, name: lesson.metadata.name, description: lesson.metadata.description,
    rootPath: lesson.archivePath?.slice(0, lesson.archivePath.lastIndexOf("/") + 1) ?? "", documents: { knowledge: knowledge.metadata, lessonPlan: lesson.metadata } }, planningIssues };
}
