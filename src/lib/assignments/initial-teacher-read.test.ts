// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialTeacherRead } from "./initial-teacher-read";

const { authenticate, headers } = vi.hoisted(() => ({ authenticate: vi.fn(), headers: vi.fn() }));
vi.mock("next/headers", () => ({ headers }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: authenticate }));

const claims = { sub: "teacher-1", role: "teacher" };
beforeEach(() => {
  vi.resetAllMocks();
  headers.mockResolvedValue(new Headers({ cookie: "session=opaque" }));
  authenticate.mockResolvedValue({ claims });
});
afterEach(() => { vi.useRealTimers(); });

describe("assignment server reads", () => {
  it("validates the current teacher session before reading private data", async () => {
    const load = vi.fn().mockResolvedValue("board");
    expect(await initialTeacherRead(load)).toBe("board");
    expect(authenticate).toHaveBeenCalledWith(expect.any(Request), "teacher");
    expect(authenticate.mock.calls[0][0].headers.get("cookie")).toBe("session=opaque");
    expect(load).toHaveBeenCalledWith(claims);
  });

  it("skips speculative reads and never queries the roster after a rejected session", async () => {
    const load = vi.fn();
    headers.mockResolvedValueOnce(new Headers({ "next-router-prefetch": "1" }));
    expect(await initialTeacherRead(load)).toBeUndefined();
    expect(authenticate).not.toHaveBeenCalled();
    authenticate.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
    expect(await initialTeacherRead(load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("falls back to the API after a read error or slow session check and ignores late authentication", async () => {
    vi.useFakeTimers();
    expect(await initialTeacherRead(vi.fn().mockRejectedValue(new Error("unavailable")))).toBeUndefined();
    const load = vi.fn();
    authenticate.mockImplementationOnce(() => new Promise(resolve => { setTimeout(() => resolve({ claims }), 6_000); }));
    const pending = initialTeacherRead(load);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).not.toHaveBeenCalled();
  });
});
