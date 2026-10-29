import { isTeacherRole } from "@/lib/auth/roles";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { checkDistributedRateLimit } from "@/lib/auth/distributed-rate-limit";
import { rateLimitedResponse } from "@/lib/auth/rate-limit";
import {
  ActionEnvelopeSchema,
  actionCourseId,
  type ActionEnvelope,
} from "@/lib/courses/contracts";
import { CourseActionError, executeCourseAction } from "@/lib/courses/action-service";
import { withHttpMetrics } from "@/lib/observability/http";
import { logger } from "@/lib/observability/logger";
import { isProjectionOnlyAction } from "@/lib/realtime/projection-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function postCourseAction(
  request: Request,
  context: { params: Promise<{ courseId: string }> },
) {
  const timings: string[] = [];
  let phaseStart = performance.now();
  const mark = (phase: string) => { const now = performance.now(); timings.push(`${phase};dur=${(now - phaseStart).toFixed(2)}`); phaseStart = now; };
  const csrfError = requireSameOrigin(request);
  if (csrfError) return csrfError;
  const auth = await authenticateRequest(request);
  if ("response" in auth) return auth.response;
  mark("authentication");
  const { courseId } = await context.params;

  const parsed = ActionEnvelopeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return apiError(request, "INVALID_ACTION", "Action envelope is invalid.", 400, parsed.error.flatten());
  }
  const envelope = parsed.data as unknown as ActionEnvelope;
  if (actionCourseId(envelope.action) !== courseId) {
    return apiError(request, "COURSE_MISMATCH", "Action course does not match the route.", 400);
  }
  const projectionControl = isTeacherRole(auth.claims.role)
    && isProjectionOnlyAction(envelope.action);
  const limit = await checkDistributedRateLimit({
    namespace: projectionControl ? "course-projection" : "course-action",
    key: `${auth.claims.sub}:${courseId}`,
    // A two-second fixed window permits a short burst of 20 control updates
    // while keeping sustained projection traffic at 10 updates/second.
    limit: projectionControl ? 20 : isTeacherRole(auth.claims.role) ? 120 : 90,
    windowSeconds: projectionControl ? 2 : 60,
  });
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterMs);
  mark("validation");

  try {
    const ack = await executeCourseAction(courseId, envelope, auth.claims, projectionControl ? mark : undefined);
    if (!projectionControl) mark("action");
    return Response.json(ack, { headers: { "Server-Timing": timings.join(", ") } });
  } catch (error) {
    if (error instanceof CourseActionError) {
      logger.warn({
        event: "course-action-rejected",
        actionType: envelope.action.type,
        errorCode: error.code,
        courseId,
        requestId: envelope.requestId,
        httpRequestId: request.headers.get("x-request-id") ?? "unknown",
        status: error.status,
      }, "Course action rejected");
      return apiError(request, error.code, error.message, error.status, error.details);
    }
    console.error("[course-actions] action failed", {
      requestId: envelope.requestId,
      courseId,
      error: error instanceof Error ? error.message : String(error),
    });
    return apiError(request, "ACTION_FAILED", "The action could not be completed.", 500);
  }
}

export const POST = withHttpMetrics(
  "POST",
  "/api/courses/:courseId/actions",
  postCourseAction,
);

function apiError(
  request: Request,
  code: string,
  message: string,
  status: number,
  details?: unknown,
): Response {
  return Response.json(
    {
      code,
      message,
      requestId: request.headers.get("x-request-id") ?? "unknown",
      ...(details === undefined ? {} : { details }),
    },
    { status },
  );
}
