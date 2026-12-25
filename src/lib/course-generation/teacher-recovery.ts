import type { CourseGenerationJob } from './job-storage';
import { canContinueAutomatically, courseGenerationRecoveryCapability, GenerationRecoveryError, recoverCourseGeneration } from './recovery';
import { teacherGenerationFailureMessage, teacherGenerationRecovery } from './teacher-generation-feedback';

type Kind = 'design' | 'content';

export async function teacherJobFeedback(kind: Kind, job: CourseGenerationJob) {
  if (job.status !== 'failed') return { error: null, recovery: null, checkingProgress: false };
  const plan = await courseGenerationRecoveryCapability(kind, job);
  const recovery = teacherGenerationRecovery(plan);
  // The worker may be handing a saved response to its local compiler. Poll
  // only during this brief transition. A stranded job stays visibly failed.
  const elapsed = job.completedAt ? Date.now() - job.completedAt.getTime() : Infinity;
  const checkingProgress = elapsed >= 0 && elapsed < 8_000 && canContinueAutomatically(plan);
  return { error: teacherGenerationFailureMessage(recovery), recovery, checkingProgress };
}

/** Validate all web aliases against the persisted version before the recovery
 * command rechecks it under the normal checkpoint and budget rules. */
export async function recoverTeacherGeneration(kind: Kind, courseId: string, job: CourseGenerationJob,
  input: { requestId?: unknown; expectedVersion?: unknown; interruptedPageCycleId?: unknown }, actorId: string) {
  if (job.status !== 'failed' && job.status !== 'cancelled') return job;
  if (job.version !== input.expectedVersion) throw new GenerationRecoveryError('GENERATION_JOB_CONFLICT', '任务已更新，请重新读取生成状态。');
  const plan = await courseGenerationRecoveryCapability(kind, job);
  const recovery = teacherGenerationRecovery(plan);
  const cancelledBeforeStart = job.status === 'cancelled' && plan.available && plan.action === 'recover'
    && plan.strategy === 'resume' && plan.requestState === 'not-started' && !plan.interruptedPages?.length
    && plan.category === 'finalization' && !plan.failureCode;
  if (input.interruptedPageCycleId !== undefined || (!recovery.available && !cancelledBeforeStart)) {
    throw new GenerationRecoveryError(recovery.action === 'confirm-source' ? 'PREPARATION_SOURCE_CHANGED' : 'GENERATION_RECOVERY_UNAVAILABLE',
      teacherGenerationFailureMessage(recovery));
  }
  return recoverCourseGeneration(kind, courseId, { requestId: input.requestId, expectedVersion: job.version }, actorId);
}

export function teacherRecoveryErrorResponse(error: GenerationRecoveryError): Response {
  const source = error.code === 'PREPARATION_SOURCE_CHANGED' || error.code === 'SOURCE_CHANGED';
  const conflict = error.code === 'GENERATION_JOB_CONFLICT';
  return Response.json({
    error: source ? 'PREPARATION_SOURCE_CHANGED' : conflict ? error.code : 'GENERATION_RECOVERY_UNAVAILABLE',
    detail: source ? teacherGenerationFailureMessage({ available: false, action: 'confirm-source', notice: 'source' })
      : conflict ? '任务已更新，请重新读取生成状态。' : teacherGenerationFailureMessage(),
  }, { status: error.status });
}
