import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { getCourseLibraryVisibility, setCourseLibraryVisibility } from "@/lib/platform/course-library";
import { PlatformError } from "@/lib/platform/platform-error";
import { jsonError } from "@/lib/platform/http";

type Context = { params: Promise<{ templateId: string }> };
const input = z.object({ open: z.boolean(), versionId: z.string().trim().min(1).max(200) }).strict();
const headers = { "Cache-Control": "private, no-store" };

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function respond(request: Request, { params }: Context, change: boolean) {
  if (change) {
    const csrf = requireSameOrigin(request);
    if (csrf) return csrf;
  }
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const { templateId } = await params;
  try {
    if (!change) return Response.json(await getCourseLibraryVisibility(auth.claims, templateId), { headers });
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(request, "INVALID_INPUT", "选择有效的课程版本后再保存。", 400);
    return Response.json(await setCourseLibraryVisibility(auth.claims, templateId, parsed.data), { headers });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    console.error("[course-library] Cannot manage sharing", error instanceof Error ? error.name : "unknown");
    return jsonError(request, "COURSE_VISIBILITY_UNAVAILABLE", "课程开放设置暂不可用，请重试。", 503);
  }
}

export function GET(request: Request, context: Context) { return respond(request, context, false); }
export function PATCH(request: Request, context: Context) { return respond(request, context, true); }
