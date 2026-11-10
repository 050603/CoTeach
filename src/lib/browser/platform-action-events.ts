import type { LearningEventInput } from '@/lib/platform/learning-events';
import { boundedFetch } from './bounded-fetch';
import { observeStudentActions, type StudentActionMetadata } from './classroom-action-observer';
import { drainLearningWriteBatches, enqueueLearningWrite } from './learning-outbox';
import { browserRandomUUID } from './random-uuid';

export type AssessmentActionScope = { enrollmentId: string; phase: 'pretest' | 'posttest' }
  & ({ activityId: string; classroomInstanceId?: never } | { classroomInstanceId: string; activityId?: never });
const pending = new Map<string, Map<string, LearningEventInput>>();

export function createAssessmentActionTransport(scope: AssessmentActionScope) {
  if (!scope.enrollmentId || Boolean(scope.activityId) === Boolean(scope.classroomInstanceId)) throw new Error('测验过程记录缺少已确认的学生或活动归属。');
  const queue = `assessment-actions:${JSON.stringify([scope.enrollmentId, scope.activityId ?? null, scope.classroomInstanceId ?? null, scope.phase])}`;
  const persist = () => {
    try {
      const events = pending.get(queue);
      for (const [id, event] of events ?? []) { enqueueLearningWrite(queue, event, id); events?.delete(id); }
      if (!events?.size) pending.delete(queue);
    } catch (cause) { throw new Error('浏览器无法暂存测验过程记录，请保持页面打开；恢复存储后会重试。', { cause }); }
  };
  return {
    record(metadata: StudentActionMetadata) {
      const idempotencyKey = browserRandomUUID();
      const event: LearningEventInput = {
        enrollmentId: scope.enrollmentId,
        ...(scope.activityId ? { activityId: scope.activityId } : { classroomInstanceId: scope.classroomInstanceId }),
        idempotencyKey, type: 'assessment-ui-action', source: 'assessment',
        occurredAt: new Date().toISOString(), metadata: { ...metadata, phase: scope.phase },
      };
      if (!pending.has(queue)) pending.set(queue, new Map());
      pending.get(queue)!.set(idempotencyKey, event);
      persist();
    },
    flush: async () => {
      persist();
      await drainLearningWriteBatches<LearningEventInput>(queue, async (events, ids) => {
      if (events.some((event, index) => event.enrollmentId !== scope.enrollmentId
        || event.activityId !== scope.activityId || event.classroomInstanceId !== scope.classroomInstanceId
        || event.idempotencyKey !== ids[index])) throw new Error('暂存测验过程记录归属不一致，请保留记录并联系教师。');
      const body = JSON.stringify({ events });
      const response = await boundedFetch('/api/platform/events', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OpenPBL-Role': 'student' },
        body, keepalive: new TextEncoder().encode(body).byteLength < 60_000,
      });
      if (!response.ok) {
        const header = response.headers.get('Retry-After');
        const seconds = header === null ? Number.NaN : Number(header);
        const delay = Number.isFinite(seconds) ? seconds * 1_000 : header === null ? 0 : Date.parse(header) - Date.now();
        throw Object.assign(new Error('测验过程记录尚未同步，原记录已保留等待重试。'), {
          status: response.status, retryAfterMs: Number.isFinite(delay) ? Math.max(0, delay) : 0,
        });
      }
      const receipt: unknown = await response.json().catch(() => null);
      const accepted = receipt && typeof receipt === 'object' && 'acceptedIds' in receipt ? receipt.acceptedIds : null;
      if (response.status !== 200 || !Array.isArray(accepted) || accepted.length !== ids.length
        || new Set(accepted).size !== ids.length || ids.some(id => !accepted.includes(id))) {
        throw Object.assign(new Error('测验过程回执不完整，原记录已保留等待重试。'), { retryable: true });
      }
      });
    },
  };
}

export function observeAssessmentActions(scope: AssessmentActionScope, onError: (error: unknown) => void, onSynced?: () => void) {
  const transport = createAssessmentActionTransport(scope);
  return observeStudentActions({
    record: transport.record,
    flush: async () => { await transport.flush(); onSynced?.(); },
  }, onError);
}
