import type { ClassroomSubmission as StoredSubmission } from "@prisma/client";
import type { Course } from "@/lib/session/types";

type StoredPracticeSubmission = Pick<StoredSubmission, "id" | "participationId" | "stageKey" | "payload" | "createdAt" | "updatedAt">;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Shared legacy view mapping used by complete classroom and focused practice reads. */
export function projectStoredClassroomSubmissions(rows: StoredPracticeSubmission[], courseId: string, findStudentId: (participationId: string) => string | undefined): NonNullable<Course["submissions"]> {
  return Array.from(new Map(rows.filter(row => !row.stageKey.startsWith("evidence:")).map(row => {
    const value = object(row.payload).view as NonNullable<Course["submissions"]>[number] | undefined ?? {
      id: row.id, courseId, studentId: findStudentId(row.participationId), stageKey: row.stageKey,
      type: "document" as const, title: row.stageKey, content: JSON.stringify(row.payload),
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    };
    return [value.id, value];
  })).values());
}
