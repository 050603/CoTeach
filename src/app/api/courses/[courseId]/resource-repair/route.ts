import { after, type NextRequest } from "next/server";
import { authorizeTemplateRequest } from "@/lib/platform/template-access";
import { getCourse } from "@/lib/session/server-store";
import { auditCourseGeneratedResources } from "@/lib/course-generation/resource-audit-server";
import {
  getCourseResourceRepairStatus,
  startCourseResourceRepair,
  type CourseResourceRepairMode,
} from "@/lib/course-generation/resource-repair-job";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 1_800;


export async function GET(
  request: NextRequest,
  context: { params: Promise<{ courseId: string }> },
) {
  const { courseId } = await context.params;
  const auth = await authorizeTemplateRequest(request, courseId);
  if (auth instanceof Response) return auth;
  // A repair may finish while the audit reads persisted resources. Capture
  // statuses first so that older findings still keep the client polling.
  const repair = { ...getCourseResourceRepairStatus(courseId) };
  const syncRepair = { ...getCourseResourceRepairStatus(courseId, "speech-sync") };
  return Response.json({
    ...await auditCourseGeneratedResources(courseId),
    repair,
    syncRepair,
  });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ courseId: string }> },
) {
  const { courseId } = await context.params;
  const auth = await authorizeTemplateRequest(request, courseId);
  if (auth instanceof Response) return auth;
  const course = await getCourse(courseId);
  if (!course) return Response.json({ error: "Course not found" }, { status: 404 });
  const body = await request.json().catch(() => ({})) as { mode?: unknown; retryUnknownMedia?: unknown; requestId?: unknown };
  const mode: CourseResourceRepairMode = body.mode === "speech-sync"
    ? "speech-sync"
    : "missing-resources";
  if (body.retryUnknownMedia !== undefined && body.retryUnknownMedia !== true
    || body.retryUnknownMedia === true && (mode !== 'missing-resources'
      || typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(body.requestId))) {
    return Response.json({ error: 'INVALID_MEDIA_RETRY_AUTHORIZATION' }, { status: 400 });
  }
  const repairArgs = [
    courseId,
    process.env.PUBLIC_BASE_URL || new URL(request.url).origin,
    mode,
  ] as const;
  const job = body.retryUnknownMedia === true
    ? startCourseResourceRepair(...repairArgs, body.requestId as string)
    : startCourseResourceRepair(...repairArgs);
  after(() => job.completion);
  const repair = { ...getCourseResourceRepairStatus(courseId, mode) };
  const syncRepair = mode === "speech-sync"
    ? { ...repair }
    : { ...getCourseResourceRepairStatus(courseId, "speech-sync") };
  return Response.json({
    ...await auditCourseGeneratedResources(courseId),
    repair,
    syncRepair,
  }, { status: 202 });
}
