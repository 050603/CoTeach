import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { getTeacherExperimentActivity, getTeacherOfferingDetail, updateOffering, PlatformError } from "@/lib/platform/repository";
import { jsonError } from "@/lib/platform/http";
import { isSafeCoverImageUrl } from "@/lib/platform/classroom-cover";
import { CourseReferenceLinksSchema } from "@/lib/platform/course-reference";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ outline: z.string().max(20000).optional(), referenceMaterials: z.string().max(20000).optional(), referenceLinks: CourseReferenceLinksSchema.optional(), name: z.string().trim().min(1).max(160).optional(), description: z.string().max(20_000).optional(), term: z.string().max(80).optional(), status: z.enum(["draft", "open", "finished", "archived"]).optional(), startsAt: z.string().datetime().nullable().optional(), endsAt: z.string().datetime().nullable().optional(), coverImageUrl: z.string().trim().refine(isSafeCoverImageUrl).nullable().optional(), version: z.number().int().positive().optional() });

export async function GET(request: Request, context: { params: Promise<{ offeringId: string }> }) {
  const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response;
  const { offeringId } = await context.params;
  const query = new URL(request.url).searchParams;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    if (query.get("view") === "experiment") {
      const activityId = query.get("activityId");
      if (!activityId) return jsonError(request, "INVALID_INPUT", "缺少课堂活动编号", 400);
      return Response.json({ activity: await getTeacherExperimentActivity(auth.claims, offeringId, activityId) }, { headers });
    }
    return Response.json({ offering: await getTeacherOfferingDetail(auth.claims, offeringId) }, { headers });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    return jsonError(request, "OFFERING_UNAVAILABLE", "无法加载教学班", 503);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ offeringId: string }> }) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response;
  const { offeringId } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => null)); if (!parsed.success) return jsonError(request, "INVALID_INPUT", "请检查教学班信息", 400);
  try { return Response.json({ offering: await updateOffering(auth.claims, offeringId, parsed.data) }); }
  catch (error) { if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status); return jsonError(request, "OFFERING_UPDATE_FAILED", "无法更新教学班", 503); }
}
