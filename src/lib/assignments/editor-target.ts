import type { AssignmentField, AssignmentInfo } from "./contract";
import { clientUUID } from "@/lib/uuid";

export type AssignmentEditorTarget = Omit<AssignmentInfo, "id" | "version"> & {
  id?: string; version?: number; courseClosed?: boolean;
};

export const documentExtensions = ["ppt", "pptx", "pdf", "doc", "docx"];

export function defaultFileField(label: string): AssignmentField {
  return { id: clientUUID(), type: "file", label, required: true, extensions: documentExtensions, maxFiles: 1, maxMiB: 50 };
}

export function newAssignmentTarget(
  offeringId: string, chapterId: string, offeringName: string, chapterTitle: string, status: string,
): AssignmentEditorTarget {
  return {
    offeringId, chapterId, offeringName, chapterTitle,
    readOnly: status.toLowerCase() === "archived", courseClosed: status.toLowerCase() !== "open", locked: false,
    title: "", description: "", files: [], isOpen: false, opensAt: null,
    config: { schemaVersion: 2, fields: [defaultFileField("作品文件")], maxScore: 100, dueAt: null, materials: [] },
  };
}
