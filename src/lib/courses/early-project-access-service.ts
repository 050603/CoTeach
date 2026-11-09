import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { readClassroom } from "@openmaic/lib/server/classroom-storage";
import { selectStudentLearningScenes } from "@openmaic/lib/pbl/scene-routing";
import type { AuthClaims } from "@/lib/auth/session";
import { isTeacherRole } from "@/lib/auth/roles";
import { prisma } from "@/lib/db/client";
import { lockProjectedCourse } from "@/lib/db/session-repository";
import { loadInstanceCourse, json } from "@/lib/db/v2-course-projection";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { canAccessLegacyCourse, getPlatformUser } from "@/lib/platform/access";
import { PlatformError } from "@/lib/platform/repository";
import { publishCourseEvent } from "@/lib/realtime/event-bus";
import type { Course } from "@/lib/session/types";
import { earlyProjectClassroomId, getEarlyProjectAccess, getEarlyProjectEligibility, getStudentEarlyProjectEntry,
  isEarlyProjectWindow, type EarlyProjectAccess, type EarlyProjectEntry } from "@/lib/classroom/early-project-access";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
async function authorizedCourse(db: Prisma.TransactionClient, courseId: string, claims: AuthClaims, mode: "read" | "write") {
  const user = await getPlatformUser(claims, db);
  if (!user || user.sessionVersion !== claims.sv || !await canAccessLegacyCourse(claims, courseId, mode, db)) {
    throw new PlatformError("FORBIDDEN", "无权访问当前课堂或登录状态已变化", 403);
  }
  const course = await loadInstanceCourse(courseId, db);
  if (!course) throw new PlatformError("NOT_FOUND", "课堂不存在", 404);
  if (mode === "write") {
    const instance = await db.classroomInstance.findUnique({ where: { id: courseId }, select: {
      status: true, activity: { select: { archivedAt: true, chapter: { select: { archivedAt: true, offering: { select: { status: true } } } } } },
    } });
    if (!instance || instance.status.toUpperCase() !== "TEACHING" || instance.activity.archivedAt || instance.activity.chapter.archivedAt
      || instance.activity.chapter.offering.status.toUpperCase() !== "OPEN") throw new PlatformError("CLASSROOM_READ_ONLY", "课堂当前不可修改", 409);
  }
  return course;
}
async function learningScenes(course: Course) {
  const classroomId = earlyProjectClassroomId(course);
  const classroom = classroomId ? await readClassroom(classroomId) : undefined;
  const scenes = classroom ? selectStudentLearningScenes(classroom.scenes) : [];
  if (!scenes.length) throw new PlatformError("LEARNING_CONTENT_UNAVAILABLE", "当前知识课堂内容不可用，请稍后重试", 409);
  return scenes;
}
export async function getEarlyProjectAccessSummary(courseId: string, claims: AuthClaims) {
  if (!isTeacherRole(claims.role)) throw new PlatformError("FORBIDDEN", "仅教师可以查看课堂提前实践名单", 403);
  const course = await authorizedCourse(prisma, courseId, claims, "read");
  const scenes = await learningScenes(course).catch(error => {
    if (error instanceof PlatformError && error.code === "LEARNING_CONTENT_UNAVAILABLE") return [];
    throw error;
  });
  const classroomId = earlyProjectClassroomId(course);
  const students = course.students.map(student => {
    const progress = course.aiLearningProgress?.[student.id];
    const completed = new Set(progress && progress.classroomId === classroomId && progress.completionModelVersion === 2 ? progress.completedScenes : []);
    return { id: student.id, name: student.name, eligible: scenes.length > 0 && getEarlyProjectEligibility(course, student.id, scenes).eligible,
      entered: Boolean(getStudentEarlyProjectEntry(course, student.id)),
      progress: scenes.length ? Math.round(scenes.filter(scene => completed.has(scene.id)).length / scenes.length * 100) : 0 };
  });
  return { access: getEarlyProjectAccess(course), students, eligibleCount: students.filter(student => student.eligible).length,
    enteredCount: students.filter(student => student.entered).length };
}

type MutationResult = { access: EarlyProjectAccess; entry?: EarlyProjectEntry };
async function commitEvent(db: Prisma.TransactionClient, course: Course, claims: AuthClaims, access: EarlyProjectAccess,
  eventType: string, entry?: EarlyProjectEntry) {
  const now = new Date();
  const instance = await db.classroomInstance.findUniqueOrThrow({ where: { id: course.id }, select: { runtimeConfig: true } });
  const version = (course.version ?? 1) + 1;
  await db.classroomInstance.update({ where: { id: course.id }, data: { runtimeConfig: json({ ...object(instance.runtimeConfig), earlyProjectAccess: access, version }) } });
  const participation = entry ? await db.classroomParticipation.findFirst({ where: { instanceId: course.id, enrollment: { userId: claims.sub } }, include: { enrollment: true } }) : null;
  if (entry) {
    if (!participation) throw new PlatformError("STUDENT_NOT_FOUND", "尚未加入当前课堂", 403);
    await db.classroomParticipation.update({ where: { id: participation.id }, data: { stageProgress: json({ ...object(participation.stageProgress), earlyProjectEntry: entry }) } });
  }
  const event = await db.domainEvent.create({ data: { id: randomUUID(), createdAt: now, actorId: claims.sub,
    idempotencyKey: entry ? `early-project-entry:${course.id}:${claims.sub}:${entry.windowId}` : `early-project-access:${course.id}:${version}`,
    offeringId: course.platformContext?.offeringId, classroomInstanceId: course.id, participationId: participation?.id,
    researchKey: participation?.enrollment.researchKey, eventType,
    payload: json({ access, ...(entry ? { entry, studentId: claims.sub, scope: "student" } : { scope: "course" }), courseVersion: version }) } });
  return { version, cursor: `${event.createdAt.toISOString()}~${event.id}` };
}
async function notify(courseId: string, event: Awaited<ReturnType<typeof commitEvent>> | undefined, studentId?: string) {
  if (!event) return;
  try {
    await publishCourseEvent(courseId, { type: "course-updated", courseId, at: new Date().toISOString(), payload: {
      source: "early-project-access", scope: studentId ? "student" : "course", studentId, courseVersion: event.version, eventCursor: event.cursor,
    } });
  } catch (error) {
    console.error("[early-project-access] realtime invalidation failed", { courseId, error: error instanceof Error ? error.message : String(error) });
  }
}
export async function setEarlyProjectAccess(courseId: string, claims: AuthClaims, enabled: boolean): Promise<MutationResult> {
  if (!isTeacherRole(claims.role)) throw new PlatformError("FORBIDDEN", "仅教师可以设置提前项目实践", 403);
  const result = await runMutationTransaction(async db => {
    await lockProjectedCourse(db, courseId);
    const course = await authorizedCourse(db, courseId, claims, "write");
    if (!isEarlyProjectWindow(course)) throw new PlatformError("EARLY_PROJECT_STAGE_UNAVAILABLE", "仅知识讲授紧邻项目实践时可以设置提前实践", 409);
    const access = getEarlyProjectAccess(course);
    if (!enabled && access.lockedAt) throw new PlatformError("EARLY_PROJECT_ACCESS_LOCKED", "已有学生提前进入，本场课堂无法关闭", 409);
    if (access.enabled === enabled) return { access };
    const next = { ...access, enabled };
    const event = await commitEvent(db, course, claims, next, "EARLY_PROJECT_ACCESS_CHANGED");
    return { access: next, event };
  });
  await notify(courseId, result.event);
  return { access: result.access };
}
export async function enterProjectEarly(courseId: string, claims: AuthClaims, windowId: string): Promise<MutationResult> {
  if (claims.role !== "student" || !claims.sub) throw new PlatformError("FORBIDDEN", "仅学生可以提前进入项目实践", 403);
  const studentId = claims.sub;
  const result = await runMutationTransaction(async db => {
    await lockProjectedCourse(db, courseId);
    const course = await authorizedCourse(db, courseId, claims, "write");
    const access = getEarlyProjectAccess(course);
    if (!isEarlyProjectWindow(course)) throw new PlatformError("EARLY_PROJECT_STAGE_UNAVAILABLE", "当前阶段不支持提前进入项目实践", 409);
    if (windowId !== access.windowId) throw new PlatformError("EARLY_PROJECT_WINDOW_CHANGED", "教师已调整课堂阶段，请刷新后重新进入", 409);
    if (!access.enabled) throw new PlatformError("EARLY_PROJECT_ACCESS_DISABLED", "教师尚未开启提前项目实践", 409);
    const existing = getStudentEarlyProjectEntry(course, studentId);
    if (existing) return { access, entry: existing };
    const scenes = await learningScenes(course);
    const eligibility = getEarlyProjectEligibility(course, studentId, scenes);
    if (!eligibility.eligible) throw new PlatformError("EARLY_PROJECT_NOT_ELIGIBLE", eligibility.reason ?? "请先完成全部知识学习及小测", 409);
    const entry = { windowId: access.windowId, enteredAt: new Date().toISOString(), classroomId: earlyProjectClassroomId(course)! };
    const next = { ...access, lockedAt: access.lockedAt ?? entry.enteredAt };
    const event = await commitEvent(db, course, claims, next, "STUDENT_ENTERED_PROJECT_EARLY", entry);
    return { access: next, entry, event };
  });
  await notify(courseId, result.event, studentId);
  return { access: result.access, entry: result.entry };
}
