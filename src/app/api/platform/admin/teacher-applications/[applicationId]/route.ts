import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { ApplicationReviewSchema, reviewTeacherApplication, applicationErrorResponse, readTeacherApplicationBody, teacherApplicationHeaders } from "@/lib/auth/teacher-applications";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ applicationId: string }> }) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, "admin"); if ("response" in auth) return auth.response;
  try {
    const parsed = ApplicationReviewSchema.safeParse(await readTeacherApplicationBody(request));
    if (!parsed.success) return Response.json({
      code: "INVALID_INPUT", message: parsed.error.issues[0]?.message ?? "请检查审核决定",
    }, { status: 400, headers: teacherApplicationHeaders });
    return Response.json({ application: await reviewTeacherApplication(auth.claims, (await context.params).applicationId, parsed.data) }, { headers: teacherApplicationHeaders });
  } catch (error) {
    return applicationErrorResponse(error);
  }
}
