import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileTypeFromFile } from "file-type";
import type { FileAsset } from "@prisma/client";
import { PlatformError } from "@/lib/platform/platform-error";
import { parseByteRange, streamFileBytes } from "@/lib/uploads/file-stream";
import { assignmentExtensions, type AssignmentField, type AssignmentFileInfo } from "./contract";

const formats: Record<string, [mime: string, ...alternatives: string[]]> = {
  doc: ["application/msword", "cfb"], docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ppt: ["application/vnd.ms-powerpoint", "cfb"], pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"], pdf: ["application/pdf"],
  png: ["image/png"], jpg: ["image/jpeg"], jpeg: ["image/jpeg", "jpg"], gif: ["image/gif"], webp: ["image/webp"],
  mp4: ["video/mp4", "m4v"], mov: ["video/quicktime", "mp4", "m4v"], webm: ["video/webm"],
  mp3: ["audio/mpeg"], wav: ["audio/wav"], m4a: ["audio/mp4", "mp4"], ogg: ["audio/ogg", "oga", "opus"],
  zip: ["application/zip"], "7z": ["application/x-7z-compressed"], rar: ["application/vnd.rar"],
};

export function assignmentPath(storageKey: string) {
  if (!storageKey || path.basename(storageKey) !== storageKey || /^\.{1,2}$/.test(storageKey)) {
    throw new PlatformError("INVALID_FILE", "文件不存在", 404);
  }
  return path.resolve(process.env.UPLOAD_DIR?.trim() || ".openpbl-data/uploads", storageKey);
}

export function assignmentFormat(name: string, size: number, field?: AssignmentField) {
  const extension = path.extname(name).slice(1).toLowerCase();
  if (!name.trim() || name.length > 255 || /[\\/\u0000-\u001f\u007f]/u.test(name)
      || !assignmentExtensions.includes(extension) || (field && !field.extensions?.includes(extension))) {
    throw new PlatformError("INVALID_FILE_TYPE", "文件名或格式不符合上传要求", 415);
  }
  const maxMiB = Math.min(100, field?.maxMiB ?? 100);
  const maxBytes = maxMiB * 1024 * 1024;
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes) {
    throw new PlatformError("FILE_TOO_LARGE", `文件不能为空，单个文件不超过 ${maxMiB} MiB`, 413);
  }
  const mimeType = formats[extension]?.[0] ?? "text/plain";
  const status: AssignmentFileInfo["status"] = ["doc", "docx", "ppt", "pptx"].includes(extension)
    ? "pending" : ["zip", "7z", "rar", "xlsx"].includes(extension) ? "download" : "ready";
  return { extension, maxBytes, mimeType, status };
}

// Both legacy Word and PowerPoint files have the same compound-file magic.
// Check the UTF-16 stream identifier as well as the container signature.
async function hasOfficeStream(target: string, extension: string, signal: AbortSignal) {
  const needle = Buffer.from(extension === "doc" ? "WordDocument\0" : "PowerPoint Document\0", "utf16le");
  let tail = Buffer.alloc(0);
  for await (const bytes of createReadStream(/* turbopackIgnore: true */ target, { signal })) {
    const block = Buffer.concat([tail, bytes]);
    if (block.includes(needle)) return true;
    tail = block.subarray(1 - needle.length);
  }
  return false;
}

export async function verifyAssignmentBytes(target: string, extension: string, containsNul: boolean, signal: AbortSignal) {
  const format = formats[extension];
  const detected = await fileTypeFromFile(target, { signal }).catch(() => undefined);
  signal.throwIfAborted();
  if (!format) {
    // Source code and markup are always served as inert text, never executed.
    if (!containsNul && (!detected || ["xml", "csv", "txt"].includes(detected.ext))) return;
  } else if (detected && (detected.ext === extension || format.slice(1).includes(detected.ext))) {
    if (detected.ext !== "cfb" || await hasOfficeStream(target, extension, signal)) return;
  }
  throw new PlatformError("FILE_SIGNATURE_MISMATCH", "文件内容与扩展名不一致，请检查后重试", 415);
}

export async function serveAssignmentFile(request: Request, asset: FileAsset, download: boolean) {
  const target = assignmentPath(asset.storageKey);
  const info = await lstat(/* turbopackIgnore: true */ target).catch(() => null);
  if (!info?.isFile() || info.size <= 0 || info.size !== Number(asset.size)) {
    throw new PlatformError("FILE_UNAVAILABLE", download ? "原文件暂不可用，请联系教师" : "预览文件暂不可用，请重试", 404);
  }
  const rangeHeader = request.headers.get("range");
  const range = rangeHeader === null ? null : parseByteRange(rangeHeader, info.size);
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
    "Content-Type": asset.mimeType,
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(asset.originalName)}`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  if (rangeHeader !== null && !range) {
    headers.set("Content-Range", `bytes */${info.size}`);
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = range ?? { start: 0, end: info.size - 1 };
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
  headers.set("Content-Length", String(end - start + 1));
  const body = request.method === "HEAD" ? null : await streamFileBytes(target, { start, end, signal: request.signal });
  return new Response(body, { status: range ? 206 : 200, headers });
}
