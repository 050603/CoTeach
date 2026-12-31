import { isAdminRole, isTeacherRole } from "@/lib/auth/roles";
// Shared GET cores: standard Request/Response only; authentication remains request-local.
import { encodeEventCursor } from "@/lib/realtime/event-cursor";
import { resolveCourseEventScope } from "@/lib/realtime/course-event-scope";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { resolveLegacyCourseAccess } from "@/lib/platform/access";
import { scopeCourseForClaims } from "@/lib/auth/course-scope";
import { loadCourse, loadSessionState, stateFor } from "@/lib/db/session-read-repository";
import { mapWithConcurrencySettledOnError } from "@openmaic/lib/utils/concurrency";
import { prisma } from "@/lib/db/client";
import type { Course } from "@/lib/session/types";
import { timeProgress } from "@/lib/observability/progress-request-timing";
import { createHash } from "node:crypto";
import { listStudentClassrooms } from "./student-state-scope";

export async function getCourses(request: Request) {
  const auth = await timeProgress("courses-auth", () => authenticateRequest(request)); if ("response" in auth) return auth.response;
  try {
    const claims = auth.claims;
    const requested = new URL(request.url).searchParams.get("courseId");
    if (isTeacherRole(claims.role)) {
      const scopeTeachingCourse = (course: Course) => course.platformContext?.libraryReuse ? scopeCourseForClaims(course, claims) : course;
      if (requested) {
        const access = await timeProgress("courses-scope", () => resolveLegacyCourseAccess(claims, requested));
        if (!access.accessible) return Response.json({ code: "FORBIDDEN" }, { status: 403 });
        const bootstrap = await captureBootstrap(requested, Boolean(access.instanceScope));
        const course = await timeProgress("courses-read", () => loadCourse(requested));
        return noStore({ ...stateFor(course ? [scopeTeachingCourse(course)] : []), ...(course && bootstrap ? { bootstrap } : {}), user: { role: "teacher", name: claims.displayName } });
      }
      const state = await timeProgress("courses-read", () => loadSessionState(isAdminRole(claims.role) && new URL(request.url).searchParams.get("scope") !== "mine" ? undefined : claims.sub));
      return noStore({ ...state, courses: state.courses.map(scopeTeachingCourse), user: { role: "teacher", name: claims.displayName } });
    }
    const studentId = claims.sub;
    if (!studentId) return new Response(null, { status: 403 });
    const participations = await timeProgress("courses-scope", () => listStudentClassrooms(prisma, studentId, requested));
    const bootstrap = requested && participations.some(p => p.instanceId === requested)
      ? await captureBootstrap(requested, true) : undefined;
    const courses = (await timeProgress("courses-read", () => mapWithConcurrencySettledOnError(participations, 4,
      p => loadCourse(p.instanceId, prisma, { studentId, ...(bootstrap?.courseId === p.instanceId ? { eventCursor: bootstrap.eventCursor } : {}) })
    ))).filter((course): course is Course => Boolean(course)).map(course => scopeCourseForClaims(course, claims));
    return noStore({ ...stateFor(courses), ...(bootstrap && courses.some(course => course.id === requested) ? { bootstrap } : {}), user: { role: "student", name: claims.studentName }, studentId, studentName: claims.studentName, joinedCourseId: courses[0]?.id });
  } catch (error) {
    console.error("[v2-courses] projection read failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ code: "COURSES_UNAVAILABLE", message: "无法读取课堂，请稍后重试" }, { status: 503 });
  }
}
function noStore(value: unknown) { return Response.json(value, { headers: { "Cache-Control": "private, no-store" } }); }

// Called only after request-local authorization and BEFORE loading the snapshot.
// A later cursor could skip a concurrent commit absent from that snapshot.
async function captureBootstrap(courseId: string, knownInstance = false) {
  try {
    const scope = knownInstance ? { where: { classroomInstanceId: courseId } } : await resolveCourseEventScope(courseId);
    if (!scope) return undefined;
    const latest = await prisma.domainEvent.findFirst({ where: scope.where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, createdAt: true } });
    return { courseId, eventCursor: latest ? encodeEventCursor(latest) : "0" };
  } catch (error) {
    // Metadata is optional. Preserve authenticated hydration; clients fall back
    // to the existing /state bootstrap instead of inventing a cursor on failure.
    console.error("[v2-courses] bootstrap cursor unavailable", error instanceof Error ? error.message : "unknown");
    return undefined;
  }
}

export async function getCourseState(
  request: Request,
  context: { params: Promise<{ courseId: string }> },
) {
  const auth = await timeProgress("courses-auth", () => authenticateRequest(request));
  if ("response" in auth) return auth.response;
  const { courseId } = await context.params;
  const access = await timeProgress("courses-scope", () => resolveLegacyCourseAccess(auth.claims, courseId));
  if (!access.accessible) return new Response(null, { status: 403 });
  const scope = access.instanceScope ? { where: { classroomInstanceId: courseId } } : await resolveCourseEventScope(courseId);
  if (!scope) return new Response(null, { status: 404 });
  const latestEvent = await prisma.domainEvent.findFirst({ where: scope.where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, createdAt: true } });
  const eventCursor = latestEvent ? encodeEventCursor(latestEvent) : "0";
  const course = await timeProgress("courses-read", () => loadCourse(courseId, prisma,
    auth.claims.role === "student" && auth.claims.sub ? { studentId: auth.claims.sub, eventCursor } : undefined));
  if (!course) return new Response(null, { status: 404 });
  const scoped = scopeCourseForClaims(course, auth.claims);
  // Some independently persisted collections (assessment drafts, companion
  // tasks, audit records) do not advance runtime.version. A version-only ETag
  // can hide their changes. Hash the actual authorized representation until
  // every collection has a shared durable revision; never cache authorization.
  const body = JSON.stringify({ course: scoped, courseVersion: course.version ?? 0, eventCursor });
  const etag = `W/"${createHash("sha256").update(body).digest("hex")}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-cache", Vary: "Cookie, X-OpenPBL-Role" };
  const matches = request.headers.get("if-none-match")?.split(",").some(value => value.trim() === etag);
  return matches ? new Response(null, { status: 304, headers })
    : new Response(body, { headers: { ...headers, "Content-Type": "application/json" } });
}


export { getProjectionState, getCourseEvents } from './http-realtime-read-handlers';
