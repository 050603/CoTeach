import { assignmentConfig, assignmentConfigSchema, assignmentWindow } from "@/lib/assignments/config";
import { bindMaterials, checkWindow, validateAssignmentEdit } from "@/lib/assignments/management";
import { isAdminRole } from "@/lib/auth/roles";
import { enqueueKnowledgeExplanationSnapshot } from "@/lib/courses/knowledge-explanation-enqueue";
import { publicResourcePackageSnapshot } from "@/lib/resource-package/privacy";
import { isValidNewPasswordLength, PASSWORD_LENGTH_HINT } from "@/lib/auth/password-policy";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { lockTemplateGenerationForRemoval, stopTemplateGenerationJobs } from "@/lib/course-generation/job-storage";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { generateInviteCode, normalizeInviteCode } from "@/lib/session/invite-code";
import { ActivityConfigSchema, type ActivityType } from "./activity";
import { applyDirectoryMove, insertChapterBefore, type DirectoryMove } from "./directory-order";
import { SurveyConfigSchema } from "./survey";
import { PostTestConfigSchema } from "./posttest";
import { ExperimentConfigSchema, ExperimentQuestionSchema, evaluationContractVersion, experimentConfigFromActivity, initialClassroomRuntimeConfig, hasCompletedClassroomLearning, isPosttestOpen, publicActivityConfig, publicExperimentQuestions } from "./experiment";
import { buildSurveyAnalytics, surveyCompletion } from "./survey-analytics";
import { countAnonymousResponses, listAnonymousResponses } from "./anonymous-survey";
import { classroomCoverImageUrl } from "./classroom-cover";
import { readClassroomVersionCovers } from "./classroom-version-covers";
import { studentCourseCardCounts } from "./student-course-card";
import { decodePblTemplate } from "./pbl-template";
import { LIBRARY_ACTIVE_STATUSES, LIBRARY_PUBLISHED_STATUSES } from "./course-library-access";
import { CourseReferenceLinksSchema, type CourseReferenceLink } from "./course-reference";
import { normalizeUsername, requireStudentUser, requireTeacherUser, type PlatformDb, type PlatformUser } from "./access";

const ACTIVE_ENROLLMENT_STATUSES = ["ACTIVE", "active", "COMPLETED", "completed"];
const VISIBLE_OFFERING_STATUSES = ["DRAFT", "draft", "OPEN", "open", "FINISHED", "finished", "ARCHIVED", "archived"];
const ENROLLABLE_OFFERING_STATUSES = new Set(["draft", "open"]);
const VISIBLE_CLASSROOM_RUN_STATUSES = ["SCHEDULED", "TEACHING", "FINISHED", "scheduled", "teaching", "finished"];

function jsonValue(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/** Copy the selected immutable version's defaults once, when creating a run. */
function classroomRuntimeConfigFromSnapshot(snapshot: unknown) {
  return {
    ...initialClassroomRuntimeConfig(),
    documentPasteMonitoringEnabled: decodePblTemplate(snapshot)?.pblConfig?.documentPasteMonitoringEnabled === true,
  };
}

function courseDetails(settings: unknown): { outline: string; referenceMaterials: string; referenceLinks: CourseReferenceLink[] } {
  const value = settings && typeof settings === "object" ? settings as Record<string, unknown> : {};
  const referenceLinks = CourseReferenceLinksSchema.safeParse(value.referenceLinks);
  return {
    outline: typeof value.outline === "string" ? value.outline : "",
    referenceMaterials: typeof value.referenceMaterials === "string" ? value.referenceMaterials : "",
    referenceLinks: referenceLinks.success ? referenceLinks.data : [],
  };
}

type CourseResourceRow = { title: string; fileAsset: { id: string; originalName: string; size: bigint; mimeType: string; deletedAt: Date | null } | null };

function formattedFileSize(bytes: bigint): string {
  const value = Number(bytes);
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function courseReferences(settings: unknown, resources: CourseResourceRow[] = []) {
  return [
    ...courseDetails(settings).referenceLinks.map((reference) => ({ ...reference, kind: "link" as const })),
    ...resources.flatMap((resource) => resource.fileAsset && !resource.fileAsset.deletedAt ? [{
      id: resource.fileAsset.id,
      kind: "file" as const,
      title: resource.title || resource.fileAsset.originalName,
      url: `/api/uploads/${resource.fileAsset.id}`,
      fileName: resource.fileAsset.originalName,
      fileSize: formattedFileSize(resource.fileAsset.size),
      mimeType: resource.fileAsset.mimeType,
    }] : []),
  ];
}

function normalizedStatus(value: string): string {
  return value.toLowerCase();
}

function activityTypeForApi(value: string): string {
  const map: Record<string, string> = { CLASSROOM: "Classroom", ASSIGNMENT: "Assignment", QUIZ: "Quiz", FORM: "Form", POSTTEST: "PostTest", RESOURCE: "Resource" };
  return map[value.toUpperCase()] ?? value;
}

function dateOrNull(value?: string | Date | null): Date | null | undefined {
  if (value === null) return null;
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

function parsedActivityConfig(type: string, input: unknown): Record<string, unknown> {
  try {
    const config = ActivityConfigSchema.parse(input);
    if ("experiment" in config) {
      if (type.toUpperCase() !== "CLASSROOM") throw new Error("experiment is only available for classrooms");
      ExperimentConfigSchema.parse(config.experiment);
    }
    if (type.toUpperCase() === "ASSIGNMENT" && ("fields" in config || config.schemaVersion !== 1 || "dueAt" in config)) return assignmentConfigSchema.parse(config);
    if (type.toUpperCase() === "POSTTEST") return PostTestConfigSchema.parse(config);
    return type.toUpperCase() === "FORM" ? SurveyConfigSchema.parse(config) : config;
  } catch {
    throw new PlatformError("INVALID_ACTIVITY_CONFIG", type.toUpperCase() === "POSTTEST" ? "请完善后测题目、选项与题组说明" : type.toUpperCase() === "FORM" ? "请完善问卷题目与单选选项" : type.toUpperCase() === "CLASSROOM" ? "请检查实验模式的前后测题目配置" : "活动配置无效", 400);
  }
}

function activityResourceFileId(type: string, config: unknown): string | null {
  if (type.toUpperCase() !== "RESOURCE" || !config || typeof config !== "object" || Array.isArray(config)) return null;
  const fileId = (config as Record<string, unknown>).fileId;
  return typeof fileId === "string" && fileId.length > 0 ? fileId : null;
}

async function bindActivityResource(db: PlatformDb, input: { activityId: string; fileId: string; offeringId: string; teacherId: string; administrator?: boolean }) {
  const resource = await db.resource.findFirst({ where: { id: input.fileId, fileAssetId: input.fileId, offeringId: input.offeringId, ...(input.administrator ? {} : { createdById: input.teacherId }) }, include: { fileAsset: true } });
  if (!resource || resource.fileAsset?.deletedAt || resource.fileAsset?.mimeType !== "application/pdf") throw new PlatformError("INVALID_ACTIVITY_RESOURCE", "请选择当前教学班中已上传的 PDF 参考资料", 400);
  await db.resource.updateMany({ where: { activityId: input.activityId, id: { not: resource.id } }, data: { activityId: null } });
  await db.resource.update({ where: { id: resource.id }, data: { activityId: input.activityId } });
}


export async function teacherForOffering(claims: AuthClaims, offeringId: string, db: PlatformDb = prisma): Promise<PlatformUser> {
  const teacher = await requireTeacherUser(claims, db);
  const link = await db.courseTeacher.findFirst({ where: { offeringId, userId: teacher.id } });
  if (!isAdminRole(teacher.role) && !link) throw new PlatformError("FORBIDDEN", "无权操作该教学班", 403);
  return teacher;
}

export async function activityForTeacher(claims: AuthClaims, activityId: string, db: PlatformDb = prisma) {
  const teacher = await requireTeacherUser(claims, db);
  const activity = await db.activity.findUnique({ include: { chapter: { include: { offering: true } } }, where: { id: activityId } });
  if (!activity) throw new PlatformError("NOT_FOUND", "活动不存在", 404);
  const owns = await db.courseTeacher.findFirst({ where: { offeringId: activity.chapter.offeringId, userId: teacher.id } });
  if (!isAdminRole(teacher.role) && !owns) throw new PlatformError("FORBIDDEN", "无权操作该活动", 403);
  return activity;
}

function isChapterOpen(chapter: { isOpen: boolean; opensAt: Date | null; archivedAt: Date | null }, at = new Date()): boolean {
  return !chapter.archivedAt && chapter.isOpen && (!chapter.opensAt || chapter.opensAt <= at);
}

function isActivityOpen(chapter: { isOpen: boolean; opensAt: Date | null; archivedAt: Date | null }, activity: { isOpen: boolean; opensAt: Date | null; archivedAt: Date | null }, at = new Date()): boolean {
  return isChapterOpen(chapter, at) && !activity.archivedAt && activity.isOpen && (!activity.opensAt || activity.opensAt <= at);
}

export function isOfferingOpen(invitation: { status?: string; disabledAt: Date | null; expiresAt: Date | null }, offeringStatus: string, at = new Date()): boolean {
  return ENROLLABLE_OFFERING_STATUSES.has(normalizedStatus(offeringStatus))
    && (!invitation.status || normalizedStatus(invitation.status) === "active")
    && !invitation.disabledAt
    && (!invitation.expiresAt || invitation.expiresAt > at);
}

export { isChapterOpen, isActivityOpen };

export async function validateInvitation(code: string, db: PlatformDb = prisma) {
  const invitation = await db.courseInvitation.findUnique({
    where: { code: normalizeInviteCode(code) },
    include: { offering: { include: { teachers: { include: { user: { select: { displayName: true } } } } } } },
  });
  if (!invitation || !isOfferingOpen(invitation, invitation.offering.status)) return null;
  return {
    id: invitation.id,
    code: invitation.code,
    expiresAt: invitation.expiresAt,
    offering: {
      id: invitation.offering.id,
      name: invitation.offering.name,
      description: invitation.offering.description,
      term: invitation.offering.term,
      status: normalizedStatus(invitation.offering.status),
      teacher: invitation.offering.teachers[0]?.user ?? null,
    },
  };
}

export async function registerStudent(input: { invitationCode: string; username: string; displayName: string; password: string }) {
  const username = input.username.normalize("NFKC").trim();
  const usernameKey = normalizeUsername(username);
  const displayName = input.displayName.normalize("NFC").trim();
  if (usernameKey.length < 3 || !displayName) throw new PlatformError("INVALID_INPUT", "学号、姓名或密码不符合要求", 400);
  if (!isValidNewPasswordLength(input.password)) throw new PlatformError("INVALID_INPUT", PASSWORD_LENGTH_HINT, 400);
  const passwordHash = await hashPassword(input.password);
  return runMutationTransaction(async (tx) => {
    // Lock the quota row before checking it; READ COMMITTED alone allows
    // concurrent registrations to spend the same final invitation use.
    const code = normalizeInviteCode(input.invitationCode);
    await tx.$queryRaw`SELECT "id" FROM "CourseInvitation" WHERE "code" = ${code} FOR UPDATE`;
    const invitation = await tx.courseInvitation.findUnique({
      where: { code: normalizeInviteCode(input.invitationCode) },
      include: { offering: { include: { chapters: { where: { archivedAt: null }, include: { activities: { where: { archivedAt: null } } } } } } },
    });
    if (!invitation || !isOfferingOpen(invitation, invitation.offering.status)) throw new PlatformError("INVITE_CODE_INVALID", "课程邀请码无效、已停用或已过期", 404);
    if (invitation.maxUses !== null && invitation.useCount >= invitation.maxUses) throw new PlatformError("INVITE_CODE_EXHAUSTED", "邀请码使用次数已达上限", 409);
    const existing = await tx.user.findUnique({ where: { usernameKey } });
    if (existing) throw new PlatformError("USERNAME_TAKEN", "学号已存在", 409);
    const user = await tx.user.create({ data: { username, usernameKey, displayName, passwordHash, role: "STUDENT", status: "ACTIVE" } });
    const enrollment = await tx.enrollment.create({ data: { userId: user.id, offeringId: invitation.offeringId, status: "ACTIVE" } });
    const activities = invitation.offering.chapters.flatMap((chapter) => chapter.activities);
    if (activities.length) await tx.activityProgress.createMany({ data: activities.map((activity) => ({ id: randomUUID(), enrollmentId: enrollment.id, activityId: activity.id, status: "NOT_STARTED" })) });
    await tx.courseInvitation.update({ where: { id: invitation.id }, data: { useCount: { increment: 1 } } });
    return { user, enrollment, offering: invitation.offering };
  });
}

export async function loginStudent(username: string, password: string) {
  const account = await prisma.user.findUnique({
    where: { usernameKey: normalizeUsername(username) },
    include: { enrollments: { where: { status: { in: ACTIVE_ENROLLMENT_STATUSES } }, include: { offering: { select: { id: true, name: true, status: true } } } } },
  });
  if (!account || account.role.toLowerCase() !== "student" || account.status.toLowerCase() !== "active" || !(await verifyPassword(password, account.passwordHash))) throw new PlatformError("INVALID_CREDENTIALS", "学号或密码错误", 401);
  await prisma.user.update({ where: { id: account.id }, data: { lastLoginAt: new Date() } });
  return account;
}

function studentEnrollmentFilter(userId: string, offeringId?: string) {
  return { userId, offeringId, status: { in: ACTIVE_ENROLLMENT_STATUSES }, offering: { status: { in: VISIBLE_OFFERING_STATUSES } } };
}

const latestStudentClassroom = {
  where: { status: { in: VISIBLE_CLASSROOM_RUN_STATUSES } },
  orderBy: { runNo: "desc" }, take: 1, select: { status: true, templateVersionId: true },
} satisfies Prisma.ClassroomInstanceFindManyArgs;

type CourseCoverSource = {
  id: string; coverImageUrl: string | null;
  chapters: { activities: { type: string; classroomInstances: { templateVersionId: string }[] }[] }[];
};

async function studentCourseCovers(rows: { offering: CourseCoverSource }[]) {
  const versionByOffering = new Map<string, string>();
  for (const { offering } of rows) {
    if (offering.coverImageUrl) continue;
    const classrooms = offering.chapters.flatMap(chapter => chapter.activities.filter(a => a.type.toUpperCase() === "CLASSROOM"));
    const versionId = classrooms.length === 1 ? classrooms[0].classroomInstances[0]?.templateVersionId : null;
    if (versionId) versionByOffering.set(offering.id, versionId);
  }
  const covers = await readClassroomVersionCovers([...versionByOffering.values()]);
  return new Map([...versionByOffering].map(([offeringId, versionId]) => [offeringId, covers.get(versionId) ?? null]));
}

export async function listStudentCourseCards(claims: AuthClaims, singleCourseRedirect: boolean) {
  const user = await requireStudentUser(claims);
  const where = studentEnrollmentFilter(user.id);
  if (singleCourseRedirect) {
    const firstTwo = await prisma.enrollment.findMany({ where, select: { offeringId: true }, take: 2 });
    if (firstTwo.length < 2) return { redirectOfferingId: firstTwo[0]?.offeringId ?? null, cards: [] };
  }
  const release = { archivedAt: true, isOpen: true, opensAt: true } as const;
  const rows = await prisma.enrollment.findMany({
    where, orderBy: { joinedAt: "asc" },
    select: {
      activityProgress: { where: { status: { in: ["COMPLETED", "completed"] } }, select: { activityId: true } },
      offering: { select: {
        id: true, name: true, description: true, coverImageUrl: true, status: true, startsAt: true, term: true,
        teachers: { take: 1, select: { user: { select: { displayName: true } } } },
        chapters: { where: { archivedAt: null }, select: { ...release,
          activities: { where: { archivedAt: null }, select: { ...release, id: true, type: true, classroomInstances: latestStudentClassroom } },
        } },
      } },
    },
  });
  const covers = await studentCourseCovers(rows);
  const at = new Date();
  const cards = rows.map(({ offering, activityProgress }) => {
    const { teachers, chapters, ...card } = offering;
    const completed = new Set(activityProgress.map(row => row.activityId));
    const counts = studentCourseCardCounts(chapters.map(chapter => ({
      activities: chapter.activities.map(activity => ({
        type: activityTypeForApi(activity.type),
        isOpen: normalizedStatus(offering.status) !== "draft" && isActivityOpen(chapter, activity, at),
        classroomStatus: activity.classroomInstances[0]?.status.toLowerCase() ?? null,
        progress: { status: completed.has(activity.id) ? "completed" : "not_started" },
      })),
    })));
    return { ...card, ...counts, startsAt: offering.startsAt?.toISOString() ?? null, status: normalizedStatus(offering.status), teacher: teachers[0]?.user ?? null, coverImageUrl: offering.coverImageUrl ?? covers.get(offering.id) ?? null };
  });
  return { redirectOfferingId: null, cards };
}

export async function listStudentOfferings(claims: AuthClaims, offeringId?: string) {
  const user = await requireStudentUser(claims);
  const rows = await prisma.enrollment.findMany({
    where: studentEnrollmentFilter(user.id, offeringId),
    include: {
      offering: {
        include: {
          teachers: { include: { user: { select: { displayName: true } } } },
          resources: { where: { activityId: null }, orderBy: { createdAt: "asc" }, select: { title: true, fileAsset: { select: { id: true, originalName: true, size: true, mimeType: true, deletedAt: true } } } },
          chapters: {
            where: { archivedAt: null },
            orderBy: { position: "asc" },
            include: { activities: {
              where: { archivedAt: null },
              orderBy: { position: "asc" },
              select: { id: true, archivedAt: true, type: true, title: true, description: true, position: true, isOpen: true, opensAt: true, config: offeringId === undefined, classroomInstances: latestStudentClassroom },
            } },
          },
        },
      },
      activityProgress: { select: { activityId: true, status: true, startedAt: true, completedAt: true, lastAccessedAt: true } },
      assignmentStates: {select:{activityId:true, extendedUntil:true, draftVersion:true}},
      submissions: {where:{activity:{type:{in:["ASSIGNMENT","Assignment"]}}}, distinct:["activityId"],
        orderBy:[{submittedAt:"desc"},{id:"desc"}],select:{activityId:true,submittedAt:true,assignmentGrade:{select:{publishedAt:true}}}},
    },
    orderBy: { joinedAt: "asc" },
  });
  const ids = offeringId ? rows.flatMap(row => row.offering.chapters.flatMap(chapter =>
    chapter.activities.filter(a => a.type.toUpperCase() === "ASSIGNMENT").map(a => a.id))) : [];
  const configs = new Map((ids.length ? await prisma.activity.findMany({where:{id:{in:ids}},select:{id:true,config:true}}) : [])
    .map(item => [item.id,assignmentConfig(item.config)]));
  const covers = await studentCourseCovers(rows);
  const at = new Date();
  return rows.map((row) => {
    const progressByActivity = new Map(row.activityProgress.map(progress => [progress.activityId, progress]));
    const courseReleased = normalizedStatus(row.offering.status) !== "draft";
    return {
      id: row.offering.id,
      name: row.offering.name,
      description: row.offering.description,
      coverImageUrl: row.offering.coverImageUrl ?? covers.get(row.offering.id) ?? null,
      ...courseDetails(row.offering.settings),
      courseReferences: courseReferences(row.offering.settings, row.offering.resources),
      term: row.offering.term,
      startsAt: row.offering.startsAt?.toISOString() ?? null,
      endsAt: row.offering.endsAt?.toISOString() ?? null,
      status: normalizedStatus(row.offering.status),
      teacher: row.offering.teachers[0]?.user ?? null,
      enrollment: { id: row.id, joinedAt: row.joinedAt },
      chapters: row.offering.chapters.map((chapter) => ({
        id: chapter.id, title: chapter.title, description: chapter.description, position: chapter.position,
        isOpen: courseReleased && isChapterOpen(chapter, at), opensAt: chapter.opensAt?.toISOString() ?? null,
        activities: chapter.activities.map((activity) => {
          const progress = progressByActivity.get(activity.id);
          const open = courseReleased && isActivityOpen(chapter, activity, at);
          const type = activityTypeForApi(activity.type);
          const classroomRun = activity.classroomInstances[0];
          const state = row.assignmentStates?.find(entry => entry.activityId === activity.id);
          const latest = row.submissions?.find(entry => entry.activityId === activity.id);
          const window = type === "Assignment" ? assignmentWindow((configs.get(activity.id) ?? assignmentConfig(activity.config)).dueAt, state?.extendedUntil, at) : null;
          return {
            id: activity.id, type, title: activity.title, description: !open && type === "Assignment" ? null : activity.description, position: activity.position, opensAt: activity.opensAt?.toISOString() ?? null, isOpen: open,
            progress: progress ? { status: normalizedStatus(progress.status), startedAt: progress.startedAt?.toISOString() ?? null, completedAt: progress.completedAt?.toISOString() ?? null, lastAccessedAt: progress.lastAccessedAt?.toISOString() ?? null } : { status: "not_started" },
            ...(window ? {assignment: {...window,
              canSubmit: open && !window.expired && normalizedStatus(row.offering.status) === "open" && normalizedStatus(row.status) === "active",
              hasDraft: Boolean(state?.draftVersion), submittedAt:latest?.submittedAt.toISOString() ?? null,
              published:Boolean(latest?.assignmentGrade?.publishedAt),
            }} : {}),
            ...(open && offeringId === undefined ? { config: publicActivityConfig(activity.config) } : {}),
            ...(open && type === "Classroom" ? { classroomStatus: classroomRun ? normalizedStatus(classroomRun.status) : null } : {}),
          };
        }),
      })),
    };
  });
}

export async function getStudentActivity(claims: AuthClaims, activityId: string, options: { refresh?: boolean; page?: boolean } = {}) {
  const user = await requireStudentUser(claims);
  const activity = await prisma.activity.findUnique({
    where: { id: activityId },
    include: {
      chapter: { include: { offering: { select: { id: true, name: true, status: true } } } },
      classroomInstances: {
        where: { status: { in: VISIBLE_CLASSROOM_RUN_STATUSES } }, orderBy: { runNo: "desc" },
        include: { templateVersion: { select: { id: true, version: true, snapshot: !options.page, mediaRefs: !options.page } } },
      },
    },
  });
  if (!activity || activity.archivedAt) throw new PlatformError("NOT_FOUND", "活动不存在", 404);
  const offering = activity.chapter.offering;
  if (!VISIBLE_OFFERING_STATUSES.includes(offering.status) || normalizedStatus(offering.status) === "draft") throw new PlatformError("COURSE_NOT_OPEN", "课程尚未开放学习", 403);
  const enrollment = await prisma.enrollment.findUnique({ where: { userId_offeringId: { userId: user.id, offeringId: offering.id } }, include: { activityProgress: { where: { activityId } } } });
  if (!enrollment || !ACTIVE_ENROLLMENT_STATUSES.includes(enrollment.status)) throw new PlatformError("ENROLLMENT_REQUIRED", "请先加入教学班", 403);
  const open = isActivityOpen(activity.chapter, activity, new Date());
  let progress = enrollment.activityProgress[0] ?? null;
  const reviewingClassroom = activity.type.toUpperCase() === "CLASSROOM"
    && normalizedStatus(activity.classroomInstances[0]?.status ?? "") === "finished";
  if (!options.refresh && !reviewingClassroom && open && normalizedStatus(offering.status) === "open" && normalizedStatus(enrollment.status) === "active") {
    const accessedAt = new Date();
    progress = await runMutationTransaction(async (tx) => {
      const key = { enrollmentId: enrollment.id, activityId };
      // Access only touches the timestamp on existing rows. A submission may
      // have completed since the activity/enrollment snapshot was loaded.
      await tx.activityProgress.upsert({
        where: { enrollmentId_activityId: key },
        create: { id: randomUUID(), ...key, status: "IN_PROGRESS", startedAt: accessedAt, lastAccessedAt: accessedAt },
        update: { lastAccessedAt: accessedAt },
      });
      await tx.activityProgress.updateMany({
        where: { ...key, status: { in: ["NOT_STARTED", "not_started"] } },
        data: { status: "IN_PROGRESS", startedAt: accessedAt },
      });
      return tx.activityProgress.findUniqueOrThrow({ where: { enrollmentId_activityId: key } });
    });
    await appendLearningEvents(claims, [{ idempotencyKey: `activity-opened:${activity.id}:${enrollment.id}`, type: "activity_opened", occurredAt: accessedAt.toISOString(), offeringId: offering.id, chapterId: activity.chapterId, activityId, source: "platform" }]);
  }
  if (activity.type.toUpperCase() === "CLASSROOM" && open && normalizedStatus(offering.status) === "open" && normalizedStatus(enrollment.status) === "active" && activity.classroomInstances[0] && ["scheduled", "teaching"].includes(normalizedStatus(activity.classroomInstances[0].status)) && experimentConfigFromActivity(activity.config)) {
    const { ensureExperimentAssignment } = await import("./experiment-service");
    await ensureExperimentAssignment(activity.classroomInstances[0].id, enrollment.id);
  }
  const instanceIds = activity.classroomInstances.map((instance) => instance.id);
  const [experimentRows, assignments, participations, covers] = activity.type.toUpperCase() === "CLASSROOM" && instanceIds.length
    ? await Promise.all([
      prisma.experimentAssessmentSubmission.findMany({
        where: { instanceId: { in: instanceIds }, enrollmentId: enrollment.id },
        select: { instanceId: true, phase: true },
      }),
      prisma.experimentAssessmentAssignment.findMany({
        where: { instanceId: { in: instanceIds }, enrollmentId: enrollment.id },
        select: { instanceId: true, pretestForm: true, posttestForm: true },
      }),
      prisma.classroomParticipation.findMany({
        where: { instanceId: { in: instanceIds }, enrollmentId: enrollment.id },
        select: { instanceId: true, completedAt: true, firstEnteredAt: true, lastEnteredAt: true },
      }),
      options.page ? readClassroomVersionCovers(activity.classroomInstances.map(instance => instance.templateVersionId)) : new Map<string, string>(),
    ]) : [[], [], [], new Map<string, string>()];
  const submitted = (instanceId: string, phase: string) => experimentRows.some((row) => row.instanceId === instanceId && row.phase === phase);
  const posttestAvailable = (instance: typeof activity.classroomInstances[number]) => open
    && normalizedStatus(offering.status) === "open" && normalizedStatus(enrollment.status) === "active"
    && isPosttestOpen(instance.status, instance.runtimeConfig)
    && submitted(instance.id, "pretest")
    && hasCompletedClassroomLearning(participations.find((row) => row.instanceId === instance.id));
  const instances = activity.classroomInstances.map(instance => {
    const assignment = open ? assignments.find(row => row.instanceId === instance.id) : null;
    const pretest = assignment ? ExperimentQuestionSchema.array().safeParse(assignment.pretestForm) : null;
    const posttest = assignment ? ExperimentQuestionSchema.array().safeParse(assignment.posttestForm) : null;
    const posttestSubmitted = submitted(instance.id, "posttest");
    const available = posttestAvailable(instance);
    const releasedPosttest = available || posttestSubmitted;
    const valid = pretest?.success && posttest?.success;
    return {
      id: instance.id, runNo: instance.runNo, status: normalizedStatus(instance.status),
      evaluationContractVersion: evaluationContractVersion(instance.runtimeConfig), posttestAvailable: available,
      startedAt: instance.startedAt, endedAt: instance.endedAt,
      coverImageUrl: options.page ? covers.get(instance.templateVersionId) ?? null : classroomCoverImageUrl(instance.templateVersion.snapshot),
      experiment: valid && !options.page ? { enabled: true, pretest: publicExperimentQuestions(pretest.data), posttest: releasedPosttest ? publicExperimentQuestions(posttest.data) : [] } : null,
      ...(options.page && valid ? { assessmentCounts: { pretest: pretest.data.length, posttest: releasedPosttest ? posttest.data.length : 0 } } : {}),
      pretestSubmitted: submitted(instance.id, "pretest"), posttestSubmitted,
    };
  });
  const current = activity.classroomInstances[0];
  return {
    id: activity.id,
    version: activity.version,
    type: activityTypeForApi(activity.type),
    title: activity.title,
    description: !open && activity.type.toUpperCase() === "ASSIGNMENT" ? null : activity.description,
    config: open ? publicActivityConfig(activity.config)
      : activity.type.toUpperCase() === "FORM" && SurveyConfigSchema.safeParse(activity.config).data?.anonymous
        ? { anonymous: true } : null,
    experiment: instances[0]?.experiment ?? null,
    isOpen: open,
    chapter: { id: activity.chapter.id, title: activity.chapter.title, position: activity.chapter.position },
    offering: { id: offering.id, name: offering.name, status: normalizedStatus(offering.status) },
    enrollment: { id: enrollment.id },
    progress: progress ? { status: normalizedStatus(progress.status), startedAt: progress.startedAt, completedAt: progress.completedAt, lastAccessedAt: progress.lastAccessedAt, progressData: progress.progressData } : { status: "not_started", startedAt: null, completedAt: null, lastAccessedAt: null },
    instances,
    instance: current ? {
      ...(options.page ? {} : { ...current, templateVersion: classroomVersionResponse(current.templateVersion, current.libraryReuse, true) }),
      ...instances[0],
      canWrite: open && normalizedStatus(offering.status) === "open" && normalizedStatus(enrollment.status) === "active" && normalizedStatus(current.status) === "teaching",
    } : null,
  };
}

export async function joinOffering(claims: AuthClaims, invitationCode: string) {
  return runMutationTransaction(async (tx) => {
    const user = await requireStudentUser(claims, tx);
    const code = normalizeInviteCode(invitationCode);
    await tx.$queryRaw`SELECT "id" FROM "CourseInvitation" WHERE "code" = ${code} FOR UPDATE`;
    // A user can join through different invitations concurrently. Serialize
    // their enrollment creation as well as consumption of this invitation.
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
    const invitation = await tx.courseInvitation.findUnique({ where: { code }, include: { offering: { include: { chapters: { where: { archivedAt: null }, include: { activities: { where: { archivedAt: null } } } } } } } });
    if (!invitation || !isOfferingOpen(invitation, invitation.offering.status)) throw new PlatformError("INVITE_CODE_INVALID", "课程邀请码无效、已停用或已过期", 404);
    const existing = await tx.enrollment.findUnique({ where: { userId_offeringId: { userId: user.id, offeringId: invitation.offeringId } } });
    if (existing) return { id: existing.id, offeringId: existing.offeringId, status: normalizedStatus(existing.status) };
    if (invitation.maxUses !== null && invitation.useCount >= invitation.maxUses) throw new PlatformError("INVITE_CODE_EXHAUSTED", "邀请码使用次数已达上限", 409);
    const enrollment = await tx.enrollment.create({ data: { userId: user.id, offeringId: invitation.offeringId, status: "ACTIVE" } });
    const activities = invitation.offering.chapters.flatMap((chapter) => chapter.activities);
    if (activities.length) await tx.activityProgress.createMany({ data: activities.map((activity) => ({ id: randomUUID(), enrollmentId: enrollment.id, activityId: activity.id, status: "NOT_STARTED" })) });
    await tx.courseInvitation.update({ where: { id: invitation.id }, data: { useCount: { increment: 1 } } });
    return { id: enrollment.id, offeringId: enrollment.offeringId, status: normalizedStatus(enrollment.status) };
  });
}

async function teacherOfferingScope(claims: AuthClaims, scope?: "mine"): Promise<Prisma.CourseOfferingWhereInput> {
  const teacher = await requireTeacherUser(claims);
  return isAdminRole(teacher.role) && scope !== "mine" ? {} : { teachers: { some: { userId: teacher.id } } };
}

export async function listTeacherOfferingCards(claims: AuthClaims, scope?: "mine") {
  const offerings = await prisma.courseOffering.findMany({
    where: await teacherOfferingScope(claims, scope),
    orderBy: { updatedAt: "desc" },
    select: {
      id: true, name: true, description: true, term: true, startsAt: true, coverImageUrl: true, status: true,
      teachers: { select: { role: true, user: { select: { id: true, displayName: true, username: true } } } },
      chapters: { where: { archivedAt: null }, select: { _count: { select: { activities: { where: { archivedAt: null } } } } } },
    },
  });
  return offerings.map(({ teachers, chapters, ...card }) => ({
    ...card, startsAt: card.startsAt?.toISOString() ?? null, status: normalizedStatus(card.status), chapterCount: chapters.length,
    activityCount: chapters.reduce((sum, chapter) => sum + chapter._count.activities, 0),
    owner: (teachers.find(link => link.role.toUpperCase() === "OWNER") ?? teachers[0])?.user ?? null,
  }));
}

export async function getTeacherOfferingDetail(claims: AuthClaims, offeringId: string) {
  const offering = await prisma.courseOffering.findFirst({
    where: { ...await teacherOfferingScope(claims), id: offeringId },
    select: {
      id: true, name: true, term: true, description: true, startsAt: true, endsAt: true, coverImageUrl: true,
      status: true, settings: true, version: true, createdAt: true, updatedAt: true,
      invitations: { where: { status: { in: ["ACTIVE", "active"] } }, orderBy: { createdAt: "desc" }, take: 1, select: { code: true } },
      resources: { where: { activityId: null }, orderBy: { createdAt: "asc" }, select: {
        title: true, fileAsset: { select: { id: true, originalName: true, size: true, mimeType: true, deletedAt: true } },
      } },
      chapters: { where: { archivedAt: null }, orderBy: { position: "asc" }, select: {
        id: true, title: true, isOpen: true, version: true,
        activities: { where: { archivedAt: null }, orderBy: { position: "asc" }, select: {
          id: true, title: true, type: true, description: true, isOpen: true, version: true, config: true,
          _count: { select: { submissions: true, progress: { where: { OR: [{ completedAt: { not: null } }, { status: { in: ["COMPLETED", "completed"] } }] } } } },
          classroomInstances: { orderBy: { runNo: "desc" }, take: 1, select: {
            id: true, status: true, templateVersionId: true, templateVersion: { select: { template: { select: { id: true, title: true } } } },
          } },
        } },
      } },
      _count: { select: { enrollments: { where: { status: { in: ACTIVE_ENROLLMENT_STATUSES } } } } },
    },
  });
  if (!offering) throw new PlatformError("NOT_FOUND", "课程不存在或您没有访问权限", 404);
  const coverByVersion = await readClassroomVersionCovers(offering.chapters.flatMap(chapter => chapter.activities.flatMap(
    activity => activity.classroomInstances.map(instance => instance.templateVersionId),
  )));
  const assignmentIds = offering.chapters.flatMap(chapter => chapter.activities.filter(row => row.type.toUpperCase() === "ASSIGNMENT").map(row => row.id));
  const countsByAssignment = new Map<string, number>();
  if (assignmentIds.length) {
    const records = await prisma.activitySubmission.groupBy({by:["activityId","enrollmentId"],where:{
      activityId:{in:assignmentIds},enrollment:{offeringId,status:{in:ACTIVE_ENROLLMENT_STATUSES}},
    }});
    for (const row of records) countsByAssignment.set(row.activityId,(countsByAssignment.get(row.activityId) ?? 0)+1);
  }
  const { settings, resources, invitations, chapters, _count, ...fields } = offering;
  return {
    ...fields, startsAt: fields.startsAt?.toISOString() ?? null, endsAt: fields.endsAt?.toISOString() ?? null,
    status: normalizedStatus(fields.status), ...courseDetails(settings), courseReferences: courseReferences(settings, resources),
    invitation: invitations[0] ?? null, studentCount: _count.enrollments,
    chapters: chapters.map(chapter => ({
      ...chapter, activities: chapter.activities.map(({ _count: counts, classroomInstances, ...activity }) => {
        const latest = classroomInstances[0];
        return {
          ...(activity.type.toUpperCase() === "ASSIGNMENT" ? {assignment:{submitted:countsByAssignment.get(activity.id) ?? 0,
            total:_count.enrollments, dueAt:assignmentConfig(activity.config).dueAt}} : {}),
          ...activity, type: activityTypeForApi(activity.type), hasResponses: counts.submissions > 0 || counts.progress > 0,
          config: activity.config && typeof activity.config === "object" && !Array.isArray(activity.config) ? activity.config : undefined,
          templateId: latest?.templateVersion.template.id ?? null, templateTitle: latest?.templateVersion.template.title ?? null,
          templateVersionId: latest?.templateVersionId ?? null, instances: classroomInstances.map(instance => ({
            id: instance.id, status: normalizedStatus(instance.status), coverImageUrl: coverByVersion.get(instance.templateVersionId) ?? null,
          })),
        };
      }),
    })),
  };
}

export async function getTeacherExperimentActivity(claims: AuthClaims, offeringId: string, activityId: string) {
  const activity = await prisma.activity.findFirst({
    where: { id: activityId, type: { equals: "classroom", mode: "insensitive" }, archivedAt: null,
      chapter: { offeringId, archivedAt: null, offering: await teacherOfferingScope(claims) } },
    select: { id: true, title: true, version: true, config: true, chapter: { select: { title: true, offering: { select: { name: true } } } } },
  });
  if (!activity) throw new PlatformError("NOT_FOUND", "课堂不存在，或您没有编辑权限", 404);
  return activity;
}

export async function listTeacherExperimentSources(claims: AuthClaims) {
  const activities = await prisma.activity.findMany({
    where: { type: { equals: "classroom", mode: "insensitive" }, archivedAt: null,
      config: { path: ["experiment"], not: Prisma.AnyNull },
      chapter: { archivedAt: null, offering: await teacherOfferingScope(claims) } },
    orderBy: [{ chapter: { offering: { updatedAt: "desc" } } }, { chapter: { position: "asc" } }, { position: "asc" }],
    select: { id: true, title: true, config: true, chapter: { select: { title: true, offering: { select: { name: true } } } } },
  });
  return activities.flatMap(activity => {
    const config = ExperimentConfigSchema.safeParse((activity.config as Record<string, unknown> | null)?.experiment);
    if (!config.success || !(config.data.scenarioPair || config.data.sharedQuestions.length || config.data.pretest.length || config.data.posttest.length)) return [];
    return [{ id: activity.id, title: activity.title, course: activity.chapter.offering.name, chapter: activity.chapter.title, config: config.data }];
  });
}

export async function listTeacherOfferings(claims: AuthClaims, scope?: "mine") {
  const offerings = await prisma.courseOffering.findMany({
    where: await teacherOfferingScope(claims, scope),
    include: {
      teachers: { include: { user: { select: { id: true, username: true, displayName: true } } } },
      invitations: { where: { status: { in: ["ACTIVE", "active"] } }, orderBy: { createdAt: "desc" }, take: 1 },
      resources: { where: { activityId: null }, orderBy: { createdAt: "asc" }, include: { fileAsset: true } },
      chapters: { where: { archivedAt: null }, orderBy: { position: "asc" }, include: { activities: { where: { archivedAt: null }, orderBy: { position: "asc" }, include: { classroomInstances: { orderBy: { runNo: "desc" }, take: 1, include: { templateVersion: { select: { id: true, templateId: true, version: true, status: true, snapshot: true } } } }, _count: { select: { submissions: true, progress: { where: { OR: [{ completedAt: { not: null } }, { status: { in: ["COMPLETED", "completed"] } }] } } } } } } } },
      _count: { select: { enrollments: { where: { status: { in: ACTIVE_ENROLLMENT_STATUSES } } } } },
    },
    orderBy: { updatedAt: "desc" },
  });
  return offerings.map((offering) => ({ ...offering, owner: (offering.teachers?.find(link => link.role.toUpperCase() === "OWNER") ?? offering.teachers?.[0])?.user ?? null, ...courseDetails(offering.settings), courseReferences: courseReferences(offering.settings, offering.resources), resources: undefined, status: normalizedStatus(offering.status), invitation: offering.invitations[0] ?? null, invitations: undefined, studentCount: offering._count.enrollments, _count: undefined, chapters: offering.chapters.map((chapter) => ({ ...chapter, activities: chapter.activities.map((activity) => ({ ...activity, hasResponses: (activity._count?.submissions ?? 0) > 0 || (activity._count?.progress ?? 0) > 0, _count: undefined, type: activityTypeForApi(activity.type), templateId: activity.classroomInstances[0]?.templateVersion.templateId ?? null, templateVersionId: activity.classroomInstances[0]?.templateVersion.id ?? null, instances: activity.classroomInstances.map((instance) => ({ ...instance, templateVersion: classroomVersionResponse(instance.templateVersion, instance.libraryReuse), status: normalizedStatus(instance.status), templateId: instance.templateVersion.templateId, templateVersionId: instance.templateVersion.id, coverImageUrl: classroomCoverImageUrl(instance.templateVersion.snapshot) })) })) })) }));
}

export async function createOffering(claims: AuthClaims, input: { name: string; description?: string; term?: string; startsAt?: string; endsAt?: string; coverImageUrl?: string | null; outline?: string; referenceMaterials?: string; referenceLinks?: CourseReferenceLink[] }) {
  const teacher = await requireTeacherUser(claims);
  return prisma.courseOffering.create({
    data: {
      name: input.name,
      coverImageUrl: input.coverImageUrl,
      settings: { outline: input.outline ?? "", referenceMaterials: input.referenceMaterials ?? "", referenceLinks: input.referenceLinks ?? [] },
      description: input.description,
      term: input.term,
      startsAt: dateOrNull(input.startsAt),
      endsAt: dateOrNull(input.endsAt),
      status: "DRAFT",
      teachers: { create: { userId: teacher.id, role: "OWNER" } },
    },
    include: { teachers: { include: { user: { select: { id: true, displayName: true, username: true } } } } },
  });
}

export async function updateOffering(claims: AuthClaims, offeringId: string, data: { name?: string; description?: string; term?: string; status?: string; startsAt?: string | null; endsAt?: string | null; coverImageUrl?: string | null; outline?: string; referenceMaterials?: string; referenceLinks?: CourseReferenceLink[]; version?: number }) {
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CourseOffering" WHERE "id" = ${offeringId} FOR UPDATE`;
    await teacherForOffering(claims, offeringId, tx);
    const current = await tx.courseOffering.findUnique({ where: { id: offeringId } });
    if (!current) throw new PlatformError("NOT_FOUND", "教学班不存在", 404);
    if (data.version !== undefined && data.version !== current.version) throw new PlatformError("VERSION_CONFLICT", "教学班已被其他操作更新", 409);
    return tx.courseOffering.update({ where: { id: offeringId }, data: { name: data.name, description: data.description, term: data.term, status: data.status?.toUpperCase(), startsAt: dateOrNull(data.startsAt), endsAt: dateOrNull(data.endsAt), coverImageUrl: data.coverImageUrl, settings: { ...(current.settings && typeof current.settings === "object" && !Array.isArray(current.settings) ? current.settings : {}), ...courseDetails(current.settings), ...(data.outline !== undefined ? { outline: data.outline } : {}), ...(data.referenceMaterials !== undefined ? { referenceMaterials: data.referenceMaterials } : {}), ...(data.referenceLinks !== undefined ? { referenceLinks: data.referenceLinks } : {}) }, version: { increment: 1 } } });
  });
}

async function lockDirectory(tx: Prisma.TransactionClient, claims: AuthClaims, offeringId: string) {
  const [offering] = await tx.$queryRaw<{ status: string; archivedAt: Date | null }[]>`
    SELECT "status", "archivedAt" FROM "CourseOffering" WHERE "id" = ${offeringId} FOR UPDATE`;
  await teacherForOffering(claims, offeringId, tx);
  if (!offering) throw new PlatformError("NOT_FOUND", "教学班不存在", 404);
  if (offering.archivedAt || offering.status.toUpperCase() === "ARCHIVED") throw new PlatformError("READ_ONLY", "教学班已归档", 409);
}

export async function moveDirectoryItem(claims: AuthClaims, offeringId: string, input: DirectoryMove) {
  return runMutationTransaction(async tx => {
    await lockDirectory(tx, claims, offeringId);
    await applyDirectoryMove(tx, offeringId, input);
  });
}

export async function createChapter(claims: AuthClaims, offeringId: string, input: { title: string; description?: string; position?: number; beforeId?: string }) {
  return runMutationTransaction(async (tx) => {
    await lockDirectory(tx, claims, offeringId);
    const position = input.beforeId
      ? await insertChapterBefore(tx, offeringId, input.beforeId)
      : input.position ?? ((await tx.chapter.aggregate({ where: { offeringId }, _max: { position: true } }))._max.position ?? -1) + 1;
    return tx.chapter.create({ data: { offeringId, title: input.title, description: input.description, position, isOpen: false } });
  });
}

async function readyTemplateVersion(claims: AuthClaims, templateVersionId: string, db: PlatformDb, missingStatus = 400) {
  const teacher = await requireTeacherUser(claims, db);
  const version = await db.classroomTemplateVersion.findUnique({
    where: { id: templateVersionId },
    include: {
      template: { select: { ownerId: true, status: true } },
      libraryEntries: { where: { teacherId: teacher.id }, select: { teacherId: true } },
    },
  });
  const owned = version && LIBRARY_ACTIVE_STATUSES.includes(version.template.status)
    && (version.template.ownerId === teacher.id || isAdminRole(teacher.role));
  const libraryReuse = Boolean(version?.libraryEntries.length && version.libraryAssets && version.template.ownerId !== teacher.id);
  if (!version || !LIBRARY_PUBLISHED_STATUSES.includes(version.status) || (!owned && !libraryReuse)) {
    throw new PlatformError(missingStatus === 404 ? "NOT_FOUND" : "TEMPLATE_NOT_READY", "请选择课程库中已发布的课堂内容", missingStatus);
  }
  return { version, libraryReuse };
}

function classroomVersionResponse<T extends { libraryAssets?: unknown; mediaRefs?: unknown; snapshot: unknown }>(version: T, libraryReuse: boolean, student = false) {
  const { libraryAssets, mediaRefs, ...fields } = version;
  void libraryAssets;
  return {
    ...fields,
    ...(libraryReuse || mediaRefs === undefined ? {} : { mediaRefs }),
    snapshot: student || libraryReuse ? publicResourcePackageSnapshot(version.snapshot, libraryReuse) : version.snapshot,
  };
}

export async function createActivity(claims: AuthClaims, offeringId: string, chapterId: string, input: { type: ActivityType; title: string; description?: string; isOpen?: boolean; opensAt?: string | null; position?: number; templateVersionId?: string; config?: unknown }) {
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Chapter" WHERE "id" = ${chapterId} FOR UPDATE`;
    const teacher = await teacherForOffering(claims, offeringId, tx);
    const chapter = await tx.chapter.findFirst({ where: { id: chapterId, offeringId, archivedAt: null } });
    if (!chapter) throw new PlatformError("NOT_FOUND", "章节不存在", 404);
    if (input.type.toUpperCase() === "CLASSROOM" && !input.templateVersionId) throw new PlatformError("TEMPLATE_REQUIRED", "请选择要绑定的课程版本", 400);
    const position = input.position ?? ((await tx.activity.aggregate({ where: { chapterId }, _max: { position: true } }))._max.position ?? -1) + 1;
    const config = input.config === undefined && input.type !== "PostTest" ? undefined : parsedActivityConfig(input.type, input.config ?? {});
    const selectedVersion = input.templateVersionId ? await readyTemplateVersion(claims, input.templateVersionId, tx) : null;
    if (selectedVersion?.libraryReuse) {
      const { version } = selectedVersion;
      await assertTemplateReviewForPublication(version.snapshot, version.template.ownerId, version.templateId);
    }
    const assignment = input.type === "Assignment" ? assignmentConfig(config) : null;
    if (assignment) {
      checkWindow(assignment,input.opensAt);
      const offering = await tx.courseOffering.findUniqueOrThrow({where:{id:offeringId},select:{status:true}});
      if (offering.status.toUpperCase() === "ARCHIVED") throw new PlatformError("READ_ONLY","教学班已归档",409);
      if (input.isOpen && !chapter.isOpen) await tx.chapter.update({where:{id:chapterId},data:{isOpen:true,version:{increment:1}}});
    }
    const created = await tx.activity.create({ data: { chapterId, type: input.type.toUpperCase(), title: input.title, description: input.description, position,
      isOpen: assignment ? Boolean(input.isOpen) : false, opensAt: assignment ? dateOrNull(input.opensAt) : undefined,
      config: config === undefined ? undefined : jsonValue(config) } });
    if (assignment) await bindMaterials(tx,assignment,offeringId,created.id,teacher.id);
    if (input.type.toUpperCase() === "CLASSROOM" && selectedVersion) {
      const { version, libraryReuse } = selectedVersion;
      await tx.classroomInstance.create({ data: { activityId: created.id, templateVersionId: version.id, libraryReuse, runNo: 1, status: "SCHEDULED", runtimeConfig: classroomRuntimeConfigFromSnapshot(version.snapshot) } });
    }
    const resourceFileId = activityResourceFileId(input.type, config);
    if (resourceFileId) await bindActivityResource(tx, { activityId: created.id, fileId: resourceFileId, offeringId, teacherId: teacher.id, administrator: isAdminRole(teacher.role) });
    return created;
  });
}

export async function updateChapter(claims: AuthClaims, chapterId: string, data: { title?: string; description?: string; isOpen?: boolean; opensAt?: string | null; position?: number; version?: number }) {
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Chapter" WHERE "id" = ${chapterId} FOR UPDATE`;
    const chapter = await tx.chapter.findUnique({ where: { id: chapterId } });
    if (!chapter) throw new PlatformError("NOT_FOUND", "章节不存在", 404);
    await teacherForOffering(claims, chapter.offeringId, tx);
    if (data.version !== undefined && data.version !== chapter.version) throw new PlatformError("VERSION_CONFLICT", "章节已被其他操作更新", 409);
    if (data.isOpen === false) {
      await tx.activity.updateMany({
        where: { chapterId, archivedAt: null, isOpen: true },
        data: { isOpen: false, version: { increment: 1 } },
      });
    }
    return tx.chapter.update({ where: { id: chapterId }, data: { title: data.title, description: data.description, isOpen: data.isOpen, opensAt: dateOrNull(data.opensAt), position: data.position, version: { increment: 1 } } });
  });
}

export async function updateActivity(claims: AuthClaims, activityId: string, data: { title?: string; description?: string; isOpen?: boolean; opensAt?: string | null; position?: number; config?: unknown; templateVersionId?: string | null; version?: number }) {
  return runMutationTransaction(async (tx) => {
    const activityParent = await tx.activity.findUnique({ where: { id: activityId }, select: { chapterId: true } });
    if (!activityParent) throw new PlatformError("NOT_FOUND", "活动不存在", 404);
    await tx.$queryRaw`SELECT "id" FROM "Chapter" WHERE "id" = ${activityParent.chapterId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${activityId} FOR UPDATE`;
    const activity = await activityForTeacher(claims, activityId, tx);
    if (data.version !== undefined && data.version !== activity.version) throw new PlatformError("VERSION_CONFLICT", "活动已被其他操作更新", 409);
    const config = data.config === undefined ? undefined : parsedActivityConfig(activity.type, data.config);
    if (activity.type.toUpperCase() === "ASSIGNMENT") {
      if (data.templateVersionId || (config && assignmentConfigSchema.safeParse(activity.config).success && !assignmentConfigSchema.safeParse(config).success)) {
        throw new PlatformError("INVALID_ACTIVITY_CONFIG","请通过作业设置修改作业",400);
      }
      await validateAssignmentEdit(tx,activity,{config,opensAt:data.opensAt});
      if (config) await bindMaterials(tx,assignmentConfig(config),activity.chapter.offeringId,activityId,claims.sub!);
    }
    if (["FORM", "POSTTEST"].includes(activity.type.toUpperCase()) && config !== undefined) {
      const posttest = activity.type.toUpperCase() === "POSTTEST";
      const previous = posttest ? PostTestConfigSchema.safeParse(activity.config) : SurveyConfigSchema.safeParse(activity.config);
      if (!posttest && Boolean(SurveyConfigSchema.safeParse(activity.config).data?.anonymous) !== Boolean(config.anonymous)) {
        throw new PlatformError("SURVEY_MODE_LOCKED", "问卷创建后不可切换匿名方式，请新建问卷", 409);
      }
      const questionnaireChanged = !previous.success || JSON.stringify(previous.data.questions) !== JSON.stringify(config.questions);
      if (questionnaireChanged) {
        const [submittedCount, legacyResponse] = await Promise.all([
          tx.activitySubmission.count({ where: { activityId } }),
          tx.activityProgress.findFirst({
            where: { activityId, OR: [{ completedAt: { not: null } }, { status: { in: ["COMPLETED", "completed"] } }] },
            select: { id: true },
          }),
        ]);
        if (submittedCount > 0 || legacyResponse) {
          throw new PlatformError(posttest ? "POSTTEST_CONFIG_LOCKED" : "SURVEY_CONFIG_LOCKED", posttest ? "已有学生提交此后测，题目和选项不能修改；请新建后测内容" : "已有学生提交此问卷，题目和选项不能修改；请新建问卷活动", 409);
        }
      }
    }
    if (activity.type.toUpperCase() === "CLASSROOM" && config !== undefined) {
      const previousExperiment = activity.config && typeof activity.config === "object" && !Array.isArray(activity.config) ? (activity.config as Record<string, unknown>).experiment : undefined;
      if (JSON.stringify(previousExperiment) !== JSON.stringify(config.experiment)) {
        const activeRuns = await tx.classroomInstance.findMany({ where: { activityId, status: { in: ["SCHEDULED", "scheduled", "TEACHING", "teaching"] } }, select: { id: true, status: true } });
        if (activeRuns.some((run) => run.status.toLowerCase() === "teaching") || await tx.experimentAssessmentAssignment.count({ where: { instanceId: { in: activeRuns.map((run) => run.id) } } })) {
          throw new PlatformError("EXPERIMENT_CONFIG_LOCKED", "本场课堂已开始或已有学生获取题目，请在结束后为下一场次修改实验题目", 409);
        }
      }
    }
    if (data.isOpen === true && !activity.chapter.isOpen) {
      await tx.chapter.update({
        where: { id: activity.chapterId },
        data: { isOpen: true, version: { increment: 1 } },
      });
    }
    const updated = await tx.activity.update({ where: { id: activityId }, data: { title: data.title, description: data.description, isOpen: data.isOpen, opensAt: dateOrNull(data.opensAt), position: data.position, config: config === undefined ? undefined : jsonValue(config), version: { increment: 1 } } });
    const resourceFileId = activityResourceFileId(activity.type, config);
    if (resourceFileId) await bindActivityResource(tx, { activityId, fileId: resourceFileId, offeringId: activity.chapter.offeringId, teacherId: claims.sub!, administrator: isAdminRole(claims.role) });
    else if (activity.type.toUpperCase() === "RESOURCE" && config !== undefined) await tx.resource.updateMany({ where: { activityId }, data: { activityId: null } });
    if (data.templateVersionId) {
      const latest = await tx.classroomInstance.findFirst({ where: { activityId }, orderBy: { runNo: "desc" } });
      if (!latest || latest.status.toLowerCase() === "finished" || latest.templateVersionId !== data.templateVersionId) {
        const { version, libraryReuse } = await readyTemplateVersion(claims, data.templateVersionId, tx);
        if (libraryReuse) await assertTemplateReviewForPublication(version.snapshot, version.template.ownerId, version.templateId);
        await tx.classroomInstance.create({ data: { activityId, templateVersionId: version.id, libraryReuse, runNo: (latest?.runNo ?? 0) + 1, status: "SCHEDULED", runtimeConfig: classroomRuntimeConfigFromSnapshot(version.snapshot) } });
      }
    }
    return updated;
  });
}

export async function archiveChapter(claims: AuthClaims, chapterId: string) {
  const chapter = await prisma.chapter.findUnique({ where: { id: chapterId } });
  if (!chapter) throw new PlatformError("NOT_FOUND", "章节不存在", 404);
  await teacherForOffering(claims, chapter.offeringId);
  return prisma.chapter.update({ where: { id: chapterId }, data: { archivedAt: new Date(), isOpen: false, version: { increment: 1 } } });
}

export async function archiveActivity(claims: AuthClaims, activityId: string) {
  await activityForTeacher(claims, activityId);
  return prisma.activity.update({ where: { id: activityId }, data: { archivedAt: new Date(), isOpen: false, version: { increment: 1 } } });
}

export async function listOfferingStudents(claims: AuthClaims, offeringId: string) {
  await teacherForOffering(claims, offeringId);
  const rows = await prisma.enrollment.findMany({ where: { offeringId }, include: { user: { select: { id: true, username: true, displayName: true, status: true } }, activityProgress: { select: { activityId: true, status: true, completedAt: true, lastAccessedAt: true, progressData: true, activity: { select: { title: true, type: true, config: true } } } } }, orderBy: { joinedAt: "asc" } });
  return rows.map((row) => ({ id: row.user.id, enrollmentId: row.id, username: row.user.username, displayName: row.user.displayName, status: normalizedStatus(row.status), joinedAt: row.joinedAt, progress: row.activityProgress.map((item) => ({ ...item, status: normalizedStatus(item.status) })) }));
}

export async function getSurveyAnalytics(claims: AuthClaims, activityId: string) {
  const activity = await activityForTeacher(claims, activityId);
  if (activity.type.toUpperCase() !== "FORM") throw new PlatformError("INVALID_ACTIVITY", "该活动不是问卷", 400);
  const config = SurveyConfigSchema.safeParse(activity.config);
  if (!config.success) throw new PlatformError("INVALID_ACTIVITY_CONFIG", "问卷配置不完整，请先编辑问卷", 400);
  const anonymous = config.data.anonymous === true;
  const [totalStudents, rows] = await Promise.all([
    prisma.enrollment.count({
      where: { offeringId: activity.chapter.offeringId, status: { in: ACTIVE_ENROLLMENT_STATUSES } },
    }),
    // During collection, even a single new response could be matched to a change in attendance.
    anonymous
      ? activity.isOpen ? countAnonymousResponses(activityId) : listAnonymousResponses(activityId)
      : prisma.activityProgress.findMany({
          where: { activityId, status: { in: ["COMPLETED", "completed"] }, enrollment: { status: { in: ACTIVE_ENROLLMENT_STATUSES } } },
          select: {
            progressData: true,
            enrollment: { select: { user: { select: { id: true, displayName: true } } } },
          },
          orderBy: { completedAt: "desc" },
        }),
  ]);
  return {
    activity: {
      id: activity.id,
      title: activity.title,
      description: activity.description,
      isOpen: activity.isOpen,
      anonymous,
      questionCount: config.data.questions.length,
      chapter: { id: activity.chapter.id, title: activity.chapter.title },
      offering: { id: activity.chapter.offering.id, name: activity.chapter.offering.name },
    },
    analytics: typeof rows === "number"
      ? { ...surveyCompletion(rows, totalStudents), questions: [] }
      : buildSurveyAnalytics(config.data, rows.map((row) => ({
        progressData: row.progressData,
        respondent: "enrollment" in row
          ? { studentId: row.enrollment.user.id, displayName: row.enrollment.user.displayName }
          : { studentId: row.id, displayName: "匿名回答" },
      })), totalStudents),
    updatedAt: new Date().toISOString(),
  };
}

export async function listPrivateTemplates(claims: AuthClaims, scope?: "mine") {
  const teacher = await requireTeacherUser(claims);
  const templates = await prisma.classroomTemplate.findMany({ where: { ...(isAdminRole(teacher.role) && scope !== "mine" ? {} : { ownerId: teacher.id }), status: { notIn: ["DELETED", "deleted"] } }, include: { owner: { select: { id: true, username: true, displayName: true } }, versions: { orderBy: { version: "desc" } } }, orderBy: { updatedAt: "desc" } });
  if (!templates.length) return templates;

  const activeJobs = await prisma.generationJob.findMany({
    where: {
      targetType: "CLASSROOM_TEMPLATE",
      targetId: { in: templates.map((template) => template.id) },
      jobType: { in: ["COURSE_DESIGN", "COURSE_CONTENT"] },
      status: { in: ["QUEUED", "RUNNING", "REVIEW_AVAILABLE", "PAUSED", "CANCELLING"] },
    },
    select: { targetId: true, status: true },
    orderBy: { updatedAt: "desc" },
  });
  const generationStatusByTemplate = new Map<string, string>();
  for (const job of activeJobs) {
    if (!generationStatusByTemplate.has(job.targetId)) {
      generationStatusByTemplate.set(job.targetId, job.status.toLowerCase());
    }
  }
  return templates.map((template) => ({
    ...template,
    generationStatus: generationStatusByTemplate.get(template.id) ?? null,
    opened: LIBRARY_ACTIVE_STATUSES.includes(template.status) && template.versions.some(
      (version) => version.librarySharedAt && LIBRARY_PUBLISHED_STATUSES.includes(version.status),
    ),
  }));
}

export async function createPrivateTemplate(claims: AuthClaims, input: { title: string; description?: string; snapshot: unknown; mediaRefs?: unknown }) {
  return runMutationTransaction(async tx => {
    const teacher = await requireTeacherUser(claims, tx);
    await assertTemplateReviewForPublication(input.snapshot, teacher.id);
    const created = await tx.classroomTemplate.create({ data: { ownerId: teacher.id, title: input.title, description: input.description, status: "ACTIVE", versions: { create: { version: 1, status: "PUBLISHED", snapshot: jsonValue(input.snapshot), mediaRefs: input.mediaRefs === undefined ? undefined : jsonValue(input.mediaRefs) } } }, include: { versions: true } });
    for (const version of created.versions) {
      await enqueueKnowledgeExplanationSnapshot(tx, { snapshot: version.snapshot, courseId: created.id, identity: `template-version:${version.id}` });
    }
    return created;
  });
}

export async function createTemplateVersion(claims: AuthClaims, templateId: string, input: { snapshot: unknown; mediaRefs?: unknown }) {
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClassroomTemplate" WHERE "id" = ${templateId} FOR UPDATE`;
    const teacher = await requireTeacherUser(claims, tx);
    const template = await tx.classroomTemplate.findFirst({ where: { id: templateId, ...(isAdminRole(teacher.role) ? {} : { ownerId: teacher.id }), status: { in: ["ACTIVE", "active"] } }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } });
    if (!template) throw new PlatformError("NOT_FOUND", "课堂模板不存在", 404);
    await assertTemplateReviewForPublication(input.snapshot, isAdminRole(teacher.role) ? undefined : teacher.id, templateId);
    const version = (template.versions[0]?.version ?? 0) + 1;
    const created = await tx.classroomTemplateVersion.create({ data: { templateId, version, status: "PUBLISHED", snapshot: jsonValue(input.snapshot), mediaRefs: input.mediaRefs === undefined ? undefined : jsonValue(input.mediaRefs) } });
    await enqueueKnowledgeExplanationSnapshot(tx, { snapshot: input.snapshot, courseId: templateId, identity: `template-version:${created.id}` });
    await tx.classroomTemplate.update({ where: { id: templateId }, data: { updatedAt: new Date() } });
    return created;
  });
}

export async function changePrivateTemplatesStatus(claims: AuthClaims, templateIds: string[], action: "archive" | "restore" | "delete") {
  const ids = [...new Set(templateIds)];
  return runMutationTransaction(async (tx) => {
    const teacher = await requireTeacherUser(claims, tx);
    const ownerFilter = isAdminRole(teacher.role) ? Prisma.empty : Prisma.sql`AND "ownerId" = ${teacher.id}`;
    if (action !== "restore") await lockTemplateGenerationForRemoval(tx, ids);
    const templates = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "ClassroomTemplate"
      WHERE "id" = ANY(${ids}::text[]) ${ownerFilter}
      ORDER BY "id" FOR UPDATE`;
    if (templates.length !== ids.length || templates.some((template) => template.status.toUpperCase() === "DELETED")) {
      throw new PlatformError("NOT_FOUND", "课堂模板不存在", 404);
    }
    if (action !== "archive" && templates.some((template) => template.status.toUpperCase() !== "ARCHIVED")) {
      throw new PlatformError("TEMPLATE_NOT_ARCHIVED", action === "restore" ? "只有已归档课程可以恢复" : "请先归档课程，再进行删除", 409);
    }
    if (action === "archive") {
      await tx.classroomTemplateVersion.updateMany({ where: { templateId: { in: ids }, librarySharedAt: { not: null } }, data: { librarySharedAt: null } });
    }
    if (action !== "restore") await stopTemplateGenerationJobs(tx, ids);
    const status = { archive: "ARCHIVED", restore: "ACTIVE", delete: "DELETED" }[action];
    // Keep immutable versions for classroom instances and research records.
    return tx.classroomTemplate.updateManyAndReturn({ where: { id: { in: ids } }, data: { status } });
  });
}

export async function archivePrivateTemplate(claims: AuthClaims, templateId: string) {
  return (await changePrivateTemplatesStatus(claims, [templateId], "archive"))[0];
}

export async function restorePrivateTemplate(claims: AuthClaims, templateId: string) {
  return (await changePrivateTemplatesStatus(claims, [templateId], "restore"))[0];
}

export async function deleteArchivedPrivateTemplate(claims: AuthClaims, templateId: string) {
  return (await changePrivateTemplatesStatus(claims, [templateId], "delete"))[0];
}

export async function createClassroomInstance(claims: AuthClaims, activityId: string, templateVersionId: string) {
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${activityId} FOR UPDATE`;
    const activity = await activityForTeacher(claims, activityId, tx);
    const active = await tx.classroomInstance.findFirst({ where: { activityId, templateVersionId, status: { in: ["SCHEDULED", "TEACHING", "scheduled", "teaching"] } }, orderBy: { runNo: "desc" }, include: { templateVersion: true } });
    if (active) return { ...active, templateVersion: classroomVersionResponse(active.templateVersion, active.libraryReuse) };
    const { version, libraryReuse } = await readyTemplateVersion(claims, templateVersionId, tx, 404);
    await assertTemplateReviewForPublication(version.snapshot, version.template.ownerId, version.templateId);
    const latest = await tx.classroomInstance.aggregate({ where: { activityId }, _max: { runNo: true } });
    const created = await tx.classroomInstance.create({ data: { activityId: activity.id, templateVersionId, libraryReuse, runNo: (latest._max.runNo ?? 0) + 1, status: "SCHEDULED", runtimeConfig: classroomRuntimeConfigFromSnapshot(version.snapshot) }, include: { templateVersion: true } });
    return { ...created, templateVersion: classroomVersionResponse(created.templateVersion, libraryReuse) };
  });
}

async function assertTemplateReviewForPublication(snapshot: unknown, teacherId: string | undefined, templateId?: string): Promise<void> {
  const { decodePblTemplate, createPblTemplateCourse } = await import("./pbl-template");
  const design = decodePblTemplate(snapshot);
  if (!design) return;
  const { assertCourseTeacherReview, CourseReviewError } = await import("@/lib/course-quality-review/review-service");
  const course = createPblTemplateCourse(templateId ?? design.content.teacherReview?.courseId ?? 'new-template', design);
  try { await assertCourseTeacherReview(course, teacherId); }
  catch (error) { if (error instanceof CourseReviewError) throw new PlatformError(error.code, error.message, error.status); throw error; }
}

export async function startClassroomInstance(claims: AuthClaims, instanceId: string) {
  const { changeClassroomState } = await import("./classroom");
  return changeClassroomState(claims, instanceId, "start");
}

export async function finishClassroomInstance(claims: AuthClaims, instanceId: string) {
  const { changeClassroomState } = await import("./classroom");
  return changeClassroomState(claims, instanceId, "finish");
}

export async function enterClassroom(claims: AuthClaims, instanceId: string) {
  const student = await requireStudentUser(claims);
  const instance = await prisma.classroomInstance.findUnique({ where: { id: instanceId }, include: { activity: { include: { chapter: { include: { offering: true } } } }, templateVersion: true } });
  if (!instance) throw new PlatformError("NOT_FOUND", "课堂实例不存在", 404);
  if (!["SCHEDULED", "TEACHING", "FINISHED", "scheduled", "teaching", "finished"].includes(instance.status)) throw new PlatformError("CLASSROOM_CLOSED", "课堂当前不可进入", 403);
  const offering = instance.activity.chapter.offering;
  if (!VISIBLE_OFFERING_STATUSES.includes(offering.status) || normalizedStatus(offering.status) === "draft") throw new PlatformError("COURSE_NOT_OPEN", "课程尚未开放学习", 403);
  if (!isActivityOpen(instance.activity.chapter, instance.activity)) throw new PlatformError("ACTIVITY_LOCKED", "活动尚未开放学习", 403);
  const enrollment = await prisma.enrollment.findUnique({ where: { userId_offeringId: { userId: student.id, offeringId: offering.id } } });
  if (!enrollment || !ACTIVE_ENROLLMENT_STATUSES.includes(enrollment.status)) throw new PlatformError("ENROLLMENT_REQUIRED", "请先加入教学班", 403);
  if (normalizedStatus(instance.status) !== "finished" && experimentConfigFromActivity(instance.activity.config)) {
    const pretest = await prisma.experimentAssessmentSubmission.findUnique({ where: { instanceId_enrollmentId_phase: { instanceId, enrollmentId: enrollment.id, phase: "pretest" } }, select: { id: true } });
    if (!pretest) throw new PlatformError("PRETEST_REQUIRED", "请先完成本场课堂前测", 409);
  }
  const studentInstance = { ...instance, activity: { ...instance.activity, config: publicActivityConfig(instance.activity.config) } };
  if (normalizedStatus(instance.status) === "finished") {
    const participation = await prisma.classroomParticipation.findUnique({ where: { instanceId_enrollmentId: { instanceId, enrollmentId: enrollment.id } } });
    if (!participation) throw new PlatformError("PARTICIPATION_NOT_FOUND", "没有本次课堂的参与记录", 404);
    return { instance: { ...studentInstance, templateVersion: classroomVersionResponse(instance.templateVersion, instance.libraryReuse, true), coverImageUrl: classroomCoverImageUrl(instance.templateVersion.snapshot) }, participation, student };
  }
  const participation = await prisma.classroomParticipation.upsert({
    where: { instanceId_enrollmentId: { instanceId, enrollmentId: enrollment.id } },
    create: { id: randomUUID(), instanceId, enrollmentId: enrollment.id, firstEnteredAt: new Date(), lastEnteredAt: new Date() },
    update: { lastEnteredAt: new Date() },
  });
  await appendLearningEvents(claims, [{ idempotencyKey: `classroom-entered:${participation.id}:${Math.floor(Date.now() / 60_000)}`, type: "classroom_entered", offeringId: offering.id, activityId: instance.activityId, chapterId: instance.activity.chapterId, classroomInstanceId: instanceId, participationId: participation.id, source: "platform" }]);
  return { instance: { ...studentInstance, templateVersion: classroomVersionResponse(instance.templateVersion, instance.libraryReuse, true), coverImageUrl: classroomCoverImageUrl(instance.templateVersion.snapshot) }, participation, student };
}

export async function appendLearningEvents(claims: AuthClaims, events: unknown) {
  const { appendValidatedLearningEvents } = await import("./learning-events");
  return appendValidatedLearningEvents(claims, events);
}

export async function resetOfferingInvitation(claims: AuthClaims, offeringId: string, input: { expiresAt?: string | null; disabled?: boolean }) {
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CourseOffering" WHERE "id" = ${offeringId} FOR UPDATE`;
    const teacher = await teacherForOffering(claims, offeringId, tx);
    await tx.courseInvitation.updateMany({ where: { offeringId, status: { in: ["ACTIVE", "active"] } }, data: { status: "DISABLED", disabledAt: new Date() } });
    const code = generateInviteCode(6);
    return tx.courseInvitation.create({ data: { offeringId, code: normalizeInviteCode(code), status: input.disabled ? "DISABLED" : "ACTIVE", expiresAt: dateOrNull(input.expiresAt), disabledAt: input.disabled ? new Date() : null, createdById: teacher.id } });
  });
}

export { PlatformError } from "./platform-error";
import { PlatformError } from "./platform-error";
