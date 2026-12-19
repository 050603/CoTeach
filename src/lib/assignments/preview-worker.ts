import { randomUUID } from "node:crypto";
import path from "node:path";
import { prisma } from "@/lib/db/client";
import { sha256File } from "@/lib/uploads/derived-recovery";
import { convertPresentationToPdf, PresentationConversionError } from "@/lib/uploads/presentation-converter";
import { assignmentPath } from "./files-storage";

// A claim is longer than the combined Office and rasterization deadlines. Another
// process can recover abandoned work without stealing a live conversion.
const LEASE_MS = 10 * 60_000;
const POLL_MS = 3_000;

export async function processAssignmentPreview(signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  const startedAt = new Date();
  const [claim] = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "AssignmentFile" SET "startedAt" = ${startedAt}
    WHERE id = (
      SELECT id FROM "AssignmentFile"
      WHERE status = 'pending' AND ("startedAt" IS NULL OR "startedAt" < ${new Date(+startedAt - LEASE_MS)})
      ORDER BY "createdAt", id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) RETURNING id`;
  if (!claim) return false;
  const where = { id: claim.id, startedAt, status: "pending" };
  try {
    const row = await prisma.assignmentFile.findFirst({ where, include: { asset: true } });
    if (!row) return true;
    const source = row.asset;
    if (source.deletedAt || source.assetRole !== "ASSIGNMENT" || source.offeringId !== row.offeringId) {
      throw new Error("Missing assignment original");
    }
    const previewId = row.previewId ?? randomUUID();
    // An expired worker must never overwrite a successor's bytes. As with
    // source uploads, orphan cleanup reclaims unregistered files after a crash.
    const storageKey = `${randomUUID()}.pdf`;
    const targetPath = assignmentPath(storageKey);
    const result = await convertPresentationToPdf({
      sourcePath: assignmentPath(source.storageKey), targetPath, assignment: true, signal,
    });
    const sha256 = await sha256File(targetPath);
    signal.throwIfAborted();
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.assignmentFile.updateMany({
        where, data: { status: "ready", startedAt: null, error: null },
      });
      if (!claimed.count) return;
      const data = {
        storageKey, sha256, size: BigInt(result.size), mimeType: result.mimeType,
        regenerationRecipe: {
          schemaVersion: 1, operation: "assignment-office-to-pdf", outputMimeType: result.mimeType,
          ...(result.imagePages ? { imagePages: result.imagePages } : {}),
        },
      };
      if (row.previewId) {
        await tx.fileAsset.update({
          where: { id: previewId, sourceAssetId: row.id, assetRole: "ASSIGNMENT_PREVIEW" },
          data,
        });
      } else {
        await tx.fileAsset.create({ data: {
          ...data, id: previewId, uploadedById: source.uploadedById, offeringId: row.offeringId,
          originalName: `${path.parse(source.originalName).name}.pdf`,
          assetRole: "ASSIGNMENT_PREVIEW", sourceAssetId: row.id, backupPolicy: "REGENERATE",
        } });
        await tx.assignmentFile.update({ where: { id: row.id }, data: { previewId } });
      }
    });
  } catch (error) {
    const message = error instanceof PresentationConversionError && error.code === "CONVERSION_TIMEOUT"
      ? "预览生成超时，请重试。" : "暂时无法预览，原文件已保存，可重试或下载原件。";
    await prisma.assignmentFile.updateMany({
      where, data: signal.aborted ? { startedAt: null } : { status: "failed", error: message, startedAt: null },
    });
    if (!signal.aborted) console.warn("[assignment-preview] conversion failed", claim.id,
      error instanceof PresentationConversionError ? error.code : "PREVIEW_FAILED");
  }
  return true;
}

type PreviewLoop = { controller: AbortController; timer?: NodeJS.Timeout; task?: Promise<void> };
let worker: PreviewLoop | undefined;

export function startAssignmentPreviews() {
  if (worker) return;
  const current: PreviewLoop = { controller: new AbortController() };
  worker = current;
  const tick = () => {
    current.task = processAssignmentPreview(current.controller.signal)
      .catch(() => { if (!current.controller.signal.aborted) console.warn("[assignment-preview] queue temporarily unavailable"); return false; })
      .then((processed) => {
        if (!current.controller.signal.aborted) current.timer = setTimeout(tick, processed ? 0 : POLL_MS);
      });
  };
  tick();
}

export async function stopAssignmentPreviews() {
  const current = worker;
  if (!current) return;
  worker = undefined;
  clearTimeout(current.timer);
  current.controller.abort();
  await current.task;
}
