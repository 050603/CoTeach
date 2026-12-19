// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { processAssignmentPreview } from "./preview-worker";
import { PresentationConversionError } from "@/lib/uploads/presentation-converter";

const mocks = vi.hoisted(() => ({
  claim: vi.fn(), find: vi.fn(), mark: vi.fn(), attach: vi.fn(), create: vi.fn(), replace: vi.fn(), convert: vi.fn(),
}));
vi.mock("@/lib/db/client", () => {
  const db = {
    $queryRaw: mocks.claim,
    assignmentFile: { findFirst: mocks.find, updateMany: mocks.mark, update: mocks.attach },
    fileAsset: { create: mocks.create, update: mocks.replace },
  };
  return { prisma: { ...db, $transaction: async (callback: (tx: typeof db) => unknown) => callback(db) } };
});
vi.mock("@/lib/uploads/derived-recovery", () => ({ sha256File: async () => "hash" }));
vi.mock("@/lib/uploads/presentation-converter", async (original) => ({
  ...await original<typeof import("@/lib/uploads/presentation-converter")>(), convertPresentationToPdf: mocks.convert,
}));

const row = {
  id: "source", offeringId: "class", previewId: null,
  asset: { uploadedById: "author", assetRole: "ASSIGNMENT", offeringId: "class", storageKey: "source.docx", originalName: "作品.docx" },
};
describe("durable assignment previews", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.claim.mockResolvedValue([{ id: row.id }]);
    mocks.find.mockResolvedValue(row);
    mocks.mark.mockResolvedValue({ count: 1 });
    mocks.convert.mockResolvedValue({ size: 1024, mimeType: "application/pdf" });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("claims pending work atomically, bounds abandoned claims and skips a busy queue", async () => {
    mocks.claim.mockResolvedValue([]);
    expect(await processAssignmentPreview(new AbortController().signal)).toBe(false);
    const [query, now, cutoff] = mocks.claim.mock.calls[0];
    expect(query.join(" ")).toContain("FOR UPDATE SKIP LOCKED");
    expect(+now - +cutoff).toBe(600_000);
    expect(mocks.convert).not.toHaveBeenCalled();
  });

  it("stores only the derived PDF as regenerable and leaves source bytes immutable", async () => {
    expect(await processAssignmentPreview(new AbortController().signal)).toBe(true);
    expect(mocks.convert).toHaveBeenCalledWith(expect.objectContaining({ assignment: true, sourcePath: expect.stringMatching(/source\.docx$/) }));
    expect(mocks.mark.mock.calls[0][0].where).toEqual({ id: row.id, startedAt: mocks.claim.mock.calls[0][1], status: "pending" });
    const { data } = mocks.create.mock.calls[0][0];
    expect(data).toMatchObject({ assetRole: "ASSIGNMENT_PREVIEW", backupPolicy: "REGENERATE", originalName: "作品.pdf",
      sourceAssetId: row.id, sha256: "hash", regenerationRecipe: { operation: "assignment-office-to-pdf" } });
    expect(mocks.attach).toHaveBeenCalledWith({ where: { id: row.id }, data: { previewId: data.id } });
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("does not publish bytes after another worker has reclaimed the lease", async () => {
    mocks.mark.mockResolvedValue({ count: 0 });
    await processAssignmentPreview(new AbortController().signal);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.attach).not.toHaveBeenCalled();
  });

  it("keeps the existing preview identity when retrying an unavailable preview", async () => {
    mocks.find.mockResolvedValue({ ...row, previewId: "old", asset: { ...row.asset, storageKey: "source.pptx" } });
    mocks.convert.mockResolvedValue({ size: 4096, mimeType: "application/pdf", imagePages: 5 });
    await processAssignmentPreview(new AbortController().signal);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.replace.mock.calls[0][0].data).toMatchObject({
      size: BigInt(4096), regenerationRecipe: { operation: "assignment-office-to-pdf", imagePages: 5 },
    });
    expect(mocks.replace.mock.calls[0][0].where).toEqual({ id: "old", assetRole: "ASSIGNMENT_PREVIEW", sourceAssetId: row.id });
  });

  it("surfaces a retryable error without exposing converter diagnostics", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.convert.mockRejectedValue(new PresentationConversionError("CONVERSION_TIMEOUT", "internal", "sensitive path"));
    await processAssignmentPreview(new AbortController().signal);
    expect(mocks.mark.mock.calls[0][0].data).toEqual({ status: "failed", startedAt: null, error: "预览生成超时，请重试。" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("releases a cancelled claim for the next worker without marking the upload as failed", async () => {
    const abort = new AbortController();
    mocks.convert.mockImplementation(async () => { abort.abort(); throw abort.signal.reason; });
    await processAssignmentPreview(abort.signal);
    expect(mocks.mark.mock.calls[0][0].data).toEqual({ startedAt: null });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
