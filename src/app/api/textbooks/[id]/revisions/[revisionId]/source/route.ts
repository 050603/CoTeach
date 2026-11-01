import path from "node:path";
import { stat } from "node:fs/promises";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { prisma } from "@/lib/db/client";
import { parseByteRange, streamFileBytes } from "@/lib/uploads/file-stream";
import { textbookDataDir } from "@/lib/textbook/service";
import { RevisionParamsSchema, type RevisionRouteContext } from "@/lib/textbook/revision-http";
import { textbookApiError } from "@/lib/textbook/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function sourceResponse(request: Request, context: RevisionRouteContext) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const params = RevisionParamsSchema.safeParse(await context.params);
  if (!params.success) return new Response(null, { status: 404 });
  try {
    const revision = await prisma.textbookRevision.findFirst({ where: { id: params.data.revisionId, textbookId: params.data.id }, include: { fileAsset: true } });
    const file = revision?.fileAsset;
    if (!file || file.deletedAt || path.basename(file.storageKey) !== file.storageKey) return new Response(null, { status: 404 });
    const target = path.join(textbookDataDir(), file.storageKey);
    const info = await stat(/* turbopackIgnore: true */ target).catch(() => null);
    if (!info?.isFile() || info.size !== Number(file.size)) return new Response(null, { status: 404 });
    const rawRange = request.headers.get("range");
    const range = rawRange ? parseByteRange(rawRange, info.size) : null;
    if (rawRange && !range) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${info.size}` } });
    const start = range?.start ?? 0, end = range?.end ?? info.size - 1;
    const etag = `"${file.sha256 ?? file.id}"`;
    const headers: Record<string, string> = {
      "Content-Type": file.mimeType, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600, immutable", ETag: etag,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
      "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    if (!range && request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    headers["Content-Length"] = String(Math.max(0, end - start + 1));
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
    return new Response(request.method === "HEAD" || info.size === 0 ? null : await streamFileBytes(target, { start, end, signal: request.signal }), { status: range ? 206 : 200, headers });
  } catch (error) { return textbookApiError(request, error, "TEXTBOOK_SOURCE_FAILED", "教材原文件暂不可读。"); }
}
export const GET = sourceResponse;
export const HEAD = sourceResponse;
