import { prisma } from '@/lib/db/client';
import type { GenerationCallTiming } from './performance';

export type CourseDispatchActivity = {
  jobId: string; title: string; kind: string; status: string; step: string | null;
  submittedAt?: Date | string | null; completedAt?: Date | string | null;
  retryAt: Date | string | null; firstPreviewAt: number | null; calls: GenerationCallTiming[];
};

/** Fetch only operational fields. Prompts, generated text and teacher identities stay in storage. */
export function readCourseDispatchActivity() {
  return prisma.$queryRaw<CourseDispatchActivity[]>`
    WITH recent AS (
      SELECT id, "targetId", "jobType", status, step, "retryAt", "updatedAt", "completedAt", "queueTicketId"
      FROM "GenerationJob" WHERE "targetType" = 'CLASSROOM_TEMPLATE'
        AND "jobType" IN ('COURSE_DESIGN', 'COURSE_CONTENT')
        AND (status IN ('QUEUED','PENDING','RUNNING') OR "updatedAt" >= now() - interval '1 day')
      ORDER BY (status IN ('QUEUED','PENDING','RUNNING')) DESC, "updatedAt" DESC LIMIT 40
    )
    SELECT j.id AS "jobId", t.title, j."jobType" AS kind, j.status, j.step, j."retryAt",
      ticket."submittedAt", j."completedAt", p."firstPreviewAt" AS "firstPreviewAt",
      COALESCE(p.state->'calls','[]'::jsonb) AS calls
    FROM recent j JOIN "ClassroomTemplate" t ON t.id = j."targetId"
    LEFT JOIN "GenerationQueueTicket" ticket ON ticket.id = j."queueTicketId"
    LEFT JOIN LATERAL (SELECT state,
      min((state#>>'{milestones,first-preview}')::double precision) OVER () AS "firstPreviewAt"
      FROM "GenerationCheckpoint"
      WHERE "jobId" = j.id AND step LIKE 'performance:v1:%'
        AND (ticket."submittedAt" IS NULL OR "createdAt" >= ticket."submittedAt")
      ORDER BY "createdAt" DESC LIMIT 1) p ON true
    ORDER BY (j.status IN ('QUEUED','PENDING','RUNNING')) DESC, j."updatedAt" DESC`;
}
