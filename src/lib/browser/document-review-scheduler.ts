const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;
const JITTER_MS = 10_000;

/** A pending review retry owns its wake-up; UI updates cannot bypass its delay. */
export class DocumentReviewScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private statusRequestId: string | undefined;
  private statusPolls = 0;
  private statusTimerRequestId: string | undefined;
  private completionPollRequestId: string | undefined;

  constructor(private readonly wake: () => void) {}

  isDeferred() { return this.timer !== undefined; }

  scheduleAttempt(attempt: () => void, delayMs: number): () => void {
    if (this.isDeferred()) return () => undefined;
    const timer = setTimeout(() => {
      // An in-flight request may have set backoff after this timer was created.
      if (!this.isDeferred()) attempt();
    }, delayMs);
    return () => clearTimeout(timer);
  }

  scheduleWake(delayMs: number) {
    if (this.isDeferred()) return;
    this.statusTimerRequestId = undefined;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.statusTimerRequestId = undefined;
      this.wake();
    }, delayMs);
  }

  scheduleRetry(minimumDelayMs = 0) {
    if (this.isDeferred()) return;
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** this.attempt);
    this.attempt = Math.min(this.attempt + 1, 4);
    this.scheduleWake(Math.max(minimumDelayMs, delay) + Math.floor(Math.random() * JITTER_MS));
  }

  /** Local capacity busy is recoverable availability, not a model failure. */
  scheduleCapacityRetry(minimumDelayMs = 0) {
    if (this.isDeferred()) return;
    const minimum = Number.isFinite(minimumDelayMs) ? Math.max(0, minimumDelayMs) : 0;
    this.scheduleWake(Math.max(5_000, minimum) + Math.floor(Math.random() * 1_000));
  }

  /** Accepted jobs only need a bounded status read. Prolonged queue waits
   * gradually reduce polling without consuming model-error retry attempts. */
  scheduleStatusPoll(requestId: string, minimumDelayMs = 5_000) {
    if (this.isDeferred()) return;
    if (this.statusRequestId !== requestId) { this.statusRequestId = requestId; this.statusPolls = 0; }
    const delay = Math.min(15_000, 5_000 * 1.5 ** Math.min(4, this.statusPolls++));
    this.scheduleWake(Math.max(Number.isFinite(minimumDelayMs) ? minimumDelayMs : 0, delay)
      + Math.floor(Math.random() * 1_000));
    this.statusTimerRequestId = requestId;
  }

  /** Only an accepted-task status timer can be expedited. Failure/capacity
   * backoff remains owned by its original timer, including after a stale hint. */
  notifyCompleted(requestId: string): boolean {
    if (this.timer === undefined || this.statusTimerRequestId !== requestId) return false;
    clearTimeout(this.timer); this.timer = undefined; this.statusTimerRequestId = undefined;
    this.completionPollRequestId = requestId;
    this.scheduleWake(0);
    return true;
  }

  consumeCompletionPoll(requestId: string): boolean {
    if (this.completionPollRequestId !== requestId) return false;
    this.completionPollRequestId = undefined;
    return true;
  }

  resetAttempts() { this.attempt = 0; this.statusPolls = 0; this.statusRequestId = undefined; }

  clear() {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.statusTimerRequestId = undefined;
    this.completionPollRequestId = undefined;
    this.resetAttempts();
  }
}
