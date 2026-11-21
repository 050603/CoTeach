import type { Prisma } from '@prisma/client';
import { runMutationTransaction } from '@/lib/db/transaction-retry';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import { withCourseGenerationAiCallContext } from '@/lib/openmaic/server/course-generation-ai-call';
import type { AICallFn } from '@/lib/openmaic/generation/pipeline-types';

export const REVIEW_AUTHORING_LEDGER_VERSION = 'semantic-review-authoring-v1';

export type ReviewAuthoringIdentity = {
  jobId: string; courseId: string; version: number; runId: string; signature: string;
  sourceContext: string; reviewModelString: string; reviewPolicyVersion: string; classroomId: string;
};
type Ledger = { schemaVersion: 1; fingerprint: string; sourceFingerprint: string;
  runId: string; signature: string; sectionId: string; status: 'started' | 'response';
  ownerVersion: number; attemptsStarted: number; complete?: boolean; text?: string };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const conflict = () => Object.assign(new Error('内容核查任务或资料已更新，旧请求不会继续或覆盖当前报告。'),
  { code: 'REVIEW_AUTHORING_OWNER_CHANGED', isRetryable: false });
const unknown = () => Object.assign(new Error('该小节核查请求已发送但结果未知，请使用“重试检查”明确启动新的核查批次。'),
  { code: 'REVIEW_AUTHORING_RESULT_UNKNOWN', isRetryable: false });

/** One durable identity per immutable run/section. An input change in that
 * identity is a conflict, not permission to silently buy another review. */
export function durableReviewSectionCall(input: {
  identity: ReviewAuthoringIdentity; sectionId: string; aiCall: AICallFn;
  signal?: AbortSignal; assertCurrentSource: () => Promise<void>;
}): AICallFn {
  return async (system, prompt, images) => {
    const { identity } = input;
    const sourceFingerprint = fingerprintGenerationValue(identity.sourceContext);
    const fingerprint = fingerprintGenerationValue({ policy: REVIEW_AUTHORING_LEDGER_VERSION, ...identity, version: undefined, sectionId: input.sectionId, system, prompt, images });
    const step = 'quality-review-authoring:v1:' + fingerprintGenerationValue({ runId: identity.runId,
      signature: identity.signature, sectionId: input.sectionId });
    const locked = async <T>(operation: (tx: Prisma.TransactionClient, saved?: Ledger) => Promise<T>): Promise<T> => {
      return runMutationTransaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${identity.jobId} FOR UPDATE`;
        const job = await tx.generationJob.findUnique({ where: { id: identity.jobId } });
        const state = record(record(job?.trace).state), request = record(job?.request);
        if (!job || job.status !== 'RUNNING' || job.targetType !== 'CLASSROOM_TEMPLATE'
          || job.targetId !== identity.courseId || job.jobType !== 'COURSE_QUALITY_REVIEW'
          || Number(state.version ?? 1) !== identity.version || request.runId !== identity.runId
          || request.signature !== identity.signature || request.sourceContext !== identity.sourceContext
          || request.reviewModelString !== identity.reviewModelString || request.classroomId !== identity.classroomId
          || request.reviewPolicyVersion !== identity.reviewPolicyVersion || request.authoringLedgerVersion !== REVIEW_AUTHORING_LEDGER_VERSION) throw conflict();
        const row = await tx.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: identity.jobId, step } } });
        const saved = row ? row.state as unknown as Ledger : undefined;
        if (saved && (saved.schemaVersion !== 1 || saved.fingerprint !== fingerprint || saved.sourceFingerprint !== sourceFingerprint
          || saved.runId !== identity.runId || saved.signature !== identity.signature || saved.sectionId !== input.sectionId)) throw conflict();
        return operation(tx, saved);
      });
    };
    input.signal?.throwIfAborted();
    await input.assertCurrentSource();
    const saved = await locked(async (_tx, value) => value);
    if (saved?.complete === true && typeof saved.text === 'string') return saved.text;
    if (saved) throw unknown();
    // The production adapter owns the actual provider slot. A compatible
    // adapter must support this context rather than moving the marker ahead
    // of a potentially long global queue.
    if (typeof (input.aiCall as AICallFn & { withExecutionContext?: unknown }).withExecutionContext !== 'function') {
      throw Object.assign(new Error('内容核查缺少持久请求适配器。'), { code: 'REVIEW_AUTHORING_CONTEXT_REQUIRED' });
    }
    const persist = async (next: Ledger, startingAttempt?: number) => {
      await input.assertCurrentSource();
      return locked(async (tx, existing) => {
        // Stop prevents a new dispatch. An already returned response can still
        // be saved while this source, run and lease are current.
        if (startingAttempt) input.signal?.throwIfAborted();
        if (startingAttempt === 1 && existing) throw unknown();
        if (!startingAttempt && !existing) throw conflict();
        // A late partial response cannot downgrade an already complete draft.
        if (existing?.complete === true && next.complete !== true) return;
        await tx.generationCheckpoint.upsert({ where: { jobId_step: { jobId: identity.jobId, step } },
          create: { jobId: identity.jobId, step, state: json(next) }, update: { state: json(next) } });
      });
    };
    let state: Ledger = { schemaVersion: 1, fingerprint, sourceFingerprint, runId: identity.runId,
      signature: identity.signature, sectionId: input.sectionId, ownerVersion: identity.version, status: 'started', attemptsStarted: 0 };
    const call = withCourseGenerationAiCallContext(input.aiCall, { sectionId: input.sectionId,
      purpose: 'semantic-course-quality-review', requestFingerprint: fingerprint,
      onAttemptStarting: async ({ attempt, totalAttempt }) => {
        const next = { ...state, status: 'started' as const, attemptsStarted: totalAttempt };
        await persist(next, attempt); state = next;
      },
      onResponse: async ({ text, complete }) => {
        const next = { ...state, status: 'response' as const, text, complete };
        await persist(next); state = next;
      },
    });
    const text = await call(system, prompt, images);
    if (state.complete !== true || state.text !== text) throw Object.assign(
      new Error('内容核查原始响应尚未完整保存，报告不会进入解析。'), { code: 'REVIEW_RESPONSE_PERSISTENCE_FAILED' });
    return text;
  };
}
