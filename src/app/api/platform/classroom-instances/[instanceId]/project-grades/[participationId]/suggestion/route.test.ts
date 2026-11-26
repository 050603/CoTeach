// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), origin: vi.fn(), suggest: vi.fn() }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth, requireSameOrigin: mocks.origin }));
vi.mock("@/lib/evaluation/project-grade-suggestion", () => ({ suggestProjectGrade: mocks.suggest }));
import { POST } from "./route";
const context = { params: Promise.resolve({ instanceId: "instance", participationId: "member" }) };
const request = (body: unknown) => new Request("http://localhost/api/suggestion", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => vi.resetAllMocks());

it("requires a same-origin teacher request with exactly one artifact version", async () => {
  mocks.origin.mockReturnValueOnce(new Response(null, { status: 403 }));
  expect((await POST(request({ artifactVersionId: "v" }), context)).status).toBe(403);
  expect(mocks.auth).not.toHaveBeenCalled();
  mocks.auth.mockResolvedValueOnce({ claims: { role: "student" } }).mockResolvedValue({ claims: { role: "teacher" } });
  expect((await POST(request({ artifactVersionId: "v" }), context)).status).toBe(403);
  expect((await POST(request({ artifactVersionId: "v", content: "other student's work" }), context)).status).toBe(400);
  expect(mocks.suggest).not.toHaveBeenCalled();
  mocks.suggest.mockResolvedValue({ score: null });
  const ok = await POST(request({ artifactVersionId: "v" }), context);
  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.suggest).toHaveBeenCalledWith({ role: "teacher" }, "instance", "member", "v");
});
