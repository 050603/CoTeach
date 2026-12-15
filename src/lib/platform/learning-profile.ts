import { assignmentConfig, assignmentWindow } from "@/lib/assignments/config";
import { PROJECT_GRADE_TYPE, readPublishedProjectGrade } from "@/lib/evaluation/project-grade-contract";
import type { Prisma } from "@prisma/client";
import { isAdminRole, isTeacherRole } from "@/lib/auth/roles";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { pblObject, pblReportView } from "@/lib/evaluation/pbl-policy";
import { attachLaterProcessFacts } from "@/lib/evaluation/process-later-facts";
import { hasNewProcessFeedback, type PblEvaluationRecord } from "@/lib/evaluation/pbl-contract";
import { firstKnowledgeLectureAttempts, firstKnowledgeLectureQuestions, isValidKnowledgeLectureQuestionGrade, verifiedKnowledgeLectureOverallScoreRate } from "@/lib/knowledge-lecture";
import type { KnowledgeLectureAttempt, KnowledgeLectureQuestionReview, StudentAiProgress } from "@/lib/session/types";
import { getPlatformUser, type PlatformDb } from "./access";
import { hasFinalClassroomOutput, isFinalClassroomSubmission, teacherEvaluationSummary } from "./classroom-record-summary";
import type { LearningProfileClassroom, LearningProfileKnowledge, LearningProfileOptions, LearningProfileStageKey, LearningProfileSummary, LearningProfileTimeline, LearningProfileTimelineItem, LearningProfileTodo } from "./learning-profile-contract";
import { decodePblTemplate } from "./pbl-template";
import { isActivityOpen, PlatformError } from "./repository";

const readable = ["ACTIVE", "active", "COMPLETED", "completed"];
const stages: Array<[LearningProfileStageKey, string]> = [["launch", "项目启动"], ["ai-learning", "知识讲授"], ["make", "项目实践"], ["showcase", "成果汇报"], ["reflection", "项目评价"]];
const enrollmentSelect = {
  id: true, status: true, user: { select: { id: true, displayName: true, username: true } },
  offering: { select: { id: true, name: true, term: true, status: true, chapters: { orderBy: { position: "asc" }, select: {
    id: true, isOpen: true, opensAt: true, archivedAt: true,
    activities: { select: { id: true, title: true, type: true, config:true, isOpen: true, opensAt: true, archivedAt: true } },
  } } } },
  activityProgress: { select: { activityId: true, status: true, completedAt: true } },
  assignmentStates: {select:{activityId:true, extendedUntil:true}},
  submissions: { where:{activity:{type:{in:["Assignment","ASSIGNMENT"]}}}, distinct:["activityId"],
    orderBy:[{submittedAt:"desc"},{id:"desc"}],
    select:{activityId:true,assignmentGrade:{select:{publishedScore:true,publishedAt:true,publishedComment:true}}} },
  participations: { orderBy: { lastEnteredAt: "desc" }, select: {
    id: true, firstEnteredAt: true, lastEnteredAt: true, completedAt: true, stageProgress: true,
    workspace: { select: { projectState: true } },
    instance: { select: { id: true, status: true, runNo: true, activityId: true, templateVersion: { select: { snapshot: true } }, activity: { select: { title: true } } } },
    submissions: { select: { id: true, stageKey: true, status: true, submittedAt: true } },
    artifacts: { select: { id: true, title: true, versions: { orderBy: { sequence: "desc" }, select: { id: true, sequence: true, status: true, submittedAt: true, createdAt: true } } } },
    reflections: { select: { id: true, content: true, createdAt: true } },
  } },
} satisfies Prisma.EnrollmentSelect;
type Enrollment = Prisma.EnrollmentGetPayload<{ select: typeof enrollmentSelect }>;
type Participation = Enrollment["participations"][number];
type EvaluationRow = { id: string; participationId: string; evaluatorType: string; type: string; result: unknown; content: string | null; createdAt: Date };
const iso = (date: Date | null | undefined) => date?.toISOString() ?? null;
function latest(...dates: Array<string | null | undefined>) { return dates.filter((date): date is string => Boolean(date) && Number.isFinite(Date.parse(date!))).map(date => new Date(date).toISOString()).sort().at(-1) ?? null; }
function attempts(participation: Participation): KnowledgeLectureAttempt[] {
  const saved = pblObject(pblObject(participation.workspace?.projectState).aiLearningProgress);
  const design = decodePblTemplate(participation.instance.templateVersion.snapshot);
  const classroomId = design?.aiLearningClassroomId || design?.content._openmaicClassroomId;
  if (classroomId && saved.classroomId !== classroomId) return [];
  const valid = Array.isArray(saved.knowledgeLectureAttempts) ? saved.knowledgeLectureAttempts.filter(value => {
    const attempt = pblObject(value);
    return typeof attempt.id === "string" && typeof attempt.quizOutlineId === "string" && typeof attempt.submittedAt === "string"
      && Number.isFinite(Date.parse(attempt.submittedAt)) && Array.isArray(attempt.questions) && Array.isArray(attempt.knowledgePointIds);
  }).map(value => {
    const attempt = value as KnowledgeLectureAttempt;
    return { ...attempt, questions: attempt.questions.map((raw, index) => {
      const question = pblObject(raw);
      // Retain invalid questions in the denominator boundary. Dropping one here could
      // incorrectly make a partially corrupted attempt qualify for a verified score.
      return { ...question, questionId: typeof question.questionId === "string" ? question.questionId : `invalid:${index}`,
        knowledgePointIds: Array.isArray(question.knowledgePointIds) ? question.knowledgePointIds.filter((value): value is string => typeof value === "string") : [],
        prompt: typeof question.prompt === "string" ? question.prompt : "", answer: typeof question.answer === "string" ? question.answer : "", feedback: typeof question.feedback === "string" ? question.feedback : "" } as KnowledgeLectureQuestionReview;
    }) };
  }) : [];
  return firstKnowledgeLectureAttempts({ ...saved, knowledgeLectureAttempts: valid } as StudentAiProgress);
}
function knowledge(participation: Participation): LearningProfileKnowledge[] {
  const design = decodePblTemplate(participation.instance.templateVersion.snapshot);
  const points = design?.content.knowledgePoints ?? [];
  const sectionNames = new Map((design?.content.knowledgeLectureSections ?? []).map(section => [section.id, section.title]));
  const result = new Map<string, LearningProfileKnowledge>();
  for (const attempt of attempts(participation)) {
    if (attempt.gradingSource !== "server") continue;
    for (const question of firstKnowledgeLectureQuestions(attempt)) {
      if (!isValidKnowledgeLectureQuestionGrade(question)) continue;
      const ids = [...new Set(question.knowledgePointIds.length ? question.knowledgePointIds : attempt.knowledgePointIds)];
      for (const id of ids) {
        const point = points.find(value => value.id === id);
        // Authored knowledge IDs establish the binding; stale unknown IDs cannot become fabricated points.
        if (!point) continue;
        const entry = result.get(id) ?? { id, name: point.name, earned: 0, possible: 0, percentage: 0, questionCount: 0, questions: [] };
        entry.earned += question.earned; entry.possible += question.points; entry.questionCount += 1;
        entry.questions.push({ id: `${attempt.quizOutlineId}:${question.questionId}`, sectionId: attempt.sectionId, sectionTitle: sectionNames.get(attempt.sectionId) ?? "课堂小测", submittedAt: attempt.submittedAt,
          question: question.prompt ?? "", answer: answerText(question), feedback: question.feedback ?? "", earned: question.earned, possible: question.points });
        result.set(id, entry);
      }
    }
  }
  return [...result.values()].map(value => ({ ...value, percentage: Math.round(value.earned / value.possible * 10000) / 100 }));
}
function answerText(question: KnowledgeLectureQuestionReview): string {
  const raw = question.rawAnswer ?? question.answer;
  return (Array.isArray(raw) ? raw : [raw]).filter((value): value is string => typeof value === "string" && Boolean(value.trim())).map(value => {
    if (question.questionType === "matching" && question.matchingOptions) {
      const pair = /^L(\d+):R(\d+)$/.exec(value);
      if (pair) {
        const left = question.matchingOptions.left?.[Number(pair[1]) - 1], right = question.matchingOptions.right?.[Number(pair[2]) - 1];
        if (left && right) return `${left} → ${right}`;
      }
    }
    const option = question.options?.find(item => item.value === value);
    return option ? `${value}. ${option.label}` : value;
  }).join("、");
}
function stageView(participation: Participation): LearningProfileClassroom["stages"] {
  const state = pblObject(participation.stageProgress), progress = { ...state, ...pblObject(state.progress) };
  const authored = decodePblTemplate(participation.instance.templateVersion.snapshot)?.stages ?? [];
  return stages.map(([key, label]) => {
    const alias = key === "ai-learning" ? "learn" : key === "launch" ? "project-launch" : key;
    const actual = authored.find(stage => stage.key === key || stage.key === alias);
    const value = progress[key] ?? progress[alias];
    const percentage = typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
    return { key, label: actual?.label || label, progress: percentage, status: percentage === null ? authored.length && !actual ? "not_applicable" : "no_record" : percentage >= 100 ? "completed" : "in_progress" };
  });
}
function participated(participation: Participation) {
  return Boolean(participation.firstEnteredAt || participation.lastEnteredAt || participation.reflections.length || hasFinalClassroomOutput(participation)
    || stageView(participation).some(stage => (stage.progress ?? 0) > 0) || attempts(participation).length);
}
function record(raw: unknown): PblEvaluationRecord | null {
  const value = pblObject(raw);
  return typeof value.id === "string" && value.source === "teacher" && ["draft", "submitted", "returned"].includes(String(value.status))
    && Array.isArray(value.rubric) && value.answers && typeof value.answers === "object" ? value as PblEvaluationRecord : null;
}
function teacherProjection(raw: unknown): PblEvaluationRecord | null {
  const value = record(raw);
  return value ? { ...value, history: [], returnedReason: null, assignmentId: null, evaluatorName: undefined } : null;
}
function classroomHref(participation: Participation, teacher: boolean) {
  if (teacher) return `/teacher/participations/${encodeURIComponent(participation.id)}`;
  return participation.instance.status.toUpperCase() === "FINISHED" || participation.completedAt
    ? `/student/participations/${encodeURIComponent(participation.id)}` : `/student/activities/${encodeURIComponent(participation.instance.activityId)}`;
}
function evaluationHref(participation: Participation, teacher: boolean) {
  if (!teacher && participation.instance.status.toUpperCase() !== "FINISHED" && !participation.completedAt) return classroomHref(participation, false);
  return `${teacher ? `/teacher/participations/${encodeURIComponent(participation.id)}` : `/student/participations/${encodeURIComponent(participation.id)}`}?tab=evaluation`;
}
function publication(rows: EvaluationRow[], participationId: string) {
  const saved = pblObject(rows.find(row => row.participationId === participationId && row.type === "PBL_PUBLICATION")?.result);
  return typeof saved.at === "string" ? saved : null;
}
function activityHref(offeringId: string, activityId: string, teacher: boolean, enrollmentId: string) {
  return teacher ? `/teacher/classes/${encodeURIComponent(offeringId)}/students?${new URLSearchParams({ student: enrollmentId, tab: "submissions", activity: activityId })}` : `/student/activities/${encodeURIComponent(activityId)}`;
}
function decodeCursor(cursor?: string): { at: string; id: string } | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (typeof value.at === "string" && Number.isFinite(Date.parse(value.at)) && typeof value.id === "string" && value.id.length <= 400) return value;
  } catch { /* Reject malformed cursors before querying the evidence. */ }
  throw new PlatformError("INVALID_INPUT", "学习历程游标无效，请重新加载", 400);
}
/** Synthetic source prefixes participate in the same deterministic ordering as database IDs. */
function afterCursor(prefix: string, cursor: { at: string; id: string } | null, field: "submittedAt" | "occurredAt") {
  if (!cursor) return {};
  const at = new Date(cursor.at);
  if (cursor.id.startsWith(prefix)) return { OR: [{ [field]: { lt: at } }, { [field]: at, id: { lt: cursor.id.slice(prefix.length) } }] };
  return { [field]: prefix < cursor.id ? { lte: at } : { lt: at } };
}

/** Reads only authoritative persisted state. Viewing a profile never creates learning events or AI jobs. */
export async function getLearningProfile(claims: AuthClaims, offeringId: string, enrollmentId: string | null, options: LearningProfileOptions = {}, db: PlatformDb = prisma, at = new Date()): Promise<LearningProfileSummary | LearningProfileTimeline> {
  const cursor = decodeCursor(options.cursor);
  const user = await getPlatformUser(claims, db);
  if (!user) throw new PlatformError("UNAUTHORIZED", "请重新登录", 401);
  if (claims.sv !== undefined && claims.sv !== user.sessionVersion) throw new PlatformError("FORBIDDEN", "登录状态已变化，请重新登录", 403);
  const teacher = isTeacherRole(user.role);
  if (enrollmentId !== null && !teacher) throw new PlatformError("FORBIDDEN", "无权查看其他学生档案", 403);
  if (enrollmentId === null && user.role !== "student") throw new PlatformError("FORBIDDEN", "此入口仅供学生查看本人档案", 403);
  if (teacher && !isAdminRole(user.role) && !await db.courseTeacher.findFirst({ where: { offeringId, userId: user.id }, select: { id: true } })) throw new PlatformError("FORBIDDEN", "无权查看该教学班", 403);
  const enrollment = await db.enrollment.findFirst({ where: { offeringId, ...(teacher ? { id: enrollmentId! } : { userId: user.id, status: { in: readable } }) }, select: enrollmentSelect });
  if (!enrollment) throw new PlatformError("NOT_FOUND", teacher ? "学生不属于该教学班" : "未加入该教学班或已被移出", 404);
  const allParticipations = enrollment.participations.filter(participation => participated(participation));
  if (options.instanceId && !allParticipations.some(participation => participation.instance.id === options.instanceId)) throw new PlatformError("NOT_FOUND", "未找到该学生的课堂学习记录", 404);
  const ids = allParticipations.map(participation => participation.id);
  const [evaluations, reports] = await Promise.all([
    ids.length ? db.evaluation.findMany({ where: { participationId: { in: ids }, ...(teacher ? {} : { type: { in: ["PBL_PUBLICATION", PROJECT_GRADE_TYPE] } }) }, select: { id: true, participationId: true, evaluatorType: true, type: true, result: true, content: true, createdAt: true }, orderBy: { createdAt: "desc" } }) : Promise.resolve([]),
    teacher && ids.length ? db.aiSupportRecord.findMany({ where: { participationId: { in: ids }, type: "PBL_PROCESS_REPORT", status: "READY" }, select: { participationId: true, structuredPayload: true, createdAt: true }, orderBy: { createdAt: "desc" } }) : Promise.resolve([]),
  ]);
  if (options.view === "timeline") {
    const events: LearningProfileTimelineItem[] = [];
    const participations = allParticipations.filter(participation => !options.instanceId || participation.instance.id === options.instanceId);
    const activityMap = new Map(enrollment.offering.chapters.flatMap(chapter => chapter.activities).map(activity => [activity.id, activity]));
    const [activitySubmissions, learningEvents] = await Promise.all([
      !options.instanceId ? db.activitySubmission.findMany({ where: { enrollmentId: enrollment.id, ...afterCursor("activity:", cursor, "submittedAt") }, orderBy: [{ submittedAt: "desc" }, { id: "desc" }], take: 51, select: { id: true, activityId: true, submittedAt: true } }) : Promise.resolve([]),
      db.learningEvent.findMany({ where: { enrollmentId: enrollment.id, offeringId, userId: enrollment.user.id, ...(options.instanceId ? { classroomInstanceId: options.instanceId } : { classroomInstanceId: { in: participations.map(participation => participation.instance.id) } }), eventType: { in: ["resource-open", "resource-progress", "resource-complete", "stage-goal-complete"] }, ...afterCursor("learning:", cursor, "occurredAt") }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 51, select: { id: true, eventType: true, occurredAt: true, classroomInstanceId: true, metadata: true } }),
    ]);
    for (const event of learningEvents) {
      const participation = participations.find(participation => participation.instance.id === event.classroomInstanceId);
      if (!participation) continue;
      const original = pblObject(pblObject(event.metadata).legacy), metadata = pblObject(original.metadata);
      const originalStage = original.stageKey === "learn" ? "ai-learning" : original.stageKey === "project-launch" ? "launch" : original.stageKey;
      const stageKey = stages.some(([key]) => key === originalStage) ? originalStage as LearningProfileStageKey : null;
      const design = decodePblTemplate(participation.instance.templateVersion.snapshot);
      const resource = design?.resources?.find(resource => resource.id === (original.sceneId ?? metadata.resourceId));
      events.push({ id: `learning:${event.id}`, kind: "stage_progress", at: event.occurredAt.toISOString(), title: event.eventType === "stage-goal-complete" ? "完成阶段目标" : event.eventType === "resource-complete" ? "完成材料阅读" : event.eventType === "resource-open" ? "打开课堂材料" : "材料阅读进展",
        detail: `${resource?.title ?? stages.find(([key]) => key === stageKey)?.[1] ?? "课堂材料"}${typeof metadata.progressPercent === "number" ? ` · ${metadata.progressPercent}%` : ""}${metadata.source === "teacher-projection" ? " · 课堂投屏" : ""}`,
        instanceId: participation.instance.id, classroomTitle: participation.instance.activity.title, stageKey, href: classroomHref(participation, teacher) });
    }
    for (const submission of activitySubmissions) {
      const activity = activityMap.get(submission.activityId);
      if (!activity) continue;
      events.push({ id: `activity:${submission.id}`, kind: "activity_submission", at: submission.submittedAt.toISOString(), title: `提交 · ${activity.title}`, detail: "已保存的正式提交", instanceId: null, classroomTitle: null, stageKey: null, href: activityHref(offeringId, submission.activityId, teacher, enrollment.id) });
    }
    for (const participation of participations) {
      const base = { instanceId: participation.instance.id, classroomTitle: participation.instance.activity.title, href: classroomHref(participation, teacher) };
      if (participation.firstEnteredAt) events.push({ ...base, id: `entry:${participation.id}`, kind: "stage_progress", at: participation.firstEnteredAt.toISOString(), title: "进入课堂", detail: "首次进入本场课堂", stageKey: "launch" });
      for (const attempt of attempts(participation)) events.push({ ...base, id: `quiz:${participation.id}:${attempt.quizOutlineId}`, kind: "quiz", at: attempt.submittedAt, title: "提交课堂小测", detail: `${firstKnowledgeLectureQuestions(attempt).length} 道已保存题目${attempt.gradingSource === "server" ? " · 服务端评分记录" : " · 历史评分待核验"}`, stageKey: "ai-learning", evidence: firstKnowledgeLectureQuestions(attempt).map(question => `${question.prompt ?? ""}\n回答：${answerText(question)}`).join("\n\n").slice(0, 4000) });
      for (const submission of participation.submissions.filter(isFinalClassroomSubmission)) events.push({ ...base, id: `submission:${submission.id}`, kind: "classroom_submission", at: submission.submittedAt!.toISOString(), title: "课堂正式提交", detail: stages.find(([key]) => key === submission.stageKey)?.[1] ?? submission.stageKey, stageKey: stages.some(([key]) => key === submission.stageKey) ? submission.stageKey as LearningProfileStageKey : null });
      for (const artifact of participation.artifacts) for (const version of artifact.versions) events.push({ ...base, id: `version:${version.id}`, kind: "artifact_version", at: (version.submittedAt ?? version.createdAt).toISOString(), title: artifact.title, detail: `作品版本 ${version.sequence} · ${isFinalClassroomSubmission(version) ? "正式提交" : "保存草稿"}`, stageKey: "make" });
      for (const reflection of participation.reflections) events.push({ ...base, id: `reflection:${reflection.id}`, kind: "reflection", at: reflection.createdAt.toISOString(), title: "学习反思", detail: reflection.content.slice(0, 160), evidence: reflection.content.slice(0, 4000), stageKey: "reflection" });
      const pub = publication(evaluations, participation.id);
      if (pub) events.push({ ...base, href: evaluationHref(participation, teacher), id: `publication:${participation.id}`, kind: "feedback", at: String(pub.at), title: "评价反馈已发布", detail: [pub.teacherEvaluation ? "教师定评" : "", pub.processReport ? "过程报告" : ""].filter(Boolean).join(" · "), stageKey: "reflection" });
      const projectGrade = readPublishedProjectGrade(evaluations.find(row => row.participationId === participation.id && row.type === PROJECT_GRADE_TYPE)?.result);
      if (projectGrade) events.push({ ...base, href: evaluationHref(participation, teacher), id: `project-grade:${participation.id}`, kind: "feedback", at: projectGrade.updatedAt, title: "项目成果批阅已发布", detail: `项目成果总评 ${projectGrade.score} 分`, stageKey: "reflection" });
      if (teacher) for (const evaluation of evaluations.filter(row => row.participationId === participation.id && row.type !== PROJECT_GRADE_TYPE && row.type !== "PBL_PUBLICATION" && row.evaluatorType.toUpperCase() === "TEACHER")) events.push({ ...base, href: evaluationHref(participation, true), id: `evaluation:${evaluation.id}`, kind: "feedback", at: evaluation.createdAt.toISOString(), title: "教师评价记录", detail: pblObject(evaluation.result).status === "draft" ? "教师草稿 · 尚未发布" : "教师可见的评价记录", stageKey: "reflection" });
    }
    // Use the same binary ordering for sorting and cursor comparisons. Locale
    // collation treats mixed-case historical IDs differently and repeats rows.
    const ordered = events.filter(event => Number.isFinite(Date.parse(event.at))).map(event => ({ ...event, at: new Date(event.at).toISOString() })).sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
    const after = cursor ? ordered.filter(event => event.at < cursor.at || event.at === cursor.at && event.id < cursor.id) : ordered;
    const items = after.slice(0, 50), last = items.at(-1);
    return { view: "timeline", items, nextCursor: after.length > 50 && last ? Buffer.from(JSON.stringify({ at: last.at, id: last.id })).toString("base64url") : null, pageSize: 50, updatedAt: at.toISOString() };
  }
  const classrooms: LearningProfileClassroom[] = allParticipations.map(participation => {
    const rows = evaluations.filter(row => row.participationId === participation.id), pub = publication(rows, participation.id);
    const ownReport = teacher ? pblReportView(reports.find(row => row.participationId === participation.id)?.structuredPayload, true) : pblReportView(pub?.processReport);
    const teacherEvaluation = teacher ? record(rows.find(row => row.type === "PBL_TEACHER")?.result) : teacherProjection(pub?.teacherEvaluation);
    const projectGrade = readPublishedProjectGrade(rows.find(row => row.type === PROJECT_GRADE_TYPE)?.result);
    const summary = teacherEvaluationSummary(rows, hasFinalClassroomOutput(participation));
    return { instanceId: participation.instance.id, participationId: participation.id, activityId: participation.instance.activityId, title: participation.instance.activity.title,
      runNo: participation.instance.runNo, status: participation.instance.status.toLowerCase(), firstEnteredAt: iso(participation.firstEnteredAt), completedAt: iso(participation.completedAt),
      lastLearningAt: latest(iso(participation.lastEnteredAt), ...attempts(participation).map(attempt => attempt.submittedAt), ...participation.reflections.map(reflection => iso(reflection.createdAt)), ...participation.artifacts.flatMap(artifact => artifact.versions.map(version => iso(version.submittedAt ?? version.createdAt)))),
      stages: stageView(participation), knowledge: knowledge(participation), evaluation: { teacherStatus: teacher ? summary.teacherStatus : projectGrade || teacherEvaluation?.status === "submitted" ? "submitted" : "none", publishedAt: latest(typeof pub?.at === "string" ? pub.at : null, projectGrade?.updatedAt), projectGrade, teacherEvaluation, processReport: ownReport }, href: classroomHref(participation, teacher), evaluationHref: evaluationHref(participation, teacher) };
  }).sort((a, b) => (b.lastLearningAt ?? b.firstEnteredAt ?? "").localeCompare(a.lastLearningAt ?? a.firstEnteredAt ?? "") || a.instanceId.localeCompare(b.instanceId));
  if (teacher && classrooms.length) {
    await attachLaterProcessFacts(db, classrooms.map(c => ({ participationId: c.participationId, report: c.evaluation.processReport })));
    const classmates = await db.classroomParticipation.findMany({ where: { instanceId: { in: classrooms.map(classroom => classroom.instanceId) }, enrollment: { offeringId, status: { in: readable } } }, select: { instanceId: true, workspace: { select: { projectState: true } } } });
    for (const classroom of classrooms) {
      const participation = allParticipations.find(value => value.instance.id === classroom.instanceId)!;
      const scores = classmates.filter(value => value.instanceId === classroom.instanceId).flatMap(value => {
        const valid = attempts({ ...participation, workspace: value.workspace });
        const rate = verifiedKnowledgeLectureOverallScoreRate(valid);
        return rate === undefined ? [] : [rate];
      });
      classroom.evaluation.classDistribution = { sampleCount: scores.length, scores };
    }
  }
  const openActivities = enrollment.offering.status.toUpperCase() === "OPEN" ? enrollment.offering.chapters.flatMap(chapter => chapter.activities.filter(activity => activity.type.toUpperCase() !== "CLASSROOM" && isActivityOpen(chapter, activity, at))) : [];
  const completed = new Set(enrollment.activityProgress.filter(progress => progress.status.toUpperCase() === "COMPLETED").map(progress => progress.activityId));
  const assignmentFeedback = enrollment.offering.chapters.flatMap(chapter => chapter.activities.flatMap(activity => {
    if (activity.type.toUpperCase() !== "ASSIGNMENT" || !isActivityOpen(chapter,activity,at)) return [];
    const grade = enrollment.submissions?.find(item => item.activityId === activity.id)?.assignmentGrade;
    if (!grade?.publishedAt || grade.publishedScore === null) return [];
    return [{id:activity.id,title:activity.title,score:grade.publishedScore,maxScore:assignmentConfig(activity.config).maxScore,
      comment:grade.publishedComment ?? "",publishedAt:grade.publishedAt.toISOString(),
      href:teacher ? `/teacher/assignments/${encodeURIComponent(activity.id)}` : activityHref(offeringId,activity.id,false,enrollment.id)}];
  }));
  const todos: LearningProfileTodo[] = openActivities.filter(activity => {
    if (completed.has(activity.id)) return false;
    if (activity.type.toUpperCase() !== "ASSIGNMENT") return true;
    const state = enrollment.assignmentStates?.find(item => item.activityId === activity.id);
    return !assignmentWindow(assignmentConfig(activity.config).dueAt, state?.extendedUntil, at).expired;
  }).map(activity => ({ id: `activity:${activity.id}`, kind: "incomplete_activity", title: activity.title, detail: "开放活动尚未完成", instanceId: null, href: activityHref(offeringId, activity.id, teacher, enrollment.id) }));
  for (const classroom of classrooms) {
    const participation = allParticipations.find(value => value.id === classroom.participationId)!;
    const rows = evaluations.filter(row => row.participationId === participation.id);
    if (teacher) {
      const summary = teacherEvaluationSummary(rows, hasFinalClassroomOutput(participation));
      if (summary.pending) todos.push({ id: `evaluation:${participation.id}`, kind: "pending_teacher_evaluation", title: classroom.title, detail: "已有正式成果，待教师定评", instanceId: classroom.instanceId, href: classroom.evaluationHref });
      const pub = publication(rows, participation.id);
      const unpublishedTeacher = classroom.evaluation.teacherEvaluation?.status === "submitted" && pblObject(pub?.teacherEvaluation).version !== classroom.evaluation.teacherEvaluation.version;
      const publishedReport = pblReportView(pub?.processReport);
      if (unpublishedTeacher || hasNewProcessFeedback(classroom.evaluation.processReport, publishedReport)) todos.push({ id: `publication:${participation.id}`, kind: "pending_publication", title: classroom.title, detail: "有新的教师定评或过程报告待发布", instanceId: classroom.instanceId, href: classroom.evaluationHref });
    } else {
      const advice = [classroom.evaluation.processReport?.nextStep, classroom.evaluation.teacherEvaluation?.answers?.improvements, classroom.evaluation.teacherEvaluation?.answers?.plan, ...(classroom.evaluation.processReport?.dimensions ?? []).map(dimension => dimension.suggestion)].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
      if (advice.length) todos.push({ id: `improvement:${participation.id}`, kind: "improvement", title: classroom.title, detail: classroom.evaluation.processReport?.schemaVersion === 2 ? advice[0] : advice.join("；"), instanceId: classroom.instanceId, href: classroom.evaluationHref });
    }
  }
  return { view: "summary", role: teacher ? "teacher" : "student", offering: { id: enrollment.offering.id, name: enrollment.offering.name, term: enrollment.offering.term }, student: { id: enrollment.user.id, enrollmentId: enrollment.id, displayName: enrollment.user.displayName, username: enrollment.user.username, status: enrollment.status.toLowerCase() },
    metrics: { participatedClassrooms: classrooms.length, completedOpenActivities: openActivities.filter(activity => completed.has(activity.id)).length, openActivityCount: openActivities.length,
      submittedArtifacts: allParticipations.flatMap(participation => participation.artifacts).filter(artifact => artifact.versions.some(isFinalClassroomSubmission)).length, publishedEvaluations: classrooms.filter(classroom => classroom.evaluation.publishedAt).length },
    assignmentFeedback, classrooms, defaultInstanceId: options.instanceId ?? classrooms[0]?.instanceId ?? null, todos, updatedAt: at.toISOString() };
}
