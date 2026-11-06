import { authenticateRequest } from "@/lib/auth/request-guards";
import { jsonError } from "@/lib/platform/http";
import { getLearningProfile } from "@/lib/platform/learning-profile";
import { PlatformError } from "@/lib/platform/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ offeringId: string; enrollmentId: string }> }) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  try {
    const { offeringId, enrollmentId } = await context.params;
    const params = new URL(request.url).searchParams;
    const view = params.get("view");
    if (view && view !== "summary" && view !== "timeline") return jsonError(request, "INVALID_INPUT", "未知的学习档案视图", 400);
    const data = await getLearningProfile(auth.claims, offeringId, enrollmentId, { view: view === "timeline" ? "timeline" : "summary", instanceId: params.get("instanceId") || undefined, cursor: params.get("cursor") || undefined });
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    return jsonError(request, "LEARNING_PROFILE_UNAVAILABLE", "无法加载学生学习档案", 503);
  }
}
