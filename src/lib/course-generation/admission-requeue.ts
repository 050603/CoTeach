import { isBackgroundCourseGenerationEnabled } from './capability';
import { contentGenerationJobs, designGenerationJobs, type CourseGenerationJob } from './job-storage';
import { unsentAdmissionReason } from './provider-admission-wait';

export async function deferUnsentCourseGeneration(kind: 'design' | 'content', job: CourseGenerationJob, error: unknown): Promise<boolean> {
  const reason = unsentAdmissionReason(error);
  if (!reason || !job.executionId || !isBackgroundCourseGenerationEnabled()) return false;
  const storage = kind === 'design' ? designGenerationJobs : contentGenerationJobs;
  const delay = Math.min(60_000, 5_000 * 2 ** Math.min(Math.max(job.attempt - 1, 0), 4)) + Math.floor(Math.random() * 2_000);
  let cause = error;
  const seen = new Set<unknown>();
  let resource = 'llm';
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    if ('resourceKind' in cause && typeof cause.resourceKind === 'string') { resource = cause.resourceKind; break; }
    cause = cause.cause;
  }
  const now = new Date();
  const retryAt = new Date(now.getTime() + delay);
  const result = await storage.updateMany({
    where: { id: job.id, executionId: job.executionId, status: 'running' },
    data: { status: 'queued', step: 'waiting_for_admission', currentStage: resource, retryAt, completedAt: null, error: null, activePages: [], currentCall: null,
      message: '正在等待模型名额，系统会从已保存的进度自动继续。',
      estimatedRemainingSeconds: null, lastHeartbeatAt: now, leaseExpiresAt: null,
      executionId: null, executionOwner: null, version: { increment: 1 } },
  });
  if (result.count) console.info('[course-admission]', { kind, jobId: job.id, courseId: job.courseId,
    executionId: job.executionId, reason, retryAt: retryAt.toISOString() });
  return true;
}
