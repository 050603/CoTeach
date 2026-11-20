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

export function providerAdmissionDeadline(signal?: AbortSignal) {
  const controller = new AbortController();
  const configured = Number(process.env.COURSE_GENERATION_PROVIDER_ADMISSION_TIMEOUT_MS);
  const duration = Number.isSafeInteger(configured) && configured > 0 && configured <= 3_600_000 ? configured : 300_000;
  const timer = setTimeout(() => {
    controller.abort(Object.assign(new Error(PROVIDER_ADMISSION_TIMEOUT_MESSAGE), {
      code: PROVIDER_ADMISSION_TIMEOUT, isRetryable: false,
    }));
  }, duration);
  timer.unref?.();
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    stop: () => clearTimeout(timer),
  };
}
