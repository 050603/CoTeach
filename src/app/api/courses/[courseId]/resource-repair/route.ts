import { withOrganizationAiRequest } from "@/lib/organizations/ai-context";
import { after, type NextRequest } from "next/server";
import { authorizeTemplateRequest } from "@/lib/platform/template-access";
import { getCourse } from "@/lib/session/server-store";
import { auditCourseGeneratedResources } from "@/lib/course-generation/resource-audit-server";
import { getTeachingAnimationResourceRepairStatus, queueTeachingAnimationResourceRepair, TeachingAnimationRepairError } from '@/lib/course-generation/teaching-animation-resource-repair';
import { isBackgroundCourseGenerationEnabled, isExternalCourseGenerationWorkerEnabled } from '@/lib/course-generation/capability';
import { runQueuedCourseGenerationToCompletion } from '@/lib/course-generation/job-runner';
import { queueCourseResourceRepair, readCourseResourceRepairStatus, CourseResourceRepairError } from '@/lib/course-generation/resource-repair-queue';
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
  const external = isExternalCourseGenerationWorkerEnabled();
  const repair = { ...external ? await readCourseResourceRepairStatus(courseId) : getCourseResourceRepairStatus(courseId) };
  const syncRepair = { ...external ? await readCourseResourceRepairStatus(courseId, 'speech-sync') : getCourseResourceRepairStatus(courseId, 'speech-sync') };
  return Response.json({
    ...await auditCourseGeneratedResources(courseId),
    repair,
    syncRepair,
    animationRepair: await getTeachingAnimationResourceRepairStatus(courseId),
  });
}

async function handlePost(
  request: NextRequest,
  context: { params: Promise<{ courseId: string }> },
) {
  const { courseId } = await context.params;
  const auth = await authorizeTemplateRequest(request, courseId);
  if (auth instanceof Response) return auth;
  const course = await getCourse(courseId);
  if (!course) return Response.json({ error: "Course not found" }, { status: 404 });
  const body = await request.json().catch(() => ({})) as { mode?: unknown; retryUnknownMedia?: unknown; requestId?: unknown;
    outlineId?: unknown; expectedVersion?: unknown; expectedCourseVersion?: unknown };
  if (body.mode === 'teaching-animation') {
    if (typeof body.outlineId !== 'string' || !body.outlineId || typeof body.requestId !== 'string'
      || !/^[a-zA-Z0-9_-]{16,100}$/.test(body.requestId) || !Number.isInteger(body.expectedVersion)
      || !Number.isInteger(body.expectedCourseVersion)) return Response.json({ error: 'INVALID_ANIMATION_REPAIR' }, { status: 400 });
    try {
      await queueTeachingAnimationResourceRepair(course, { outlineId: body.outlineId, requestId: body.requestId,
        expectedVersion: body.expectedVersion as number, expectedCourseVersion: body.expectedCourseVersion as number });
      if (!isBackgroundCourseGenerationEnabled()) after(() => runQueuedCourseGenerationToCompletion(courseId));
      return Response.json({ ...await auditCourseGeneratedResources(courseId),
        animationRepair: await getTeachingAnimationResourceRepairStatus(courseId) }, { status: 202 });
    } catch (error) {
      if (error instanceof TeachingAnimationRepairError) return Response.json({ error: error.code, detail: error.message }, { status: error.status });
      throw error;
    }
  }
  const mode: CourseResourceRepairMode = body.mode === "speech-sync"
    ? "speech-sync"
    : "missing-resources";
  if (body.retryUnknownMedia !== undefined && body.retryUnknownMedia !== true
    || body.retryUnknownMedia === true && (mode !== 'missing-resources'
      || typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(body.requestId))) {
    return Response.json({ error: 'INVALID_MEDIA_RETRY_AUTHORIZATION' }, { status: 400 });
  }
  if (isExternalCourseGenerationWorkerEnabled()) {
    if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(body.requestId))
      || body.expectedVersion !== undefined && !Number.isInteger(body.expectedVersion)
      || body.expectedCourseVersion !== undefined && !Number.isInteger(body.expectedCourseVersion)) {
      return Response.json({ error: 'INVALID_RESOURCE_REPAIR_COMMAND' }, { status: 400 });
    }
    try {
      await queueCourseResourceRepair(course, { actorId: auth, baseUrl: process.env.PUBLIC_BASE_URL || new URL(request.url).origin,
        mode, requestId: body.requestId as string | undefined, expectedVersion: body.expectedVersion as number | undefined,
        expectedCourseVersion: body.expectedCourseVersion as number | undefined,
        ...(body.retryUnknownMedia === true ? { retryUnknownMediaRequestId: body.requestId as string } : {}) });
      const repair = { ...await readCourseResourceRepairStatus(courseId, mode) };
      const syncRepair = mode === 'speech-sync' ? { ...repair } : { ...await readCourseResourceRepairStatus(courseId, 'speech-sync') };
      return Response.json({ ...await auditCourseGeneratedResources(courseId), repair, syncRepair }, { status: 202 });
    } catch (error) {
      if (error instanceof CourseResourceRepairError) return Response.json({ error: error.code, detail: error.message }, { status: error.status });
      throw error;
    }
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

export const POST = withOrganizationAiRequest(handlePost, "teacher");
