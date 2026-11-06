import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEvaluationRefresh } from "./use-evaluation-refresh";

describe("shared classroom evaluation clock", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(document, "hidden", "get").mockReturnValue(false); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it("shares one 15-second interval between snapshot and job subscribers and releases it after the last leaves", async () => {
    const clock = vi.spyOn(window, "setInterval");
    const clear = vi.spyOn(window, "clearInterval");
    const snapshot = vi.fn(); const jobs = vi.fn();
    const first = renderHook(() => useEvaluationRefresh("class", "teacher", snapshot));
    const second = renderHook(() => useEvaluationRefresh("class", "teacher", jobs));
    expect(clock).toHaveBeenCalledTimes(1);
    expect(clock).toHaveBeenCalledWith(expect.any(Function), 15_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(snapshot).toHaveBeenCalledTimes(1); expect(jobs).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(snapshot).toHaveBeenCalledTimes(2); expect(jobs).toHaveBeenCalledTimes(2);
    first.unmount(); expect(clear).not.toHaveBeenCalled();
    second.unmount(); expect(clear).toHaveBeenCalledTimes(1);
  });

  it("pauses the clock while hidden and resumes active reads without refreshing historical subscribers", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const active = vi.fn(); const historical = vi.fn();
    renderHook(() => { useEvaluationRefresh("class", "teacher", active); useEvaluationRefresh("class", "teacher", historical, true, false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    hidden.mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(active).toHaveBeenCalledTimes(1); expect(historical).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(active).toHaveBeenCalledTimes(3); expect(historical).toHaveBeenCalledTimes(1);
  });

  it("reads a new student identity immediately while retaining the classroom's single interval", async () => {
    const clock = vi.spyOn(window, "setInterval");
    const owner = vi.fn(); const first = vi.fn(); const next = vi.fn();
    renderHook(() => useEvaluationRefresh("class", "teacher", owner));
    const panel = renderHook(({ identity }) => useEvaluationRefresh("class", "teacher", identity === "p1" ? first : next, true, true, identity), { initialProps: { identity: "p1" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    panel.rerender({ identity: "p2" });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(first).toHaveBeenCalledTimes(1); expect(next).toHaveBeenCalledTimes(1); expect(owner).toHaveBeenCalledTimes(1);
    expect(clock).toHaveBeenCalledTimes(1);
  });

  it("separates classroom and role clocks and creates none for historical-only reads", async () => {
    const clock = vi.spyOn(window, "setInterval");
    const read = vi.fn();
    const history = renderHook(() => useEvaluationRefresh("history", "teacher", read, true, false));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(clock).not.toHaveBeenCalled(); expect(read).toHaveBeenCalledTimes(1); history.unmount();
    renderHook(() => { useEvaluationRefresh("class", "teacher", read); useEvaluationRefresh("class", "student", read); useEvaluationRefresh("other", "teacher", read); });
    expect(clock).toHaveBeenCalledTimes(3);
  });
});
