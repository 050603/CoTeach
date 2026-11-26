import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { isSafeCoverImageUrl } from "./classroom-cover";

/** Callers supply only version IDs reached through the viewer's authorized query. */
export async function readClassroomVersionCovers(versionIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(versionIds)];
  if (!ids.length) return new Map();
  const rows = await prisma.$queryRaw<{ id: string; cover: string | null }[]>(Prisma.sql`
    SELECT id, jsonb_path_query_first(
      snapshot, 'strict $ ? (@.kind == "pbl-course" && @.schemaVersion == 2).design.coverImageUrl ? (@.type() == "string")',
      '{}'::jsonb, true
    ) #>> '{}' AS cover
    FROM "ClassroomTemplateVersion"
    WHERE id IN (${Prisma.join(ids)})
  `);
  const covers = new Map<string, string>();
  for (const row of rows) {
    const url = row.cover?.trim();
    if (url && isSafeCoverImageUrl(url)) covers.set(row.id, url);
  }
  return covers;
}
