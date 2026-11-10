import { boundedFetch } from "@/lib/browser/bounded-fetch";
import type { LearningEvent, LearningEventType } from "@/lib/session/types";

export const RESOURCE_PROGRESS_THRESHOLDS = [25, 50, 75, 100] as const;

/** Return only coarse milestones crossed between two progress readings. */
export function crossedResourceProgressThresholds(previous: number, current: number): number[] {
  const from = Math.max(0, Math.min(100, Math.floor(previous)));
  const to = Math.max(0, Math.min(100, Math.floor(current)));
  if (to <= from) return [];
  return RESOURCE_PROGRESS_THRESHOLDS.filter((threshold) => threshold > from && threshold <= to);
}

export function resourceEventIdempotencyKey(
  courseId: string,
  studentId: string,
  resourceId: string,
  type: "open" | "progress" | "complete",
  milestone?: number,
  source: "student" | "teacher-projection" = "student",
): string {
  return ["resource", courseId, studentId, resourceId, source, type, milestone ?? "once"].join(":");
}

export type LearningEventDraft = Omit<LearningEvent, "id" | "idempotencyKey" | "occurredAt"> & {
  occurredAt?: string;
  idempotencyKey?: string;
};

function clientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createLearningEvent(
  type: LearningEventType,
  draft: Omit<LearningEventDraft, "type">,
): LearningEvent {
  const id = clientId();
  return {
    ...draft,
    id,
    type,
    occurredAt: draft.occurredAt ?? new Date().toISOString(),
    idempotencyKey: draft.idempotencyKey ?? id,
  };
}

export async function postLearningEvents(input: {
  courseId: string;
  studentId: string;
  events: LearningEvent[];
}, options: { replay?: boolean } = {}): Promise<void> {
  if (!input.events.length) return;
  const body = JSON.stringify(input);
  const response = await boundedFetch("/api/learning-events", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-OpenPBL-Role": "student",
      ...(options.replay ? { "X-OpenPBL-Learning-Replay": "1" } : {}),
    },
    body,
    keepalive: new TextEncoder().encode(body).byteLength < 60_000,
  });
  if (!response.ok) {
    const retryAfter = response.headers.get('Retry-After');
    const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
    const delay = Number.isFinite(seconds) ? seconds * 1_000 : retryAfter === null ? 0 : Date.parse(retryAfter) - Date.now();
    throw Object.assign(new Error(`学习事件上报失败（HTTP ${response.status}）`), {
      status: response.status, retryAfterMs: Number.isFinite(delay) ? Math.max(0, delay) : 0,
    });
  }
  const receipt: unknown = await response.json().catch((cause: unknown) => {
    throw Object.assign(new Error("学习事件回执无法读取，已保留原记录等待重试。", { cause }), { retryable: true });
  });
  const acceptedIds = receipt && typeof receipt === "object" && "acceptedIds" in receipt ? receipt.acceptedIds : undefined;
  const expected = new Set(input.events.map(event => event.id));
  if (response.status !== 200 || !Array.isArray(acceptedIds) || acceptedIds.length !== expected.size
    || new Set(acceptedIds).size !== expected.size || acceptedIds.some(id => typeof id !== "string" || !expected.has(id))) {
    throw Object.assign(new Error("学习事件回执不完整，已保留原记录等待重试。"), { retryable: true });
  }
}
