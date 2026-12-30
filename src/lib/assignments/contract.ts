export type AssignmentFileInfo = {
  id: string; name: string; size: number; mimeType: string;
  status: "ready" | "failed" | "pending" | "download"; error?: string | null;
};
export type AssignmentField = {
  id: string; type: "short" | "long" | "link" | "single" | "multiple" | "file";
  label: string; hint?: string; required: boolean; maxLength?: number; options?: string[];
  extensions?: string[]; maxFiles?: number; maxMiB?: number;
};
export type AssignmentMaterial = { title: string; url?: string; fileId?: string };
export type AssignmentConfig = {
  schemaVersion: 2; fields: AssignmentField[]; materials: AssignmentMaterial[];
  dueAt: string | null; maxScore: number; exportNameTemplate?: string;
};
export type AssignmentAnswers = Record<string, string | string[]>;
export type AssignmentStatus = {
  canSubmit: boolean; dueAt: string | null; extended: boolean; expired: boolean;
  hasDraft: boolean; submittedAt: string | null; published: boolean;
};
export type AssignmentGrade = {
  score: number; comment: string; publishedAt: string | null; version: number;
};
export type AssignmentAttempt = {
  id: string; submittedAt: string; sequence: number; answers: AssignmentAnswers;
  files: AssignmentFileInfo[]; grade: AssignmentGrade | null;
};
export type AssignmentInfo = {
  id: string; title: string; description: string; offeringId: string; offeringName: string;
  chapterId: string; chapterTitle: string; version: number; isOpen: boolean; opensAt: string | null;
  collectionBlockedBy?: "course" | "finished" | "chapter";
  readOnly: boolean; locked: boolean; config: AssignmentConfig; files: AssignmentFileInfo[];
};
export type AssignmentRow = {
  enrollmentId: string; name: string; username: string; dueAt: string | null; extended: boolean;
  rosterOrder?: number;
  latest?: Pick<AssignmentAttempt, "id" | "submittedAt" | "sequence"> & {
    fileCount: number; grade: Pick<AssignmentGrade, "version" | "publishedAt"> | null;
  };
  attempts: AssignmentAttempt[];
};
export type AssignmentBoardMode = "board" | "grading" | "present";
export type AssignmentBoard = { activity: AssignmentInfo; students: AssignmentRow[] };
export type StudentAssignment = {
  activity: AssignmentInfo; status: AssignmentStatus; attempts: AssignmentAttempt[];
  lastRequestId?: string;
  draft: {answers: AssignmentAnswers; files: AssignmentFileInfo[]; version: number} | null;
};
export type AssignmentEdit = { title: string; description: string; config: AssignmentConfig; isOpen: boolean; opensAt: string | null };
export type TeacherAssignmentAction =
  | {action: "extend"; enrollmentIds: string[]; dueAt: string | null}
  | {action: "deadline"; dueAt: string | null; version: number}
  | {action: "grade"; submissionId: string; version: number; score: number; comment: string}
  | {action: "publish"; grades: {submissionId: string; version: number}[]};
export type StudentAssignmentAction = {
  action: "draft" | "submit"; answers: AssignmentAnswers; version: number;
  draftVersion: number; latestId: string | null; requestId: string;
};
export const assignmentExtensions = [
  "ppt","pptx","pdf","doc","docx","xlsx","png","jpg","jpeg","gif","webp","mp4","mov","webm",
  "mp3","wav","m4a","ogg","zip","7z","rar","txt","md","csv","json","xml","yaml","yml","sql",
  "py","js","jsx","ts","tsx","html","css","java","c","cpp","h",
];
export function assignmentFileUrl(id: string, role: "teacher" | "student", download = false) {
  return `/api/platform/assignment-files/${encodeURIComponent(id)}?role=${role}${download ? "&download=1" : ""}`;
}
