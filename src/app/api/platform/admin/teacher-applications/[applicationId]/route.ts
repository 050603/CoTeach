import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { ApplicationReviewSchema, reviewTeacherApplication, applicationErrorResponse } from "@/lib/auth/teacher-applications";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ applicationId: string }> }) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, "admin"); if ("response" in auth) return auth.response;
  const parsed = ApplicationReviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INVALID_INPUT", message: parsed.error.issues[0]?.message ?? "请检查审核决定" }, { status: 400 });
  try { return Response.json({ application: await reviewTeacherApplication(auth.claims, (await context.params).applicationId, parsed.data) }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return applicationErrorResponse(error); }
}
