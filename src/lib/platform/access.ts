import { isAdminRole, isTeacherRole } from "@/lib/auth/roles";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { getRequestedAuthRole, isAuthConfigured, type AuthRole } from "@/lib/auth/session";
import {
  OFFERING_COVER_MEDIA_PREFIX,
  TEMPLATE_COVER_MEDIA_PREFIX,
} from "./classroom-cover";
import { findCourseGenerationPreviewCourseId } from "@/lib/course-generation/generation-preview";
import { resolveStudentStateScope } from "@/lib/courses/student-state-scope";
import { adaptiveReviewResources } from "@/lib/courses/adaptive-review-resources";
import type { StudentAdaptiveLearningState } from "@/lib/session/types";

export type PlatformDb = PrismaClient | Prisma.TransactionClient;

export type PlatformUser = {
  id: string;
  username: string;
  displayName: string;
  role: "student" | "teacher" | "admin";
  status: string;
  sessionVersion: number;
};

export function normalizeUsername(username: string): string {
  return username.normalize("NFKC").trim().toLocaleLowerCase("en-US");
}

function claimsUserId(claims: AuthClaims): string | null {
  return typeof claims.sub === "string" ? claims.sub : null;
}

function toPlatformUser(user: {
  id: string;
  username: string;
  displayName: string;
  role: string;
  status: string;
  sessionVersion: number;
}): PlatformUser | null {
  const role = user.role.toLowerCase();
  if (role !== "student" && !isTeacherRole(role)) return null;
  return { id: user.id, username: user.username, displayName: user.displayName, role, status: user.status.toLowerCase(), sessionVersion: user.sessionVersion };
}

export async function getPlatformUser(claims: AuthClaims, db?: PlatformDb): Promise<PlatformUser | null> {
  const database = db ?? (await import("@/lib/db/client")).prisma;
  const id = claimsUserId(claims);
  if (!id) return null;
  const user = await database.user.findUnique({ where: { id } });
  if (!user || user.status.toLowerCase() !== "active" || user.role.toLowerCase() !== claims.role) return null;
  return toPlatformUser(user);
}

export async function ensureTeacherPlatformUser(teacherId: string, db?: PlatformDb): Promise<PlatformUser> {
  const database = db ?? (await import("@/lib/db/client")).prisma;
  const user = await database.user.findUnique({ where: { id: teacherId } });
  const platformUser = user && toPlatformUser(user);
  if (!platformUser || !isTeacherRole(platformUser.role) || platformUser.status !== "active") throw new Error("TEACHER_NOT_FOUND");
  return platformUser;
}

export async function requireTeacherUser(claims: AuthClaims, db?: PlatformDb): Promise<PlatformUser> {
  if (!isTeacherRole(claims.role) || !claims.sub) throw new Error("FORBIDDEN");
  const user = await getPlatformUser(claims, db);
  if (!user || !isTeacherRole(user.role)) throw new Error("TEACHER_NOT_FOUND");
  return user;
}

export async function requireStudentUser(claims: AuthClaims, db?: PlatformDb): Promise<PlatformUser> {
  if (claims.role !== "student") throw new Error("FORBIDDEN");
  const user = await getPlatformUser(claims, db);
  if (!user || user.role !== "student") throw new Error("FORBIDDEN");
  return user;
}

export async function findLegacyParticipation(db: PlatformDb, instanceId: string, studentId: string): Promise<{ id: string } | null> {
  return db.classroomParticipation.findFirst({ where: { instanceId, enrollment: { userId: studentId, status: { in: ["ACTIVE", "active", "COMPLETED", "completed"] } } }, select: { id: true } });
}

type LegacyCourseAccess = {
  accessible: boolean;
  studentInstanceScope?: NonNullable<Awaited<ReturnType<typeof resolveStudentStateScope>>>;
};

/** Keep the fresh authorization result and its instance metadata together.
 * Callers cannot supply a previously resolved scope or bypass the live query.
 */
export async function resolveLegacyCourseAccess(claims: AuthClaims, courseId: string, mode: "read" | "write" = "read", db?: PlatformDb): Promise<LegacyCourseAccess> {
  const database = db ?? (await import("@/lib/db/client")).prisma;
  if (claims.role === "student" && claims.sub) {
    const scope = await resolveStudentStateScope(database, courseId, claims.sub, { mode, sessionVersion: claims.sv });
    // A known instance with denied membership must not fall through to a more
    // permissive legacy branch. This is a live query, never an access cache.
    if (scope) return { accessible: scope.accessible, studentInstanceScope: scope };
  }
  return { accessible: await canAccessLegacyCourseFallback(claims, courseId, mode, database) };
}

/** Resolve the teaching view to its existing V2 template or classroom run. */
export async function canAccessLegacyCourse(claims: AuthClaims, courseId: string, mode: "read" | "write" = "read", db?: PlatformDb): Promise<boolean> {
  return (await resolveLegacyCourseAccess(claims, courseId, mode, db)).accessible;
}

async function canAccessLegacyCourseFallback(claims: AuthClaims, courseId: string, mode: "read" | "write", database: PlatformDb): Promise<boolean> {
  const user = await getPlatformUser(claims, database); if (!user) return false;
  const template = await database.classroomTemplate.findUnique({ where: { id: courseId }, select: { ownerId: true, status: true } });
  if (template) return isTeacherRole(user.role) && (isAdminRole(user.role) || template.ownerId === user.id) && template.status.toUpperCase() === "ACTIVE";
  const offering = await database.courseOffering.findUnique({ where: { id: courseId }, select: { id: true } });
  if (offering) {
    if (isAdminRole(user.role)) return true;
    if (isTeacherRole(user.role)) return Boolean(await database.courseTeacher.findFirst({ where: { offeringId: offering.id, userId: user.id } }));
    if (mode === "write") return false;
    return Boolean(await database.enrollment.findFirst({ where: { offeringId: offering.id, userId: user.id, status: { in: ["ACTIVE", "active", "COMPLETED", "completed"] } } }));
  }
  const instance = await database.classroomInstance.findUnique({ where: { id: courseId }, include: { activity: { include: { chapter: { include: { offering: true } } } } } });
  if (!instance) return false;
  const offeringId = instance.activity.chapter.offeringId;
  if (isAdminRole(user.role)) return true;
  if (isTeacherRole(user.role)) return Boolean(await database.courseTeacher.findFirst({ where: { offeringId, userId: user.id } }));
  const participation = await database.classroomParticipation.findFirst({ where: { instanceId: courseId, enrollment: { userId: user.id, offeringId, status: { in: ["ACTIVE", "active", "COMPLETED", "completed"] } } }, include: { enrollment: true } });
  if (!participation) return false;
  return mode === "read" || (instance.status.toUpperCase() === "TEACHING" && participation.enrollment.status.toUpperCase() === "ACTIVE" && instance.activity.chapter.offering.status.toUpperCase() === "OPEN");
}

export async function canReadOfferingCover(
  claims: AuthClaims,
  offeringId: string,
  db?: PlatformDb,
): Promise<boolean> {
  const database = db ?? (await import("@/lib/db/client")).prisma;
  const user = await getPlatformUser(claims, database);
  if (!user) return false;
  if (isAdminRole(user.role)) return Boolean(await database.courseOffering.findUnique({ where: { id: offeringId }, select: { id: true } }));
  if (isTeacherRole(user.role)) {
    return Boolean(await database.courseTeacher.findFirst({
      where: { offeringId, userId: user.id },
      select: { id: true },
    }));
  }
  return Boolean(await database.enrollment.findFirst({
    where: {
      offeringId,
      userId: user.id,
      status: { in: ["ACTIVE", "active", "COMPLETED", "completed"] },
    },
    select: { id: true },
  }));
}

export async function canReadTemplateCover(
  claims: AuthClaims,
  templateId: string,
  db?: PlatformDb,
): Promise<boolean> {
  const database = db ?? (await import("@/lib/db/client")).prisma;
  const user = await getPlatformUser(claims, database);
  if (!user) return false;
  if (isTeacherRole(user.role)) {
    return Boolean(await database.classroomTemplate.findFirst({
      where: { id: templateId, ...(isAdminRole(user.role) ? {} : { ownerId: user.id }), status: { notIn: ["DELETED", "deleted"] } },
      select: { id: true },
    }));
  }
  const participation = await database.classroomParticipation.findFirst({
    where: {
      enrollment: {
        userId: user.id,
        status: { in: ["ACTIVE", "active", "COMPLETED", "completed"] },
      },
      instance: { libraryReuse: false, templateVersion: { templateId } },
    },
    select: { id: true },
  });
  if (participation) return true;
  return Boolean(await database.classroomInstance.findFirst({
    where: {
      libraryReuse: false, templateVersion: { templateId },
      activity: {
        archivedAt: null,
        chapter: {
          archivedAt: null,
          offering: {
            enrollments: {
              some: {
                userId: user.id,
                status: { in: ["ACTIVE", "active", "COMPLETED", "completed"] },
              },
            },
          },
        },
      },
    },
    select: { id: true },
  }));
}

export function preferredMediaAuthRole(request: Request): AuthRole | undefined {
  const requested = getRequestedAuthRole(request);
  if (requested) return requested;
  const referer = request.headers.get("referer");
  if (!referer) return undefined;
  try {
    const pathname = new URL(referer).pathname;
    if (pathname === "/student" || pathname.startsWith("/student/")) return "student";
    if (pathname === "/teacher" || pathname.startsWith("/teacher/")) return "teacher";
  } catch {
    // Invalid referrers fall back to the standard cookie lookup order.
  }
  return undefined;
}

/** OpenMAIC classrooms are content references of owned templates or enrolled runs. */
export async function authorizeLegacyClassroomRead(request: Request, classroomId: string, options: { media?: boolean } = {}): Promise<Response | null> {
  if (!isAuthConfigured()) return null;
  const auth = await authenticateRequest(request, preferredMediaAuthRole(request)); if ("response" in auth) return auth.response;
  if (classroomId.startsWith(OFFERING_COVER_MEDIA_PREFIX)) {
    const offeringId = classroomId.slice(OFFERING_COVER_MEDIA_PREFIX.length);
    if (offeringId && await canReadOfferingCover(auth.claims, offeringId)) return null;
    return Response.json({ code: "FORBIDDEN", message: "无权读取此课程封面" }, { status: 403 });
  }
  if (classroomId.startsWith(TEMPLATE_COVER_MEDIA_PREFIX)) {
    const templateId = classroomId.slice(TEMPLATE_COVER_MEDIA_PREFIX.length);
    if (templateId && await canReadTemplateCover(auth.claims, templateId)) return null;
    return Response.json({ code: "FORBIDDEN", message: "无权读取此课堂封面" }, { status: 403 });
  }
  const { prisma } = await import("@/lib/db/client");
  const generationPreviewCourseId = await findCourseGenerationPreviewCourseId(classroomId);
  if (generationPreviewCourseId) {
    if (isTeacherRole(auth.claims.role) && await canAccessLegacyCourse(auth.claims, generationPreviewCourseId)) return null;
    return Response.json({ code: "FORBIDDEN", message: "无权读取课程生成预览" }, { status: 403 });
  }
  // Unadopted candidates are teacher-private. Student membership never grants
  // this reference; only a later published main classroom can do so.
  if (isTeacherRole(auth.claims.role)) {
    const candidates = await prisma.classroomTemplateVersion.findMany({ where: {
      snapshot: { path: ['design', 'content', 'designWorkspaceRevision', 'candidateUpdates'], array_contains: [{ classroomId }] },
    }, select: { template: { select: { ownerId: true } } } });
    if (candidates.some((candidate) => isAdminRole(auth.claims.role) || candidate.template.ownerId === auth.claims.sub)) return null;
  }
  const references = await prisma.classroomTemplateVersion.findMany({ where: { OR: [
    { snapshot: { path: ["design", "aiLearningClassroomId"], equals: classroomId } },
    { snapshot: { path: ["design", "teacherClassroomId"], equals: classroomId } },
    { snapshot: { path: ["design", "content", "_openmaicClassroomId"], equals: classroomId } },
  ] }, select: { template: { select: { ownerId: true } }, instances: { where: { libraryReuse: false }, select: { id: true } } } });
  for (const reference of references) {
    if (isTeacherRole(auth.claims.role) && (isAdminRole(auth.claims.role) || reference.template.ownerId === auth.claims.sub)) return null;
    for (const instance of reference.instances) if (await canAccessLegacyCourse(auth.claims, instance.id)) return null;
  }
  if (!options.media) {
    const { canReadCourseLibraryAsset } = await import("./course-library-access");
    if (await canReadCourseLibraryAsset(auth.claims, "classrooms", classroomId)) return null;
  }
  if (auth.claims.role === "student" && auth.claims.sub) {
    const resourceReference = JSON.stringify([{ classroomId }]);
    const paths = await prisma.$queryRaw<Array<{
      courseId: string;
      classroomId: string | null;
      mainClassroomId: string | null;
      adaptiveLearning: StudentAdaptiveLearningState | null;
    }>>`
      SELECT p."instanceId" AS "courseId", w."projectState" #>> '{aiLearningProgress,classroomId}' AS "classroomId",
        COALESCE(NULLIF(v.snapshot #>> '{design,aiLearningClassroomId}', ''), v.snapshot #>> '{design,content,_openmaicClassroomId}') AS "mainClassroomId",
        w."projectState" #> '{aiLearningProgress,adaptiveLearning}' AS "adaptiveLearning"
      FROM "StudentProjectWorkspace" w
      JOIN "ClassroomParticipation" p ON p.id = w."participationId"
      JOIN "Enrollment" e ON e.id = p."enrollmentId"
      JOIN "ClassroomInstance" ci ON ci.id = p."instanceId"
      JOIN "ClassroomTemplateVersion" v ON v.id = ci."templateVersionId"
      WHERE e."userId" = ${auth.claims.sub} AND upper(e.status) IN ('ACTIVE', 'COMPLETED')
        AND ((w."projectState" #> '{aiLearningProgress,adaptiveLearning,branchRuns}') @> ${resourceReference}::jsonb
          OR (w."projectState" #> '{aiLearningProgress,adaptiveLearning,microLessons}') @> ${resourceReference}::jsonb)
    `;
    for (const path of paths) {
      if (!path.courseId || !path.classroomId || path.classroomId !== path.mainClassroomId) continue;
      if (!adaptiveReviewResources(path.adaptiveLearning ?? undefined).some(resource => resource.classroomId === classroomId)) continue;
      if (await canAccessLegacyCourse(auth.claims, path.courseId)) return null;
    }
  }
  return Response.json({ code: "FORBIDDEN", message: "无权读取此课堂内容" }, { status: 403 });
}

/** Recheck privileged IDs at persistence boundaries which predate role claims. */
export async function isActiveAdministrator(userId: string, db?: PlatformDb): Promise<boolean> {
  const database = db ?? (await import("@/lib/db/client")).prisma;
  const user = await database.user.findUnique({ where: { id: userId }, select: { role: true, status: true } });
  return !!user && isAdminRole(user.role.toLowerCase()) && user.status.toLowerCase() === "active";
}
