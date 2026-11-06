// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findRevision: vi.fn(), createAsset: vi.fn(), createBook: vi.fn(), createRevision: vi.fn(), createJob: vi.fn(),
  write: vi.fn(), unlink: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(), chmod: vi.fn(), writeFile: mocks.write, unlink: mocks.unlink }));
vi.mock("@/lib/db/client", () => ({ prisma: {
  textbookRevision: { findUnique: mocks.findRevision },
  $transaction: async (work: (tx: unknown) => unknown) => work({ fileAsset: { create: mocks.createAsset }, textbook: { create: mocks.createBook }, textbookRevision: { create: mocks.createRevision }, generationJob: { create: mocks.createJob } }),
} }));
import { createTextbookFromUpload } from "./service";

describe("Markdown textbook upload", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findRevision.mockResolvedValue(null);
    mocks.unlink.mockResolvedValue(undefined);
    const now = new Date();
    mocks.createBook.mockImplementation(async ({ data }) => ({ ...data, createdAt: now, updatedAt: now }));
    mocks.createRevision.mockImplementation(async ({ data }) => ({ ...data, error: null, readyAt: null, createdAt: now, updatedAt: now }));
    mocks.createJob.mockImplementation(async ({ data }) => ({ ...data, id: "job", error: null, attempt: 0, createdAt: now, updatedAt: now }));
  });

  it.each(["课程.md", "课程.MARKDOWN"])("persists a canonical Markdown source and queues ingestion regardless of browser MIME (%s)", async originalName => {
    const result = await createTextbookFromUpload({ bytes: Buffer.from("# 第一章 原文概念\n\n完整定义与边界。"), originalName, mimeType: "application/octet-stream", maintainerId: "teacher" });
    expect(result.deduplicated).toBe(false);
    expect(result.revision).toMatchObject({ format: "MARKDOWN", status: "PENDING" });
    expect(mocks.createBook).toHaveBeenCalledWith({ data: expect.objectContaining({ title: "原文概念", maintainerId: "teacher" }) });
    expect(mocks.createAsset).toHaveBeenCalledWith({ data: expect.objectContaining({ mimeType: "text/markdown", storageKey: expect.stringMatching(/\.md$/), originalName }) });
    expect(mocks.createJob).toHaveBeenCalledWith({ data: expect.objectContaining({ jobType: "TEXTBOOK_INGEST", status: "QUEUED" }) });
    expect(mocks.write).toHaveBeenCalledOnce();
  });

  it("rejects malformed or empty Markdown before writing a source asset", async () => {
    for (const bytes of [Buffer.from([0xff, 0xfe, 0, 0]), Buffer.from(" \n\t")]) {
      await expect(createTextbookFromUpload({ bytes, originalName: "资料.md", maintainerId: "teacher" })).rejects.toMatchObject({ status: 422 });
    }
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.createBook).not.toHaveBeenCalled();
  });

  it("rejects Markdown over the format limit before database access or disk writes", async () => {
    await expect(createTextbookFromUpload({ bytes: Buffer.alloc(20 * 1024 * 1024 + 1), originalName: "资料.md", maintainerId: "teacher" })).rejects.toMatchObject({ code: "TEXTBOOK_FILE_SIZE_INVALID", status: 413 });
    expect(mocks.findRevision).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("removes its own source asset if persistence fails", async () => {
    mocks.createBook.mockRejectedValue(new Error("database unavailable"));
    await expect(createTextbookFromUpload({ bytes: Buffer.from("# 标题\n\n正文"), originalName: "资料.md", maintainerId: "teacher" })).rejects.toThrow("database unavailable");
    expect(mocks.unlink).toHaveBeenCalledWith(mocks.write.mock.calls[0][0]);
  });
});
