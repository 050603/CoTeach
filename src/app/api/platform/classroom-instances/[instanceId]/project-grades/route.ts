import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { getOwnProjectGrade, getProjectGradeDetail, getProjectGradeRoster, projectGradeInput, saveProjectGrade } from "@/lib/evaluation/project-grade-service";
import { jsonError } from "@/lib/platform/http";
import { PlatformError } from "@/lib/platform/platform-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ instanceId: string }> };
const headers = { "Cache-Control": "private, no-store" };

function failure(request: Request, error: unknown) {
  if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
  console.error("Project grade request failed", error);
  return jsonError(request, "PROJECT_GRADE_UNAVAILABLE", "项目评分暂时不可用，请重试", 503);
}

export async function GET(request: Request, context: Context) {
  const auth = await authenticateRequest(request);
  if ("response" in auth) return auth.response;
  try {
    const { instanceId } = await context.params;
    const id = new URL(request.url).searchParams.get("participationId");
    if (auth.claims.role === "student") {
      if (id !== null) return jsonError(request, "FORBIDDEN", "学生只能查看自己的已发布成绩", 403);
      return Response.json(await getOwnProjectGrade(auth.claims, instanceId), { headers });
    }
    return Response.json(id === null ? await getProjectGradeRoster(auth.claims, instanceId)
      : await getProjectGradeDetail(auth.claims, instanceId, id), { headers });
  } catch (error) { return failure(request, error); }
}

export async function POST(request: Request, context: Context) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const body = projectGradeInput.safeParse(await request.json().catch(() => null));
  if (!body.success) return jsonError(request, "INVALID_INPUT", "请检查作品、分数和评语", 400);
  try {
    return Response.json(await saveProjectGrade(auth.claims, (await context.params).instanceId, body.data), { headers });
  } catch (error) { return failure(request, error); }
}
