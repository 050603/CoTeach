import { extractText, getDocumentProxy } from "unpdf";
import { ResourcePackageError } from "./archive";
import type { ResourcePackageSource } from "./types";

/** Validate the supplied PDF and retain page locators without a conversion or model. */
export async function readPdfPresentationEvidence(bytes: Buffer, archivePath?: string): Promise<ResourcePackageSource[]> {
  if (!bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) throw new ResourcePackageError("教师PPT.pdf 不是有效的 PDF 文件。", "RESOURCE_PACKAGE_INVALID_PDF", 422);
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    try {
      if (!pdf.numPages || pdf.numPages > 1000) throw new Error("Invalid page count");
      const result = await extractText(pdf, { mergePages: false });
      return result.text.map((quote, index) => ({ documentRole: "launchPresentation", locator: `第${index + 1}页`, quote, archivePath }));
    } finally { await pdf.destroy(); }
  } catch {
    throw new ResourcePackageError("教师PPT.pdf 已损坏、加密或无法读取，请重新导出。", "RESOURCE_PACKAGE_INVALID_PDF", 422);
  }
}
