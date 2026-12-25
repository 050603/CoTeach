import { Prisma } from '@prisma/client';
import { runMutationTransaction } from '@/lib/db/transaction-retry';
import { currentGenerationExecution } from './execution-context';
import { fingerprintGenerationValue } from './page-checkpoints';
import { isRecoveryAuthoringTarget } from './recovery-authoring';

export const RECOVERY_CALL_PREFIX = 'recovery-call:v1:';
export const MAX_RECOVERY_CONTENT_CALLS = 2;

/** Reserve before provider I/O. Even a crash between reservation and send is
 * an unknown result, so a restart cannot silently buy the request again. Only
 * an explicit pre-output provider refusal can reuse its transport allowance. */
export async function reserveRecoveryContentCall(source: string, call: {
  pageId?: string; sectionId?: string; purpose?: string; requestFingerprint?: string;
}, system: string, prompt: string, transportAttempt: number, providerCallId?: string): Promise<void> {
  const execution = currentGenerationExecution();
  const recovery = execution?.recovery;
  if (!execution || !recovery || !isRecoveryAuthoringTarget(recovery, source, call)) return;
  const prefix = `${RECOVERY_CALL_PREFIX}${recovery.cycleId}:`;
  const identity = fingerprintGenerationValue({ requestId: recovery.requestId, strategy: recovery.strategy,
    source, pageId: call.pageId, sectionId: call.sectionId, purpose: call.purpose,
    requestFingerprint: call.requestFingerprint, system, prompt });
  const step = `${prefix}${identity}`;
  await runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${execution.jobId} FOR UPDATE`;
    const job = await tx.generationJob.findUnique({ where: { id: execution.jobId } });
    const trace = job?.trace as { state?: { executionId?: string } } | null;
    if (job?.status !== 'RUNNING' || trace?.state?.executionId !== execution.executionId) throw new Error('GENERATION_JOB_EXECUTION_LOST');
    const receipts = await tx.generationCheckpoint.findMany({ where: { jobId: execution.jobId, step: { startsWith: prefix } }, select: { step: true } });
    if (receipts.some((row) => row.step === step)) {
      if (transportAttempt > 1) {
        if (providerCallId) {
          // A permitted transport retry uses a new physical call ID within the same reservation.
          await tx.$executeRaw`UPDATE "GenerationCheckpoint" SET state = jsonb_set(state, '{transportCallIds}',
            COALESCE(state->'transportCallIds', '[]'::jsonb) || jsonb_build_array(${providerCallId}::text))
            WHERE "jobId" = ${execution.jobId} AND step = ${step}
            AND NOT (COALESCE(state->'transportCallIds', '[]'::jsonb) ? ${providerCallId}::text)`;
        }
        return;
      }
      throw Object.assign(new Error('该局部修复请求已发送或结果未知，不能重复购买。'), { code: 'LLM_RETRY_BUDGET_EXHAUSTED', isRetryable: false });
    }
    if (receipts.length >= (recovery.maxReplacementCalls ?? MAX_RECOVERY_CONTENT_CALLS)) throw Object.assign(
      new Error('该失败资源已用完新增内容调用预算，原稿与诊断均已保留。'), { code: 'GENERATION_RECOVERY_BUDGET_EXHAUSTED', isRetryable: false });
    await tx.generationCheckpoint.create({ data: { jobId: execution.jobId, step, state: {
      schemaVersion: 1, cycleId: recovery.cycleId, requestId: recovery.requestId, strategy: recovery.strategy,
      artifactId: recovery.artifactId, stage: recovery.stage, source, ...(providerCallId ? { providerCallId } : {}),
      ...(execution.designHandoffId ? { designHandoffId: execution.designHandoffId } : {}), status: 'started', at: new Date().toISOString(),
    } as Prisma.InputJsonValue } });
  });
}
