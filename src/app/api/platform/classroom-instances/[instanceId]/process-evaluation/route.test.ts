import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth, requireSameOrigin: () => null }));
vi.mock("@/lib/evaluation/process-service", () => ({ getProcessEvaluation: mocks.read, enqueueProcessEvaluation: mocks.enqueue, requireProcessTeacher: vi.fn() }));

import { GET } from "./route";
const claims = { role: "teacher", sub: "teacher" };
const context = { params: Promise.resolve({ instanceId: "instance" }) };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ claims });
  mocks.read.mockResolvedValue({ reports: [], participants: [], jobs: [] });
});

describe("process evaluation read scope", () => {
  it("allows status polling without reading evidence and keeps the selected participation", async () => {
    const response = await GET(new Request("http://localhost/api/process?participationId=student-participation&includeReports=false"), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.read).toHaveBeenCalledWith(claims, "instance", "student-participation", { includeReports: false });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
  it("preserves the historical full-report response by default", async () => {
    await GET(new Request("http://localhost/api/process"), context);
    expect(mocks.read).toHaveBeenCalledWith(claims, "instance", undefined, { includeReports: true });
  });
  it("rejects invalid options and unauthorized reads before accessing reports", async () => {
    expect((await GET(new Request("http://localhost/api/process?includeReports=invalid"), context)).status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValue({ response: new Response(null, { status: 401 }) });
    expect((await GET(new Request("http://localhost/api/process?includeReports=false"), context)).status).toBe(401);
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
