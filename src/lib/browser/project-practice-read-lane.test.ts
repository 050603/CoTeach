import { afterEach, expect, it, vi } from "vitest";
import { createProjectPracticeReadLane } from "./project-practice-read-lane";

afterEach(() => { vi.useRealTimers(); });

it("keeps the first due time while continuous ordinary changes arrive", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => {});
  const lane = createProjectPracticeReadLane(read, 5_000);
  lane.request(true);
  await vi.advanceTimersByTimeAsync(0);
  for (let second = 0; second < 4; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    lane.request();
  }
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(read).toHaveBeenCalledTimes(2);
  lane.dispose();
});

it("allows one running read and coalesces urgent notifications into one trailing read", async () => {
  vi.useFakeTimers();
  const complete: Array<() => void> = [];
  const read = vi.fn(() => new Promise<void>(resolve => complete.push(resolve)));
  const lane = createProjectPracticeReadLane(read, 2_000);
  lane.request(true);
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 20; i++) { lane.request(); lane.request(true); }
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(1);
  complete[0]();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  complete[1]();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(2);
  lane.dispose();
});

it("a submission bypasses the ordinary wait and disposal aborts stale reads", async () => {
  vi.useFakeTimers();
  const read = vi.fn<(signal: AbortSignal) => Promise<void>>(async () => {});
  const lane = createProjectPracticeReadLane(read, 5_000);
  lane.request(true);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(1_000);
  lane.request(); lane.request(true); lane.request(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  lane.request(); lane.dispose();
  expect(read.mock.calls[1][0].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(2);
});

it("releases failed reads without retrying until another real trigger", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const lane = createProjectPracticeReadLane(read, 2_000);
  lane.request(true); await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(1);
  lane.request(); await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  lane.dispose();
});
