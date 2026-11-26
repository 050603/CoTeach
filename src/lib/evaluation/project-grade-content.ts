import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { decodeHTML } from "entities";
import { extractGenerationReferenceText, GENERATION_REFERENCE_OFFICE_LIMITS } from "@/lib/course-design/generation-references";
import { prisma } from "@/lib/db/client";
import { PlatformError } from "@/lib/platform/platform-error";
import { showcaseHtmlEvidence } from "@/lib/showcase/recommendation-preparation";
import type { ShowcaseEvidenceBlock } from "@/lib/showcase/recommendation-types";
import type { ProjectGradeArtifact } from "./project-grade-contract";

export async function readProjectGradeContent(
  scope: { studentId: string; instance: { offeringId: string } }, artifact: ProjectGradeArtifact,
): Promise<{ blocks: ShowcaseEvidenceBlock[]; reason?: undefined } | { reason: string; blocks?: undefined }> {
  // The archive producer HTML-escapes each file inside a pre element. Preserve code indentation.
  if (artifact.sourceHtml && (artifact.type === "CODE_ARCHIVE" || artifact.type === "LEGACY_CODE")) {
    const blocks = [...artifact.sourceHtml.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi)].map((part, index) => ({
      location: `代码段 ${index + 1}`, text: decodeHTML(part[1].replace(/<\/?code\b[^>]*>/gi, "")),
    }));
    return { blocks };
  }
  if (artifact.sourceHtml?.trim()) return { blocks: showcaseHtmlEvidence(artifact.sourceHtml) };
  if (!artifact.uploadId) return { reason: "该提交没有可读取的作品正文，请教师查看原件。" };
  const asset = await prisma.fileAsset.findFirst({ where: {
    id: artifact.uploadId, uploadedById: scope.studentId, offeringId: scope.instance.offeringId, deletedAt: null,
  }, select: { storageKey: true, originalName: true, mimeType: true, size: true } });
  if (!asset || !asset.storageKey || asset.storageKey === "." || asset.storageKey === ".." || path.basename(asset.storageKey) !== asset.storageKey) {
    return { reason: "未找到该学生在本班提交的可读附件，请教师核对原件。" };
  }
  if (!/\.(pdf|docx|pptx|md|markdown|txt)$/i.test(asset.originalName) && !asset.mimeType.startsWith("text/") && asset.mimeType !== "application/pdf") {
    return { reason: "当前文件格式无法提取文字，请预览或下载原件。" };
  }
  const tooLarge = { reason: "附件超过 50 MiB 的文本分析上限，请教师查看原件。" };
  if (Number(asset.size) > GENERATION_REFERENCE_OFFICE_LIMITS.compressedBytes) return tooLarge;
  const filename = path.join(process.env.UPLOAD_DIR?.trim() || path.resolve(".openpbl-data", "uploads"), asset.storageKey);
  const file = await stat(/* turbopackIgnore: true */ filename);
  if (file.size > GENERATION_REFERENCE_OFFICE_LIMITS.compressedBytes) return tooLarge;
  if (!file.isFile() || file.size !== Number(asset.size)) throw new PlatformError("ARTIFACT_FILE_CHANGED", "附件与提交记录不一致，请重新打开作品核对。", 409);
  const bytes = await readFile(/* turbopackIgnore: true */ filename);
  let text: string;
  try {
    text = await extractGenerationReferenceText(asset.originalName, asset.mimeType, bytes);
  } catch { return { reason: "无法从附件中提取可核对的正文，请教师查看原件。" }; }
  if (asset.mimeType === "text/html") return { blocks: showcaseHtmlEvidence(text) };
  return { blocks: text.split(/\n+/).map(line => line.trim()).filter(Boolean).map((line, index) => ({ location: `文本段落 ${index + 1}`, text: line })) };
}
