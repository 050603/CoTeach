// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedTextbookDocument } from "./types";

const mocks = vi.hoisted(() => ({ textbook: vi.fn(), base: vi.fn(), document: vi.fn(), administrator: vi.fn(), transaction: vi.fn(),
  previousJob: vi.fn(), pdfCheckpoint: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: {
  textbook: { findUnique: mocks.textbook }, textbookRevision: { findFirst: mocks.base, findUnique: mocks.document }, $transaction: mocks.transaction,
  generationJob: { findFirst: mocks.previousJob }, generationCheckpoint: { findUnique: mocks.pdfCheckpoint },
} }));
vi.mock("@/lib/platform/access", () => ({ isActiveAdministrator: mocks.administrator }));
vi.mock("./service", () => ({ TEXTBOOK_PARSE_VERSION: "parse-v3", TEXTBOOK_EXTRACTION_VERSION: "extract-v1",
  record: (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value : {},
}));
import { CorrectionSchema, correctTextbookDocument, createTextbookRevision, requireTextbookMaintainer } from "./revisions";

const ids = {
  book: "10000000-0000-4000-8000-000000000001", base: "10000000-0000-4000-8000-000000000002",
  heading: "10000000-0000-4000-8000-000000000003", text: "10000000-0000-4000-8000-000000000004",
  table: "10000000-0000-4000-8000-000000000005", formula: "10000000-0000-4000-8000-000000000006",
  section: "10000000-0000-4000-8000-000000000007", child: "10000000-0000-4000-8000-000000000008",
  candidate: "10000000-0000-4000-8000-000000000009", figure: "10000000-0000-4000-8000-000000000010",
  unknown: "10000000-0000-4000-8000-000000000099",
};
function documentFixture(): ParsedTextbookDocument {
  return { title: "教材", author: "作者", warnings: [],
    sections: [
      { key: ids.section, parentKey: null, title: "第一章", path: "第一章", level: 1, kind: "CHAPTER", position: 0 },
      { key: ids.child, parentKey: ids.section, title: "第一节", path: "第一章 / 第一节", level: 2, kind: "SECTION", position: 4 },
    ],
    blocks: [
      { key: "heading", sectionKey: ids.section, type: "HEADING", position: 0, content: "第一章", metadata: { previousBlockId: ids.heading } },
      { key: "text", sectionKey: ids.section, type: "PARAGRAPH", position: 1, content: "旧识别正文", metadata: { previousBlockId: ids.text, rawText: "原始OCR", reviewStatus: "needs_review", evidenceEligible: false, pageNumber: 1 } },
      { key: "table", sectionKey: ids.section, type: "TABLE", position: 2, content: "数值 10", metadata: { previousBlockId: ids.table, rawText: "数值 10", tableHtml: "<table><tr><td>10</td></tr></table>", tableDataJson: "[[10]]" } },
      { key: "formula", sectionKey: ids.child, type: "FORMULA", position: 5, content: "x=1", metadata: { previousBlockId: ids.formula, latex: "x=1", formula: "x=1" } },
    ], figures: [{ key: ids.figure, sectionKey: ids.section, sourceBlockKey: "text", relationshipId: "img",
      archivePath: "figure.png", originalName: "figure.png", mimeType: "image/png", bytes: new Uint8Array([1, 2]),
      caption: "旧图注", position: 0, width: 100, height: 100 }],
  };
}
const corrections = (changes: unknown[], figures: unknown[] = []) => CorrectionSchema.parse({ changes, figures });

function headingBoundaryFixture(): ParsedTextbookDocument {
  const document = documentFixture();
  document.blocks[0]!.metadata = { ...document.blocks[0]!.metadata, sourceType: "PDF", headingLevel: 1, reviewStatus: "accepted" };
  document.blocks[1]!.position = 2;
  document.blocks[1]!.metadata = { ...document.blocks[1]!.metadata, sourceType: "PDF", reviewStatus: "accepted", evidenceEligible: true };
  document.blocks[2]!.position = 3;
  document.blocks[3]!.position = 7;
  document.sections[1]!.position = 6;
  document.blocks.push(
    { key: "introduction", sectionKey: ids.section, type: "PARAGRAPH", position: 1, content: "原章节导语", metadata: {} },
    { key: "next-unconfirmed-heading", sectionKey: ids.section, type: "HEADING", position: 4, content: "另一个待确认标题", metadata: { reviewStatus: "needs_review", sourceType: "PDF" } },
    { key: "after-boundary", sectionKey: ids.section, type: "PARAGRAPH", position: 5, content: "下一个标题后的正文", metadata: {} },
    { key: "child-heading", sectionKey: ids.child, type: "HEADING", position: 6, content: "第一节", metadata: {
      previousBlockId: "10000000-0000-4000-8000-000000000031", sourceType: "PDF", headingLevel: 2, reviewStatus: "accepted",
    } },
  );
  document.figures.push(
    { ...document.figures[0]!, key: "after-boundary-figure", sourceBlockKey: "after-boundary", position: 1 },
    { ...document.figures[0]!, key: "child-figure", sectionKey: ids.child, sourceBlockKey: "formula", position: 2 },
  );
  return document;
}

describe("textbook immutable correction revisions", () => {
  let tx: {
    $queryRaw: ReturnType<typeof vi.fn>;
    textbookRevision: { findFirst: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
    generationJob: { findFirst: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
    generationCheckpoint: { create: ReturnType<typeof vi.fn> };
  };
  beforeEach(() => {
    vi.resetAllMocks();
    const document = documentFixture();
    const base = { id: ids.base, textbookId: ids.book, revision: 1, fileAssetId: "original-pdf", sha256: "original-sha", metadata: { format: "PDF", pageCount: 10 } };
    mocks.textbook.mockResolvedValue({ id: ids.book, title: "教材", maintainerId: "owner", currentRevisionId: ids.base, revisions: [base] });
    mocks.base.mockResolvedValue(base);
    mocks.previousJob.mockResolvedValue(null);
    mocks.pdfCheckpoint.mockResolvedValue(null);
    mocks.administrator.mockResolvedValue(false);
    mocks.document.mockResolvedValue({ ...base, textbook: { title: "教材", author: "作者" },
      sections: document.sections.map(section => ({ id: section.key, parentId: section.parentKey, ...section })),
      sourceBlocks: document.blocks.map(block => ({ id: block.metadata.previousBlockId, blockKey: block.key,
        sectionId: block.sectionKey, blockType: block.type, position: block.position, content: block.content, metadata: block.metadata })),
      figures: document.figures.map(figure => ({ id: figure.key, sectionId: figure.sectionKey, sourceBlockId: ids.text,
        fileAssetId: "figure-asset", fileAsset: { originalName: figure.originalName, mimeType: figure.mimeType },
        caption: figure.caption, position: figure.position, width: figure.width, height: figure.height,
        metadata: { relationshipId: figure.relationshipId, archivePath: figure.archivePath } })),
    });
    let latest = base;
    tx = { $queryRaw: vi.fn().mockResolvedValue([{ id: ids.book }]),
      textbookRevision: { findFirst: vi.fn().mockImplementation(async () => latest), create: vi.fn().mockImplementation(async ({ data }) => {
        latest = { ...base, ...data, id: ids.candidate };
        return latest;
      }) },
      generationJob: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "job-new" }) },
      generationCheckpoint: { create: vi.fn().mockResolvedValue({ id: "checkpoint-new" }) },
    };
    let tail = Promise.resolve();
    mocks.transaction.mockImplementation(async (work: (value: typeof tx) => Promise<unknown>) => {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try { return await work(tx); } finally { release(); }
    });
  });

  it("corrects body text, table text, formulas and captions while leaving the source document unchanged", () => {
    const document = documentFixture(), before = structuredClone(document);
    const corrected = correctTextbookDocument(document, corrections([
      { blockId: ids.text, content: "教师核对正文", reviewStatus: "corrected" },
      { blockId: ids.table, content: "数值 100", reviewStatus: "corrected" },
      { blockId: ids.formula, content: "x=2", reviewStatus: "corrected" },
    ], [{ figureId: ids.figure, caption: "教师校对图注" }]));
    expect(document).toEqual(before);
    expect(corrected.blocks[1]).toMatchObject({ content: "教师核对正文", metadata: {
      rawText: "原始OCR", correctedFrom: "原始OCR", reviewStatus: "corrected", evidenceEligible: true,
    } });
    expect(corrected.blocks[2]?.metadata.tableHtml).toBeUndefined();
    expect(corrected.blocks[2]?.metadata.tableDataJson).toBeUndefined();
    expect(corrected.blocks[2]?.content).toBe("数值 100");
    expect(corrected.blocks[3]?.metadata).toMatchObject({ latex: "x=2", formula: "x=2" });
    expect(corrected.figures[0]?.caption).toBe("教师校对图注");
    expect(corrected.figures[0]?.metadata?.reviewStatus).toBe("corrected");
  });

  it("refreshes descendant paths when correcting an existing heading without changing its level", () => {
    const corrected = correctTextbookDocument(documentFixture(), corrections([
      { blockId: ids.heading, content: "校对后的章名", reviewStatus: "corrected" },
    ]));
    expect(corrected.sections[0]).toMatchObject({ title: "校对后的章名", path: "校对后的章名" });
    expect(corrected.sections[1]?.path).toBe("校对后的章名 / 第一节");
  });

  it("turns a paragraph into its own heading boundary without renaming or moving earlier chapter content", () => {
    const document = headingBoundaryFixture();
    const change = corrections([{ blockId: ids.text, content: "新增小节", blockType: "HEADING",
      sectionId: ids.section, headingLevel: 2, reviewStatus: "corrected" }]);
    const corrected = correctTextbookDocument(document, change);
    const section = corrected.sections.find(item => item.title === "新增小节")!;
    expect(section).toMatchObject({ kind: "SECTION", position: 2, parentKey: ids.section, path: "第一章 / 新增小节" });
    expect(corrected.sections.find(item => item.key === ids.section)?.title).toBe("第一章");
    expect(corrected.blocks.find(item => item.key === "introduction")?.sectionKey).toBe(ids.section);
    expect(corrected.blocks.find(item => item.key === "text")?.sectionKey).toBe(section.key);
    expect(corrected.blocks.find(item => item.key === "table")?.sectionKey).toBe(section.key);
    expect(corrected.blocks.find(item => item.key === "next-unconfirmed-heading")?.sectionKey).toBe(ids.section);
    expect(corrected.blocks.find(item => item.key === "after-boundary")?.sectionKey).toBe(ids.section);
    expect(corrected.figures.find(item => item.key === ids.figure)?.sectionKey).toBe(section.key);
    expect(corrected.figures.find(item => item.key === "after-boundary-figure")?.sectionKey).toBe(ids.section);
    expect(corrected.figures.find(item => item.key === "child-figure")?.sectionKey).toBe(ids.child);
    expect(correctTextbookDocument(document, change).sections.find(item => item.title === "新增小节")?.key).toBe(section.key);
    expect(document.blocks.find(item => item.key === "text")?.type).toBe("PARAGRAPH");
  });

  it("confirms an untrusted heading as a new section instead of relabeling its enclosing chapter", () => {
    const document = headingBoundaryFixture();
    const heading = document.blocks.find(item => item.key === "text")!;
    heading.type = "HEADING";
    heading.metadata.reviewStatus = "needs_review";
    heading.metadata.evidenceEligible = false;
    const corrected = correctTextbookDocument(document, corrections([{ blockId: ids.text, content: "确认后的小节",
      blockType: "HEADING", sectionId: ids.section, headingLevel: 2, reviewStatus: "corrected" }]));
    const section = corrected.sections.find(item => item.title === "确认后的小节")!;
    expect(section.key).not.toBe(ids.section);
    expect(section).toMatchObject({ parentKey: ids.section, position: 2 });
    expect(corrected.sections.find(item => item.key === ids.section)?.title).toBe("第一章");
    expect(corrected.blocks.find(item => item.key === "text")?.metadata).toMatchObject({ reviewStatus: "corrected", evidenceEligible: true, headingLevel: 2 });
  });

  it("merges a demoted real heading into the preceding section and removes its phantom directory entry", () => {
    const document = headingBoundaryFixture();
    const corrected = correctTextbookDocument(document, corrections([{ blockId: "10000000-0000-4000-8000-000000000031",
      content: "这实际是正文", blockType: "PARAGRAPH", sectionId: ids.child, reviewStatus: "corrected" }]));
    expect(corrected.sections.some(item => item.key === ids.child)).toBe(false);
    expect(corrected.blocks.find(item => item.key === "child-heading")).toMatchObject({ type: "PARAGRAPH", sectionKey: ids.section });
    expect(corrected.blocks.find(item => item.key === "formula")?.sectionKey).toBe(ids.section);
    expect(corrected.figures.find(item => item.key === "child-figure")?.sectionKey).toBe(ids.section);
    expect(corrected.blocks).toHaveLength(document.blocks.length);
    expect(corrected.figures).toHaveLength(document.figures.length);
    const first = correctTextbookDocument(document, corrections([{ blockId: ids.heading, content: "开篇正文", blockType: "PARAGRAPH",
      sectionId: ids.section, reviewStatus: "corrected" }]));
    const front = first.sections.find(item => item.kind === "FRONT_MATTER")!;
    expect(first.sections.some(item => item.key === ids.section)).toBe(false);
    expect(first.blocks.find(item => item.key === "heading")?.sectionKey).toBe(front.key);
    expect(first.figures.find(item => item.key === ids.figure)?.sectionKey).toBe(front.key);
    expect(first.sections.find(item => item.key === ids.child)?.parentKey).toBeNull();
  });

  it("renames an actual PDF chapter at the same level while retaining its child hierarchy and original kind", () => {
    const document = headingBoundaryFixture();
    const corrected = correctTextbookDocument(document, corrections([{ blockId: ids.heading, content: "更正后的第一章",
      blockType: "HEADING", sectionId: ids.section, headingLevel: 1, reviewStatus: "corrected" }]));
    expect(corrected.sections.find(item => item.key === ids.section)).toMatchObject({ title: "更正后的第一章", kind: "CHAPTER", level: 1, position: 0 });
    expect(corrected.sections.find(item => item.key === ids.child)).toMatchObject({ parentKey: ids.section,
      kind: "SECTION", level: 2, position: 6, path: "更正后的第一章 / 第一节" });
    expect(corrected.blocks.find(item => item.key === "formula")?.sectionKey).toBe(ids.child);
    expect(corrected.sections.map(item => item.position)).toEqual([0, 6]);
  });

  it("replaces corrected table structure and can move content into an explicit unclassified section", () => {
    const html = "<table><tr><th>项目</th><th>数量</th></tr><tr><td>A</td><td>100</td></tr></table>";
    const corrected = correctTextbookDocument(documentFixture(), corrections([
      { blockId: ids.table, content: html, sectionId: null, reviewStatus: "corrected" },
    ]));
    expect(corrected.blocks[2]?.metadata.tableHtml).toBe(html);
    expect(corrected.blocks[2]?.metadata.tableDataJson).toBeUndefined();
    expect(corrected.blocks[2]?.content).toContain("A\t100");
    const section = corrected.sections.find(candidate => candidate.key === corrected.blocks[2]?.sectionKey);
    expect(section).toMatchObject({ kind: "FRONT_MATTER", parentKey: null, title: "未归类内容" });
  });

  it.each([
    [{ blockId: ids.unknown, content: "x", reviewStatus: "corrected" }, "TEXTBOOK_BLOCK_NOT_FOUND"],
    [{ blockId: ids.text, sectionId: ids.unknown, reviewStatus: "corrected" }, "TEXTBOOK_SECTION_NOT_FOUND"],
  ])("rejects changes outside the selected immutable revision (%j)", (change, code) => {
    expect(() => correctTextbookDocument(documentFixture(), corrections([change]))).toThrow(expect.objectContaining({ code }));
  });

  it("rejects unknown figure ids, duplicate edits and malformed correction ids", () => {
    expect(() => correctTextbookDocument(documentFixture(), corrections([], [{ figureId: ids.unknown, caption: "x" }])))
      .toThrow(expect.objectContaining({ code: "TEXTBOOK_FIGURE_NOT_FOUND" }));
    const change = { blockId: ids.text, content: "x", reviewStatus: "corrected" };
    expect(() => correctTextbookDocument(documentFixture(), corrections([change, change])))
      .toThrow(expect.objectContaining({ code: "TEXTBOOK_CORRECTION_INVALID" }));
    expect(CorrectionSchema.safeParse({ changes: [{ ...change, blockId: "not-a-uuid" }] }).success).toBe(false);
  });

  it("creates a candidate sharing the original asset with before/after correction recovery and no base writes", async () => {
    const request = corrections([{ blockId: ids.table, content: "数值 100", reviewStatus: "corrected" }]);
    const before = structuredClone(await mocks.document());
    const result = await createTextbookRevision({ textbookId: ids.book, baseRevisionId: ids.base, userId: "owner", corrections: request });
    expect(result).toMatchObject({ revisionId: ids.candidate, job: { status: "queued" } });
    const candidate = tx.textbookRevision.create.mock.calls[0]![0].data;
    expect(candidate).toMatchObject({ fileAssetId: "original-pdf", sha256: "original-sha", revision: 2,
      metadata: { baseRevisionId: ids.base, expectedCurrentRevisionId: ids.base, correction: { by: "owner", changes: request } } });
    expect(candidate.contentFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(candidate.metadata.correction.before.blocks.find((block: { key: string }) => block.key === "table"))
      .toMatchObject({ content: "数值 10", metadata: { tableDataJson: "[[10]]" } });
    const checkpoint = tx.generationCheckpoint.create.mock.calls[0]![0].data;
    expect(checkpoint).toMatchObject({ jobId: "job-new", step: "corrected-document" });
    expect(checkpoint.state.blocks[2].content).toBe("数值 100");
    expect(checkpoint.state.blocks[2].metadata.tableDataJson).toBeUndefined();
    expect(await mocks.document()).toEqual(before);
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.generationCheckpoint.create).toHaveBeenCalledOnce();
    expect(mocks.pdfCheckpoint).not.toHaveBeenCalled();
  });

  it("inherits the original PDF task checkpoint and selects only the newly requested pages", async () => {
    const base = await mocks.base();
    mocks.base.mockResolvedValue({ ...base, metadata: { ...base.metadata,
      reRecognizePages: [6, 7], correction: { by: "previous-editor", changes: { changes: [] } },
    } });
    const checkpoint = { schemaVersion: 1, pageCount: 10,
      pages: [{ pageNumber: 1, status: "recognized" }, { pageNumber: 2, status: "needs_review" }],
      groups: [{ id: "original-group", pages: [1, 2, 3, 4], taskId: "original-external-task",
        artifact: { pages: [{ pageNumber: 1, blocks: [{ id: "original-block", text: "原识别结果" }] }] } }],
    };
    const before = structuredClone(checkpoint);
    mocks.previousJob.mockResolvedValue({ id: "base-job" });
    mocks.pdfCheckpoint.mockResolvedValue({ state: checkpoint });
    await createTextbookRevision({ textbookId: ids.book, baseRevisionId: ids.base, userId: "owner", pages: [2, 4, 2] });
    expect(mocks.previousJob).toHaveBeenCalledWith({ where: { targetId: ids.base,
      targetType: "TEXTBOOK_REVISION", jobType: "TEXTBOOK_INGEST" }, orderBy: { createdAt: "desc" } });
    expect(mocks.pdfCheckpoint).toHaveBeenCalledWith({ where: { jobId_step: { jobId: "base-job", step: "pdf" } } });
    expect(tx.textbookRevision.create.mock.calls[0]![0].data.metadata).toMatchObject({
      reRecognizePages: [2, 4], correction: null, baseRevisionId: ids.base,
    });
    const writes = tx.generationCheckpoint.create.mock.calls.map(([input]) => input.data);
    expect(writes.map(write => write.step)).toEqual(["corrected-document", "pdf"]);
    expect(writes[1]).toEqual({ jobId: "job-new", step: "pdf", state: { ...checkpoint, forcedPagesApplied: false } });
    expect(checkpoint).toEqual(before);
    expect(writes[0].state.blocks.find((block: { key: string }) => block.key === "text").content).toBe("旧识别正文");
  });

  it("clears an older recognition-page request when saving a correction while retaining reusable PDF artifacts", async () => {
    const base = await mocks.base();
    mocks.base.mockResolvedValue({ ...base, metadata: { ...base.metadata, reRecognizePages: [1, 3],
      correction: { by: "old-editor", at: "old-version" },
    } });
    const checkpoint = { schemaVersion: 1, pageCount: 10, pages: [],
      groups: [{ id: "recognized-pages", pages: [1, 2, 3], taskId: "retained-task", artifact: { pages: [] } }],
    };
    const before = structuredClone(checkpoint);
    mocks.previousJob.mockResolvedValue({ id: "base-job" });
    mocks.pdfCheckpoint.mockResolvedValue({ state: checkpoint });
    const changes = corrections([{ blockId: ids.text, content: "人工确认的正文", reviewStatus: "corrected" }]);
    await createTextbookRevision({ textbookId: ids.book, baseRevisionId: ids.base, userId: "owner", corrections: changes });
    const metadata = tx.textbookRevision.create.mock.calls[0]![0].data.metadata;
    expect(metadata.reRecognizePages).toBeNull();
    expect(metadata.correction).toMatchObject({ by: "owner", changes });
    expect(metadata.correction.at).not.toBe("old-version");
    const writes = tx.generationCheckpoint.create.mock.calls.map(([input]) => input.data);
    expect(writes.find(write => write.step === "pdf")?.state).toEqual({ ...checkpoint, forcedPagesApplied: true });
    expect(checkpoint).toEqual(before);
    expect(writes.find(write => write.step === "corrected-document")?.state.blocks
      .find((block: { key: string }) => block.key === "text")).toMatchObject({ content: "人工确认的正文",
      metadata: { reviewStatus: "corrected", evidenceEligible: true } });
  });
  it("creates an immutable structure upgrade that reuses the source and completed OCR tasks", async () => {
    const checkpoint = { pageCount: 10, groups: [{ id: 'pages', external: { batchId: 'adopted-task', phase: 'done', resultUrl: 'https://example.test/result.zip' } }] };
    mocks.previousJob.mockResolvedValue({ id: 'base-job' });
    mocks.pdfCheckpoint.mockResolvedValue({ state: checkpoint });
    await createTextbookRevision({ textbookId: ids.book, baseRevisionId: ids.base, userId: 'owner', rebuildStructure: true });
    expect(tx.textbookRevision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ fileAssetId: 'original-pdf', metadata: expect.objectContaining({
      rebuildStructure: true, reRecognizePages: [], expectedCurrentRevisionId: ids.base,
    }) }) });
    const writes = tx.generationCheckpoint.create.mock.calls.map(([input]) => input.data);
    expect(writes.find(write => write.step === 'pdf').state).toMatchObject({ ...checkpoint, structureRefreshApplied: false, forcedPagesApplied: true });
    expect(writes.find(write => write.step === 'corrected-document')).toBeDefined();
    expect(checkpoint).not.toHaveProperty('structureRefreshApplied');
  });

  it("rebuilds logical units from adopted v4 artifacts without downloading expired results", async () => {
    mocks.base.mockResolvedValue({ ...await mocks.base(), parseVersion: "textbook-docx-pdf-v4" });
    const checkpoint = { pageCount: 2, groups: [{ id: "adopted", artifact: { blocks: [{ text: "保存的原文" }] },
      external: { batchId: "completed", phase: "done", resultUrl: "https://example.test/expired.zip" } }] };
    mocks.previousJob.mockResolvedValue({ id: "base-job" });
    mocks.pdfCheckpoint.mockResolvedValue({ state: checkpoint });
    await createTextbookRevision({ textbookId: ids.book, baseRevisionId: ids.base, userId: "owner", rebuildStructure: true });
    const writes = tx.generationCheckpoint.create.mock.calls.map(([input]) => input.data);
    expect(writes.find(write => write.step === "pdf").state).toEqual({ ...checkpoint, structureRefreshApplied: true, forcedPagesApplied: true });
    expect(checkpoint).not.toHaveProperty("structureRefreshApplied");
  });

  it("allows the maintainer or an active administrator and rejects other teachers", async () => {
    await requireTextbookMaintainer(ids.book, "owner");
    expect(mocks.administrator).not.toHaveBeenCalled();
    await expect(requireTextbookMaintainer(ids.book, "other-teacher"))
      .rejects.toMatchObject({ status: 403, code: "TEXTBOOK_FORBIDDEN" });
    mocks.administrator.mockResolvedValue(true);
    await expect(requireTextbookMaintainer(ids.book, "administrator")).resolves.toMatchObject({ id: ids.book });
    mocks.textbook.mockResolvedValue(null);
    await expect(requireTextbookMaintainer(ids.book, "owner")).rejects.toMatchObject({ status: 404 });
  });

  it("admits exactly one concurrent correction candidate and rejects the stale submission", async () => {
    const input = { textbookId: ids.book, baseRevisionId: ids.base, userId: "owner",
      corrections: corrections([{ blockId: ids.text, content: "新正文", reviewStatus: "corrected" }]) };
    const results = await Promise.allSettled([createTextbookRevision(input), createTextbookRevision(input)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "TEXTBOOK_VERSION_CONFLICT", status: 409 } });
    expect(tx.textbookRevision.create).toHaveBeenCalledOnce();
    expect(tx.generationJob.create).toHaveBeenCalledOnce();
  });

  it("rejects a busy ingest job and out-of-range PDF pages before creating a candidate", async () => {
    await expect(createTextbookRevision({ textbookId: ids.book, baseRevisionId: ids.base, userId: "owner", pages: [11] }))
      .rejects.toMatchObject({ code: "TEXTBOOK_PAGE_INVALID", status: 400 });
    tx.generationJob.findFirst.mockResolvedValue({ id: "running-job" });
    await expect(createTextbookRevision({ textbookId: ids.book, baseRevisionId: ids.base, userId: "owner", pages: [1, 2] }))
      .rejects.toMatchObject({ code: "TEXTBOOK_JOB_BUSY", status: 409 });
    expect(tx.textbookRevision.create).not.toHaveBeenCalled();
  });
});
