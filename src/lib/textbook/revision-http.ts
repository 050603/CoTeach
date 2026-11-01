import { z } from "zod";
import { after } from "next/server";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { textbookApiError } from "./http";
import { CorrectionSchema, createTextbookRevision } from "./revisions";
import { runTextbookIngestJob } from "./worker";

export const RevisionParamsSchema = z.object({ id: z.string().uuid(), revisionId: z.string().uuid() });
export type RevisionRouteContext = { params: Promise<{ id: string; revisionId: string }> };
const PagesSchema = z.object({ pages: z.array(z.number().int().min(1).max(600)).min(1).max(600) }).strict();

export async function submitRevision(request: Request, context: RevisionRouteContext, kind: "corrections" | "recognize") {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const params = RevisionParamsSchema.safeParse(await context.params);
  if (!params.success) return new Response(null, { status: 404 });
  const contentLength = Number(request.headers.get("content-length"));
  if (contentLength > 5_000_000) return Response.json({ code: "TEXTBOOK_CORRECTION_TOO_LARGE", message: "请分批保存校对。" }, { status: 413 });
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 5_000_000) return Response.json({ code: "TEXTBOOK_CORRECTION_TOO_LARGE", message: "请分批保存校对。" }, { status: 413 });
    const body: unknown = JSON.parse(raw);
    const corrections = kind === "corrections" ? CorrectionSchema.parse(body) : undefined;
    const pages = kind === "recognize" ? PagesSchema.parse(body).pages : undefined;
    const result = await createTextbookRevision({ textbookId: params.data.id, baseRevisionId: params.data.revisionId, userId: auth.claims.sub!, corrections, pages });
    after(() => runTextbookIngestJob(result.revisionId));
    return Response.json(result, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ code: "TEXTBOOK_CORRECTION_INVALID", message: "校对内容或页码无效。" }, { status: 400 });
    return textbookApiError(request, error, "TEXTBOOK_REVISION_FAILED", "教材修订未完成，请重试。");
  }
}
