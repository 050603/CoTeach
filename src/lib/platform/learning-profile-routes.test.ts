import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), profile: vi.fn() }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.authenticate }));
vi.mock("@/lib/platform/learning-profile", () => ({ getLearningProfile: mocks.profile }));
import { GET as teacherGet } from "@/app/api/platform/offerings/[offeringId]/students/[enrollmentId]/learning-profile/route";
import { GET as studentGet } from "@/app/api/platform/offerings/[offeringId]/me/learning-profile/route";
import { PlatformError } from "./repository";

beforeEach(() => { vi.clearAllMocks(); mocks.authenticate.mockResolvedValue({ claims: { sub: "user", role: "student", sv: 1 } }); mocks.profile.mockResolvedValue({ view: "summary", classrooms: [] }); });
describe.each([
  { name: "teacher", get: (request: Request) => teacherGet(request, { params: Promise.resolve({ offeringId: "offering", enrollmentId: "enrollment" }) }), target: "enrollment" },
  { name: "student", get: (request: Request) => studentGet(request, { params: Promise.resolve({ offeringId: "offering" }) }), target: null },
])("$name learning profile endpoint", ({ name, get, target }) => {
  it("authenticates its role and returns an uncached role projection", async () => {
    const response = await get(new Request("http://localhost/api/profile"));
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.authenticate).toHaveBeenCalledWith(expect.any(Request), name);
    expect(mocks.profile).toHaveBeenCalledWith(expect.objectContaining({ sub: "user" }), "offering", target, { view: "summary", instanceId: undefined, cursor: undefined });
  });
  it("passes the classroom filter and timeline cursor without accepting another student id", async () => {
    await get(new Request("http://localhost/api/profile?view=timeline&instanceId=run-1&cursor=cursor&studentId=someone-else&enrollmentId=other"));
    expect(mocks.profile).toHaveBeenCalledWith(expect.anything(), "offering", target, { view: "timeline", instanceId: "run-1", cursor: "cursor" });
  });
  it("returns authentication failures without reading the profile", async () => {
    mocks.authenticate.mockResolvedValue({ response: Response.json({ code: "UNAUTHORIZED" }, { status: 401 }) });
    expect((await get(new Request("http://localhost/api/profile"))).status).toBe(401); expect(mocks.profile).not.toHaveBeenCalled();
  });
  it("rejects unknown views before reading evidence", async () => {
    expect((await get(new Request("http://localhost/api/profile?view=private"))).status).toBe(400); expect(mocks.profile).not.toHaveBeenCalled();
  });
  it("preserves explicit permission and missing-target errors", async () => {
    mocks.profile.mockRejectedValue(new PlatformError("FORBIDDEN", "无权查看", 403));
    const response = await get(new Request("http://localhost/api/profile")); expect(response.status).toBe(403); expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
  });
  it("does not expose unexpected server error details", async () => {
    mocks.profile.mockRejectedValue(new Error("private database address"));
    const response = await get(new Request("http://localhost/api/profile")); expect(response.status).toBe(503); expect(JSON.stringify(await response.json())).not.toContain("private database");
  });
});
