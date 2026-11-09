import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { enterProjectEarly } from "@/lib/courses/early-project-access-service";
import { PlatformError } from "@/lib/platform/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ courseId: string }> };
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, X-OpenPBL-Role" };
const inputSchema = z.object({ windowId: z.string().min(1).max(200) }).strict();
export async function POST(request: Request, context: RouteContext) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "student");
  if ("response" in auth) return auth.response;
  if (auth.claims.role !== "student" || !auth.claims.sub) return Response.json({ code: "FORBIDDEN", message: "仅学生可以提前进入项目实践" }, { status: 403, headers });
  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ code: "INVALID_INPUT", message: "进入窗口无效，请刷新课堂后重试" }, { status: 400, headers });
  try {
    const { courseId } = await context.params;
    return Response.json(await enterProjectEarly(courseId, auth.claims, input.data.windowId), { headers });
  } catch (error) {
    if (error instanceof PlatformError) return Response.json({ code: error.code, message: error.message }, { status: error.status, headers });
    console.error("[early-project-access] entry failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ code: "EARLY_PROJECT_ENTRY_FAILED", message: "未能进入项目实践，请重试。" }, { status: 503, headers });
  }
}
