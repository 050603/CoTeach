import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), own: vi.fn(), roster: vi.fn(), detail: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/auth/request-guards", async original => ({
  ...await original<typeof import("@/lib/auth/request-guards")>(), authenticateRequest: mocks.auth,
}));
vi.mock("@/lib/evaluation/project-grade-service", async original => ({
  ...await original<typeof import("@/lib/evaluation/project-grade-service")>(),
  getOwnProjectGrade: mocks.own, getProjectGradeRoster: mocks.roster, getProjectGradeDetail: mocks.detail, saveProjectGrade: mocks.save,
}));
import { PlatformError } from "@/lib/platform/platform-error";
import { GET, POST } from "./route";

const url = "http://localhost/api/platform/classroom-instances/run/project-grades";
const ctx = { params: Promise.resolve({ instanceId: "run" }) };
const teacher = { sub: "t", role: "teacher" };
const student = { sub: "s", role: "student" };
const grade = { participationId: "p", artifactVersionId: "v", version: 0, score: 0, processScore: null };
function post(body: unknown, origin = "http://localhost") {
  return new Request(url, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ claims: teacher });
  mocks.own.mockResolvedValue({ grade: null });
  mocks.roster.mockResolvedValue({ participants: [] });
  mocks.detail.mockResolvedValue({ artifacts: [] });
  mocks.save.mockResolvedValue({ grade: { score: 0 } });
});

describe("per-student project grading", () => {
  it("routes student sessions to their personal publication and rejects a caller-selected participation", async () => {
    mocks.auth.mockResolvedValue({ claims: student });
    const response = await GET(new Request(url), ctx);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ grade: null });
    expect(mocks.own).toHaveBeenCalledWith(student, "run");
    expect((await GET(new Request(url + "?participationId=someone"), ctx)).status).toBe(403);
    expect(mocks.roster).not.toHaveBeenCalled();
    expect(mocks.detail).not.toHaveBeenCalled();
  });
  it("keeps the roster read separate from a single participant's submitted content", async () => {
    await GET(new Request(url), ctx);
    expect(mocks.roster).toHaveBeenCalledWith(teacher, "run");
    expect(mocks.detail).not.toHaveBeenCalled();
    await GET(new Request(url + "?participationId=p"), ctx);
    expect(mocks.detail).toHaveBeenCalledWith(teacher, "run", "p");
  });
  it("allows zero and an optional comment and process score", async () => {
    expect((await POST(post(grade), ctx)).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(teacher, "run", grade);
    expect((await POST(post({ ...grade, processScore: 0, comment: "已核对报告" }), ctx)).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(teacher, "run", { ...grade, processScore: 0, comment: "已核对报告" });
  });
  it.each([{ score: null }, { score: 100.1 }, { processScore: -1 }, { artifactVersionId: "" }, { version: -1 }, { targetStudent: "other" }])("validates the grading command", async patch => {
    expect((await POST(post({ ...grade, ...patch }), ctx)).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("enforces same-origin saves and reports optimistic concurrency conflicts", async () => {
    expect((await POST(post(grade, "https://another.example"), ctx)).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockRejectedValue(new PlatformError("GRADE_CONFLICT", "成绩已变化", 409));
    expect((await POST(post(grade), ctx)).status).toBe(409);
  });
});
