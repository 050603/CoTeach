import type { PblProcessReport } from "./pbl-contract";

export const PROJECT_GRADE_TYPE = "PBL_PROJECT_GRADE";

export type ProjectGrade = {
  status: "published";
  artifactVersionId: string;
  score: number;
  processScore: number | null;
  comment: string;
  version: number;
  updatedAt: string;
};

export function readPublishedProjectGrade(value: unknown): ProjectGrade | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.status !== "published" || typeof row.artifactVersionId !== "string"
    || typeof row.score !== "number" || typeof row.comment !== "string"
    || typeof row.version !== "number" || typeof row.updatedAt !== "string") return null;
  return { status: "published", artifactVersionId: row.artifactVersionId, score: row.score,
    processScore: typeof row.processScore === "number" ? row.processScore : null, comment: row.comment,
    version: row.version, updatedAt: row.updatedAt };
}

export type ProjectGradeParticipant = {
  participationId: string;
  studentId: string;
  studentName: string;
  username: string;
  artifactCount: number;
  latestSubmittedAt: string | null;
  grade: ProjectGrade | null;
};

export type ProjectGradeRoster = {
  instance: { id: string; title: string; offeringId: string; readOnly: boolean };
  participants: ProjectGradeParticipant[];
};

export type ProjectGradeArtifact = {
  versionId: string;
  sequence: number;
  title: string;
  type: string;
  stageKey: string | null;
  submittedAt: string;
  fileName: string | null;
  mimeType: string | null;
  fileUrl: string | null;
  uploadId: string | null;
  sourceHtml: string | null;
};

export type ProjectGradeDetail = {
  participant: ProjectGradeParticipant;
  artifacts: ProjectGradeArtifact[];
  processSummary: string[];
  processReport: PblProcessReport | null;
};
