import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVisibilityPolling } from "./use-visibility-polling";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
function visibility(value: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  document.dispatchEvent(new Event("visibilitychange"));
}
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("visible status polling", () => {
  it("reports an offline first mount without a request and recovers on the online event", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const request = vi.fn().mockResolvedValue("saved progress");
    const onData = vi.fn();
    const { result } = renderHook(() => useVisibilityPolling({ scopeKey: "course", intervalMs: false, request, onData }));
    await tick();
    expect(result.current.error).toBe("网络已离线，联网后将自动同步");
    expect(result.current.syncing).toBe(false);
    expect(result.current.lastSyncedAt).toBeNull();
    expect(request).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenCalledWith("saved progress");
    expect(result.current.error).toBeUndefined();
  });

  it("coalesces focus and explicit refresh while a read is pending and schedules from completion", async () => {
    const first = deferred<number>();
    const request = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(2);
    const onData = vi.fn();
    const { result } = renderHook(() => useVisibilityPolling({ scopeKey: "course", intervalMs: 2_000, request, onData }));
    await tick();
    act(() => { window.dispatchEvent(new Event("focus")); void result.current.refresh(); });
    await tick(8_000);
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve(1); });
    expect(onData).toHaveBeenCalledWith(1);
    await tick(1_999);
    expect(request).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("aborts hidden reads, ignores their late responses, and catches up on visibility and online", async () => {
    const stale = deferred<number>();
    const request = vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValue(2);
    const onData = vi.fn();
    renderHook(() => useVisibilityPolling({ scopeKey: "course", intervalMs: 2_000, request, onData }));
    await tick();
    const signal = request.mock.calls[0][0] as AbortSignal;
    act(() => visibility("hidden"));
    expect(signal.aborted).toBe(true);
    await tick(10_000);
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => { visibility("visible"); });
    expect(onData).toHaveBeenCalledWith(2);
    await act(async () => stale.resolve(1));
    expect(onData).not.toHaveBeenCalledWith(1);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("fences responses across course changes and cancels the current read on unmount", async () => {
    const old = deferred<string>();
    const next = deferred<string>();
    const request = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const onData = vi.fn();
    const { rerender, unmount } = renderHook(({ scopeKey }) => useVisibilityPolling({ scopeKey, intervalMs: 2_000, request, onData }), { initialProps: { scopeKey: "old" } });
    await tick();
    rerender({ scopeKey: "new" });
    expect(request.mock.calls[0][0].aborted).toBe(true);
    await tick();
    await act(async () => old.resolve("old result"));
    expect(onData).not.toHaveBeenCalled();
    unmount();
    expect(request.mock.calls[1][0].aborted).toBe(true);
    await act(async () => next.resolve("after unmount"));
    expect(onData).not.toHaveBeenCalled();
  });

  it("keeps the last successful timestamp on connection loss and retries reads without restarting a task", async () => {
    const request = vi.fn().mockResolvedValueOnce("saved draft").mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue("current progress");
    const onData = vi.fn();
    const { result } = renderHook(() => useVisibilityPolling({ scopeKey: "course", intervalMs: 2_000, request, onData }));
    await tick();
    const last = result.current.lastSyncedAt;
    await tick(2_000);
    expect(result.current.error).toBe("offline");
    expect(result.current.lastSyncedAt).toBe(last);
    expect(onData).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).toBeUndefined();
    expect(onData).toHaveBeenLastCalledWith("current progress");
  });

  it("pauses reads during a mutation and rejects a superseded poll before accepting its acknowledgement", async () => {
    const stale = deferred<number>();
    const request = vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValue(3);
    const onData = vi.fn();
    const { result, rerender } = renderHook(({ paused }) => useVisibilityPolling({ scopeKey: "course", paused, intervalMs: 2_000, request, onData }), { initialProps: { paused: false } });
    await tick();
    act(() => result.current.invalidate());
    rerender({ paused: true });
    await act(async () => stale.resolve(1));
    await tick(10_000);
    expect(onData).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    rerender({ paused: false });
    await tick(2_000);
    expect(onData).toHaveBeenCalledWith(3);
  });

  it("stops successful terminal polling but retains retries for an unread initial state", async () => {
    const request = vi.fn().mockRejectedValueOnce(new TypeError("unavailable")).mockResolvedValue("terminal");
    const { result } = renderHook(() => useVisibilityPolling({ scopeKey: "course", intervalMs: false, request, onData: vi.fn() }));
    await tick();
    expect(result.current.error).toBe("unavailable");
    await tick(2_500);
    await tick(10_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeUndefined();
  });

  it("resets connection metadata immediately when the scope changes", async () => {
    const request = vi.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new TypeError("old connection"));
    const { result, rerender } = renderHook(({ scopeKey }) => useVisibilityPolling({ scopeKey, intervalMs: 2_000, request, onData: vi.fn() }), { initialProps: { scopeKey: "old" } });
    await tick();
    await tick(2_000);
    expect(result.current.error).toBe("old connection");
    expect(result.current.lastSyncedAt).not.toBeNull();
    rerender({ scopeKey: "new" });
    expect(result.current.error).toBeUndefined();
    expect(result.current.lastSyncedAt).toBeNull();
  });

  it("labels an offline connection independently and clears it only after a successful read", async () => {
    const request = vi.fn().mockResolvedValue("saved progress");
    const { result } = renderHook(() => useVisibilityPolling({ scopeKey: "course", intervalMs: 2_000, request, onData: vi.fn() }));
    await tick();
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(result.current.error).toBe("网络已离线，联网后将自动同步");
    act(() => visibility("hidden"));
    expect(result.current.error).toBe("网络已离线，联网后将自动同步");
    await act(async () => { visibility("visible"); });
    expect(result.current.error).toBeUndefined();
  });

  it("bounds a hung read, aborts its transport, and permits recovery without accepting its late result", async () => {
    const hung = deferred<number>();
    const request = vi.fn().mockReturnValueOnce(hung.promise).mockResolvedValue(2);
    const onData = vi.fn();
    const { result } = renderHook(() => useVisibilityPolling({ scopeKey: "course", intervalMs: 2_000, timeoutMs: 1_000, request, onData }));
    await tick();
    await tick(1_000);
    expect(request.mock.calls[0][0].aborted).toBe(true);
    expect(result.current.syncing).toBe(false);
    expect(result.current.error).toBe("状态同步超时，请重新同步");
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).toBeUndefined();
    await act(async () => hung.resolve(1));
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenCalledWith(2);
  });
});
