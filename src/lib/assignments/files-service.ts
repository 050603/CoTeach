import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { checkDistributedRateLimit } from "@/lib/auth/distributed-rate-limit";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { isTeacherRole } from "@/lib/auth/roles";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { jsonError } from "@/lib/platform/http";
import { PlatformError } from "@/lib/platform/platform-error";
import { teacherForOffering } from "@/lib/platform/repository";
import { UploadFileWriteError, writeUploadFile } from "@/lib/uploads/write-upload-file";
import { studentAccess } from "./access";
import { fileInfo } from "./files";
import { assignmentFormat, assignmentPath, serveAssignmentFile, verifyAssignmentBytes } from "./files-storage";

function notFound(): never {
  throw new PlatformError("NOT_FOUND", "作业文件不存在或无权访问", 404);
}

async function uploadScope(claims: AuthClaims, params: URLSearchParams, db: Prisma.TransactionClient = prisma) {
  if (isTeacherRole(claims.role)) {
    const offeringId = params.get("offeringId");
    if (!offeringId) return notFound();
    await teacherForOffering(claims, offeringId, db);
    return { offeringId, activityId: null, fieldId: null, enrollmentId: null, field: undefined };
  }
  const activityId = params.get("activityId");
  const fieldId = params.get("fieldId");
  if (!activityId || !fieldId) return notFound();
  const { activity, enrollment, config, canSubmit } = await studentAccess(claims, activityId, db);
  if (!canSubmit) throw new PlatformError("ASSIGNMENT_LOCKED", "当前作业已截止或未开放上传", 403);
  const field = config.fields.find(item => item.id === fieldId && item.type === "file");
  if (!field) throw new PlatformError("INVALID_FIELD", "上传要求已变化，请刷新后重试", 409);
  return { offeringId: activity.chapter.offeringId, activityId, fieldId, enrollmentId: enrollment.id, field };
}

async function checkLimit(key: string, retry = false) {
  const result = await checkDistributedRateLimit({
    namespace: retry ? "assignment-preview-retry" : "assignment-upload",
    key, limit: retry ? 5 : 60, windowSeconds: 60,
  });
  if (!result.allowed) throw new PlatformError("RATE_LIMITED", "操作过于频繁，请稍后重试", 429);
}

async function upload(request: Request, claims: AuthClaims, params: URLSearchParams) {
  const scope = await uploadScope(claims, params);
  const encoded = request.headers.get("x-upload-file-name");
  let name: string;
  try {
    // Keep accepting uploads from tabs opened before the header was added.
    name = (encoded === null ? params.get("name") ?? "" : decodeURIComponent(encoded)).trim();
  } catch {
    throw new PlatformError("INVALID_FILE_NAME", "文件名编码无效，请重新选择文件", 400);
  }
  const size = Number(request.headers.get("content-length"));
  const { extension, mimeType, maxBytes, status } = assignmentFormat(name, size, scope.field);
  const body = request.body;
  if (!body || request.headers.has("content-encoding")) {
    throw new PlatformError("INVALID_UPLOAD", "请选择要上传的原文件", 400);
  }
  await checkLimit(`${claims.sub}:${scope.offeringId}`);
  const id = randomUUID();
  const storageKey = `${id}.${extension}`;
  const target = assignmentPath(storageKey);
  await mkdir(/* turbopackIgnore: true */ path.dirname(target), { recursive: true });
  const staged = await writeUploadFile({ size, stream: () => body }, target, {
    maxBytes, checkForNul: mimeType === "text/plain", signal: request.signal,
  });
  let registering = false;
  try {
    await verifyAssignmentBytes(target, extension, staged.containsNul, request.signal);
    const row = await prisma.$transaction(async (tx) => {
      // The file may have taken minutes to arrive. Check the deadline, owner
      // and latest field limits again before registering its private bytes.
      const { field, ...current } = await uploadScope(claims, params, tx);
      if (current.enrollmentId !== scope.enrollmentId || current.offeringId !== scope.offeringId) return notFound();
      assignmentFormat(name, staged.size, field);
      request.signal.throwIfAborted();
      registering = true;
      await tx.fileAsset.create({ data: {
        id, originalName: name, storageKey, uploadedById: claims.sub!, offeringId: current.offeringId,
        size: BigInt(staged.size), sha256: staged.sha256, mimeType, assetRole: "ASSIGNMENT", backupPolicy: "REQUIRED",
      } });
      return tx.assignmentFile.create({ data: { id, ...current, status }, include: { asset: true } });
    });
    return Response.json({ file: fileInfo(row) }, { status: 201 });
  } finally {
    // A failed COMMIT acknowledgement is ambiguous. Never destroy original
    // bytes in that case. Existing orphan cleanup checks for a committed row.
    if (!registering) await unlink(/* turbopackIgnore: true */ target).catch(() => undefined);
  }
}

async function accessibleFile(claims: AuthClaims, id: string) {
  const row = await prisma.assignmentFile.findUnique({
    where: { id }, include: { asset: true, preview: true, attachments: { take: 1, select: { submissionId: true } } },
  });
  if (!row || row.asset.deletedAt || row.asset.assetRole !== "ASSIGNMENT" || row.asset.offeringId !== row.offeringId) return notFound();
  if (isTeacherRole(claims.role)) {
    await teacherForOffering(claims, row.offeringId);
    if (row.enrollmentId && !row.attachments.length) return notFound();
    if (!row.activityId && row.asset.uploadedById !== claims.sub) return notFound();
  } else {
    if (!row.activityId) return notFound();
    const { activity, enrollment, open, config } = await studentAccess(claims, row.activityId);
    if (activity.chapter.offeringId !== row.offeringId) return notFound();
    if (row.enrollmentId) {
      if (row.enrollmentId !== enrollment.id || row.asset.uploadedById !== claims.sub) return notFound();
    } else if (!open || !config.materials.some(item => item.fileId === id)) return notFound();
  }
  return row;
}

async function readOrRetry(request: Request, claims: AuthClaims, params: URLSearchParams, id: string) {
  const row = await accessibleFile(claims, id);
  const office = /\.(pptx?|docx?)$/i.test(row.asset.originalName);
  if (request.method === "POST") {
    if (!office || (claims.role === "student" && !row.enrollmentId)) return notFound();
    if (row.status !== "pending") {
      await checkLimit(`${claims.sub}:${id}`, true);
      await prisma.assignmentFile.updateMany({
        where: { id, status: row.status }, data: { status: "pending", error: null, startedAt: null },
      });
    }
    return Response.json({ file: { ...fileInfo(row), status: "pending", error: null } }, { status: 202 });
  }
  if (params.get("info") === "1") {
    return Response.json({ file: fileInfo(row) }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (params.get("download") === "1") return serveAssignmentFile(request, row.asset, true);
  if (row.status !== "ready") {
    throw new PlatformError("PREVIEW_UNAVAILABLE", row.error || (row.status === "download" ? "此格式仅支持下载" : "预览正在生成"), 409);
  }
  if (!office) return serveAssignmentFile(request, row.asset, false);
  const preview = row.preview;
  if (!preview || preview.deletedAt || preview.sourceAssetId !== row.id || preview.assetRole !== "ASSIGNMENT_PREVIEW"
      || preview.offeringId !== row.offeringId || preview.mimeType !== "application/pdf") return notFound();
  return serveAssignmentFile(request, preview, false);
}

export async function handleAssignmentFile(request: Request, id?: string) {
  if (request.method === "POST") {
    const csrf = requireSameOrigin(request);
    if (csrf) return csrf;
  }
  const params = new URL(request.url).searchParams;
  const role = params.get("role");
  if (role !== "student" && role !== "teacher") return jsonError(request, "INVALID_ROLE", "请明确访问身份", 400);
  const auth = await authenticateRequest(request, role);
  if ("response" in auth) return auth.response;
  if (!auth.claims.sub || (role === "student" ? auth.claims.role !== "student" : !isTeacherRole(auth.claims.role))) {
    return jsonError(request, "FORBIDDEN", "无权访问此文件", 403);
  }
  try {
    return id === undefined
      ? await upload(request, auth.claims, params)
      : await readOrRetry(request, auth.claims, params, id);
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    if (error instanceof UploadFileWriteError) {
      return jsonError(request, error.code, "文件过大或上传不完整，请重新上传", error.code === "FILE_TOO_LARGE" ? 413 : 400);
    }
    if (error instanceof Error && ["FORBIDDEN", "TEACHER_NOT_FOUND"].includes(error.message)) {
      return jsonError(request, "FORBIDDEN", "无权访问此文件", 403);
    }
    return jsonError(request, "ASSIGNMENT_FILE_FAILED", "作业文件处理失败，请稍后重试", 503);
  }
}
