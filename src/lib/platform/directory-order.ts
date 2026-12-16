import { Prisma } from "@prisma/client";
import { PlatformError } from "./platform-error";

type Row = { id: string; version: number; position: number; archivedAt: Date | null };
type ActivityRow = Row & { chapterId: string };
type Move = { id: string; beforeId: string | null; version: number };
export type DirectoryMove = Move & (
  | { kind: "chapter" }
  | { kind: "activity"; fromChapterId: string; toChapterId: string; sourceBeforeId: string | null }
);

function conflict(): never {
  throw new PlatformError("VERSION_CONFLICT", "目录已发生变化，请刷新后重新调整", 409);
}

function movingRow<T extends Row>(rows: T[], input: Move): T {
  const row = rows.find(item => item.id === input.id && !item.archivedAt);
  if (!row || row.version !== input.version) conflict();
  return row;
}

// Keep archived rows in their original slots. Reuse visible slots in order and
// allocate one more only for an insertion or a move from another chapter.
function placement(rows: Row[], beforeId: string | null, moving?: Row) {
  const visible = rows.filter(row => !row.archivedAt);
  const slots = visible.map(row => row.position);
  const remaining = visible.filter(row => row.id !== moving?.id);
  const index = beforeId === null ? remaining.length : remaining.findIndex(row => row.id === beforeId);
  if (index < 0) conflict();
  if (remaining.length === slots.length) slots.push((rows.at(-1)?.position ?? -1) + 1);
  const shifts = remaining.flatMap((row, i) => {
    const position = slots[i < index ? i : i + 1];
    return row.position === position ? [] : [{ id: row.id, position }];
  });
  return { position: slots[index], shifts };
}

async function shiftRows(
  tx: Prisma.TransactionClient,
  kind: "chapter" | "activity",
  shifts: { id: string; position: number }[],
  movingId?: string,
) {
  if (!shifts.length) return;
  const table = kind === "chapter" ? Prisma.sql`"Chapter"` : Prisma.sql`"Activity"`;
  const ids = shifts.map(row => row.id);
  if (movingId) ids.push(movingId);
  // Positions supplied by the API are nonnegative. Vacate the occupied slots
  // first so immediate (parent, position) uniqueness holds in either direction.
  await tx.$executeRaw`UPDATE ${table} SET "position" = -1 - "position" WHERE "id" IN (${Prisma.join(ids)})`;
  const values = shifts.map(row => Prisma.sql`(${row.id}, ${row.position}::int)`);
  const chapterVersion = kind === "chapter" ? Prisma.sql`, "version" = item."version" + 1` : Prisma.empty;
  await tx.$executeRaw`
    UPDATE ${table} AS item SET "position" = target.pos, "updatedAt" = NOW() ${chapterVersion}
    FROM (VALUES ${Prisma.join(values)}) AS target(id, pos) WHERE item."id" = target.id`;
}

async function lockedChapters(tx: Prisma.TransactionClient, offeringId: string) {
  return tx.$queryRaw<Row[]>`
    SELECT "id", "version", "position", "archivedAt" FROM "Chapter"
    WHERE "offeringId" = ${offeringId} ORDER BY "position" FOR UPDATE`;
}

export async function insertChapterBefore(tx: Prisma.TransactionClient, offeringId: string, beforeId: string) {
  const rows = await lockedChapters(tx, offeringId);
  const { position, shifts } = placement(rows, beforeId);
  await shiftRows(tx, "chapter", shifts);
  return position;
}

export async function applyDirectoryMove(tx: Prisma.TransactionClient, offeringId: string, input: DirectoryMove) {
  if (input.kind === "chapter") {
    const chapters = await lockedChapters(tx, offeringId);
    const moving = movingRow(chapters, input);
    const { position, shifts } = placement(chapters, input.beforeId, moving);
    if (position === moving.position) return;
    await shiftRows(tx, "chapter", shifts, moving.id);
    await tx.chapter.update({ where: { id: moving.id }, data: { position, version: { increment: 1 } } });
    return;
  }

  // Lock both parents in a stable order before reading their content. Activity
  // creation and access changes also acquire the chapter lock first.
  const { fromChapterId, toChapterId } = input;
  const parents = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Chapter" WHERE "offeringId" = ${offeringId}
    AND "archivedAt" IS NULL AND "id" IN (${fromChapterId}, ${toChapterId}) ORDER BY "id" FOR UPDATE`;
  if (parents.length !== (fromChapterId === toChapterId ? 1 : 2)) conflict();
  const rows = await tx.$queryRaw<ActivityRow[]>`
    SELECT "id", "version", "chapterId", "position", "archivedAt" FROM "Activity"
    WHERE "chapterId" IN (${fromChapterId}, ${toChapterId}) ORDER BY "position" FOR UPDATE`;
  const moving = movingRow(rows, input);
  // Activity.version identifies the content being answered by students.
  // Detect competing moves via the original parent and next visible sibling.
  const next = rows.find(row => row.chapterId === fromChapterId && !row.archivedAt && row.position > moving.position);
  if (moving.chapterId !== fromChapterId || (next?.id ?? null) !== input.sourceBeforeId) conflict();
  const { position, shifts } = placement(rows.filter(row => row.chapterId === toChapterId), input.beforeId, moving);
  if (fromChapterId === toChapterId && position === moving.position) return;
  await shiftRows(tx, "activity", shifts, fromChapterId === toChapterId ? moving.id : undefined);
  await tx.activity.update({
    where: { id: moving.id },
    data: { chapterId: toChapterId, position },
  });
}
