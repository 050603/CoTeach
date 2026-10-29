import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { ProjectDocumentVersion } from "@/lib/session/types";
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Immutable V2 artifact versions projected to the editor's historical response shape. */
export async function listProjectDocumentVersions(input: { courseId: string; studentId?: string; submissionId?: string; stageKey?: string; includeSourceHtml?: boolean }, db: Prisma.TransactionClient = prisma): Promise<ProjectDocumentVersion[]> {
  const versionRead = db.artifactVersion.findMany({ where: { artifact: { type: "DOCUMENT_ARCHIVE", participation: { instanceId: input.courseId, ...(input.studentId ? { enrollment: { userId: input.studentId } } : {}) } } }, select: {
      id: true, sequence: true, sourceHtml: input.includeSourceHtml !== false,
      fileAssetId: true, sha256: true, size: true, status: true, submittedAt: true, createdAt: true,
      artifact: { select: { id: true, title: true, participation: { select: { enrollment: { select: { userId: true } } } } } },
    }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const [versions, receipts] = await Promise.all([
    versionRead,
    // Match selected version IDs rather than actor metadata: historical
    // receipts may omit the actor, but details must not read other students.
    input.studentId ? Promise.resolve(versionRead).then(rows => rows.length ? db.domainEvent.findMany({
      where: { classroomInstanceId: input.courseId, eventType: "document_version_submitted",
        OR: rows.map(row => ({ payload: { path: ["versionId"], equals: row.id } })) }, select: { payload: true },
    }) : []) : db.domainEvent.findMany({ where: { classroomInstanceId: input.courseId, eventType: "document_version_submitted" }, select: { payload: true } }),
  ]);
  const metadata = new Map(receipts.map(row => { const payload = object(row.payload); return [String(payload.versionId), payload]; }));
  return versions.flatMap((row): ProjectDocumentVersion[] => {
    const detail = metadata.get(row.id) ?? {};
    const submissionId = String(detail.submissionId ?? row.artifact.id.replace(/^document:/, ""));
    const stageKey = String(detail.stageKey ?? "make");
    if ((input.submissionId && input.submissionId !== submissionId) || (input.stageKey && input.stageKey !== stageKey)) return [];
    return [{ id: row.id, courseId: input.courseId, submissionId, studentId: row.artifact.participation.enrollment.userId, stageKey, sequence: row.sequence, sourceVersion: Number(detail.sourceVersion ?? row.sequence), title: String(detail.title ?? row.artifact.title), sourceHtml: row.sourceHtml ?? "", docxUploadId: row.fileAssetId ?? undefined, docxSha256: row.sha256 ?? undefined, docxSize: row.size == null ? undefined : Number(row.size), status: row.status.toUpperCase() === "SUBMITTED" ? "submitted" : row.status.toUpperCase() === "FAILED" ? "failed" : "processing", submittedAt: row.submittedAt?.toISOString(), createdAt: row.createdAt.toISOString(), revisionNote: typeof detail.revisionNote === "string" ? detail.revisionNote : undefined, requestId: typeof detail.requestId === "string" ? detail.requestId : undefined }];
  });
}
