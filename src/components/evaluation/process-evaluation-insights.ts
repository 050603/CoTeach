import { hasNewProcessFeedback, type PblEvaluationSnapshot, type PblParticipantDossier } from "@/lib/evaluation/pbl-contract";
import { PROCESS_DIMENSIONS, PROCESS_LEVEL_LABELS, type ProcessLevel } from "@/lib/evaluation/process-contract";

export const PROCESS_SCORE_BUCKETS = [
  { id: "0-39", label: "0–<40", min: 0, max: 40 },
  { id: "40-59", label: "40–<60", min: 40, max: 60 },
  { id: "60-79", label: "60–<80", min: 60, max: 80 },
  { id: "80-100", label: "80–100", min: 80, max: 101 },
] as const;

export type EvaluationFocus = { kind: "all" | "reported" | "no-report" | "limited" | "pending-process" | "pending-evidence" | "self" | "peer" | "teacher" | "published" }
  | { kind: "level"; dimensionId: string; level: ProcessLevel }
  | { kind: "dimension"; dimensionId: string; bucket: string };

export function hasUnpublishedProcess(item: PblParticipantDossier) {
  return hasNewProcessFeedback(item.processReport, item.published?.processReport);
}

function needsEvidenceReview(item: PblParticipantDossier) {
  return Boolean(item.processReport?.pendingJudgment || item.processReport?.laterFacts?.some(fact => fact.canInformJudgment));
}

export function processEvaluationCounts(snapshot: PblEvaluationSnapshot, distribution: boolean) {
  const participants = snapshot.participants;
  const modern = participants.filter(item => item.processReport?.schemaVersion === 2);
  const legacy = participants.filter(item => item.processReport && item.processReport.schemaVersion !== 2);
  return {
    total: participants.length,
    reported: participants.filter(item => item.processReport).length,
    limited: participants.filter(item => item.processReport?.confidence === "low" || item.processReport?.source === "insufficient-evidence").length,
    supported: participants.filter(item => item.processReport?.source !== "insufficient-evidence" && (item.processReport?.confidence === "medium" || item.processReport?.confidence === "high")).length,
    pendingProcess: participants.filter(hasUnpublishedProcess).length,
    pendingEvidence: participants.filter(needsEvidenceReview).length,
    modern: modern.length,
    legacy: legacy.length,
    dimensions: !distribution ? [] : PROCESS_DIMENSIONS.map(dimension => {
      const levels = (Object.keys(PROCESS_LEVEL_LABELS) as ProcessLevel[]).map(level => ({
        level, count: modern.filter(item => item.processReport?.dimensions.find(value => value.id === dimension.id)?.level === level).length,
      }));
      const values = legacy.map(item => item.processReport?.dimensions.find(value => value.id === dimension.id)?.score);
      const assessed = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100);
      return { ...dimension, levels, n: assessed.length, unknown: legacy.length - assessed.length,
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
      case "pending-evidence": return needsEvidenceReview(item);
      case "pending-process": return hasUnpublishedProcess(item);
      case "self": return item.selfEvaluation?.status !== "submitted";
      case "peer": return snapshot.assignments.some(assignment => assignment.reviewerParticipationId === item.participationId && assignment.evaluation?.status !== "submitted");
      case "teacher": return item.teacherEvaluation?.status !== "submitted";
      case "published": return !item.published;
      case "level": return item.processReport?.schemaVersion === 2 && item.processReport.dimensions.find(dimension => dimension.id === focus.dimensionId)?.level === focus.level;
      case "dimension": {
        if (!item.processReport || item.processReport.schemaVersion === 2) return false;
        const score = item.processReport?.dimensions.find(dimension => dimension.id === focus.dimensionId)?.score;
        const known = typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 100;
        if (focus.bucket === "unknown") return !known;
        const bucket = PROCESS_SCORE_BUCKETS.find(value => value.id === focus.bucket);
        return known && Boolean(bucket && score >= bucket.min && score < bucket.max);
      }
    }
  });
}
