import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { isAdminRole, isTeacherRole } from "@/lib/auth/roles";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { lockCourseMutation } from "@/lib/db/course-mutation-lock";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { getPlatformUser, type PlatformDb } from "@/lib/platform/access";
import { PlatformError } from "@/lib/platform/platform-error";
import { latestProcessReports } from "./latest-process-reports";
import { pblReportView } from "./pbl-policy";
import { attachLaterProcessFacts } from "./process-later-facts";
import { structuredProcessEvidence, plain } from "./process-evidence-sources";
import { getProjectGradeArtifacts, hasProjectGradeArtifact, projectGradeArtifactCounts, readProjectGradeArtifactRows } from "./project-grade-artifacts";
import { PROJECT_GRADE_TYPE, readPublishedProjectGrade, type ProjectGrade, type ProjectGradeDetail, type ProjectGradeRoster } from "./project-grade-contract";

export { getProjectGradeArtifacts };
const score = z.number().min(0).max(100).refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 0.000001);
export const projectGradeInput = z.object({
  participationId: z.string().min(1).max(200), artifactVersionId: z.string().min(1).max(480),
  version: z.number().int().nonnegative(), score, processScore: score.nullable().optional(), comment: z.string().trim().max(4000).optional(),
}).strict();
const enrollmentStatuses = { in: ["ACTIVE", "active", "COMPLETED", "completed"] };
const gradeKey = (id: string) => `project-grade:${id}`;
const memberSelect = {
  id: true, firstEnteredAt: true, completedAt: true, enrollment: { select: {
    userId: true, user: { select: { displayName: true, username: true } },
  } },
} satisfies Prisma.ClassroomParticipationSelect;

async function gradeInstance(claims: AuthClaims, instanceId: string, db: PlatformDb) {
  const user = await getPlatformUser(claims, db);
  if (!user || user.sessionVersion !== claims.sv) throw new PlatformError("UNAUTHORIZED", "请重新登录", 401);
  const instance = await db.classroomInstance.findUnique({ where: { id: instanceId }, select: {
    id: true, status: true, templateVersionId: true, activityId: true,
    activity: { select: { title: true, chapter: { select: { offeringId: true, offering: { select: { status: true } } } } } },
  } });
  if (!instance) throw new PlatformError("NOT_FOUND", "课堂不存在", 404);
  const chapter = instance.activity.chapter;
  const offeringStatus = chapter.offering.status.toUpperCase();
  if (isTeacherRole(user.role) && !isAdminRole(user.role) && !await db.courseTeacher.findUnique({
    where: { userId_offeringId: { userId: user.id, offeringId: chapter.offeringId } }, select: { id: true },
  })) throw new PlatformError("FORBIDDEN", "无权访问该课堂", 403);
  if (!["TEACHING", "FINISHED"].includes(instance.status.toUpperCase())
    || !["OPEN", "FINISHED", "ARCHIVED"].includes(offeringStatus)) {
    throw new PlatformError("CLASSROOM_LOCKED", "课堂尚未开始或已不可用", 409);
  }
  return { user, instance: { id: instance.id, title: instance.activity.title, activityId: instance.activityId,
    templateVersionId: instance.templateVersionId, offeringId: chapter.offeringId, readOnly: offeringStatus === "ARCHIVED" } };
}

function requireGradeTeacher(claims: AuthClaims) {
  if (!isTeacherRole(claims.role)) throw new PlatformError("FORBIDDEN", "仅教师可批阅学生作品", 403);
}

export async function requireProjectGradeParticipant(claims: AuthClaims, instanceId: string, participationId: string, db: PlatformDb = prisma) {
  requireGradeTeacher(claims);
  const { instance, user } = await gradeInstance(claims, instanceId, db);
  const member = await db.classroomParticipation.findFirst({ where: {
    id: participationId, instanceId, enrollment: { offeringId: instance.offeringId, status: enrollmentStatuses },
  }, select: memberSelect });
  if (!member) throw new PlatformError("NOT_FOUND", "学生不属于此场课堂", 404);
  return { instance, participationId, teacherId: user.id, studentId: member.enrollment.userId,
    studentName: member.enrollment.user.displayName, username: member.enrollment.user.username,
    firstEnteredAt: member.firstEnteredAt, completedAt: member.completedAt };
}

export async function getProjectGradeRoster(claims: AuthClaims, instanceId: string, db: PlatformDb = prisma): Promise<ProjectGradeRoster> {
  requireGradeTeacher(claims);
  const { instance } = await gradeInstance(claims, instanceId, db);
  const [members, counts] = await Promise.all([
    db.classroomParticipation.findMany({ where: { instanceId, enrollment: { offeringId: instance.offeringId, status: enrollmentStatuses } },
      orderBy: [{ enrollment: { user: { displayName: "asc" } } }, { id: "asc" }],
      select: { ...memberSelect, evaluations: { where: { type: PROJECT_GRADE_TYPE }, select: { result: true } } } }),
    projectGradeArtifactCounts(db, instanceId, instance.offeringId),
  ]);
  return { instance: { id: instance.id, title: instance.title, offeringId: instance.offeringId, readOnly: instance.readOnly }, participants: members.map(member => ({
    participationId: member.id, studentId: member.enrollment.userId, studentName: member.enrollment.user.displayName,
    username: member.enrollment.user.username, artifactCount: counts.get(member.id)?.count ?? 0,
    latestSubmittedAt: counts.get(member.id)?.latestSubmittedAt.toISOString() ?? null, grade: readPublishedProjectGrade(member.evaluations[0]?.result),
  })) };
}

export async function getProjectGradeDetail(claims: AuthClaims, instanceId: string, participationId: string, db: PlatformDb = prisma): Promise<ProjectGradeDetail> {
  const context = await requireProjectGradeParticipant(claims, instanceId, participationId, db);
  const [artifacts, gradeRow, reports, reflections, events, presented] = await Promise.all([
    getProjectGradeArtifacts(db, context),
    db.evaluation.findUnique({ where: { pblKey: gradeKey(participationId) }, select: { result: true } }),
    latestProcessReports(db, [participationId]),
    db.reflection.findFirst({ where: { participationId, authorId: context.studentId }, orderBy: { updatedAt: "desc" }, select: { content: true } }),
    db.domainEvent.findMany({ where: { participationId, classroomInstanceId: instanceId, actorId: context.studentId,
      eventType: "COURSE_ACTION", payload: { path: ["action", "type"], equals: "UPSERT_LEARNING_EVIDENCE" } },
      orderBy: { createdAt: "desc" }, take: 40, select: { id: true, createdAt: true, payload: true } }),
    db.showcasePresentation.count({ where: { participationId, presentedAt: { not: null } } }),
  ]);
  const processReport = pblReportView(reports[0]?.structuredPayload, true);
  await attachLaterProcessFacts(db, [{ participationId, report: processReport }]);
  const evidence = structuredProcessEvidence(events.reverse(), instanceId, context.studentId).slice(-5);
  const localDate = (at: Date) => at.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
  const processSummary = [
    ...(context.firstEnteredAt ? [`${localDate(context.firstEnteredAt)} 首次进入课堂`] : []),
    ...(artifacts.length ? [`已正式提交 ${artifacts.length} 份成果及版本，最近一次为《${artifacts[0].title}》`] : []),
    ...evidence.map(item => `${item.title} · ${item.studentExcerpt || plain(item.content, 240)}`),
    ...(presented ? [`登记成果汇报 ${presented} 次`] : []),
    ...(reflections?.content.trim() ? [`学生反思 · ${plain(reflections.content, 260)}`] : []),
    ...(context.completedAt ? [`${localDate(context.completedAt)} 完成课堂学习`] : []),
  ];
  return { participant: { participationId, studentId: context.studentId, studentName: context.studentName, username: context.username,
    artifactCount: artifacts.length, latestSubmittedAt: artifacts[0]?.submittedAt ?? null, grade: readPublishedProjectGrade(gradeRow?.result) }, artifacts, processSummary, processReport };
}

export async function getOwnProjectGrade(claims: AuthClaims, instanceId: string, db: PlatformDb = prisma) {
  if (claims.role !== "student") throw new PlatformError("FORBIDDEN", "需要学生身份", 403);
  const { instance, user } = await gradeInstance(claims, instanceId, db);
  const member = await db.classroomParticipation.findFirst({ where: { instanceId, enrollment: {
    userId: user.id, offeringId: instance.offeringId, status: enrollmentStatuses,
  } }, select: { evaluations: { where: { type: PROJECT_GRADE_TYPE }, select: { result: true } } } });
  if (!member) throw new PlatformError("FORBIDDEN", "无权查看该课堂成绩", 403);
  return { grade: readPublishedProjectGrade(member.evaluations[0]?.result) };
}

export async function saveProjectGrade(claims: AuthClaims, instanceId: string, raw: z.infer<typeof projectGradeInput>) {
  const input = projectGradeInput.parse(raw);
  requireGradeTeacher(claims);
  return runMutationTransaction(async tx => {
    await lockCourseMutation(tx, instanceId);
    const context = await requireProjectGradeParticipant(claims, instanceId, input.participationId, tx);
    if (context.instance.readOnly) throw new PlatformError("CLASSROOM_LOCKED", "教学班已归档，评分仅供查看。", 409);
    const pblKey = gradeKey(context.participationId);
    const previousRow = await tx.evaluation.findUnique({ where: { pblKey }, select: { result: true } });
    const previous = readPublishedProjectGrade(previousRow?.result);
    if ((previous?.version ?? 0) !== input.version) throw new PlatformError("GRADE_CONFLICT", "成绩已更新，请重新读取后再保存", 409);
    const mutableSubmission = input.artifactVersionId.startsWith("submission:");
    const [reviewedSubmission] = mutableSubmission ? await readProjectGradeArtifactRows(tx, context, input.artifactVersionId) : [];
    if (mutableSubmission ? !reviewedSubmission : !await hasProjectGradeArtifact(tx, context, input.artifactVersionId)) {
      throw new PlatformError("ARTIFACT_CHANGED", "所选正式提交版本已变化或不属于该学生，请重新选择作品", 409);
    }
    const grade: ProjectGrade = { status: "published", version: input.version + 1, updatedAt: new Date().toISOString(),
      artifactVersionId: input.artifactVersionId, score: input.score, comment: input.comment ?? "",
      processScore: input.processScore === undefined ? previous?.processScore ?? null : input.processScore };
    const metadata = reviewedSubmission ? { reviewedSubmission: { ...reviewedSubmission, submittedAt: reviewedSubmission.submittedAt.toISOString() } } : {};
    const data = { result: grade, score: grade.score, metadata, content: grade.comment, evaluatorId: context.teacherId };
    await tx.evaluation.upsert({ where: { pblKey }, update: data, create: {
      ...data, pblKey, type: PROJECT_GRADE_TYPE, evaluatorType: "TEACHER", participationId: context.participationId,
      activityId: context.instance.activityId, studentId: context.studentId,
    } });
    return { grade };
  });
}
