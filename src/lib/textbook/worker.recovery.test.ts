// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedTextbookDocument } from "./types";
import { encodeTextbookDocument } from "./document-state";

const mocks = vi.hoisted(() => {
  const model = () => ({ deleteMany: vi.fn(), createMany: vi.fn(), findMany: vi.fn(), count: vi.fn() });
  return {
    jobFind: vi.fn(), jobUpdate: vi.fn(), sectionCount: vi.fn(), readSource: vi.fn(), pdf: vi.fn(),
    docx: vi.fn(), markdown: vi.fn(), profile: vi.fn(), apiKey: vi.fn(), transaction: vi.fn(), leaseRows: vi.fn(),
    embed: vi.fn(), vectorUpsert: vi.fn(), vectorLiteral: vi.fn(),
    txJobUpdate: vi.fn(), txJobFind: vi.fn(), txRevisionUpdate: vi.fn(), txRevisionFind: vi.fn(), txActivationFind: vi.fn(), txBookUpdate: vi.fn(), txBookUpdateMany: vi.fn(),
    checkpointFind: vi.fn(), checkpointUpsert: vi.fn(), writeCheckpoint: vi.fn(), bindingCount: vi.fn(), profileUpsert: vi.fn(),
    models: { textbookRetrievalItem: model(), textbookConceptRelation: model(), textbookConceptEvidence: model(),
      textbookConceptFigure: model(), textbookConceptExample: model(), textbookFigure: model(),
      textbookExample: model(), textbookConcept: model(), textbookSourceBlock: model(), textbookSection: model() },
  };
});
vi.mock("node:fs/promises", () => ({ mkdir: vi.fn().mockResolvedValue(undefined), chmod: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ isDatabaseConfigured: () => true, prisma: {
  generationJob: { findFirst: mocks.jobFind, updateMany: mocks.jobUpdate },
  user: { findUnique: async () => null },
  textbookSection: { count: mocks.sectionCount }, generationCheckpoint: { findUnique: mocks.checkpointFind },
  textbookRetrievalItem: mocks.models.textbookRetrievalItem, textbookSourceBlock: mocks.models.textbookSourceBlock,
  textbookEmbedding: { upsert: mocks.vectorUpsert },
  embeddingProfile: { upsert: mocks.profileUpsert }, $transaction: mocks.transaction, $executeRaw: mocks.writeCheckpoint,
} }));
vi.mock("./pdf-parser", () => ({ parseTextbookPdf: mocks.pdf }));
vi.mock("./docx-parser", () => ({ parseTextbookDocx: mocks.docx }));
vi.mock("./markdown-parser", () => ({ parseTextbookMarkdown: mocks.markdown }));
vi.mock("./embedding", () => ({ embeddingProfile: mocks.profile, embedTextbookTexts: mocks.embed, vectorSqlLiteral: mocks.vectorLiteral }));
vi.mock("@/lib/openmaic/server/provider-config", () => ({ resolvePDFApiKey: mocks.apiKey, resolvePDFBaseUrl: () => "https://mineru.example",
  ensureServerProviderConfigInitialized: vi.fn().mockResolvedValue(undefined), getServerPDFProviders: () => ({ "mineru-cloud": { enabled: true } }),
}));
vi.mock("./service", () => ({ readTextbookSourceFile: mocks.readSource, TEXTBOOK_PARSE_VERSION: "parse-v3", TEXTBOOK_EXTRACTION_VERSION: "extract-v1", textbookDataDir: () => "/mocked-textbook-uploads",
  record: (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value : {},
}));
import { runTextbookIngestJob } from "./worker";

function documentFixture(content = "可靠教材正文", reviewStatus = "accepted"): ParsedTextbookDocument {
  return { title: "教材", author: "", warnings: [], figures: [],
    sections: [{ key: "topic", parentKey: null, title: "教材章节", path: "教材章节", kind: "SECTION", level: 2, position: 0 }],
    blocks: [{ key: "body", sectionKey: "topic", type: "PARAGRAPH", position: 1, content,
      metadata: { sourceType: "PDF", pageNumber: 1, reviewStatus } }],
  };
}
function parsedFixture(document = documentFixture(), waitingForConfiguration = false) {
  return { ...document, waitingForConfiguration, pageCount: 2, pdfPages: [{ pageNumber: 1, status: "needs_review" }],
    pdfCheckpoint: { schemaVersion: 1, pageCount: 2, groups: [], pages: [] },
  };
}

describe("textbook ingest recovery and lease fencing", () => {
  let activeAttempt: number;
  let tx: Record<string, unknown>;
  beforeEach(() => {
    vi.resetAllMocks();
    activeAttempt = 0;
    mocks.jobFind.mockResolvedValue({ id: "job", targetId: "revision", status: "QUEUED", attempt: 0,
      step: "validation", startedAt: null });
    mocks.jobUpdate.mockImplementation(async ({ where }) => {
      if (where.status === "QUEUED" && where.attempt === activeAttempt) { activeAttempt += 1; return { count: 1 }; }
      return { count: where.status === "RUNNING" && where.attempt === activeAttempt ? 1 : 0 };
    });
    mocks.leaseRows.mockImplementation(async () => [{ status: "RUNNING", attempt: activeAttempt }]);
    mocks.writeCheckpoint.mockImplementation(async () => activeAttempt === 1 ? 1 : 0);
    mocks.sectionCount.mockResolvedValue(0);
    mocks.readSource.mockResolvedValue({ bytes: Buffer.from("%PDF"), revision: {
      id: "revision", textbookId: "book", fileAssetId: "source", status: "PENDING", metadata: { format: "PDF", pageCount: 2 },
      textbook: { maintainerId: "owner" }, fileAsset: { mimeType: "application/pdf", originalName: "教材.pdf" },
    } });
    mocks.pdf.mockResolvedValue(parsedFixture());
    mocks.checkpointFind.mockResolvedValue(null);
    mocks.bindingCount.mockResolvedValue(0);
    mocks.profile.mockReturnValue(null);
    mocks.apiKey.mockReturnValue(undefined);
    mocks.txActivationFind.mockResolvedValue({ id: "revision", textbookId: "book", metadata: {}, textbook: { currentRevisionId: null } });
    mocks.txRevisionFind.mockResolvedValue({ id: "revision", metadata: { usableBlockCount: 1 } });
    mocks.txBookUpdateMany.mockResolvedValue({ count: 1 });
    mocks.txJobFind.mockResolvedValue({ step: "structure" });
    mocks.models.textbookRetrievalItem.findMany.mockResolvedValue([]);
    mocks.models.textbookSourceBlock.findMany.mockResolvedValue([]);
    mocks.models.textbookRetrievalItem.count.mockResolvedValue(0);
    mocks.profileUpsert.mockResolvedValue({ id: "profile", isActive: true });
    tx = { ...mocks.models, $queryRaw: mocks.leaseRows,
      courseTextbookBinding: { count: mocks.bindingCount },
      textbookRevision: { update: mocks.txRevisionUpdate, findUniqueOrThrow: mocks.txActivationFind, findUnique: mocks.txRevisionFind },
      generationJob: { update: mocks.txJobUpdate, findUnique: mocks.txJobFind },
      generationCheckpoint: { upsert: mocks.checkpointUpsert }, textbook: { update: mocks.txBookUpdate, updateMany: mocks.txBookUpdateMany },
    };
    mocks.transaction.mockImplementation(async work => Array.isArray(work) ? Promise.all(work) : work(tx));
  });

  it("does no work when another executor has already claimed the queued attempt", async () => {
    mocks.jobUpdate.mockResolvedValue({ count: 0 });
    await runTextbookIngestJob("revision");
    expect(mocks.readSource).not.toHaveBeenCalled();
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(mocks.txRevisionUpdate).not.toHaveBeenCalled();
  });

  it("dispatches Markdown sources to the local parser and persists source lines for keyword retrieval", async () => {
    const document = documentFixture("原文定义与边界条件。");
    document.blocks[0].metadata = { sourceType: "MARKDOWN", startLine: 3, endLine: 3, rawMarkdown: "原文定义与边界条件。" };
    mocks.readSource.mockResolvedValue({ bytes: Buffer.from("# 教材\n\n原文定义与边界条件。"), revision: {
      id: "revision", textbookId: "book", metadata: { format: "MARKDOWN" }, textbook: { maintainerId: "owner" }, fileAsset: { mimeType: "text/markdown", originalName: "教材.md" },
    } });
    mocks.markdown.mockReturnValue(document);
    await runTextbookIngestJob("revision");
    expect(mocks.markdown).toHaveBeenCalledWith(expect.any(Buffer), "教材.md");
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(mocks.docx).not.toHaveBeenCalled();
    expect(mocks.apiKey).not.toHaveBeenCalled();
    expect(mocks.models.textbookSourceBlock.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ content: "原文定义与边界条件。", metadata: expect.objectContaining({ sourceType: "MARKDOWN", startLine: 3, endLine: 3 }) })] });
    expect(mocks.models.textbookRetrievalItem.createMany).toHaveBeenCalledWith({ data: expect.arrayContaining([expect.objectContaining({ kind: "SOURCE_BLOCK", content: "原文定义与边界条件。" })]) });
    expect(mocks.txBookUpdateMany).toHaveBeenCalled();
  });

  it("preserves an OCR checkpoint and waits for configuration without activating an empty textbook", async () => {
    const saved = { schemaVersion: 1, pageCount: 2, groups: [{ id: "g", taskId: "external-task" }], pages: [] };
    mocks.checkpointFind.mockImplementation(async ({ where }) => where.jobId_step.step === "pdf" ? { state: saved } : null);
    mocks.pdf.mockResolvedValue(parsedFixture(documentFixture("", "needs_review"), true));
    await runTextbookIngestJob("revision");
    expect(mocks.pdf).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ checkpoint: saved, config: undefined }));
    expect(mocks.txRevisionUpdate).toHaveBeenLastCalledWith({ where: { id: "revision" }, data: { status: "WAITING_OCR", error: null } });
    expect(mocks.txJobUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "WAITING_CONFIGURATION", step: "ocr", progress: 0 }) }));
    expect(mocks.txBookUpdate.mock.calls.some(([input]) => "currentRevisionId" in input.data)).toBe(false);
    expect(mocks.txBookUpdateMany).not.toHaveBeenCalled();
    expect(mocks.txBookUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title: "教材" }) }));
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.models.textbookSourceBlock.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ content: "", metadata: expect.objectContaining({ reviewStatus: "needs_review" }) })] });
  });

  it.each([false, true])("applies a selected-page force only once and retains an external task across restart (applied=%s)", async forcedPagesApplied => {
    const source = await mocks.readSource();
    source.revision.metadata.reRecognizePages = [2];
    mocks.readSource.mockResolvedValue(source);
    const saved = { schemaVersion: 1, pageCount: 2, forcedPagesApplied,
      groups: [{ id: "selected-pages", pages: [2], taskId: "retained-external-task" }],
      pages: [{ pageNumber: 1, status: "needs_review" }, { pageNumber: 2, status: "ocr" }],
    };
    const before = structuredClone(saved);
    mocks.checkpointFind.mockImplementation(async ({ where }) => where.jobId_step.step === "pdf" ? { state: saved } : null);
    mocks.pdf.mockImplementation(async (_bytes, options: { onCheckpoint: (checkpoint: unknown) => Promise<void> }) => {
      await options.onCheckpoint(saved);
      return parsedFixture();
    });
    await runTextbookIngestJob("revision");
    expect(mocks.pdf).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ checkpoint: saved,
      forceOcrPages: forcedPagesApplied ? undefined : [2], onlyOcrPages: [2],
    }));
    expect(mocks.writeCheckpoint).toHaveBeenCalledOnce();
    expect(mocks.writeCheckpoint.mock.calls[0][2]).toBe(JSON.stringify({ ...saved, forcedPagesApplied: true }));
    expect(saved).toEqual(before);
  });

  it("writes only the changed OCR group and final page reports when resuming a large saved checkpoint", async () => {
    const finishedGroup = { pages: [1], artifact: { assets: [{ data: "large-previous-image" }] } };
    const pendingGroup = { pages: [2], external: { batchId: "resumed-batch" } };
    const saved = { pageCount: 2, forcedPagesApplied: true, pages: [{ status: "recognized" }, { status: "needs_ocr" }], groups: [finishedGroup, pendingGroup] };
    mocks.checkpointFind.mockImplementation(async ({ where }) => where.jobId_step.step === "pdf" ? { state: saved } : null);
    mocks.pdf.mockImplementation(async (_bytes, options) => {
      await options.onCheckpoint(saved, { groupIndex: 1 });
      await options.onCheckpoint(saved, "pages");
      return parsedFixture();
    });
    await runTextbookIngestJob("revision");
    expect(mocks.writeCheckpoint).toHaveBeenCalledTimes(2);
    for (const [index, expected] of [pendingGroup, saved.pages].entries()) {
      const [sql, , value, lease] = mocks.writeCheckpoint.mock.calls[index];
      expect(sql.join("")).toContain("jsonb_set");
      expect(value).toBe(JSON.stringify(expected));
      expect(lease.sql).toContain("FOR UPDATE");
      expect(lease.values).toEqual(["job", 1]);
    }
  });

  it("does not call a textbook ready when all recognized body blocks still require review", async () => {
    mocks.pdf.mockResolvedValue(parsedFixture(documentFixture("不可靠识别结果", "needs_review")));
    await runTextbookIngestJob("revision");
    expect(mocks.txRevisionUpdate).toHaveBeenLastCalledWith({ where: { id: "revision" }, data: { status: "NEEDS_REVIEW", error: null } });
    expect(mocks.txBookUpdate.mock.calls.some(([input]) => "currentRevisionId" in input.data)).toBe(false);
    expect(mocks.txBookUpdateMany).not.toHaveBeenCalled();
    expect(mocks.profile).not.toHaveBeenCalled();
  });

  it("counts completed OCR pages separately from blocks awaiting quality review", async () => {
    const document = documentFixture();
    document.blocks.push({ key: "pending", sectionKey: "topic", type: "TABLE", position: 2,
      content: "", metadata: { pageNumber: 2, reviewStatus: "needs_review" } });
    mocks.pdf.mockResolvedValue({ ...parsedFixture(document),
      pdfPages: [{ pageNumber: 1, status: "recognized" }, { pageNumber: 2, status: "needs_review" }],
      pdfCheckpoint: { groups: [{ pages: [1, 2], artifact: { blocks: [] } }] },
    });
    await runTextbookIngestJob("revision");
    expect(mocks.txRevisionUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      metadata: expect.objectContaining({ pageCount: 2, processedPages: 2, needsReviewCount: 1 }),
    }) }));
  });
  it.each([false, true])("refreshes adopted structure once across restart (applied=%s)", async structureRefreshApplied => {
    const source = await mocks.readSource();
    source.revision.metadata = { ...source.revision.metadata, rebuildStructure: true, reRecognizePages: [] };
    mocks.readSource.mockResolvedValue(source);
    mocks.checkpointFind.mockImplementation(async ({ where }) => where.jobId_step.step === 'pdf' ? { state: { structureRefreshApplied } } : null);
    await runTextbookIngestJob('revision');
    expect(mocks.pdf).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ refreshStructuredResults: !structureRefreshApplied, onlyOcrPages: [] }));
  });

  it("persists every physical source of a cross-page example without changing its quotes", async () => {
    const document = documentFixture("例如，满足条件时，");
    const first = document.blocks[0];
    first.metadata = { ...first.metadata, bbox: { x: 0.1, y: 0.6, width: 0.8, height: 0.2 },
      continuation: { next: { pageNumber: 2, bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 } } }, raw: { text: "例如，满足条件时，结果为42。" } };
    document.blocks.push({ key: "continued", sectionKey: "topic", type: "PARAGRAPH", position: 2, content: "结果为42。",
      metadata: { sourceType: "PDF", pageNumber: 2, reviewStatus: "accepted", bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 },
        continuation: { previous: { pageNumber: 1, bbox: first.metadata.bbox } } } });
    mocks.pdf.mockResolvedValue(parsedFixture(document));
    await runTextbookIngestJob("revision");
    const sources = mocks.models.textbookSourceBlock.createMany.mock.calls[0][0].data;
    const ids = sources.map((source: { id: string }) => source.id);
    const example = mocks.models.textbookExample.createMany.mock.calls[0][0].data[0];
    expect(example).toMatchObject({ content: "例如，满足条件时，结果为42。", metadata: { sourceBlockIds: ids } });
    const retrievals = mocks.models.textbookRetrievalItem.createMany.mock.calls[0][0].data;
    expect(retrievals.find((item: { kind: string }) => item.kind === "EXAMPLE")).toMatchObject({ metadata: { sourceBlockIds: ids } });
    const quotes = mocks.models.textbookConceptEvidence.createMany.mock.calls[0][0].data;
    expect(quotes.map((quote: { quoteEnd: number }) => quote.quoteEnd)).toEqual(document.blocks.map(block => block.content.length));
  });

  it("makes usable local content available while OCR pages wait for configuration", async () => {
    const document = documentFixture();
    document.blocks.push({ key: "pending-scan", sectionKey: "topic", type: "PARAGRAPH", position: 2,
      content: "", metadata: { pageNumber: 2, reviewStatus: "needs_review" } });
    mocks.pdf.mockResolvedValue(parsedFixture(document, true));
    await runTextbookIngestJob("revision");
    expect(mocks.txRevisionUpdate).toHaveBeenLastCalledWith({ where: { id: "revision" }, data: expect.objectContaining({ status: "WAITING_EMBEDDING", error: null }) });
    expect(mocks.txBookUpdateMany).toHaveBeenCalledWith({ where: { id: "book", currentRevisionId: null }, data: { currentRevisionId: "revision" } });
    expect(mocks.txJobUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "WAITING_CONFIGURATION", step: "ocr", progress: 0 }) }));
    expect(mocks.profile).not.toHaveBeenCalled();
  });

  it("refuses all stale structure and final-state writes after takeover during an external parse", async () => {
    let entered!: () => void, release!: (value: ReturnType<typeof parsedFixture>) => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const result = new Promise<ReturnType<typeof parsedFixture>>(resolve => { release = resolve; });
    mocks.pdf.mockImplementation(async () => { entered(); return result; });
    const pending = runTextbookIngestJob("revision");
    await started;
    const writesBeforeTakeover = mocks.txRevisionUpdate.mock.calls.length;
    activeAttempt = 2;
    release(parsedFixture());
    await pending;
    expect(mocks.txRevisionUpdate).toHaveBeenCalledTimes(writesBeforeTakeover);
    expect(mocks.models.textbookSourceBlock.deleteMany).not.toHaveBeenCalled();
    expect(mocks.checkpointUpsert).not.toHaveBeenCalled();
    expect(mocks.txJobUpdate).not.toHaveBeenCalled();
  });

  it("fences an external checkpoint callback with the current database lease", async () => {
    mocks.pdf.mockImplementation(async (_bytes, options: { onCheckpoint: (checkpoint: unknown) => Promise<void> }) => {
      activeAttempt = 2;
      await options.onCheckpoint({ pageCount: 2, pages: [], groups: [{ taskId: "stale-external-task", pages: [1, 2] }] });
      return parsedFixture();
    });
    await runTextbookIngestJob("revision");
    expect(mocks.writeCheckpoint).toHaveBeenCalledOnce();
    expect(mocks.checkpointUpsert).not.toHaveBeenCalled();
    expect(mocks.models.textbookSourceBlock.deleteMany).not.toHaveBeenCalled();
    expect(mocks.txJobUpdate).not.toHaveBeenCalled();
  });

  it("resumes a human-corrected document checkpoint without parsing and overwriting it", async () => {
    const corrected = documentFixture("教师已确认的正文", "corrected");
    mocks.checkpointFind.mockImplementation(async ({ where }) => where.jobId_step.step === "corrected-document"
      ? { state: encodeTextbookDocument(corrected) } : null);
    await runTextbookIngestJob("revision");
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(mocks.docx).not.toHaveBeenCalled();
    expect(mocks.models.textbookSourceBlock.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      content: "教师已确认的正文", metadata: expect.objectContaining({ reviewStatus: "corrected" }),
    })] });
    expect(mocks.txRevisionUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "WAITING_EMBEDDING" }) }));
  });

  it("does not promote an empty interrupted structure to READY merely because section rows exist", async () => {
    const source = await mocks.readSource();
    source.revision.status = "WAITING_EMBEDDING";
    source.revision.metadata.usableBlockCount = 0;
    mocks.readSource.mockResolvedValue(source);
    mocks.sectionCount.mockResolvedValue(1);
    mocks.jobFind.mockResolvedValue({ id: "job", targetId: "revision", status: "QUEUED", attempt: 0, step: "structure", startedAt: null });
    mocks.profile.mockReturnValue({ fingerprint: "configured", providerId: "test", model: "embed", baseUrl: "https://embedding.example", dimensions: 3 });
    mocks.pdf.mockResolvedValue(parsedFixture(documentFixture("", "needs_review")));
    await runTextbookIngestJob("revision");
    expect(mocks.txRevisionUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "NEEDS_REVIEW" }) }));
    expect(mocks.txBookUpdate.mock.calls.some(([input]) => "currentRevisionId" in input.data)).toBe(false);
    expect(mocks.txBookUpdateMany).not.toHaveBeenCalled();
  });

  it.each([false, true])("reindexes a historical version without publishing it over the current textbook (configured=%s)", async configured => {
    const source = await mocks.readSource();
    source.revision.status = "WAITING_EMBEDDING";
    source.revision.metadata.usableBlockCount = 1;
    mocks.readSource.mockResolvedValue(source);
    mocks.sectionCount.mockResolvedValue(1);
    mocks.jobFind.mockResolvedValue({ id: "job", targetId: "revision", status: "QUEUED", attempt: 0,
      step: "embedding", startedAt: null, request: { reason: "embedding-profile-changed" } });
    mocks.txActivationFind.mockResolvedValue({ id: "revision", textbookId: "book", metadata: {},
      textbook: { currentRevisionId: "newer-current-version" } });
    if (configured) mocks.profile.mockReturnValue({ fingerprint: "configured", providerId: "test", model: "embed", baseUrl: "https://embedding.example", dimensions: 3 });
    await runTextbookIngestJob("revision");
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(mocks.txActivationFind).not.toHaveBeenCalled();
    expect(mocks.txBookUpdateMany).not.toHaveBeenCalled();
    expect(mocks.txJobUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({
      status: configured ? "COMPLETED" : "WAITING_CONFIGURATION", step: configured ? "ready" : "embedding",
    }) }));
  });

  it.each([
    { model: "text-embedding-v4", sizes: [10, 10, 10, 3] },
    { model: "qwen3-embedding:0.6b", sizes: [32, 1] },
  ])("reuses parsed content and sends $model batches of $sizes", async ({ model, sizes }) => {
    const source = await mocks.readSource();
    source.revision.status = "WAITING_EMBEDDING";
    source.revision.metadata.usableBlockCount = 33;
    mocks.readSource.mockResolvedValue(source);
    mocks.sectionCount.mockResolvedValue(1);
    mocks.jobFind.mockResolvedValue({ id: "job", attempt: 0, step: "embedding", startedAt: null,
      request: { reason: "embedding-profile-changed" } });
    const profile = { fingerprint: "configured", providerId: "test", model, baseUrl: "https://embedding.example", dimensions: 1024 };
    mocks.profile.mockReturnValue(profile);
    const items = Array.from({ length: 33 }, (_, i) => ({ id: `item-${i}`, content: `第 ${i} 段`, contentFingerprint: `text-${i}` }));
    mocks.models.textbookRetrievalItem.findMany.mockResolvedValue(items);
    mocks.embed.mockImplementation(async (texts: string[]) => ({ profile, vectors: texts.map(() => [0.5]) }));
    mocks.vectorUpsert.mockResolvedValue({ id: "vector" });
    mocks.vectorLiteral.mockReturnValue("[0.5]");

    await runTextbookIngestJob("revision");

    const batches = mocks.embed.mock.calls.map(([texts]) => texts as string[]);
    expect(batches.map(batch => batch.length)).toEqual(sizes);
    expect(batches.flat()).toEqual(items.map(item => item.content));
    expect(mocks.vectorUpsert).toHaveBeenCalledTimes(items.length);
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(mocks.txJobUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "COMPLETED", step: "ready" }),
    }));
  });

  it.each(["already-changed", "changed-during-publication"])("finishes a publication conflict as FAILED without retrying activation (%s)", async conflict => {
    const source = await mocks.readSource();
    source.revision.status = "WAITING_EMBEDDING";
    source.revision.metadata.usableBlockCount = 1;
    mocks.readSource.mockResolvedValue(source);
    mocks.sectionCount.mockResolvedValue(1);
    mocks.jobFind.mockResolvedValue({ id: "job", targetId: "revision", status: "QUEUED", attempt: 0,
      step: "embedding", startedAt: null, request: {} });
    mocks.txJobFind.mockResolvedValue({ step: "embedding" });
    mocks.txActivationFind.mockResolvedValue({ id: "revision", textbookId: "book",
      metadata: { expectedCurrentRevisionId: "expected-base" },
      textbook: { currentRevisionId: conflict === "already-changed" ? "newer-current-version" : "expected-base" } });
    mocks.txBookUpdateMany.mockResolvedValue({ count: 0 });
    await runTextbookIngestJob("revision");
    expect(mocks.txActivationFind).toHaveBeenCalledOnce();
    expect(mocks.txBookUpdateMany).toHaveBeenCalledTimes(conflict === "already-changed" ? 0 : 1);
    if (conflict === "changed-during-publication") expect(mocks.txBookUpdateMany).toHaveBeenCalledWith({
      where: { id: "book", currentRevisionId: "expected-base" }, data: { currentRevisionId: "revision" },
    });
    expect(mocks.txJobUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
    expect(mocks.txRevisionUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
  });

  it.each([1, 2])("preserves a human-corrected figure caption when recognizing page %s, including a page without body blocks", async captionPage => {
    const previous = documentFixture("原有正文");
    previous.figures = [{ key: "original-figure", sectionKey: "topic", sourceBlockKey: captionPage === 1 ? "body" : null, relationshipId: "image-1",
      archivePath: "original.png", originalName: "original.png", mimeType: "image/png", bytes: new Uint8Array(), fileAssetId: "original-asset",
      caption: "教师校对后的图注", position: 0, width: 200, height: 100, metadata: { pageNumber: captionPage, reviewStatus: "corrected" } }];
    const recognized = documentFixture("新识别正文");
    recognized.blocks[0]!.key = "recognized-body";
    recognized.blocks[0]!.metadata.pageNumber = captionPage;
    recognized.figures = [{ ...previous.figures[0]!, key: "recognized-figure", fileAssetId: "recognized-asset",
      sourceBlockKey: "recognized-body", caption: "外部识别的旧图注", metadata: { pageNumber: captionPage, reviewStatus: "accepted" } }];
    const source = await mocks.readSource();
    source.revision.metadata.reRecognizePages = [captionPage];
    mocks.readSource.mockResolvedValue(source);
    mocks.checkpointFind.mockImplementation(async ({ where }) => where.jobId_step.step === "corrected-document"
      ? { state: encodeTextbookDocument(previous) } : null);
    mocks.pdf.mockResolvedValue(parsedFixture(recognized));
    await runTextbookIngestJob("revision");
    const written = mocks.models.textbookFigure.createMany.mock.calls.flatMap(([input]) => input.data);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ caption: "教师校对后的图注", fileAssetId: "original-asset",
      metadata: { pageNumber: captionPage, reviewStatus: "corrected" } });
    expect(written.some(figure => figure.caption === "外部识别的旧图注")).toBe(false);
  });
});
