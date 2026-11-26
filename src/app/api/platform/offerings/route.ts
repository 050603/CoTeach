import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { createOffering, listTeacherExperimentSources, listTeacherOfferingCards, listTeacherOfferings, PlatformError } from "@/lib/platform/repository";
import { jsonError } from "@/lib/platform/http";
import { isSafeCoverImageUrl } from "@/lib/platform/classroom-cover";
import { CourseReferenceLinksSchema } from "@/lib/platform/course-reference";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ outline: z.string().max(20000).optional(), referenceMaterials: z.string().max(20000).optional(), referenceLinks: CourseReferenceLinksSchema.optional(), coverImageUrl: z.string().trim().refine(isSafeCoverImageUrl).nullable().optional(), name: z.string().trim().min(1).max(160), description: z.string().max(20_000).optional(), term: z.string().max(80).optional(), startsAt: z.string().datetime().optional(), endsAt: z.string().datetime().optional() });

export async function GET(request: Request) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const query = new URL(request.url).searchParams;
  const scope = query.get("scope") === "mine" ? "mine" : undefined;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    if (query.get("view") === "experiment-sources") return Response.json({ sources: await listTeacherExperimentSources(auth.claims) }, { headers });
    const offerings = query.get("view") === "cards" ? await listTeacherOfferingCards(auth.claims, scope) : await listTeacherOfferings(auth.claims, scope);
    return Response.json({ offerings }, { headers });
  }
  catch (error) { if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status); return jsonError(request, "OFFERINGS_UNAVAILABLE", "无法加载教学班", 503); }
}

export async function POST(request: Request) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response;
  const parsed = schema.safeParse(await request.json().catch(() => null)); if (!parsed.success) return jsonError(request, "INVALID_INPUT", "请检查教学班信息", 400, parsed.error.flatten());
  try { return Response.json({ offering: await createOffering(auth.claims, parsed.data) }, { status: 201 }); }
  catch (error) { if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status); return jsonError(request, "OFFERING_CREATE_FAILED", "无法创建教学班", 503); }
}
