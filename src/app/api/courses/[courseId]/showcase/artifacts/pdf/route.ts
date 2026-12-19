import { after } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import { fileTypeFromFile } from "file-type";
import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { checkDistributedRateLimit } from "@/lib/auth/distributed-rate-limit";
import { rateLimitedResponse } from "@/lib/auth/rate-limit";
import { isDatabaseConfigured, prisma } from "@/lib/db/client";
import { publishCourseEvent } from "@/lib/realtime/event-bus";
import { ArtifactUploadError, canReadArtifactCourse, persistArtifactUpload, readArtifactUploadReceipt } from "@/lib/showcase/artifact-upload";
import { UploadFileWriteError, writeUploadFile } from "@/lib/uploads/write-upload-file";

import { withReadApiBoundary, readApiOptionsFor, readApiMethodNotAllowed } from "@/lib/auth/read-api-boundary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 256 * 1024;
const dataDir = process.env.UPLOAD_DIR?.trim() || path.resolve(".openpbl-data", "uploads");
type AllowedArtifact = { detected?: string[]; mimeType: string; plainText?: boolean; kind: "pdf" | "file" };
const ALLOWED_ARTIFACTS: Record<string, AllowedArtifact> = {
  ".pdf": { detected: ["pdf"], mimeType: "application/pdf", kind: "pdf" },
  ".doc": { detected: ["doc"], mimeType: "application/msword", kind: "file" },
  ".docx": { detected: ["docx", "zip"], mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "file" },
  // Office Open XML files are ZIP containers; file-type versions differ on
  // whether they identify the package as the specific office subtype or just
  // `zip`, so accept both signatures after the extension has been checked.
  ".pptx": { detected: ["pptx", "zip"], mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "file" },
  ".xlsx": { detected: ["xlsx", "zip"], mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "file" },
  ".zip": { detected: ["zip"], mimeType: "application/zip", kind: "file" },
  ".rar": { detected: ["rar"], mimeType: "application/vnd.rar", kind: "file" },
  ".7z": { detected: ["7z"], mimeType: "application/x-7z-compressed", kind: "file" },
  ".mp4": { detected: ["mp4", "m4v"], mimeType: "video/mp4", kind: "file" },
  ".mov": { detected: ["mov", "mp4", "m4v"], mimeType: "video/quicktime", kind: "file" },
  ".webm": { detected: ["webm"], mimeType: "video/webm", kind: "file" },
  ".mp3": { detected: ["mp3"], mimeType: "audio/mpeg", kind: "file" },
  ".wav": { detected: ["wav"], mimeType: "audio/wav", kind: "file" },
  ".m4a": { detected: ["m4a", "mp4"], mimeType: "audio/mp4", kind: "file" },
  ".ogg": { detected: ["ogg", "opus"], mimeType: "audio/ogg", kind: "file" },
  ".png": { detected: ["png"], mimeType: "image/png", kind: "file" },
  ".jpg": { detected: ["jpg"], mimeType: "image/jpeg", kind: "file" },
  ".jpeg": { detected: ["jpg"], mimeType: "image/jpeg", kind: "file" },
  ".webp": { detected: ["webp"], mimeType: "image/webp", kind: "file" },
  ".gif": { detected: ["gif"], mimeType: "image/gif", kind: "file" },
  ".txt": { mimeType: "text/plain", plainText: true, kind: "file" },
  ".md": { mimeType: "text/markdown", plainText: true, kind: "file" },
  ".csv": { mimeType: "text/csv", plainText: true, kind: "file" },
  ".json": { mimeType: "application/json", plainText: true, kind: "file" },
  ".xml": { mimeType: "application/xml", plainText: true, kind: "file" },
  ".yaml": { mimeType: "application/yaml", plainText: true, kind: "file" },
  ".yml": { mimeType: "application/yaml", plainText: true, kind: "file" },
  ".sql": { mimeType: "application/sql", plainText: true, kind: "file" },
  ".py": { mimeType: "text/x-python", plainText: true, kind: "file" },
  ".js": { mimeType: "text/javascript", plainText: true, kind: "file" },
  ".jsx": { mimeType: "text/jsx", plainText: true, kind: "file" },
  ".ts": { mimeType: "text/typescript", plainText: true, kind: "file" },
  ".tsx": { mimeType: "text/tsx", plainText: true, kind: "file" },
  ".html": { mimeType: "text/html", plainText: true, kind: "file" },
  ".css": { mimeType: "text/css", plainText: true, kind: "file" },
  ".java": { mimeType: "text/x-java-source", plainText: true, kind: "file" },
  ".c": { mimeType: "text/x-c", plainText: true, kind: "file" },
  ".cpp": { mimeType: "text/x-c++src", plainText: true, kind: "file" },
  ".h": { mimeType: "text/x-c", plainText: true, kind: "file" },
};
const MetadataSchema = z.object({
  title: z.string().trim().max(200).optional(),
  requestId: z.string().uuid().optional(),
}).strict();

function tooLarge(): never {
  throw new ArtifactUploadError("FILE_TOO_LARGE", "成果文件不能为空且不能超过 100 MiB。", 413);
}

// Older classroom tabs still send FormData. Cap the envelope before parsing,
// including chunked requests where the HTTP layer has no declared length.
async function legacyForm(request: Request): Promise<FormData> {
  if (!request.body || !/^multipart\/form-data\s*;/i.test(request.headers.get("content-type") ?? "")) {
    throw new ArtifactUploadError("INVALID_MULTIPART", "请选择要提交的成果文件。", 400);
  }
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_MULTIPART_BYTES)) tooLarge();
  let bytes = 0;
  try {
    if (length !== null) return await request.formData();
    const limited = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > MAX_MULTIPART_BYTES) tooLarge();
        controller.enqueue(chunk);
      },
    }));
    return await new Response(limited, { headers: request.headers }).formData();
  } catch {
    if (bytes > MAX_MULTIPART_BYTES) tooLarge();
    throw new ArtifactUploadError("INVALID_MULTIPART", "无法读取上传内容，请重新上传。", 400);
  }
}

async function readArtifactBody(request: Request) {
  if (request.headers.has("content-encoding")) {
    throw new ArtifactUploadError("INVALID_UPLOAD", "请上传未经传输编码的原文件。", 400);
  }
  if (request.headers.get("x-openpbl-upload-mode") === "stream") {
    const body = request.body;
    const length = request.headers.get("content-length");
    if (!body || !length || !/^\d+$/.test(length)) {
      throw new ArtifactUploadError("INVALID_UPLOAD", "缺少有效的文件长度，请重新上传。", 400);
    }
    const size = Number(length);
    if (size <= 0 || size > MAX_UPLOAD_BYTES) tooLarge();
    try {
      const name = decodeURIComponent(request.headers.get("x-upload-file-name") ?? "").normalize("NFC");
      const title = decodeURIComponent(request.headers.get("x-upload-title") ?? "") || undefined;
      if (!name.trim() || name.length > 255 || /[\\/\u0000-\u001f\u007f]/u.test(name)) {
        throw new ArtifactUploadError("INVALID_METADATA", "成果文件名无效。", 400);
      }
      // A gateway stripping the logical key must not turn a retry into a new version.
      const requestId = request.headers.get("idempotency-key");
      if (!requestId) throw new ArtifactUploadError("INVALID_METADATA", "缺少成果提交编号，请刷新后重试。", 400);
      return { file: { size, stream: () => body }, name, metadata: { title } };
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      throw new ArtifactUploadError("INVALID_METADATA", "成果文件信息编码无效。", 400);
    }
  }
  const form = await legacyForm(request);
  const files = form.getAll("file");
  if (files.length !== 1 || !(files[0] instanceof File)) {
    throw new ArtifactUploadError("FILE_REQUIRED", "请选择一个成果文件。", 400);
  }
  const file = files[0];
  return {
    file, name: path.basename(file.name).normalize("NFC"),
    metadata: { title: form.get("title") ?? undefined, requestId: form.get("requestId") ?? undefined },
  };
}

async function postArtifact(
  request: Request,
  context: { params: Promise<{ courseId: string }> },
) {
  const timings: string[] = [];
  let phaseStart = performance.now();
  const mark = (name: string) => { const now = performance.now(); timings.push(`${name};dur=${(now - phaseStart).toFixed(2)}`); phaseStart = now; };
  const success = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Server-Timing': timings.join(', ') } });
  const csrfError = requireSameOrigin(request);
  if (csrfError) return csrfError;
  const auth = await authenticateRequest(request, "student");
  if ("response" in auth) return auth.response;
  mark('authentication');
  if (auth.claims.role !== "student") return errorResponse("FORBIDDEN", "只有学生可以提交本地成果。", 403);
  const studentId = auth.claims.sub!;
  if (!isDatabaseConfigured()) return errorResponse("DATABASE_REQUIRED", "本地成果提交需要连接数据库。", 503);
  const { courseId } = await context.params;
  if (!(await canReadArtifactCourse(studentId, courseId))) return errorResponse("COURSE_LOCKED", "课程当前不允许提交成果。", 403);
  mark('authorization');
  let targetPath: string | undefined;
  let databaseCommitAttempted = false;
  let committed = false;
  try {
    const { file, name: originalName, metadata: rawMetadata } = await readArtifactBody(request);
    mark('form');
    const extension = path.extname(originalName).toLowerCase();
    const allowed = ALLOWED_ARTIFACTS[extension];
    if (!allowed) return errorResponse("FILE_TYPE_UNSUPPORTED", "支持 PDF、Word、PPTX、表格、图片、音视频、压缩包、代码和文本文件。", 415);
    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) tooLarge();
    const metadata = MetadataSchema.safeParse(rawMetadata);
    if (!metadata.success) return errorResponse("INVALID_METADATA", "成果提交信息无效。", 400);
    const title = metadata.data.title || originalName;
    if (title.length > 200) return errorResponse("INVALID_METADATA", "成果标题不能超过 200 个字符。", 400);
    const headerRequestId = request.headers.get('idempotency-key');
    if (headerRequestId && !z.string().uuid().safeParse(headerRequestId).success) return errorResponse('INVALID_METADATA', '成果提交编号无效。', 400);
    if (headerRequestId && metadata.data.requestId && headerRequestId !== metadata.data.requestId) return errorResponse('INVALID_METADATA', '成果提交编号不一致。', 400);
    const legacyTraceId = request.headers.get('x-request-id');
    const requestId = metadata.data.requestId ?? headerRequestId
      ?? (legacyTraceId && legacyTraceId.length <= 160 ? legacyTraceId : undefined) ?? randomUUID();
    const uploadId = randomUUID();
    const storedName = `${uploadId}${extension}`;
    const stagedPath = path.join(dataDir, storedName);
    await mkdir(dataDir, { recursive: true });
    // A private, unregistered storage key is not downloadable. Keeping the
    // staging file here also preserves existing orphan cleanup after a crash.
    const staged = await writeUploadFile(file, stagedPath, {
      maxBytes: MAX_UPLOAD_BYTES, checkForNul: allowed.plainText, signal: request.signal,
    });
    // Acquire cleanup ownership only after exclusive creation has succeeded;
    // an EEXIST failure must never delete an existing file.
    targetPath = stagedPath;
    mark('file');
    if (allowed.plainText) {
      if (staged.containsNul) return errorResponse("FILE_SIGNATURE_MISMATCH", "代码或文本成果不能包含二进制内容。", 415);
    } else {
      const detected = await fileTypeFromFile(targetPath, { signal: request.signal }).catch(() => null);
      request.signal.throwIfAborted();
      if (!detected || !allowed.detected?.includes(detected.ext)) {
        return errorResponse("FILE_SIGNATURE_MISMATCH", "文件内容与扩展名不一致。", 415);
      }
    }

    const input = { courseId, studentId, sessionVersion: auth.claims.sv, requestId, title, originalName, mimeType: allowed.mimeType, size: staged.size, sha256: staged.sha256, kind: allowed.kind };
    mark('validation');
    const previous = await readArtifactUploadReceipt(input);
    mark('receipt');
    if (previous) return success(previous);
    const limit = await checkDistributedRateLimit({ namespace: 'showcase-artifact-submit', key: `${studentId}:${courseId}`, limit: 10, windowSeconds: 60 * 60 });
    if (!limit.allowed) return rateLimitedResponse(limit.retryAfterMs);
    mark('rate_limit');
    const versionId = randomUUID();
    request.signal.throwIfAborted();
    databaseCommitAttempted = true;
    const durable = await persistArtifactUpload({ ...input, uploadId, versionId, storageKey: storedName });
    mark('commit');
    committed = !durable.duplicate;
    if (durable.duplicate) {
      await unlink(targetPath).catch(() => undefined);
      targetPath = undefined;
      mark('file_cleanup');
      return success(durable.response);
    }
    await publishCourseEvent(courseId, {
      type: "course-updated",
      courseId,
      at: new Date().toISOString(),
      payload: {
        actionType: "UPDATE_COURSE",
        courseVersion: durable.courseVersion,
        eventCursor: durable.eventCursor,
        scope: "student",
        studentId,
      },
    }).catch(() => undefined);
    if (input.kind === "pdf") {
      after(async () => {
        try {
          const { enqueueShowcaseRecommendationForStudent } = await import("@/lib/showcase/recommendation-service");
          await enqueueShowcaseRecommendationForStudent(courseId, studentId);
        } catch (error) { console.error("[artifact-upload] recommendation preparation will be recovered by the background worker", error); }
      });
    }
    mark('notification');
    return success(durable.response, 201);
  } catch (error) {
    if (databaseCommitAttempted && !committed && targetPath) {
      try { committed = Boolean(await prisma.fileAsset.findUnique({ where: { storageKey: path.basename(targetPath) }, select: { id: true } })); }
      catch { committed = true; } // Ambiguous COMMIT: preserve bytes until the database can confirm ownership.
    }
    if (error instanceof ArtifactUploadError) return errorResponse(error.code, error.message, error.status);
    if (error instanceof UploadFileWriteError) return error.code === "FILE_TOO_LARGE"
      ? errorResponse("FILE_TOO_LARGE", "成果文件不能为空且不能超过 100 MiB。", 413)
      : errorResponse("UPLOAD_INCOMPLETE", "成果文件上传不完整，请重新上传。", 400);
    console.error("[showcase/artifact] upload failed", error);
    return errorResponse("ARTIFACT_SUBMIT_FAILED", "成果文件提交失败，请稍后重试。", 500);
  } finally {
    // Includes validation, replay and rate-limit returns before any transaction.
    // The ambiguous-COMMIT guard above keeps already owned bytes untouched.
    if (targetPath && !committed) await unlink(targetPath).catch(() => undefined);
  }
}

export const POST = withReadApiBoundary(postArtifact);
export const OPTIONS = readApiOptionsFor(["POST"]);
export const GET = readApiMethodNotAllowed;
export const HEAD = readApiMethodNotAllowed;
export const PUT = readApiMethodNotAllowed;
export const PATCH = readApiMethodNotAllowed;
export const DELETE = readApiMethodNotAllowed;

function errorResponse(code: string, message: string, status: number): Response {
  return Response.json({ code, message }, { status });
}
