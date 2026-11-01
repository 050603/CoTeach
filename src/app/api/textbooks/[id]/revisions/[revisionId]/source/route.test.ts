// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), revision: vi.fn(), directory: "" }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth }));
vi.mock("@/lib/db/client", () => ({ prisma: { textbookRevision: { findFirst: mocks.revision } } }));
vi.mock("@/lib/textbook/service", () => ({ textbookDataDir: () => mocks.directory }));
vi.mock("@/lib/textbook/revision-http", async () => {
  const { z } = await import("zod");
  return { RevisionParamsSchema: z.object({ id: z.string().uuid(), revisionId: z.string().uuid() }) };
});
import { GET, HEAD } from "./route";

const id = "20000000-0000-4000-8000-000000000001";
const revisionId = "20000000-0000-4000-8000-000000000002";
const original = Buffer.from("%PDF-1.7\nshared textbook source\n%%EOF");
const file = { id: "original-asset", storageKey: "textbook.pdf", deletedAt: null, size: BigInt(original.length),
  mimeType: "application/pdf", sha256: "verified-sha", originalName: "共享教材.pdf", uploadedById: "owner-teacher" };
function invoke(headers: HeadersInit = {}, method = "GET", bookId = id, versionId = revisionId) {
  const request = new Request(`http://localhost/api/textbooks/${bookId}/revisions/${versionId}/source`, { method, headers });
  return (method === "HEAD" ? HEAD : GET)(request, { params: Promise.resolve({ id: bookId, revisionId: versionId }) });
}

describe("permission-protected textbook original streaming", () => {
  beforeAll(async () => {
    mocks.directory = await mkdtemp(path.join(tmpdir(), "textbook-source-test-"));
    await writeFile(path.join(mocks.directory, file.storageKey), original);
  });
  afterAll(async () => { await rm(mocks.directory, { recursive: true, force: true }); });
  beforeEach(() => {
    vi.resetAllMocks();
    // The library is shared between teachers; reading does not require ownership.
    mocks.auth.mockResolvedValue({ claims: { sub: "other-teacher", role: "teacher" } });
    mocks.revision.mockResolvedValue({ id: revisionId, textbookId: id, fileAsset: file });
  });

  it("streams the original bytes to another authenticated teacher with safe preview headers", async () => {
    const response = await invoke();
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(original);
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "teacher");
    expect(mocks.revision).toHaveBeenCalledWith({ where: { id: revisionId, textbookId: id }, include: { fileAsset: true } });
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response.headers.get("Content-Length")).toBe(String(original.length));
    expect(response.headers.get("Content-Disposition")).toContain(encodeURIComponent(file.originalName));
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(response.headers.get("Cache-Control")).toContain("private");
  });

  it.each<[string, number, number]>([
    ["bytes=0-8", 0, 8], ["bytes=10-", 10, original.length - 1],
    ["bytes=-5", original.length - 5, original.length - 1],
    ["bytes=2-9999", 2, original.length - 1],
  ])("returns exactly the requested stream range (%s)", async (range, start, end) => {
    const response = await invoke({ Range: range });
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe(`bytes ${start}-${end}/${original.length}`);
    expect(response.headers.get("Content-Length")).toBe(String(end - start + 1));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(original.subarray(start, end + 1));
  });

  it("supports HEAD and conditional reads without returning file bytes", async () => {
    const head = await invoke({ Range: "bytes=2-5" }, "HEAD");
    expect(head.status).toBe(206);
    expect(head.headers.get("Content-Length")).toBe("4");
    expect(await head.text()).toBe("");
    const conditional = await invoke({ "If-None-Match": '"verified-sha"' });
    expect(conditional.status).toBe(304);
    expect(await conditional.text()).toBe("");
  });

  it.each(["bytes=999-", "bytes=8-2", "bytes=0-2,5-8", "bytes=-0", "nonsense"])
    ("rejects an invalid or unsatisfiable range (%s)", async range => {
      const response = await invoke({ Range: range });
      expect(response.status).toBe(416);
      expect(response.headers.get("Content-Range")).toBe(`bytes */${original.length}`);
      expect(await response.text()).toBe("");
    });

  it("preserves 401 authentication and rejects invalid revision identifiers before querying", async () => {
    mocks.auth.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
    expect((await invoke()).status).toBe(401);
    expect((await invoke({}, "GET", "invalid")).status).toBe(404);
    expect((await invoke({}, "GET", id, "invalid")).status).toBe(404);
    expect(mocks.revision).not.toHaveBeenCalled();
  });

  it.each([
    null, { fileAsset: null }, { fileAsset: { ...file, deletedAt: new Date() } },
    { fileAsset: { ...file, storageKey: "../textbook.pdf" } },
    { fileAsset: { ...file, storageKey: "missing.pdf" } },
    { fileAsset: { ...file, size: file.size + BigInt(1) } },
  ])("does not expose missing, deleted or mismatched source assets [case %#]", async revision => {
    mocks.revision.mockResolvedValue(revision);
    expect((await invoke()).status).toBe(404);
  });
});
