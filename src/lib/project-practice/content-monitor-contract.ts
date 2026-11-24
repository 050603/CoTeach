import type { DocumentPasteUndo } from "@/lib/browser/document-paste-undo";

/** Source-use reminders are observations for review, never authorship or grade evidence. */
export const CONTENT_MONITOR_EVENT_TYPE = "document_content_reminder";
export const CONTENT_MONITOR_QUEUE = "document-content-monitor-v1";
export const CONTENT_MONITOR_POLICY_VERSION = "conservative-core-paste-v3";
export const CONTENT_MONITOR_SINGLE_MIN = 300;
export const CONTENT_MONITOR_WINDOW_MIN = 600;
export const CONTENT_MONITOR_WINDOW_MS = 30_000;
export const CONTENT_MONITOR_MAX_TEXT = 30_000;
// One complete before/after editor draft is at most one million UTF-16 units each.
export const CONTENT_MONITOR_MAX_UNDO = 2_000_000;

export function hasCompletePasteUndo(ops: DocumentPasteUndo[] | undefined, fragmentCount: number): boolean {
  return Boolean(ops?.length && ops.length === fragmentCount && ops.every(op =>
    typeof op.before === "string" && typeof op.after === "string" && op.before !== op.after
    && typeof op.left === "string" && op.left.length <= 96 && typeof op.right === "string" && op.right.length <= 96)
    && ops.reduce((length, op) => length + op.before.length + op.after.length, 0) <= CONTENT_MONITOR_MAX_UNDO);
}

const CLEAR_REASON_CODES = ["reference-material", "own-draft", "core-work-open", "insufficient-evidence"] as const;
export type ContentMonitorClearReasonCode = typeof CLEAR_REASON_CODES[number];

export function parseContentMonitorClearReasonCode(raw: unknown): ContentMonitorClearReasonCode | undefined {
  return CLEAR_REASON_CODES.find(code => code === raw);
}

export type ContentMonitorSource = "own-draft" | "template" | "quotation" | "ai-assisted" | "other";
export type ContentMonitorEvent = {
  id: string;
  studentId: string;
  studentName: string;
  createdAt: string;
  pastedCharacters: number;
  excerpt: string;
  requirementQuote: string;
  reason: string;
  status: "pending" | "reviewed" | "dismissed";
  /** Private, unresolved choices are returned only to their student. */
  requiresDecision?: true;
  requestId?: string;
  undo?: DocumentPasteUndo[];
  studentSource?: ContentMonitorSource;
  studentExplanation?: string;
  acknowledgedAt?: string;
  contentState: "unchanged" | "modified" | "removed" | "unknown";
  history: Array<{ at: string; actor: "student" | "teacher" | "admin" | "system"; action: string; note?: string }>;
};
export type ContentMonitorFragment = { text: string; beforeText: string; blockId?: string };
export type ContentMonitorCheckInput = {
  courseId: string;
  requestId: string;
  fragments: ContentMonitorFragment[];
  documentText: string;
  undo?: DocumentPasteUndo[];
};
export type ContentMonitorReceipt = {
  requestId: string;
  status: "pending" | "clear" | "flagged" | "incomplete" | "cancelled";
  event?: ContentMonitorEvent;
};
export type ContentMonitorEventAction =
  | { courseId: string; action: "acknowledge" }
  | { courseId: string; action: "explain"; source: ContentMonitorSource; explanation: string }
  | { courseId: string; action: "review"; status: "reviewed" | "dismissed"; note?: string };

export function nonWhitespaceLength(value: string): number {
  return Array.from(value.replace(/\s/gu, "")).length;
}

export type ContentMonitorWithdrawAction = {
  courseId: string; action: "withdraw"; submissionId: string; version: number; contentHash: string;
};
export type ContentMonitorWithdrawal = {
  withdrawn: true; eventId: string; submissionId: string; version: number; contentHash: string;
};
