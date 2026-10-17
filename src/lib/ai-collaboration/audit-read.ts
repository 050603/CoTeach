import type { AiInteractionEvent as EventRow, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AiInteractionEvent } from "@/lib/session/types";
import { PlatformError } from "@/lib/platform/platform-error";

function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
export function projectEvent(row: EventRow, courseId: string): AiInteractionEvent {
  const envelope = object(row.payload); const legacy = object(envelope.legacy);
  return { id: row.id, courseId, studentId: row.userId, stageKey: String(legacy.stageKey ?? "make"), conversationId: typeof legacy.conversationId === "string" ? legacy.conversationId : row.conversationId ?? undefined, source: (legacy.source ?? "system") as AiInteractionEvent["source"], eventType: row.eventType as AiInteractionEvent["eventType"], actorRole: (row.actor === "assistant" ? "ai" : row.actor) as AiInteractionEvent["actorRole"], actorId: typeof legacy.actorId === "string" ? legacy.actorId : undefined, content: row.content ?? undefined, payload: { ...object(envelope.detail), ...(typeof legacy.occurredAt === "string" ? { occurredAt: legacy.occurredAt } : {}) }, requestId: row.requestId ?? undefined, createdAt: row.createdAt.toISOString() };
}

function decodeCursor(cursor: string | null): { createdAt: Date; id: string } | null {
  if (!cursor) return null;
  try {
    const raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { createdAt?: unknown; id?: unknown };
    if (typeof raw.createdAt !== "string" || typeof raw.id !== "string") throw new Error("invalid");
    const createdAt = new Date(raw.createdAt);
    if (Number.isNaN(createdAt.getTime()) || !raw.id) throw new Error("invalid");
    return { createdAt, id: raw.id };
  } catch { throw new PlatformError("INVALID_CURSOR", "分页游标无效", 400); }
}
export function encodeAiInteractionCursor(event: Pick<AiInteractionEvent, "id" | "createdAt">): string {
  return Buffer.from(JSON.stringify({ createdAt: event.createdAt, id: event.id }), "utf8").toString("base64url");
}

/** Classroom projections need the complete practice history; export uses the
 * paged reader below. Keep the same stage predicate in both paths so the
 * companion-message research facts do not duplicate their richer audit facts. */
export async function loadCourseAiInteractionEvents(
  courseId: string,
  db: Prisma.TransactionClient = prisma,
  studentId?: string,
): Promise<AiInteractionEvent[]> {
  const rows = await db.aiInteractionEvent.findMany({
    where: {
      participation: { instanceId: courseId },
      ...(studentId ? { userId: studentId } : {}),
      payload: { path: ["legacy", "stageKey"], equals: "make" },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(row => projectEvent(row, courseId));
}

export async function listAiInteractionEvents(input: { courseId: string; studentId?: string; stageKey?: string; limit?: number; cursor?: string | null }): Promise<{ events: AiInteractionEvent[]; nextCursor?: string }> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const cursor = decodeCursor(input.cursor ?? null);
  const rows = await prisma.aiInteractionEvent.findMany({ where: {
    participation: { instanceId: input.courseId }, ...(input.studentId ? { userId: input.studentId } : {}),
    ...(input.stageKey ? { payload: { path: ["legacy", "stageKey"], equals: input.stageKey } } : {}),
    ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}),
  }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit + 1 });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const events = page.map(row => projectEvent(row, input.courseId));
  return { events, ...(hasMore && events.length ? { nextCursor: encodeAiInteractionCursor(events[events.length - 1]) } : {}) };
}

export function aiInteractionEventsToCsv(events: AiInteractionEvent[]): string {
  const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const header = ["createdAt", "studentId", "stageKey", "source", "eventType", "actorRole", "content", "payload"];
  return [
    header.join(","),
    ...events.map((event) => [
      event.createdAt,
      event.studentId,
      event.stageKey,
      event.source,
      event.eventType,
      event.actorRole,
      event.content,
      JSON.stringify(event.payload ?? {}),
    ].map(escape).join(",")),
  ].join("\n");
}
