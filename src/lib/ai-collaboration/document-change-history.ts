import type { DelegatedWorkDocumentAction, DocumentCollaborationResponse } from "./document-policy";

export type DocumentChangeAction = Omit<DelegatedWorkDocumentAction, "operation"> & {
  operation: DelegatedWorkDocumentAction["operation"] | "insert";
};

export type DocumentChangeRecord = {
  contributionId: string;
  title: string;
  status: "pending" | "adopted" | "rejected" | "revision" | "undone" | "reference";
  actions: DocumentChangeAction[];
  content?: string;
};

/** A readable receipt of a proposed change, independent of the editor preview. */
export function buildDocumentChangeRecord(
  result: Pick<DocumentCollaborationResponse, "suggestion" | "deliverable">,
  contributionId: string,
  status: DocumentChangeRecord["status"] = "pending",
): DocumentChangeRecord | undefined {
  if (result.deliverable) {
    return {
      contributionId,
      title: result.deliverable.title,
      status,
      actions: result.deliverable.documentActions.map(action => ({ ...action })),
      content: result.deliverable.content,
    };
  }
  if (!result.suggestion) return undefined;
  const suggestion = result.suggestion;
  return {
    contributionId,
    title: suggestion.title,
    status,
    actions: [{
      operation: suggestion.operation,
      targetText: suggestion.targetText,
      content: suggestion.replacement,
      description: suggestion.reason,
    }],
  };
}
