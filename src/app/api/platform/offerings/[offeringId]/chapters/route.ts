import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { createChapter, moveDirectoryItem, PlatformError } from "@/lib/platform/repository";
import { jsonError } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ offeringId: string }> };
const id = z.string().trim().min(1).max(160);
const schema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().max(20_000).optional(),
  position: z.number().int().min(0).optional(),
  beforeId: id.optional(),
}).refine(data => data.position === undefined || data.beforeId === undefined);
const move = { id, beforeId: id.nullable(), version: z.number().int().positive() };
const moveSchema = z.discriminatedUnion("kind", [
  z.object({ ...move, kind: z.literal("chapter") }),
  z.object({ ...move, kind: z.literal("activity"), fromChapterId: id, toChapterId: id, sourceBeforeId: id.nullable() }),
]).refine(data => data.id !== data.beforeId);

export async function POST(request: Request, context: Context) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response;
  const { offeringId } = await context.params; const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(request, "INVALID_INPUT", "请检查章节信息", 400);
  try { return Response.json({ chapter: await createChapter(auth.claims, offeringId, parsed.data) }, { status: 201 }); }
  catch (error) { if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status); return jsonError(request, "CHAPTER_CREATE_FAILED", "无法创建章节", 503); }
}

export async function PATCH(request: Request, context: Context) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const { offeringId } = await context.params;
  const parsed = moveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(request, "INVALID_INPUT", "请检查目录移动位置", 400);
  try {
    await moveDirectoryItem(auth.claims, offeringId, parsed.data);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    return jsonError(request, "DIRECTORY_MOVE_FAILED", "无法保存目录顺序，请稍后重试", 503);
  }
}
