import { SHOWCASE_PPTX, showcasePreviewFilter } from "@/lib/showcase/presentation-preview";
import { canReadPblPeerArtifact } from "@/lib/evaluation/pbl-artifact-access";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { canAccessLegacyCourse } from "@/lib/platform/access";
import { isDatabaseConfigured, prisma } from "@/lib/db/client";
import { withHttpMetrics } from "@/lib/observability/http";
import { canReadActiveShowcaseArtifact } from "@/lib/showcase/artifact-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ParamsSchema = z.object({
  courseId: z.string().min(1).max(128),
  versionId: z.string().uuid(),
});

async function getMeasured(
  request: Request,
  context: { params: Promise<{ courseId: string; versionId: string }> },
) {
  const auth = await authenticateRequest(request);
  if ("response" in auth) return auth.response;
  if (!isDatabaseConfigured()) return Response.json({ code: "DATABASE_REQUIRED", message: "最终成果读取需要连接数据库。" }, { status: 503 });
  const parsed = ParamsSchema.safeParse(await context.params);
  if (!parsed.success) return new Response(null, { status: 404 });
  const { courseId, versionId } = parsed.data;
  if (!(await canAccessLegacyCourse(auth.claims, courseId, 'read'))) return new Response(null, { status: 403 });
  const version = await prisma.artifactVersion.findFirst({ where: { id: versionId, status: 'SUBMITTED', artifact: { participation: { instanceId: courseId } } },
    include: { artifact: { include: { participation: { include: { enrollment: true } } } }, fileAsset: true } });
  if (!version) return new Response(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const download = params.get("download") === "1";
  const source = version.fileAsset;
  const preview = !download && params.get("preview") === "1" && version.artifact.type === "FILE_ARCHIVE";
  // A projected PPTX reveals only rendered pages. The original may also
  // contain private notes, hidden slides and embedded files.
  const projectionEligible = version.artifact.type !== "FILE_ARCHIVE" || preview;
  if (auth.claims.role === 'student' && version.artifact.participation.enrollment.userId !== auth.claims.sub
    && !(projectionEligible && await canReadActiveShowcaseArtifact(auth.claims, courseId, version.id))
    && !(await canReadPblPeerArtifact(auth.claims, courseId, version.id))) {
    return new Response(null, { status: 404 });
  }
  if (version.artifact.type === 'DOCUMENT_ARCHIVE') return Response.json({ kind: 'document', versionId: version.id,
    title: version.artifact.title, sequence: version.sequence, submittedAt: version.submittedAt?.toISOString(), html: version.sourceHtml ?? '' },
    { headers: { 'Cache-Control': 'private, no-store' } });
  let file = source;
  if (preview) {
    const owner = version.artifact.participation.enrollment;
    if (!source || source.deletedAt || source.mimeType !== SHOWCASE_PPTX ||
        source.offeringId !== owner.offeringId || source.uploadedById !== owner.userId) return new Response(null, { status: 404 });
    file = await prisma.fileAsset.findFirst({ where: { ...showcasePreviewFilter, sourceAssetId: source.id,
      uploadedById: owner.userId, offeringId: owner.offeringId } });
  }
  if (!file || file.deletedAt || path.basename(file.storageKey) !== file.storageKey) return new Response(null, { status: 404 });
  const dataDir = process.env.UPLOAD_DIR?.trim() || path.resolve(".openpbl-data", "uploads");
  const target = path.join(dataDir, file.storageKey);
  let info;
  try {
    info = await stat(target);
  } catch {
    return new Response(null, { status: 404 });
  }
  const range = parseRange(request.headers.get("range"), info.size);
  if (request.headers.has("range") && !range) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${info.size}` } });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? info.size - 1;
  const stream = createReadStream(target, { start, end });
  const disposition = download || (!preview && version.artifact.type === "FILE_ARCHIVE") ? "attachment" : "inline";
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, {
    status: range ? 206 : 200,
    headers: {
      "Content-Type": file.mimeType || "application/pdf",
      "Content-Length": String(end - start + 1),
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${info.size}` } : {}),
      "Accept-Ranges": "bytes",
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
// The clock ends at the Response boundary; file transmission continues afterward.
export const GET = withHttpMetrics("GET", "/api/courses/:courseId/showcase/artifacts/:versionId", getMeasured, { operation: "read" });

function parseRange(value: string | null, size: number): { start: number; end: number } | null {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match) return null;
  const startText = match[1];
  const endText = match[2];
  if (!startText && !endText) return null;
  let start: number;
  let end: number;
  if (!startText) {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText ? Number(endText) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}
