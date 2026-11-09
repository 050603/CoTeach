import { beforeEach, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";
import { PlatformError } from "@/lib/platform/repository";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), summary: vi.fn(), toggle: vi.fn(), enter: vi.fn() }));
vi.mock("@/lib/auth/request-guards", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/auth/request-guards")>(), authenticateRequest: mocks.auth }));
vi.mock("@/lib/courses/early-project-access-service", () => ({ getEarlyProjectAccessSummary: mocks.summary, setEarlyProjectAccess: mocks.toggle, enterProjectEarly: mocks.enter }));
import { GET, POST } from "./route";
import { POST as enter } from "./enter/route";
const teacher: AuthClaims = { sub: "teacher", role: "teacher", sv: 1, username: "teacher", displayName: "教师" };
const student: AuthClaims = { sub: "student", role: "student", sv: 1, studentName: "学生" };
const context = { params: Promise.resolve({ courseId: "course" }) };
const access = { enabled: true, windowId: "window" };
function request(body: unknown, origin = "http://localhost:3000") {
  return new Request("http://localhost:3000/api/courses/course/early-project-access", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks(); mocks.auth.mockResolvedValue({ claims: teacher });
  mocks.summary.mockResolvedValue({ access, students: [], eligibleCount: 0, enteredCount: 0 });
  mocks.toggle.mockResolvedValue({ access }); mocks.enter.mockResolvedValue({ access, entry: { windowId: "window" } });
});
it("authenticates the teacher cookie for private summary and settings", async () => {
  const response = await GET(new Request("http://localhost:3000/api/courses/course/early-project-access"), context);
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "teacher");
  expect(await (await POST(request({ enabled: true }), context)).json()).toEqual({ access });
  expect(mocks.toggle).toHaveBeenCalledWith("course", teacher, true);
});
it.each([POST, enter])("requires same-origin mutations before authentication", async handler => {
  expect((await handler(request({ enabled: true, windowId: "window" }, "https://foreign.example"), context)).status).toBe(403);
  expect(mocks.auth).not.toHaveBeenCalled(); expect(mocks.toggle).not.toHaveBeenCalled(); expect(mocks.enter).not.toHaveBeenCalled();
});
it("requires a student cookie and only a current window for admission", async () => {
  mocks.auth.mockResolvedValue({ claims: student });
  expect((await enter(request({ windowId: "window" }), context)).status).toBe(200);
  expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "student");
  expect(mocks.enter).toHaveBeenCalledWith("course", student, "window");
  for (const input of [{}, { windowId: "" }, { windowId: "window", studentId: "forged" }, { windowId: "window", entry: {} }]) {
    expect((await enter(request(input), context)).status).toBe(400);
  }
  expect(mocks.enter).toHaveBeenCalledOnce();
});
it("rejects role substitution and settings payloads that include protected fields", async () => {
  mocks.auth.mockResolvedValue({ claims: student });
  expect((await GET(new Request("http://localhost:3000"), context)).status).toBe(403);
  expect((await POST(request({ enabled: true }), context)).status).toBe(403);
  mocks.auth.mockResolvedValue({ claims: teacher });
  expect((await enter(request({ windowId: "window" }), context)).status).toBe(403);
  expect((await POST(request({ enabled: true, lockedAt: "forged" }), context)).status).toBe(400);
  expect(mocks.toggle).not.toHaveBeenCalled(); expect(mocks.enter).not.toHaveBeenCalled();
});
it("returns the server's window conflict so the caller can refresh without an optimistic entry", async () => {
  mocks.auth.mockResolvedValue({ claims: student });
  mocks.enter.mockRejectedValue(new PlatformError("EARLY_PROJECT_WINDOW_CHANGED", "请刷新", 409));
  const response = await enter(request({ windowId: "old" }), context);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ code: "EARLY_PROJECT_WINDOW_CHANGED", message: "请刷新" });
});
