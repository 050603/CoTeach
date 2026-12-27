import { isAdminRole, isTeacherRole } from "@/lib/auth/roles";
import { canReadPblPeerAsset } from "@/lib/evaluation/pbl-artifact-access";
import { canReadActiveShowcaseAsset } from "@/lib/showcase/artifact-access";
import { stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { assetMetadata, hasSnapshotReference, recordOfferingMutation } from "@/lib/uploads/assets";
import { canReadTemplateAsset } from "@/lib/uploads/scope";
import { canAccessLegacyCourse, preferredMediaAuthRole } from "@/lib/platform/access";
import { canReadCourseLibraryAsset } from "@/lib/platform/course-library-access";
import type { AuthClaims } from "@/lib/auth/session";
import { readStudentOfferingDownload, requiresScopedDownload, type DownloadFile } from "@/lib/uploads/download-scope";
import { parseByteRange, streamFileBytes } from "@/lib/uploads/file-stream";
import { withHttpMetrics } from "@/lib/observability/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ParamsSchema = z.object({ id: z.string().uuid() });
const DisplayModeSchema = z.object({
  displayMode: z.enum(["document", "slides"]),
});
const dataDir =
  process.env.UPLOAD_DIR?.trim() ||
  path.resolve(".openpbl-data", "uploads");

async function getUpload(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateRequest(request, preferredMediaAuthRole(request));
  if ("response" in auth) return auth.response;
  const parsed = ParamsSchema.safeParse(await context.params);
  if (!parsed.success) return new Response(null, { status: 404 });

  const scope = auth.claims.role === 'student' && auth.claims.sub
    ? await readStudentOfferingDownload(auth.claims.sub, parsed.data.id) : { kind: 'legacy' as const };
  const directlyAllowed = scope.kind === 'allowed' ? scope.file
    : scope.kind === 'denied' ? await readProjectedDownloadFile(auth.claims, parsed.data.id)
      : await readLegacyDownloadFile(auth.claims, parsed.data.id);
  const libraryAllowed = !directlyAllowed && scope.kind === "legacy"
    && await canReadCourseLibraryAsset(auth.claims, "uploads", parsed.data.id);
  const file = directlyAllowed ?? (libraryAllowed ? await prisma.fileAsset.findFirst({
    where: { id: parsed.data.id, deletedAt: null, offeringId: null, artifactVersions: { none: {} } },
    include: { resource: true },
  }) : null);
  // Private submissions and their previews use their own route authorization.
  // Neither file ownership nor a course-level grant is sufficient here.
  if (!file || requiresScopedDownload(file.assetRole)) return new Response(null, { status: 404 });
  const cacheControl = libraryAllowed ? "private, no-cache, must-revalidate" : "private, max-age=3600, immutable";
  const classroomVariant = new URL(request.url).searchParams.get('variant') === 'classroom';
  const metadata = assetMetadata(file.resource?.metadata);
  const preview = classroomVariant
    ? await prisma.fileAsset.findFirst({ where: { ...(typeof metadata.previewAssetId === 'string'
      ? { id: metadata.previewAssetId } : { storageKey: `${file.id}.classroom.pdf`, uploadedById: file.uploadedById }),
      offeringId: file.offeringId, deletedAt: null,
      ...(libraryAllowed ? { sourceAssetId: file.id, uploadedById: file.uploadedById } : {}),
    } }) : null;
  const selectedStoredName = classroomVariant ? preview?.storageKey : file.storageKey;
  const selectedMimeType = classroomVariant ? preview?.mimeType : file.mimeType;
  const download = new URL(request.url).searchParams.get("download") === "1";
  if (
    requiresScopedDownload(preview?.assetRole)
    || !selectedStoredName
    || !selectedMimeType
    || path.basename(selectedStoredName) !== selectedStoredName
  ) {
    return new Response(null, { status: 404 });
  }
  const target = path.join(dataDir, selectedStoredName);
  let info;
  try {
    info = await stat(/* turbopackIgnore: true */ target);
  } catch {
    return new Response(null, { status: 404 });
  }

  const rangeHeader = request.headers.get("range");
  const range = rangeHeader === null ? null : parseByteRange(rangeHeader, info.size);
  if (request.headers.has("range") && !range) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${info.size}` },
    });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? info.size - 1;
  const etag = `\"${file.id}-${classroomVariant ? "classroom" : "source"}-${info.size}-${Math.floor(info.mtimeMs)}\"`;
  if (!range && request.headers.get("if-none-match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": cacheControl,
      },
    });
  }
  const responseHeaders = {
    "Content-Type": selectedMimeType,
    "Accept-Ranges": "bytes",
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(
      classroomVariant ? classroomPreviewName(file.originalName) : file.originalName,
    )}`,
    ETag: etag,
    "Last-Modified": info.mtime.toUTCString(),
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  if (
    request.headers.get("x-openpbl-accel-redirect") === "1"
    && (info.mode & 0o004) !== 0
  ) {
    // Nginx sets the trusted request header only after this authenticated API
    // route is selected. The internal redirect lets sendfile serve large media
    // without tying up the Next.js process that handles classroom controls.
    return new Response(null, {
      headers: {
        ...responseHeaders,
        "X-Accel-Redirect": `/_openpbl_uploads/${encodeURIComponent(selectedStoredName)}`,
      },
    });
  }
  const stream = info.size === 0 ? null : await streamFileBytes(target, { start, end, signal: request.signal });
  return new Response(stream, {
    status: range ? 206 : 200,
    headers: {
      ...responseHeaders,
      "Content-Length": String(end - start + 1),
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${info.size}` } : {}),
    },
  });
}
export const GET = withHttpMetrics("GET", "/api/uploads/:id", getUpload);

async function readProjectedDownloadFile(claims: AuthClaims, id: string): Promise<DownloadFile | null> {
  const file = await prisma.fileAsset.findFirst({ where: { id, deletedAt: null }, include: { resource: true } });
  return file && (await canReadActiveShowcaseAsset(claims, file) || await canReadPblPeerAsset(claims, file)) ? file : null;
}

async function readLegacyDownloadFile(claims: AuthClaims, id: string): Promise<DownloadFile | null> {
  const file = await prisma.fileAsset.findFirst({
    where: { id, deletedAt: null }, include: { sourceAsset: { select: { regenerationRecipe: true, sourceAsset: { select: { regenerationRecipe: true } } } }, resource: true, textbookFigures: { select: { id: true } }, artifactVersions: { select: { artifact: { select: { participation: { select: { enrollment: { select: { userId: true } } } } } } } } },
  });
  if (!file) return null;
  if (isAdminRole(claims.role)) return file;
  const owns = file.uploadedById === claims.sub;
  if (!owns && isTeacherRole(claims.role)) {
    // Provenance is written by upload/conversion services, never from editable snapshots.
    for (const recipe of [file.regenerationRecipe, file.sourceAsset?.regenerationRecipe, file.sourceAsset?.sourceAsset?.regenerationRecipe]) {
      const courseId = assetMetadata(recipe).courseId;
      if (typeof courseId === "string" && await canAccessLegacyCourse(claims, courseId, "read")) return file;
    }
  }
  if (!owns && (await canReadActiveShowcaseAsset(claims, file) || await canReadPblPeerAsset(claims, file))) return file;
  const courseAccess = file.offeringId && await canAccessLegacyCourse(claims, file.offeringId, 'read');
  const templateAccess = !file.offeringId && !owns && claims.role === 'student' && claims.sub
    && await canReadTemplateAsset(claims.sub, file);
  const sharedTextbookFigure = isTeacherRole(claims.role) && Boolean(file.textbookFigures?.length);
  if (!owns && !templateAccess && !sharedTextbookFigure && (!courseAccess || (!file.resource && !isTeacherRole(claims.role)))) return null;
  if (file.offeringId && !courseAccess) return null;
  if (claims.role === 'student' && file.artifactVersions.some(version => version.artifact.participation.enrollment.userId !== claims.sub)) return null;
  return file;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const csrfError = requireSameOrigin(request);
  if (csrfError) return csrfError;
  const auth = await authenticateRequest(request);
  if ("response" in auth) return auth.response;
  if (!isTeacherRole(auth.claims.role)) {
    return Response.json({ message: "只有教师可以修改资源展示方式。" }, { status: 403 });
  }
  const parsedParams = ParamsSchema.safeParse(await context.params);
  if (!parsedParams.success) return new Response(null, { status: 404 });
  const parsedBody = DisplayModeSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsedBody.success) {
    return Response.json({ message: "资源展示方式无效。" }, { status: 400 });
  }
  const resource = await prisma.resource.findFirst({ where: { fileAssetId: parsedParams.data.id }, include: { fileAsset: true } });
  const metadata = assetMetadata(resource?.metadata);
  if (!resource || resource.fileAsset?.deletedAt || requiresScopedDownload(resource.fileAsset?.assetRole) || !(resource.type.toUpperCase() === 'PDF' || metadata.previewType === 'PDF')) {
    return Response.json({ message: '只有 PDF 资源可以切换展示方式。' }, { status: 404 });
  }
  if (!(await canAccessLegacyCourse(auth.claims, resource.offeringId, 'write'))) return new Response(null, { status: 403 });
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Resource" WHERE "id" = ${resource.id} FOR UPDATE`;
    const current = await tx.resource.findUniqueOrThrow({ where: { id: resource.id } });
    await tx.resource.update({ where: { id: resource.id }, data: { metadata: { ...assetMetadata(current.metadata), displayMode: parsedBody.data.displayMode } } });
    await recordOfferingMutation(tx, resource.offeringId, auth.claims.sub!, 'resource-display-mode');
  });
  return Response.json({ id: resource.id, displayMode: parsedBody.data.displayMode });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const csrfError = requireSameOrigin(request);
  if (csrfError) return csrfError;
  const auth = await authenticateRequest(request);
  if ('response' in auth) return auth.response;
  const parsed = ParamsSchema.safeParse(await context.params);
  if (!parsed.success) return new Response(null, { status: 404 });
  const file = await prisma.fileAsset.findFirst({ where: { id: parsed.data.id, deletedAt: null }, include: { resource: true } });
  if (!file || requiresScopedDownload(file.assetRole) || (!isAdminRole(auth.claims.role) && !file.offeringId && file.uploadedById !== auth.claims.sub)
    || (auth.claims.role === 'student' && file.uploadedById !== auth.claims.sub)) return new Response(null, { status: 404 });
  if (file.offeringId && !(await canAccessLegacyCourse(auth.claims, file.offeringId, 'write'))) return new Response(null, { status: 403 });
  if (file.resource && !isTeacherRole(auth.claims.role)) return new Response(null, { status: 403 });
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "FileAsset" WHERE "id" = ${file.id} FOR UPDATE`;
    if (await tx.artifactVersion.count({ where: { fileAssetId: file.id } }) || await hasSnapshotReference(tx, file.id)) return false;
    // Logical deletion preserves metadata; disk removal is deferred to cleanup.
    await tx.fileAsset.update({ where: { id: file.id }, data: { deletedAt: new Date() } });
    if (file.resource && file.offeringId) {
      const previewId = assetMetadata(file.resource.metadata).previewAssetId;
      if (typeof previewId === 'string' && !await tx.artifactVersion.count({ where: { fileAssetId: previewId } })
        && !await hasSnapshotReference(tx, previewId)) {
        await tx.fileAsset.updateMany({ where: { id: previewId, offeringId: file.offeringId, resource: null, assetRole: { notIn: ["ASSIGNMENT", "ASSIGNMENT_PREVIEW", "SHOWCASE_PREVIEW"] } }, data: { deletedAt: new Date() } });
      }
      await tx.resource.delete({ where: { id: file.resource.id } });
      await recordOfferingMutation(tx, file.offeringId, auth.claims.sub!, 'resource-delete');
    }
    return true;
  });
  if (!result) return Response.json({ code: 'IMMUTABLE_ARTIFACT', message: '成果版本引用的文件不可删除。' }, { status: 409 });
  return new Response(null, { status: 204 });
}

function classroomPreviewName(fileName: string): string {
  const parsed = path.parse(fileName);
  return `${parsed.name}-课堂版.pdf`;
}
