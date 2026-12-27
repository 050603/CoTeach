// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showcasePreviewTaskId } from "./presentation-preview";
import { processShowcasePreview } from "./presentation-preview-worker";

const mocks = vi.hoisted(() => ({ query: vi.fn(), find: vi.fn(), save: vi.fn(), publish: vi.fn(), convert: vi.fn() }));
vi.mock("@/lib/db/client", () => {
  const tx = { aiTask: { updateMany: mocks.save }, fileAsset: { findFirst: mocks.find, create: mocks.publish } };
  return { prisma: { ...tx, $queryRaw: mocks.query, $transaction: (fn: (arg: typeof tx) => Promise<void>) => fn(tx) } };
});
vi.mock("@/lib/uploads/presentation-converter", () => ({ convertPresentationToPdf: mocks.convert }));
let root: string;
const job = { id: showcasePreviewTaskId("version"), createdById: "user", offeringId: "class",
  startedAt: new Date(), input: { courseId: "course", versionId: "version" } };
const source = { id: "original", storageKey: "source.pptx", size: BigInt(6), originalName: "slides.pptx" };
beforeEach(async () => {
  vi.resetAllMocks();
  root = await mkdtemp(path.join(tmpdir(), "showcase-preview-"));
  vi.stubEnv("UPLOAD_DIR", root);
  await writeFile(path.join(root, source.storageKey), "source");
  mocks.query.mockResolvedValue([job]);
  mocks.find.mockResolvedValue(source);
  mocks.save.mockResolvedValue({ count: 1 });
  mocks.convert.mockImplementation(async ({ targetPath }) => {
    await writeFile(targetPath, "pdf");
    return { size: 3, imagePages: 2 };
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
it("publishes only a derived PDF for the exact submitted version under the conversion lease", async () => {
  await processShowcasePreview(new AbortController().signal);
  expect(mocks.query.mock.calls[0][0].join("?")).toContain("FOR UPDATE SKIP LOCKED");
  expect(mocks.find.mock.calls[0][0].where).toMatchObject({ uploadedById: "user", offeringId: "class",
    artifactVersions: { some: { id: "version", status: "SUBMITTED", artifact: { participation: { instanceId: "course" } } } } });
  expect(mocks.convert).toHaveBeenCalledWith(expect.objectContaining({ assignment: true, sourcePath: path.join(root, source.storageKey) }));
  expect(mocks.save.mock.calls[0][0]).toMatchObject({ where: { id: job.id, status: "RUNNING", startedAt: job.startedAt }, data: { status: "COMPLETED" } });
  expect(mocks.publish.mock.calls[0][0].data).toMatchObject({ assetRole: "SHOWCASE_PREVIEW", sourceAssetId: source.id,
    backupPolicy: "REGENERATE", uploadedById: "user", offeringId: "class", regenerationRecipe: { imagePages: 2 } });
  expect(await readFile(path.join(root, source.storageKey), "utf8")).toBe("source");
});
it("does not publish after losing the lease", async () => {
  mocks.save.mockResolvedValue({ count: 0 });
  await processShowcasePreview(new AbortController().signal);
  expect(mocks.publish).not.toHaveBeenCalled();
});
it("refuses a changed source before conversion and leaves the original intact", async () => {
  mocks.find.mockResolvedValue({ ...source, sha256: "different" });
  await processShowcasePreview(new AbortController().signal);
  expect(mocks.convert).not.toHaveBeenCalled();
  expect(mocks.publish).not.toHaveBeenCalled();
  expect(mocks.save.mock.calls[0][0].data.status).toBe("FAILED");
  expect(await readFile(path.join(root, source.storageKey), "utf8")).toBe("source");
});
it("requeues an interrupted conversion instead of publishing a partial PDF", async () => {
  const controller = new AbortController();
  mocks.convert.mockImplementation(async () => { controller.abort(); throw new Error("shutdown"); });
  await processShowcasePreview(controller.signal);
  expect(mocks.save.mock.calls[0][0].data.status).toBe("PENDING");
  expect(mocks.publish).not.toHaveBeenCalled();
});
