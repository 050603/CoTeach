import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { isTeacherRole } from "@/lib/auth/roles";
import { getEarlyProjectAccessSummary, setEarlyProjectAccess } from "@/lib/courses/early-project-access-service";
import { PlatformError } from "@/lib/platform/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ courseId: string }> };
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, X-OpenPBL-Role" };
const inputSchema = z.object({ enabled: z.boolean() }).strict();
function errorResponse(error: unknown) {
  if (error instanceof PlatformError) return Response.json({ code: error.code, message: error.message }, { status: error.status, headers });
  console.error("[early-project-access] request failed", error instanceof Error ? error.message : "unknown");
  return Response.json({ code: "EARLY_PROJECT_ACCESS_FAILED", message: "提前实践设置未能保存，请重试。" }, { status: 503, headers });
}
export async function GET(request: Request, context: RouteContext) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  if (!isTeacherRole(auth.claims.role)) return Response.json({ code: "FORBIDDEN", message: "仅教师可以查看提前实践名单" }, { status: 403, headers });
  try {
    const { courseId } = await context.params;
    return Response.json(await getEarlyProjectAccessSummary(courseId, auth.claims), { headers });
  } catch (error) { return errorResponse(error); }
}
export async function POST(request: Request, context: RouteContext) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  if (!isTeacherRole(auth.claims.role)) return Response.json({ code: "FORBIDDEN", message: "仅教师可以设置提前实践" }, { status: 403, headers });
  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ code: "INVALID_INPUT", message: "提前实践设置无效" }, { status: 400, headers });
  try {
    const { courseId } = await context.params;
    return Response.json(await setEarlyProjectAccess(courseId, auth.claims, input.data.enabled), { headers });
  } catch (error) { return errorResponse(error); }
}
