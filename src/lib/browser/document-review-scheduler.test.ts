import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentReviewScheduler } from "./document-review-scheduler";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("proactive document review backoff", () => {
  it("backs accepted-task status reads from five to fifteen seconds and starts each new task promptly", () => {
    const wake = vi.fn(); const scheduler = new DocumentReviewScheduler(wake);
    for (const [index, delay] of [5000, 7500, 11250, 15000, 15000].entries()) {
      scheduler.scheduleStatusPoll("accepted");
      vi.advanceTimersByTime(delay - 1); expect(wake).toHaveBeenCalledTimes(index);
      vi.advanceTimersByTime(1); expect(wake).toHaveBeenCalledTimes(index + 1);
    }
    scheduler.scheduleStatusPoll("next"); vi.advanceTimersByTime(5000); expect(wake).toHaveBeenCalledTimes(6);
    scheduler.scheduleStatusPoll("next", 30000);
    vi.advanceTimersByTime(29999); expect(wake).toHaveBeenCalledTimes(6);
    vi.advanceTimersByTime(1); expect(wake).toHaveBeenCalledTimes(7);
  });
  it("keeps course refreshes with pending reviews from sending every second after a busy response", () => {
    const wake = vi.fn();
    const send = vi.fn();
    const scheduler = new DocumentReviewScheduler(wake);
    scheduler.scheduleRetry(5_000);
    for (let second = 0; second < 29; second++) {
      // Each course update reinstalls the editor effect while the outbox is pending.
      const cancel = scheduler.scheduleAttempt(send, 1_000);
      vi.advanceTimersByTime(1_000);
      cancel();
      expect(send).not.toHaveBeenCalled();
    }
    expect(wake).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(wake).toHaveBeenCalledOnce();
    scheduler.scheduleAttempt(send, 1_000);
    vi.advanceTimersByTime(1_000);
    expect(send).toHaveBeenCalledOnce();
  });

  it("blocks an already installed effect timer when an in-flight request starts backoff", () => {
    const send = vi.fn();
    const scheduler = new DocumentReviewScheduler(vi.fn());
    scheduler.scheduleAttempt(send, 1_000);
    scheduler.scheduleRetry();
    vi.advanceTimersByTime(1_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("preserves Retry-After when focus, online and repeated busy notifications request an earlier wake", () => {
    const wake = vi.fn();
    const scheduler = new DocumentReviewScheduler(wake);
    scheduler.scheduleRetry(120_000);
    for (let index = 0; index < 10; index++) {
      scheduler.scheduleWake(0);
      scheduler.scheduleRetry(5_000);
    }
    vi.advanceTimersByTime(119_999);
    expect(wake).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(wake).toHaveBeenCalledOnce();
    expect(scheduler.isDeferred()).toBe(false);
  });

  it("backs off repeated failures and resets after a completed review", () => {
    const wake = vi.fn();
    const scheduler = new DocumentReviewScheduler(wake);
    scheduler.scheduleRetry();
    vi.advanceTimersByTime(30_000);
    scheduler.scheduleRetry();
    vi.advanceTimersByTime(59_999);
    expect(wake).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(wake).toHaveBeenCalledTimes(2);
    scheduler.resetAttempts();
    scheduler.scheduleRetry();
    vi.advanceTimersByTime(30_000);
    expect(wake).toHaveBeenCalledTimes(3);
  });

  it("cancels deferred work when the editor scope changes or unmounts", () => {
    const wake = vi.fn();
    const send = vi.fn();
    const scheduler = new DocumentReviewScheduler(wake);
    const cancel = scheduler.scheduleAttempt(send, 1_000);
    scheduler.scheduleRetry();
    cancel();
    scheduler.clear();
    vi.runAllTimers();
    expect(send).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
    expect(scheduler.isDeferred()).toBe(false);
  });
});


describe("capacity-only retry", () => {
  it("does not accumulate 30/60/120/240-second model backoff from capacity busy", () => {
    const wake = vi.fn();
    const scheduler = new DocumentReviewScheduler(wake);
    for (let i = 0; i < 8; i++) {
      scheduler.scheduleCapacityRetry(5_000);
      scheduler.scheduleWake(0); // focus/online cannot bypass the owning timer
      scheduler.scheduleAttempt(() => { throw new Error("render bypassed backoff"); }, 1_000);
      vi.advanceTimersByTime(4_999);
      expect(wake).toHaveBeenCalledTimes(i);
      vi.advanceTimersByTime(1);
      expect(wake).toHaveBeenCalledTimes(i + 1);
    }
    scheduler.scheduleRetry();
    vi.advanceTimersByTime(29_999);
    expect(wake).toHaveBeenCalledTimes(8);
    vi.advanceTimersByTime(1);
    expect(wake).toHaveBeenCalledTimes(9);
  });
  it("honors server Retry-After and preserves previous genuine model-failure debt", () => {
    const wake = vi.fn();
    const scheduler = new DocumentReviewScheduler(wake);
    scheduler.scheduleRetry(); vi.advanceTimersByTime(30_000);
    scheduler.scheduleCapacityRetry(120_000);
    scheduler.scheduleWake(0);
    vi.advanceTimersByTime(119_999); expect(wake).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1); expect(wake).toHaveBeenCalledTimes(2);
    scheduler.scheduleRetry();
    vi.advanceTimersByTime(59_999); expect(wake).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1); expect(wake).toHaveBeenCalledTimes(3);
  });
});

describe('completion notification status reads', () => {
  it('expedites only the matching accepted status timer and coalesces repeated hints', () => {
    const wake = vi.fn(); const scheduler = new DocumentReviewScheduler(wake);
    scheduler.scheduleStatusPoll('current');
    expect(scheduler.notifyCompleted('other')).toBe(false);
    vi.advanceTimersByTime(1000); expect(wake).not.toHaveBeenCalled();
    expect(scheduler.notifyCompleted('current')).toBe(true);
    expect(scheduler.notifyCompleted('current')).toBe(false);
    vi.advanceTimersByTime(0); expect(wake).toHaveBeenCalledOnce();
    expect(scheduler.consumeCompletionPoll('other')).toBe(false);
    expect(scheduler.consumeCompletionPoll('current')).toBe(true);
    expect(scheduler.consumeCompletionPoll('current')).toBe(false);
    // A premature/duplicate notification never disables the fallback read.
    scheduler.scheduleStatusPoll('current');
    vi.advanceTimersByTime(7499); expect(wake).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1); expect(wake).toHaveBeenCalledTimes(2);
  });
  it.each(['failure', 'capacity'])('cannot shorten %s backoff after a prior status read', kind => {
    const wake = vi.fn(); const scheduler = new DocumentReviewScheduler(wake);
    scheduler.scheduleStatusPoll('current'); vi.advanceTimersByTime(5000);
    if (kind === 'failure') scheduler.scheduleRetry(60000); else scheduler.scheduleCapacityRetry(60000);
    expect(scheduler.notifyCompleted('current')).toBe(false);
    vi.advanceTimersByTime(59999); expect(wake).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1); expect(wake).toHaveBeenCalledTimes(2);
    expect(scheduler.consumeCompletionPoll('current')).toBe(false);
  });
});
