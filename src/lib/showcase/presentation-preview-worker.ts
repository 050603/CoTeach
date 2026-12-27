import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/db/client";
import { sha256File } from "@/lib/uploads/derived-recovery";
import { convertPresentationToPdf } from "@/lib/uploads/presentation-converter";
import { SHOWCASE_PPTX, SHOWCASE_PREVIEW_QUEUE, showcasePreviewTaskId } from "./presentation-preview";

type Claim = {
  id: string; startedAt: Date; createdById: string; offeringId: string;
  input: { courseId: string; versionId: string };
};

// A separate local lane uses the durable task table, never a model or a
// classroom mutation lock. Ten minutes covers Office and rasterization.
export async function processShowcasePreview(signal: AbortSignal) {
  signal.throwIfAborted();
  const [job] = await prisma.$queryRaw<Claim[]>`
    UPDATE "AiTask" SET status = 'RUNNING', "startedAt" = date_trunc('milliseconds', clock_timestamp()),
      "leaseUntil" = now() + interval '10 minutes', "updatedAt" = now()
    WHERE id = (SELECT id FROM "AiTask"
      WHERE "queueKey" = ${SHOWCASE_PREVIEW_QUEUE}
        AND (status = 'PENDING' OR (status = 'RUNNING' AND "leaseUntil" < now()))
      ORDER BY "createdAt", id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, "startedAt", "createdById", "offeringId", input`;
  if (!job) return;
  const guard = { id: job.id, status: "RUNNING", startedAt: job.startedAt };
  try {
    const { courseId, versionId } = job.input;
    if (!courseId || !versionId || !job.offeringId || job.id !== showcasePreviewTaskId(versionId)) throw new Error("Invalid preview job");
    const source = await prisma.fileAsset.findFirst({ where: {
      uploadedById: job.createdById, offeringId: job.offeringId, deletedAt: null, assetRole: "SOURCE", mimeType: SHOWCASE_PPTX,
      artifactVersions: { some: { id: versionId, status: "SUBMITTED", artifact: { type: "FILE_ARCHIVE",
        participation: { instanceId: courseId, enrollment: { userId: job.createdById, offeringId: job.offeringId } } } } },
    } });
    if (!source || path.basename(source.storageKey) !== source.storageKey || !/\.pptx$/i.test(source.storageKey)) throw new Error("Missing presentation");
    const root = process.env.UPLOAD_DIR?.trim() || path.resolve(".openpbl-data", "uploads");
    const sourcePath = path.join(root, source.storageKey);
    const info = await lstat(sourcePath);
    if (!info.isFile() || BigInt(info.size) !== source.size || (source.sha256 && await sha256File(sourcePath) !== source.sha256)) {
      throw new Error("Presentation differs from submission");
    }

    // Never overwrite a successor's result, even after an expired lease.
    // The orphan sweeper owns unregistered bytes after a failed/ambiguous commit.
    const storageKey = `${randomUUID()}.pdf`;
    const targetPath = path.join(root, storageKey);
    const result = await convertPresentationToPdf({ sourcePath, targetPath, assignment: true, signal });
    const sha256 = await sha256File(targetPath);
    signal.throwIfAborted();
    await prisma.$transaction(async tx => {
      const saved = await tx.aiTask.updateMany({ where: guard, data: { status: "COMPLETED", completedAt: new Date(), leaseUntil: null } });
      if (!saved.count) return;
      await tx.fileAsset.create({ data: {
        storageKey, sha256, originalName: `${path.parse(source.originalName).name}.pdf`, mimeType: "application/pdf", size: BigInt(result.size),
        uploadedById: job.createdById, offeringId: job.offeringId, assetRole: "SHOWCASE_PREVIEW", backupPolicy: "REGENERATE", sourceAssetId: source.id,
        regenerationRecipe: { schemaVersion: 1, operation: "assignment-office-to-pdf", outputMimeType: "application/pdf", imagePages: result.imagePages },
      } });
    });
  } catch {
    await prisma.aiTask.updateMany({ where: guard, data: signal.aborted
      ? { status: "PENDING", leaseUntil: null }
      : { status: "FAILED", leaseUntil: null, completedAt: new Date(), error: "PRESENTATION_PREVIEW_FAILED" } });
    if (!signal.aborted) console.warn("[showcase-preview] conversion failed", job.id);
  }
}
