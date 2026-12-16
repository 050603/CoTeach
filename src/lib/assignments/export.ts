import { lstat } from "node:fs/promises";
import { downloadZip } from "client-zip";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { PlatformError } from "@/lib/platform/platform-error";
import { streamFileBytes } from "@/lib/uploads/file-stream";
import { memberStatuses, teacherAccess } from "./access";
import { assignmentConfig, fileAnswers } from "./config";
import type { AssignmentAnswers } from "./contract";
import { defaultExportName, exportFileName, safeExportStem } from "./export-name";
import { assignmentPath } from "./files-storage";

type Entry = { name: string; path: string; size: bigint; lastModified: Date };

function unavailable(): never {
  throw new PlatformError("FILE_UNAVAILABLE", "部分作业原件不可用，未导出。请刷新看板后重试。", 409);
}

async function* originals(entries: Entry[], signal: AbortSignal) {
  for (const { path, ...metadata } of entries) {
    const input = await streamFileBytes(path, { signal });
    try {
      yield { ...metadata, input };
    } finally {
      if (!input.locked) await input.cancel();
    }
  }
}

export async function exportAssignmentFiles(claims: AuthClaims, activityId: string, request: Request) {
  const activity = await teacherAccess(claims, activityId);
  const { offeringId } = activity.chapter;
  const config = assignmentConfig(activity.config);
  const members = await prisma.enrollment.findMany({
    where: { offeringId, status: { in: memberStatuses } },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
    select: {
      id: true, userId: true, user: { select: { username: true, displayName: true } },
      submissions: {
        where: { activityId }, orderBy: [{ submittedAt: "desc" }, { id: "desc" }], take: 1,
        select: { payload: true, assignmentAttachments: { include: { file: { include: { asset: true } } } } },
      },
    },
  });

  const entries: Entry[] = [];
  const used = new Map<string, number>();
  for (const member of members) {
    const attempt = member.submissions[0];
    if (!attempt) continue;
    // Follow form and answer order. Only attachment relations authorize access to file bytes.
    const refs = fileAnswers(config.fields, (attempt.payload as { answers?: AssignmentAnswers }).answers ?? {});
    const attachments = new Map(attempt.assignmentAttachments.map(ref => [ref.fileId, ref]));
    if (refs.length !== attachments.size) unavailable();
    for (const { fileId, fieldId } of refs) {
      const ref = attachments.get(fileId);
      if (!ref || ref.fieldId !== fieldId) unavailable();
      attachments.delete(fileId);
      const { file } = ref;
      const { asset } = file;
      if (file.enrollmentId !== member.id || file.activityId !== activityId || file.offeringId !== offeringId ||
          file.fieldId !== fieldId || asset.uploadedById !== member.userId || asset.offeringId !== offeringId ||
          asset.deletedAt || asset.assetRole !== "ASSIGNMENT") unavailable();
      const name = exportFileName(config.exportNameTemplate ?? defaultExportName, {
        学号: member.user.username, 姓名: member.user.displayName, 作业名称: activity.title,
        提交项: config.fields.find(field => field.id === fieldId)!.label, 原文件名: asset.originalName,
      }, used);
      entries.push({ name, path: assignmentPath(asset.storageKey), size: asset.size, lastModified: asset.createdAt });
    }
  }
  if (!entries.length) throw new PlatformError("NO_FILES", "全班最近一次提交中暂无可导出的文件。", 404);

  // Check every source before sending headers, then open one file at a time as the download advances.
  for (const entry of entries) {
    request.signal.throwIfAborted();
    const info = await lstat(/* turbopackIgnore: true */ entry.path).catch(() => null);
    if (!info?.isFile() || info.size <= 0 || BigInt(info.size) !== entry.size) unavailable();
  }
  const response = downloadZip(originals(entries, request.signal), { metadata: entries });
  const filename = encodeURIComponent(safeExportStem(activity.title) + ".zip").replace(/'/g, "%27");
  response.headers.set("Content-Disposition", `attachment; filename="assignment.zip"; filename*=UTF-8''${filename}`);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return response;
}
