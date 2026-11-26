import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { isTeacherRole } from "@/lib/auth/roles";
import { suggestProjectGrade } from "@/lib/evaluation/project-grade-suggestion";
import { jsonError } from "@/lib/platform/http";
import { PlatformError } from "@/lib/platform/platform-error";

export const runtime = "nodejs";
const input = z.object({ artifactVersionId: z.string().trim().min(1).max(480) }).strict();

export async function POST(request: Request, context: { params: Promise<{ instanceId: string; participationId: string }> }) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request);
  if ("response" in auth) return auth.response;
  if (!isTeacherRole(auth.claims.role)) return jsonError(request, "FORBIDDEN", "只有教师可以请求成果分数建议。", 403);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(request, "INVALID_INPUT", "请选择一份正式提交的作品。", 400);
  try {
    const { instanceId, participationId } = await context.params;
    const suggestion = await suggestProjectGrade(auth.claims, instanceId, participationId, parsed.data.artifactVersionId);
    return Response.json(suggestion, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    return jsonError(request, "GRADE_SUGGESTION_UNAVAILABLE", "暂时无法读取作品或生成建议，请稍后重试。", 503);
  }
}
