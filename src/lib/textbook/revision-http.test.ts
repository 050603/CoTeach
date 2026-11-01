// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), origin: vi.fn(), create: vi.fn(), after: vi.fn(), worker: vi.fn() }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth, requireSameOrigin: mocks.origin }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
vi.mock("@/lib/platform/access", () => ({ isActiveAdministrator: vi.fn() }));
vi.mock("./service", () => ({ TEXTBOOK_PARSE_VERSION: "parse-v3", TEXTBOOK_EXTRACTION_VERSION: "extract-v1", record: () => ({}) }));
vi.mock("./worker", () => ({ runTextbookIngestJob: mocks.worker }));
vi.mock("./revisions", async importOriginal => ({ ...await importOriginal<typeof import("./revisions")>(), createTextbookRevision: mocks.create }));
import { submitRevision } from "./revision-http";
import { TextbookError } from "./errors";

const id = "30000000-0000-4000-8000-000000000001";
const revisionId = "30000000-0000-4000-8000-000000000002";
const blockId = "30000000-0000-4000-8000-000000000003";
const context = { params: Promise.resolve({ id, revisionId }) };
function request(body: unknown, headers: HeadersInit = {}) {
  return new Request("http://localhost/api/textbooks/corrections", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
}

describe("textbook correction and re-recognition request contracts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.mockResolvedValue({ claims: { sub: "owner" } });
    mocks.origin.mockReturnValue(null);
    mocks.create.mockResolvedValue({ revisionId: "candidate", job: { id: "job-new", revisionId: "candidate", status: "queued" } });
  });

  it("validates actual correction schema and schedules only the candidate version after responding", async () => {
    const change = { blockId, content: "教师确认正文", reviewStatus: "corrected" };
    const response = await submitRevision(request({ changes: [change] }), context, "corrections");
    expect(response.status).toBe(202);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.create).toHaveBeenCalledWith({ textbookId: id, baseRevisionId: revisionId, userId: "owner",
      corrections: { changes: [change], figures: [] }, pages: undefined });
    expect(mocks.worker).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0]![0]();
    expect(mocks.worker).toHaveBeenCalledWith("candidate");
  });

  it("passes selected recognition pages without accepting correction payloads", async () => {
    const response = await submitRevision(request({ pages: [1, 600] }), context, "recognize");
    expect(response.status).toBe(202);
    expect(mocks.create).toHaveBeenCalledWith({ textbookId: id, baseRevisionId: revisionId, userId: "owner", corrections: undefined, pages: [1, 600] });
    expect((await submitRevision(request({ pages: [1], changes: [] }), context, "recognize")).status).toBe(400);
  });

  it.each([[], [0], [601], [1.5], ["1"]].map(pages => ({ pages })))("rejects invalid selected page input (%j)", async ({ pages }) => {
    expect((await submitRevision(request({ pages }), context, "recognize")).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("rejects empty corrections, malformed ids and unrecognized fields", async () => {
    for (const body of [{ changes: [] }, { changes: [{ blockId: "invalid", reviewStatus: "corrected" }] },
      { changes: [{ blockId, reviewStatus: "corrected", injected: true }] }]) {
      expect((await submitRevision(request(body), context, "corrections")).status).toBe(400);
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("preserves same-origin and teacher authentication responses before mutation", async () => {
    mocks.origin.mockReturnValueOnce(new Response(null, { status: 403 }));
    expect((await submitRevision(request({ pages: [1] }), context, "recognize")).status).toBe(403);
    expect(mocks.auth).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
    expect((await submitRevision(request({ pages: [1] }), context, "recognize")).status).toBe(401);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects invalid URL ids and both declared and actual oversized bodies", async () => {
    expect((await submitRevision(request({ pages: [1] }), { params: Promise.resolve({ id: "invalid", revisionId }) }, "recognize")).status).toBe(404);
    expect((await submitRevision(request({ pages: [1] }, { "Content-Length": "5000001" }), context, "recognize")).status).toBe(413);
    const oversized = new Request("http://localhost", { method: "POST", body: " ".repeat(5_000_001) });
    expect((await submitRevision(oversized, context, "recognize")).status).toBe(413);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each<[number, string]>([[403, "TEXTBOOK_FORBIDDEN"], [409, "TEXTBOOK_VERSION_CONFLICT"]])
    ("preserves maintenance authorization and concurrent revision errors (%s)", async (status, code) => {
      mocks.create.mockRejectedValue(new TextbookError(code, "校对未保存", status));
      const response = await submitRevision(request({ pages: [1] }), context, "recognize");
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ code, message: "校对未保存" });
      expect(mocks.after).not.toHaveBeenCalled();
    });

  it("reports invalid JSON as a request error", async () => {
    const malformed = new Request("http://localhost", { method: "POST", body: "{" });
    expect((await submitRevision(malformed, context, "corrections")).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
