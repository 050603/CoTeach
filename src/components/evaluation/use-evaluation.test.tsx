import { webcrypto } from "node:crypto";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRequestedAuthRole, readAuthFromRequest, signStudentToken, signTeacherToken } from "@/lib/auth/session";
import { emptyPblAnswers, type PblEvaluationSnapshot } from "@/lib/evaluation/pbl-contract";
import { useEvaluation } from "./use-evaluation";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/browser/bounded-fetch", () => ({ boundedFetch: mocks.fetch }));
const snapshot = (stage = "make") => ({ contractVersion: 2, role: "teacher", instanceId: "class", stage } as PblEvaluationSnapshot);

describe("evaluation reads", () => {
  beforeEach(() => { vi.useFakeTimers(); mocks.fetch.mockReset().mockImplementation(async () => Response.json(snapshot())); vi.spyOn(document, "hidden", "get").mockReturnValue(false); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it.each(["student", "teacher"] as const)("selects the %s session for reads and saves when both roles are signed in", async role => {
    vi.stubEnv("JWT_SECRET", "evaluation-test-only-session-key-for-two-roles");
    // Align jsdom with the Node TextEncoder realm used by the session signer.
    vi.stubGlobal("Uint8Array", new TextEncoder().encode().constructor);
    // Campus HTTP browsers expose getRandomValues but may lack randomUUID.
    vi.stubGlobal("crypto", { subtle: webcrypto.subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
    const sessions = await Promise.all([
      signTeacherToken({ teacherId: "teacher-1", username: "teacher", displayName: "Teacher", sessionVersion: 1 }),
      signStudentToken({ userId: "student-1", studentName: "Student", sessionVersion: 1 }),
    ]);
    const cookie = sessions.map(session => `${session.cookieName}=${session.token}`).join("; ");
    mocks.fetch.mockImplementation(async () => Response.json({ ...snapshot(), role }));
    const { result } = renderHook(() => useEvaluation("class", true, role, { polling: false }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => {
      await result.current.command({ action: "save", source: role === "student" ? "self" : "teacher",
        participationId: "p1", version: 0, answers: emptyPblAnswers([]) });
    });
    expect(mocks.fetch.mock.calls.map(([, init]) => init.method ?? "GET")).toEqual(["GET", "POST"]);
    for (const [path, init] of mocks.fetch.mock.calls) {
      const request = new Request(new URL(path, "https://example.test"), init);
      request.headers.set("cookie", cookie);
      expect(getRequestedAuthRole(request)).toBe(role);
      expect(await readAuthFromRequest(request, getRequestedAuthRole(request))).toMatchObject({ role, sub: `${role}-1` });
    }
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body).idempotencyKey).toMatch(/^[\da-f-]{36}$/);
  });

  it("allows an injected owner to disable interval polling while keeping explicit refresh", async () => {
    const { result } = renderHook(() => useEvaluation("class", true, "teacher", { polling: false }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.refresh(); });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("pauses hidden reads, resumes on visibility and stops when the containing view is inactive", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { result, rerender } = renderHook(({ active }) => useEvaluation("class", active), { initialProps: { active: true } });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.fetch).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(result.current.snapshot?.stage).toBe("make");
    rerender({ active: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); document.dispatchEvent(new Event("visibilitychange")); });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(result.current.snapshot?.stage).toBe("make");
  });

  it("does not let a delayed background read replace the successful mutation snapshot", async () => {
    let finishRead: (response: Response) => void = () => undefined;
    mocks.fetch.mockImplementation(async (_url: string, init: RequestInit) => init.method === "POST" ? Response.json(snapshot("reflection")) : new Promise<Response>(resolve => { finishRead = resolve; }));
    const { result } = renderHook(() => useEvaluation("class"));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await result.current.command({ action: "publish", participationIds: ["p1"], includeTeacher: false, includeProcess: true }); });
    await act(async () => finishRead(Response.json(snapshot("make"))));
    expect(result.current.snapshot?.stage).toBe("reflection");
  });
});
