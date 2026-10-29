import type { PracticeDecisionKind, ProjectPracticeRow } from "@/lib/classroom/project-practice-analytics";
import { parseCodeArtifact } from "@/lib/ai-collaboration/code-artifact";

export type PracticeReminderCounts = { pendingCount: number; reviewedCount: number; dismissedCount: number };

/** Overview data contains counters only; saved text and audit details are read per student. */
export type ProjectPracticeSummaryRow = Pick<ProjectPracticeRow,
  "student" | "submitted" | "hasDraft" | "progressState" | "contentCharacters" | "contentCharactersKnown"
  | "submissionCount" | "boundaryTriggerCount" | "dialogueRounds" | "participating" | "updatedAt"
> & {
  decisionCounts: Record<PracticeDecisionKind, number>;
  signalCount: number;
  hasSubmittedExternal: boolean;
  workSubmissionCount: number;
  codeLineCount?: number;
  reminderCounts: PracticeReminderCounts;
};

export type ProjectPracticeReadScope = {
  courseId: string;
  stageIndex: number;
  stageVersion: number;
  generatedAt: string;
};
export type ProjectPracticeSummary = ProjectPracticeReadScope & { rows: ProjectPracticeSummaryRow[] };
export type ProjectPracticeStudentDetail = ProjectPracticeReadScope & { row: ProjectPracticeRow };

/** Preserve the work viewer's visible version count independently of the
 * analytics reducer's deduplicated submission receipts. */
export function projectPracticeWorkSubmissionCount(row: Pick<ProjectPracticeRow, "documentVersions" | "externalVersions"> & Partial<Pick<ProjectPracticeRow, "artifact">>): number {
  const documents = row.documentVersions.filter(version => version.status === "submitted");
  const uploads = row.externalVersions.filter(version => version.status === "submitted");
  return new Set(documents.map(version => version.id)).size
    + new Set(uploads.map(version => version.id)).size
    + (row.artifact?.status === "submitted" && !documents.some(version => version.submissionId === row.artifact?.id) ? 1 : 0);
}

export function projectPracticeSummaryRow(row: ProjectPracticeRow, reminderCounts?: PracticeReminderCounts): ProjectPracticeSummaryRow {
  const decisionCounts: Record<PracticeDecisionKind, number> = { adopted: 0, modified: 0, rejected: 0, revision: 0, undone: 0, pending: 0 };
  for (const decision of row.decisions) decisionCounts[decision.decision]++;
  return {
    student: row.student,
    submitted: row.submitted,
    hasDraft: row.hasDraft,
    progressState: row.progressState,
    contentCharacters: row.contentCharacters,
    contentCharactersKnown: row.contentCharactersKnown,
    submissionCount: row.submissionCount,
    boundaryTriggerCount: row.boundaryTriggerCount,
    dialogueRounds: row.dialogueRounds,
    participating: row.participating,
    updatedAt: row.updatedAt,
    decisionCounts,
    signalCount: row.signals.length,
    hasSubmittedExternal: row.externalVersions.some(version => version.status === "submitted"),
    workSubmissionCount: projectPracticeWorkSubmissionCount(row),
    ...(row.artifact?.type === "code" ? { codeLineCount: parseCodeArtifact(row.artifact.content)?.files.reduce((total, file) =>
      total + (file.content.trim() ? file.content.trimEnd().split("\n").length : 0), 0) ?? 0 } : {}),
    reminderCounts: { pendingCount: reminderCounts?.pendingCount ?? 0,
      reviewedCount: reminderCounts?.reviewedCount ?? 0, dismissedCount: reminderCounts?.dismissedCount ?? 0 },
  };
}
