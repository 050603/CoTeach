// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectGradeArtifact } from "./project-grade-contract";

const fileAsset = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", () => ({ prisma: { fileAsset: { findFirst: fileAsset } } }));
import { readProjectGradeContent } from "./project-grade-content";

let directory: string;
const scope = { studentId: "student", instance: { offeringId: "offering" } };
const work: ProjectGradeArtifact = { versionId: "v", sequence: 1, title: "报告", type: "FILE_ARCHIVE", stageKey: "showcase",
  submittedAt: "2026-01-01", fileName: null, mimeType: null, fileUrl: null, uploadId: "own-file", sourceHtml: null };

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "coteach-grade-content-"));
  vi.stubEnv("UPLOAD_DIR", directory);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); });

async function extract(name: string, mimeType: string, bytes: Uint8Array) {
  await writeFile(path.join(directory, "blob"), bytes);
  fileAsset.mockResolvedValue({ size: bytes.length, storageKey: "blob", originalName: name, mimeType });
  return readProjectGradeContent(scope, work);
}

it("reads text from a submitted PPTX and preserves slide order", async () => {
  const zip = new JSZip();
  zip.file("ppt/slides/slide2.xml", "<p:sld><a:p><a:r><a:t>Results from the second experiment</a:t></a:r></a:p></p:sld>");
  zip.file("ppt/slides/slide1.xml", "<p:sld><a:p><a:r><a:t>First experiment</a:t></a:r></a:p></p:sld>");
  const data = await extract("report.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", await zip.generateAsync({ type: "nodebuffer" }));
  expect(data.blocks?.map(item => item.text)).toEqual(["第 1 页", "First experiment", "第 2 页", "Results from the second experiment"]);
});

it("reads real PDF text and leaves a blank PDF without invented evidence", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const empty = await extract("report.pdf", "application/pdf", await pdf.save());
  expect(empty.blocks).toEqual([]);
  page.drawText("Our repeated measurements support the conclusion.");
  const data = await extract("report.pdf", "application/pdf", await pdf.save());
  expect(data.blocks).toContainEqual({ location: "文本段落 1", text: "Our repeated measurements support the conclusion." });
});
