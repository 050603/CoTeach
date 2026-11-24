import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { CONTENT_MONITOR_EVENT_TYPE } from "./content-monitor-contract";
import type { PracticeReminderCounts } from "./practice-read-contract";

export type ContentMonitorStudentCount = PracticeReminderCounts & { studentId: string };

/** One latest teacher decision per observation, independent of detail pagination. */
export async function readContentMonitorCounts(courseId: string, studentId?: string, db: Prisma.TransactionClient = prisma) {
  return db.$queryRaw<Array<PracticeReminderCounts & { studentId: string | null }>>`
    SELECT e."actorId" AS "studentId",
      count(*) FILTER (WHERE latest.action IS NULL)::int AS "pendingCount",
      count(*) FILTER (WHERE latest.action='reviewed')::int AS "reviewedCount",
      count(*) FILTER (WHERE latest.action='dismissed')::int AS "dismissedCount"
    FROM "DomainEvent" e
    LEFT JOIN LATERAL (
      SELECT h.payload->>'action' AS action FROM "DomainEvent" h
      WHERE h."eventType"=${`${CONTENT_MONITOR_EVENT_TYPE}_history`}
        AND h."classroomInstanceId"=e."classroomInstanceId" AND h.payload->>'eventId'=e.id
        AND h.payload->>'actor' IN ('teacher','admin') AND h.payload->>'action' IN ('reviewed','dismissed')
      ORDER BY h."createdAt" DESC, h.id DESC LIMIT 1
    ) latest ON true
    WHERE e."classroomInstanceId"=${courseId} AND e."eventType"=${CONTENT_MONITOR_EVENT_TYPE}
      AND (${studentId ?? null}::text IS NULL OR e."actorId"=${studentId ?? null})
    GROUP BY e."actorId" ORDER BY e."actorId" ASC`;
}
