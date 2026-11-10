import { boundedFetch } from './bounded-fetch';
import { drainLearningWrites, enqueueLearningWrite } from './learning-outbox';
import { browserRandomUUID } from './random-uuid';

export async function flushAiInteractionEvents(scope: string): Promise<void> {
  await drainLearningWrites<Record<string, unknown>>(`ai-interactions:${scope}`, async (event) => {
    const body = JSON.stringify(event);
    const response = await boundedFetch('/api/ai-collaboration/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenPBL-Role': 'student' },
      body,
      keepalive: new TextEncoder().encode(body).byteLength < 60_000,
    });
    if (!response.ok) {
      const retryAfter = response.headers.get('Retry-After');
      const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
      const delay = Number.isFinite(seconds) ? seconds * 1_000 : retryAfter === null ? 0 : Date.parse(retryAfter) - Date.now();
      throw Object.assign(new Error('协作过程记录尚未同步，恢复连接后将重试。'), {
        status: response.status, retryAfterMs: Number.isFinite(delay) ? Math.max(0, delay) : 0,
      });
    }
    const receipt: unknown = await response.json().catch((cause: unknown) => {
      throw Object.assign(new Error('协作过程回执无法读取，已保留原记录等待重试。', { cause }), { retryable: true });
    });
    const result = receipt && typeof receipt === 'object' ? receipt as Record<string, unknown> : {};
    const saved = result.event && typeof result.event === 'object' ? result.event as Record<string, unknown> : {};
    if (response.status !== 200 || result.ok !== true || typeof saved.id !== 'string' || !saved.id
      || saved.courseId !== event.courseId || event.studentId !== undefined && saved.studentId !== event.studentId
      || event.requestId !== undefined && saved.requestId !== event.requestId) {
      throw Object.assign(new Error('协作过程回执不完整，已保留原记录等待重试。'), { retryable: true });
    }
  });
}

export function queueAiInteractionEvent(scope: string, event: Record<string, unknown>): void {
  const requestId = browserRandomUUID();
  enqueueLearningWrite(`ai-interactions:${scope}`, { ...event, createdAt: new Date().toISOString(), requestId }, requestId);
}
