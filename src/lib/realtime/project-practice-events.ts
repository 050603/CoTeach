/** Delivery metadata only; persisted documents and audit evidence stay intact. */
export type PracticeEventHint = {
  studentId: string;
  immediate: boolean;
  mutationVersion?: number;
};

export function projectPracticeEventHint(type: string | undefined, payload?: Record<string, unknown> | null): PracticeEventHint | undefined {
  if (payload?.scope !== "student" || typeof payload.studentId !== "string" || !payload.studentId) return;
  const delivered = payload.projectPractice;
  if (delivered && typeof delivered === "object" && !Array.isArray(delivered)) {
    const hint = delivered as Record<string, unknown>;
    if (hint.studentId === payload.studentId && typeof hint.immediate === "boolean") {
      return { studentId: payload.studentId, immediate: hint.immediate,
        ...(Number.isSafeInteger(hint.mutationVersion) && Number(hint.mutationVersion) > 0
          ? { mutationVersion: Number(hint.mutationVersion) } : {}) };
    }
  }
  const finalized = type === "document_version_submitted" || type === "code_version_submitted"
    || payload.source === "document-finalized" || payload.source === "code-finalized";
  const draft = payload.actionType === "UPSERT_SUBMISSION" && payload.stageKey === "make";
  const collaboration = payload.stageKey === "make"
    && (payload.source === "ai-interaction-event" || payload.source === "ai-task-completed");
  const reminder = payload.source === "content-monitor" || type === "document_content_reminder" || type === "document_content_reminder_history";
  if (!finalized && !draft && !collaboration && !reminder) return;
  const version = payload.mutationVersion;
  return { studentId: payload.studentId, immediate: finalized || (draft && payload.submissionStatus === "submitted"),
    ...(Number.isSafeInteger(version) && Number(version) > 0 ? { mutationVersion: Number(version) } : {}) };
}

/** This watermark covers only explicitly classified event versions. It never
 * updates Course.version or acknowledges a full classroom snapshot. */
export function coverPracticeVersions(baseline: number, versions: readonly (number | undefined)[]): number {
  const ordered = [...new Set(versions.filter((value): value is number => Number.isSafeInteger(value) && Number(value) > 0))].sort((a, b) => a - b);
  let covered = baseline;
  for (const version of ordered) {
    if (version > covered + 1) break;
    if (version === covered + 1) covered = version;
  }
  return covered;
}
