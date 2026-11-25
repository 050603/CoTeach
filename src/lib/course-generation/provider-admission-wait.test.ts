import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isProviderAdmissionTimeout, providerAdmissionDeadline } from './provider-admission-wait';

describe('provider admission deadline', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    vi.stubEnv('COURSE_GENERATION_PROVIDER_ADMISSION_TIMEOUT_MS', '');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('requires advancing dispatch receipts to extend a durable wait', () => {
    const wait = providerAdmissionDeadline(undefined, true);
    wait.observeDispatch(41);
    vi.advanceTimersByTime(240_000);
    wait.observeDispatch(42);
    vi.advanceTimersByTime(240_000);
    expect(wait.signal.aborted).toBe(false);
    wait.observeDispatch(42);
    vi.advanceTimersByTime(60_000);
    expect(isProviderAdmissionTimeout(wait.signal.reason)).toBe(true);
  });

  it('observes an actual local dispatch while the next request is still waiting for its first Redis probe', () => {
    const wait = providerAdmissionDeadline(undefined, true);
    vi.advanceTimersByTime(290_000);
    wait.noteDispatch();
    vi.advanceTimersByTime(290_000);
    expect(wait.signal.aborted).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(isProviderAdmissionTimeout(wait.signal.reason)).toBe(true);
  });

  it('bounds even a progressing queue at fifteen minutes', () => {
    const wait = providerAdmissionDeadline(undefined, true);
    for (let sequence = 0; sequence < 5; sequence++) {
      wait.observeDispatch(sequence);
      vi.advanceTimersByTime(180_000);
    }
    expect(isProviderAdmissionTimeout(wait.signal.reason)).toBe(true);
  });

  it('preserves explicit deadlines and caller cancellation', () => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_ADMISSION_TIMEOUT_MS', '1000');
    const wait = providerAdmissionDeadline(undefined, true);
    wait.observeDispatch(0);
    vi.advanceTimersByTime(800);
    wait.observeDispatch(1);
    vi.advanceTimersByTime(200);
    expect(isProviderAdmissionTimeout(wait.signal.reason)).toBe(true);
    const caller = new AbortController();
    const cancelled = providerAdmissionDeadline(caller.signal, true);
    caller.abort('cancel');
    expect(cancelled.signal.reason).toBe('cancel');
    cancelled.stop();
  });
});
