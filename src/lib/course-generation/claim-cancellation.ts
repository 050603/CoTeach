import { prisma } from '@/lib/db/client';
import { contentGenerationJobs, designGenerationJobs, type JobWhere } from './job-storage';

type Jobs = Pick<typeof contentGenerationJobs, 'findUnique' | 'updateMany'>;

function settleCancellation(jobs: Jobs, where: JobWhere) {
  return jobs.updateMany({
    where: { ...where, status: 'cancelling' },
    data: { status: 'cancelled', step: 'cancelled', message: '课程生成已中断',
      estimatedRemainingSeconds: null, error: null, retryAt: null, completedAt: new Date(),
      executionId: null, executionOwner: null, leaseExpiresAt: null, version: { increment: 1 } },
  });
}

/** Cancellation can commit between acquiring a lease and installing its abort
 * controller. Only the execution that lost this handoff may acknowledge it. */
export async function readClaimedGeneration(jobs: Jobs, id: string, executionId: string) {
  const job = await jobs.findUnique({ where: { id, status: 'running', executionId } });
  if (!job) await settleCancellation(jobs, { id, executionId });
  return job;
}

export async function settleExpiredCancellations(activeCourses: string[], now = new Date()) {
  const expired = await prisma.$queryRaw<Array<{ id: string; kind: string; executionId: string | null }>>`
    SELECT id, "jobType" AS kind, trace#>>'{state,executionId}' AS "executionId"
    FROM "GenerationJob" WHERE "targetType" = 'CLASSROOM_TEMPLATE'
      AND "jobType" IN ('COURSE_DESIGN', 'COURSE_CONTENT') AND status = 'CANCELLING'
      AND NOT ("targetId" = ANY(${activeCourses}::text[]))
      AND COALESCE(trace#>>'{state,leaseExpiresAt}', '') <= ${now.toISOString()}
    ORDER BY "updatedAt", id LIMIT 32`;
  for (const row of expired) {
    await settleCancellation(row.kind === 'COURSE_DESIGN' ? designGenerationJobs : contentGenerationJobs,
      { id: row.id, executionId: row.executionId, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] });
  }
}
