import type { RedisClientType } from "redis";
import { SHOWCASE_RECEIPT_TTL_MS, validShowcaseReceipt, type ShowcaseProjectionReport } from "./projection-receipt-types";

const local = new Map<string, ShowcaseProjectionReport>();
const key = (courseId: string) => `openpbl:showcase-receipts:${courseId}`;

function canReplace(previous: ShowcaseProjectionReport | undefined, next: ShowcaseProjectionReport) {
  if (!previous || next.receivedAt - previous.receivedAt >= SHOWCASE_RECEIPT_TTL_MS) return true;
  if (next.projectionVersion !== previous.projectionVersion) return (next.projectionVersion ?? -1) > (previous.projectionVersion ?? -1);
  const sameWork = previous.presentationId === next.presentationId && previous.artifactVersionId === next.artifactVersionId;
  if (sameWork && previous.revision !== next.revision) return next.revision > previous.revision;
  if (previous.sequence !== next.sequence) return (next.sequence ?? -1) > (previous.sequence ?? -1);
  // Identical heartbeats refresh the TTL. Legacy clients lack a sequence.
  return !sameWork || previous.status === next.status || (next.sequence === undefined && next.status !== "loading");
}

// Retry a compare-and-set if another heartbeat won between HGET and EVAL.
const replaceIfUnchanged = `
  if (redis.call('HGET', KEYS[1], ARGV[1]) or '') ~= ARGV[2] then return 0 end
  redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
  redis.call('EXPIRE', KEYS[1], 120)
  return 1`;

export async function recordShowcaseReceipt(courseId: string, studentId: string, value: unknown, redis: RedisClientType | null, now = Date.now()) {
  if (!validShowcaseReceipt(value)) return;
  const report: ShowcaseProjectionReport = { presentationId: value.presentationId, artifactVersionId: value.artifactVersionId,
    projectionVersion: value.projectionVersion, sequence: value.sequence,
    revision: value.revision, status: value.status, studentId, receivedAt: now };
  if (redis) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const raw = await redis.hGet(key(courseId), studentId);
      let previous: ShowcaseProjectionReport | undefined;
      try { if (raw) previous = JSON.parse(raw); } catch { /* Replace an unreadable diagnostic. */ }
      if (validShowcaseReceipt(previous) && !canReplace(previous, report)) return;
      if (await redis.eval(replaceIfUnchanged, {
        keys: [key(courseId)], arguments: [studentId, raw ?? "", JSON.stringify(report)],
      })) return;
    }
  } else {
    const id = JSON.stringify([courseId, studentId]);
    if (!canReplace(local.get(id), report)) return;
    for (const [id, item] of local) if (now - item.receivedAt >= SHOWCASE_RECEIPT_TTL_MS) local.delete(id);
    if (!local.has(id) && local.size >= 4096) local.delete(local.keys().next().value!);
    local.set(id, report);
  }
}

export async function readShowcaseReceipts(courseId: string, redis: RedisClientType | null, now = Date.now()): Promise<ShowcaseProjectionReport[]> {
  const reports = redis ? Object.values(await redis.hGetAll(key(courseId))).flatMap(value => {
    try { return [JSON.parse(value) as ShowcaseProjectionReport]; } catch { return []; }
  }) : [...local.entries()].filter(([id]) => id.startsWith(JSON.stringify([courseId]).slice(0, -1) + ",")).map(([, report]) => report);
  return reports.filter(report => validShowcaseReceipt(report) && typeof report.studentId === "string"
    && Number.isFinite(report.receivedAt) && now - report.receivedAt < SHOWCASE_RECEIPT_TTL_MS && now >= report.receivedAt);
}
