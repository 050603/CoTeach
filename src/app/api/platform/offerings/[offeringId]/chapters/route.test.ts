// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformError } from "@/lib/platform/platform-error";
import { PATCH, POST } from "./route";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), csrf: vi.fn(), move: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth, requireSameOrigin: mocks.csrf }));
vi.mock("@/lib/platform/repository", async () => ({
  ...await import("@/lib/platform/platform-error"), moveDirectoryItem: mocks.move, createChapter: mocks.create,
}));

const context = { params: Promise.resolve({ offeringId: "course" }) };
const claims = { role: "teacher", sub: "teacher" };
const chapter = { kind: "chapter", id: "a", version: 2, beforeId: null };
const activity = { ...chapter, kind: "activity", fromChapterId: "b", toChapterId: "c", sourceBeforeId: null, beforeId: "d" };
const request = (data: unknown, method = "PATCH") =>
  new Request("https://app.test/api/platform/offerings/course/chapters", { method, body: JSON.stringify(data) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ claims });
});

describe("teacher directory edits", () => {
  it("requires same-origin authenticated teachers", async () => {
    mocks.csrf.mockReturnValueOnce(new Response(null, { status: 403 }));
    expect((await PATCH(request(chapter), context)).status).toBe(403);
    expect(mocks.auth).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
    expect((await PATCH(request(chapter), context)).status).toBe(401);
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "teacher");
    expect(mocks.move).not.toHaveBeenCalled();
  });

  it("forwards relative chapter insertion and rejects conflicting coordinates", async () => {
    const data = { title: "新章节", beforeId: "b" };
    expect((await POST(request(data, "POST"), context)).status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith(claims, "course", data);
    expect((await POST(request({ ...data, position: 1 }, "POST"), context)).status).toBe(400);
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it.each([chapter, activity])("moves a $kind relative to a sibling or to the end", async data => {
    const response = await PATCH(request(data), context);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.move).toHaveBeenCalledWith(claims, "course", data);
  });

  it("rejects incomplete or self-referential moves and preserves conflict details", async () => {
    for (const data of [{ ...chapter, beforeId: "a" }, { ...chapter, version: undefined },
      { ...activity, sourceBeforeId: undefined }, { ...activity, toChapterId: undefined }, { ...activity, beforeId: undefined }]) {
      expect((await PATCH(request(data), context)).status).toBe(400);
    }
    expect(mocks.move).not.toHaveBeenCalled();
    mocks.move.mockRejectedValueOnce(new PlatformError("VERSION_CONFLICT", "目录已变更", 409));
    const response = await PATCH(request(chapter), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "VERSION_CONFLICT", message: "目录已变更" });
  });
});
