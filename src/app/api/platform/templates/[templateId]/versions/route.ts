import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { archivePrivateTemplate, createTemplateVersion, PlatformError } from "@/lib/platform/repository";
import { jsonError } from "@/lib/platform/http";
import { readPrivateTemplateVersion } from "@/lib/platform/course-library";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
const schema = z.object({ snapshot: z.unknown(), mediaRefs: z.unknown().optional() });
export async function GET(request: Request, context: { params: Promise<{ templateId: string }> }) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const versionId = new URL(request.url).searchParams.get("versionId");
  if (!versionId) return jsonError(request, "INVALID_INPUT", "请选择课程版本。", 400);
  try {
    const version = await readPrivateTemplateVersion(auth.claims, (await context.params).templateId, versionId);
    if (!version) return jsonError(request, "NOT_FOUND", "课程版本不存在或无权查看。", 404);
    return Response.json({ version }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    return jsonError(request, "TEMPLATE_VERSION_UNAVAILABLE", "暂时无法读取课程版本。", 503);
  }
}

export async function POST(request: Request, context: { params: Promise<{ templateId: string }> }) { const csrf = requireSameOrigin(request); if (csrf) return csrf; const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response; const parsed = schema.safeParse(await request.json().catch(() => null)); if (!parsed.success) return jsonError(request, "INVALID_INPUT", "模板快照无效", 400); try { return Response.json({ version: await createTemplateVersion(auth.claims, (await context.params).templateId, parsed.data) }, { status: 201 }); } catch (error) { if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status); return jsonError(request, "TEMPLATE_VERSION_FAILED", "无法发布模板版本", 503); } }

export async function DELETE(request: Request, context: { params: Promise<{ templateId: string }> }) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response;
  try { return Response.json({ template: await archivePrivateTemplate(auth.claims, (await context.params).templateId) }); }
  catch (error) { if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status); return jsonError(request, "TEMPLATE_ARCHIVE_FAILED", "无法归档模板", 503); }
}
