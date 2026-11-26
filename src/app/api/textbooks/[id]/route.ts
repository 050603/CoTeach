import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { textbookApiError } from "@/lib/textbook/http";
import { getTextbookDetails, getTextbookOverview, getTextbookReaderContent, getTextbookSectionPreview, getTextbookSections, updateTextbook } from "@/lib/textbook/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });
const PatchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  author: z.string().trim().max(300).nullable().optional(),
  archived: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const params = ParamsSchema.safeParse(await context.params);
  if (!params.success) return new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  const revisionId = query.get("revisionId") ?? undefined;
  const view = query.get("view");
  if ((view === "sections" || view === "section-preview") && !z.string().uuid().safeParse(revisionId).success) {
    return Response.json({ code: "INVALID_TEXTBOOK_REVISION", message: "教材版本标识无效。" }, { status: 400 });
  }
  try {
    if (view === "overview") {
      return Response.json(await getTextbookOverview(params.data.id, auth.claims.sub, revisionId), { headers: { "Cache-Control": "private, no-store" } });
    }
    if (view === "reader-content") {
      const input = z.object({
        revisionId: z.string().uuid(), sectionId: z.union([z.string().uuid(), z.literal("unassigned")]).optional(),
        conceptId: z.string().uuid().optional(), graph: z.literal("1").optional(),
      }).safeParse(Object.fromEntries(query));
      if (!input.success) return Response.json({ message: "教材阅读位置无效。" }, { status: 400 });
      return Response.json(await getTextbookReaderContent(params.data.id, input.data.revisionId, {
        sectionId: input.data.sectionId, conceptId: input.data.conceptId, graph: !!input.data.graph,
      }), { headers: { "Cache-Control": "private, no-store" } });
    }
    if (view === "section-preview" && revisionId) {
      const sectionId = z.string().uuid().safeParse(query.get("sectionId"));
      if (!sectionId.success) return Response.json({ code: "INVALID_TEXTBOOK_SECTION", message: "教材章节标识无效。" }, { status: 400 });
      return Response.json(await getTextbookSectionPreview(params.data.id, revisionId, sectionId.data), { headers: { "Cache-Control": "no-store" } });
    }
    const details = view === "sections" && revisionId
      ? await getTextbookSections(params.data.id, revisionId)
      : await getTextbookDetails(params.data.id, auth.claims.sub, revisionId);
    return Response.json(details, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return textbookApiError(request, error, "TEXTBOOK_DETAIL_FAILED", "暂时无法读取教材详情。 ");
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const params = ParamsSchema.safeParse(await context.params);
  if (!params.success) return new Response(null, { status: 404 });
  const body = PatchSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ code: "INVALID_TEXTBOOK_UPDATE", message: "教材修改内容无效。" }, { status: 400 });
  try {
    return Response.json({ textbook: await updateTextbook(params.data.id, auth.claims.sub!, body.data) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return textbookApiError(request, error, "TEXTBOOK_UPDATE_FAILED", "暂时无法更新教材。 ");
  }
}
