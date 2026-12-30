import { createHash } from "node:crypto";
import type { CourseGenerationJob, contentGenerationJobs } from './job-storage';

type Jobs = Pick<typeof contentGenerationJobs, 'findUnique'>;

/** Keep preview details only during the same step of the same execution.
 * New submissions, retries, review windows and terminal states refresh them. */
export function progressToken(job: CourseGenerationJob) {
  const attempt = job.status === 'running' ? job.executionId
    : job.status === 'queued' && job.queueTicketId ? job.version : undefined;
  if (attempt == null) return undefined;
  return createHash('sha256').update(JSON.stringify([job.id, job.queueTicketId, job.status, attempt, job.step])).digest('base64url');
}

export async function readGenerationProgress(jobs: Jobs, courseId: string, previous: string | null) {
  if (previous) {
    const summary = await jobs.findUnique({ where: { courseId }, select: {
      id: true, queueTicketId: true, executionId: true, status: true, step: true, trace: true,
      progress: true, message: true, version: true, tokenUsage: true, tokenUsageCalls: true,
      activePages: true, stageProgress: true, currentStage: true, currentCall: true, events: true,
      lastHeartbeatAt: true, startedAt: true, updatedAt: true, scenesGenerated: true, totalScenes: true,
      estimatedRemainingSeconds: true, tokenUsageIncomplete: true, retryAt: true, completedAt: true,
      reviewAvailableUntil: true, reviewStatus: true, stepIndex: true,
    } });
    if (summary && progressToken(summary) === previous) return { job: summary, compact: true };
  }
  return { job: await jobs.findUnique({ where: { courseId } }), compact: false };
}
