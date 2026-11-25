export const PROVIDER_ADMISSION_TIMEOUT = 'PROVIDER_ADMISSION_TIMEOUT';
export const PROVIDER_ADMISSION_TIMEOUT_MESSAGE = '等待模型名额超过时限，未发出本次请求。已保存的课程内容可在下次点击恢复生成时继续。';
export const PROVIDER_ADMISSION_STAGE = 'provider-admission';

export function isProviderAdmissionTimeout(error: unknown): boolean {
  const seen = new Set<unknown>();
  while (error && typeof error === 'object' && !seen.has(error)) {
    seen.add(error);
    if ('code' in error && error.code === PROVIDER_ADMISSION_TIMEOUT) return true;
    error = 'cause' in error ? error.cause : undefined;
  }
  return false;
}

export function providerAdmissionDeadline(signal?: AbortSignal, durable = false) {
  const controller = new AbortController();
  const configured = Number(process.env.COURSE_GENERATION_PROVIDER_ADMISSION_TIMEOUT_MS);
  const explicit = Number.isSafeInteger(configured) && configured > 0 && configured <= 3_600_000;
  const duration = explicit ? configured : 300_000;
  const expiresAt = performance.now() + duration * (durable && !explicit ? 3 : 1);
  let lastDispatch: number | undefined;
  const abort = (resourceKind?: string) => {
    controller.abort(Object.assign(new Error(PROVIDER_ADMISSION_TIMEOUT_MESSAGE), {
      code: PROVIDER_ADMISSION_TIMEOUT, isRetryable: false, resourceKind,
    }));
  };
  let timer = setTimeout(abort, duration);
  timer.unref?.();
  const noteDispatch = () => {
    if (!durable || explicit || controller.signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(abort, Math.max(0, Math.min(duration, expiresAt - performance.now())));
    timer.unref?.();
  };
  return {
    noteDispatch,
    park: (resourceKind: string) => abort(resourceKind),
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    observeDispatch(sequence: number) {
      if (!durable || explicit || !Number.isSafeInteger(sequence) || sequence < 0) return;
      // Polls and an unchanged/full account cannot prolong a stalled queue.
      if (lastDispatch !== undefined && sequence > lastDispatch) noteDispatch();
      lastDispatch = sequence;
    },
    stop: () => clearTimeout(timer),
  };
}

/** Only errors raised before provider I/O can release the course back to the queue. */
export function unsentAdmissionReason(error: unknown): 'quota-store' | 'model-queue' | undefined {
  const seen = new Set<unknown>();
  while (error && typeof error === 'object' && !seen.has(error)) {
    seen.add(error);
    const value = error as { code?: string; cause?: unknown; admissionStage?: string };
    if (value.code === PROVIDER_ADMISSION_TIMEOUT) return 'model-queue';
    if (value.code === 'PROVIDER_QUOTA_UNAVAILABLE' && ['领取派发名额', '确认派发状态', '核对发送前许可'].includes(value.admissionStage ?? '')
      && (value.cause as { code?: string } | undefined)?.code === 'REDIS_COMMAND_TIMEOUT') return 'quota-store';
    error = value.cause;
  }
}
