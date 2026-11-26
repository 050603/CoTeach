import type { Prisma } from "@prisma/client";
import type { PlatformDb } from "@/lib/platform/access";

export const PROCESS_REPORT_TYPE = "PBL_PROCESS_REPORT";

export async function latestProcessReports(db: PlatformDb, participationIds: string[]) {
  if (!participationIds.length) return [];
  return db.$queryRaw<{ participationId: string; structuredPayload: Prisma.JsonValue }[]>`
    SELECT "participationId", "structuredPayload" FROM (
      SELECT DISTINCT ON ("participationId") "participationId", "structuredPayload", "createdAt", id
      FROM "AiSupportRecord"
      WHERE "participationId" = ANY(${participationIds}::text[]) AND type = ${PROCESS_REPORT_TYPE} AND status = 'READY'
      ORDER BY "participationId", "createdAt" DESC, id DESC
    ) latest ORDER BY "createdAt" DESC, id DESC
  `;
}
