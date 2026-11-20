import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { jsonError } from "@/lib/platform/http";
import { changePrivateTemplatesStatus, PlatformError } from "@/lib/platform/repository";

export const runtime = "nodejs";

const schema = z.object({
  action: z.enum(["archive", "delete"]),
  templateIds: z.array(z.string().min(1)).min(1),
});

export async function POST(request: Request) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(request, "INVALID_INPUT", "批量课程操作无效", 400);

  try {
    const { templateIds, action } = parsed.data;
    const templates = await changePrivateTemplatesStatus(auth.claims, templateIds, action);
    return Response.json({ count: templates.length });
  } catch (error) {
    if (error instanceof PlatformError) {
      if (error.code === "NOT_FOUND") return jsonError(request, error.code, "部分课程已移除或无权管理，请重新选择。", error.status);
      if (error.code === "TEMPLATE_NOT_ARCHIVED") return jsonError(request, error.code, "部分课程已不在归档库，请重新选择。", error.status);
      return jsonError(request, error.code, error.message, error.status);
    }
    return jsonError(request, "TEMPLATE_BATCH_FAILED", "暂时无法更新所选课程，请重试。", 503);
  }
}
