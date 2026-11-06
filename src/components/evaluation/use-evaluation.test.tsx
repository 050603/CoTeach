import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PblEvaluationSnapshot } from "@/lib/evaluation/pbl-contract";
import { useEvaluation } from "./use-evaluation";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/browser/bounded-fetch", () => ({ boundedFetch: mocks.fetch }));
const snapshot = (stage = "make") => ({ contractVersion: 2, role: "teacher", instanceId: "class", stage } as PblEvaluationSnapshot);

describe("evaluation reads", () => {
  beforeEach(() => { vi.useFakeTimers(); mocks.fetch.mockReset().mockImplementation(async () => Response.json(snapshot())); vi.spyOn(document, "hidden", "get").mockReturnValue(false); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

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
