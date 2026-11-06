import type { PblEvaluationSnapshot, PblParticipantDossier } from "@/lib/evaluation/pbl-contract";
import { PROCESS_DIMENSIONS } from "@/lib/evaluation/process-contract";

export const PROCESS_SCORE_BUCKETS = [
  { id: "0-39", label: "0–<40", min: 0, max: 40 },
  { id: "40-59", label: "40–<60", min: 40, max: 60 },
  { id: "60-79", label: "60–<80", min: 60, max: 80 },
  { id: "80-100", label: "80–100", min: 80, max: 101 },
] as const;

export type EvaluationFocus = { kind: "all" | "reported" | "no-report" | "limited" | "pending-process" | "self" | "peer" | "teacher" | "published" }
  | { kind: "dimension"; dimensionId: string; bucket: string };

export function hasUnpublishedProcess(item: PblParticipantDossier) {
  return Boolean(item.processReport && item.processReport.id !== item.published?.processReport?.id);
}

export function processEvaluationCounts(snapshot: PblEvaluationSnapshot) {
  const participants = snapshot.participants;
  return {
    total: participants.length,
    reported: participants.filter(item => item.processReport).length,
    limited: participants.filter(item => item.processReport?.confidence === "low" || item.processReport?.source === "insufficient-evidence").length,
    supported: participants.filter(item => item.processReport?.source !== "insufficient-evidence" && (item.processReport?.confidence === "medium" || item.processReport?.confidence === "high")).length,
    pendingProcess: participants.filter(hasUnpublishedProcess).length,
    dimensions: PROCESS_DIMENSIONS.map(dimension => {
      const values = participants.map(item => item.processReport?.dimensions.find(value => value.id === dimension.id)?.score);
      const assessed = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100);
      return { ...dimension, n: assessed.length, unknown: participants.length - assessed.length,
        buckets: PROCESS_SCORE_BUCKETS.map(bucket => ({ ...bucket, count: assessed.filter(value => value >= bucket.min && value < bucket.max).length })) };
    }),
  };
}

export function evaluationFocusParticipants(snapshot: PblEvaluationSnapshot, focus: EvaluationFocus) {
  return snapshot.participants.filter(item => {
    switch (focus.kind) {
      case "all": return true;
      case "reported": return Boolean(item.processReport);
      case "no-report": return !item.processReport;
      case "limited": return item.processReport?.confidence === "low" || item.processReport?.source === "insufficient-evidence";
      case "pending-process": return hasUnpublishedProcess(item);
      case "self": return item.selfEvaluation?.status !== "submitted";
      case "peer": return snapshot.assignments.some(assignment => assignment.reviewerParticipationId === item.participationId && assignment.evaluation?.status !== "submitted");
      case "teacher": return item.teacherEvaluation?.status !== "submitted";
      case "published": return !item.published;
      case "dimension": {
        const score = item.processReport?.dimensions.find(dimension => dimension.id === focus.dimensionId)?.score;
        const known = typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 100;
        if (focus.bucket === "unknown") return !known;
        const bucket = PROCESS_SCORE_BUCKETS.find(value => value.id === focus.bucket);
        return known && Boolean(bucket && score >= bucket.min && score < bucket.max);
      }
    }
  });
}
