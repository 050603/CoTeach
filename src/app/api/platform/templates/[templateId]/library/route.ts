import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { addSharedCourse, removeSharedCourse } from "@/lib/platform/course-library";
import { PlatformError } from "@/lib/platform/platform-error";
import { jsonError } from "@/lib/platform/http";

type Context = { params: Promise<{ templateId: string }> };
const input = z.object({ versionId: z.string().trim().min(1).max(200) }).strict();

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function mutate(request: Request, { params }: Context) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(request, "INVALID_INPUT", "请选择有效的课程版本。", 400);
  const { templateId } = await params;
  try {
    if (request.method === "DELETE") {
      await removeSharedCourse(auth.claims, templateId, parsed.data.versionId);
      return new Response(null, { status: 204 });
    }
    return Response.json({ version: await addSharedCourse(auth.claims, templateId, parsed.data.versionId) });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    console.error("[course-library] Cannot save library entry", error instanceof Error ? error.name : "unknown");
    return jsonError(request, "COURSE_LIBRARY_UNAVAILABLE", "暂时无法更新我的课程库，请重试。", 503);
  }
}

export const POST = mutate;
export const DELETE = mutate;
