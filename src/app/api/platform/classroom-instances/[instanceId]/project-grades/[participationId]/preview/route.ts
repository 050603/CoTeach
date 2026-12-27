import { SHOWCASE_PPTX, showcasePreviewFilter } from "@/lib/showcase/presentation-preview";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { prisma } from "@/lib/db/client";
import { readProjectGradeContent } from "@/lib/evaluation/project-grade-content";
import { getProjectGradeArtifacts, requireProjectGradeParticipant } from "@/lib/evaluation/project-grade-service";
import { PlatformError } from "@/lib/platform/platform-error";
import { jsonError } from "@/lib/platform/http";

export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ instanceId: string; participationId: string }> }) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const id = new URL(request.url).searchParams.get("artifactVersionId");
  if (!id || id.length > 480) return jsonError(request, "INVALID_INPUT", "请选择一份已提交的作品。", 400);
  try {
    const { instanceId, participationId } = await context.params;
    const scope = await requireProjectGradeParticipant(auth.claims, instanceId, participationId);
    const [artifact] = await getProjectGradeArtifacts(prisma, scope, id);
    if (!artifact) throw new PlatformError("NOT_FOUND", "没有找到该学生的提交版本。", 404);
    if (!artifact.fileName?.toLowerCase().endsWith(".pptx")) throw new PlatformError("UNSUPPORTED_FILE", "此文件不支持幻灯片文字预览。", 415);
    if (artifact.uploadId && artifact.type === "FILE_ARCHIVE" && artifact.versionId === id) {
      const owner = { uploadedById: scope.studentId, offeringId: scope.instance.offeringId };
      const preview = await prisma.fileAsset.findFirst({ where: {
        ...showcasePreviewFilter, ...owner, sourceAssetId: artifact.uploadId,
        sourceAsset: { ...owner, mimeType: SHOWCASE_PPTX, deletedAt: null, artifactVersions: { some: {
          id, status: "SUBMITTED", artifact: { participationId, type: "FILE_ARCHIVE" },
        } } },
      }, select: { id: true } });
      if (preview) return Response.json({
        previewUrl: `/api/courses/${encodeURIComponent(instanceId)}/showcase/artifacts/${encodeURIComponent(id)}?preview=1`,
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const content = await readProjectGradeContent(scope, artifact);
    const text = content.blocks?.map(block => block.text).join("\n");
    return Response.json({ text: text || null, message: text ? undefined : "没有可提取的幻灯片文字，请下载原件查看图像及版式。" },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    return jsonError(request, "PREVIEW_UNAVAILABLE", "暂时无法读取演示文稿，请重试或下载原件。", 503);
  }
}
