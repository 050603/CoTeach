import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { companionThreadId } from "@/lib/companion/scoped-message-batch";
import type { CompanionMessage } from "@/lib/session/types";
import type { DelegatedWorkDocumentAction, DocumentCollaborationResponse } from "./document-policy";
import { buildDocumentChangeRecord, type DocumentChangeRecord } from "./document-change-history";
import { readableDeliveryContent } from "./delegated-work-policy";
import { parseSingleGeneration } from "./single-generation";

type Identity = {
  courseId: string; studentId: string; participationId: string;
  stageKey: string; workspaceKind: string; threadStageKey: string; conversationId: string;
};
type ChangeRow = { messageId: string; detail: unknown; decisionType: string | null; decision: unknown };
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const isString = (value: unknown): value is string => typeof value === "string";
const operations = new Set(["append", "insert-before", "insert-after", "replace", "delete", "none"]);
const retiredDeliveryError = "本次修改未通过材料与位置校验，未准备写入。";

type VisibleMessage = Pick<CompanionMessage, "id" | "role"> & Partial<Pick<CompanionMessage, "projectSupport" | "content">>;

/** Older receipts retained only the introduction when the material checker
 * rejected a draft. Recover student-facing text from the same completed
 * attempt on read. A historical draft never creates an editor operation. */
async function restorePreviouslyBlockedText<T extends VisibleMessage>(input: Identity, messages: T[], db: Pick<Prisma.TransactionClient, "$queryRaw">) {
  const ids = messages.filter(m => m.role === "agent" && m.projectSupport?.operationError?.startsWith(retiredDeliveryError)).map(m => m.id);
  if (input.workspaceKind !== "document" || !ids.length) return messages;
  const rows = await db.$queryRaw<Array<{ messageId: string; raw: string }>>`
    SELECT m.id AS "messageId", e.content AS raw
    FROM "AiMessage" m
    JOIN "AiConversation" c ON c.id = m."conversationId"
    JOIN "AiTask" t ON t.id = m.metadata->>'taskId' AND t."conversationId" = c.id
    JOIN "AiInteractionEvent" e ON e."requestId" = m.metadata->>'requestId'
      AND e."participationId" = c."participationId" AND e."userId" = c."userId" AND e."offeringId" = c."offeringId"
    WHERE m.id IN (${Prisma.join(ids)}) AND m.role = 'assistant'
      AND c.id = ${companionThreadId(input.courseId, input.studentId, input.threadStageKey)}
      AND c."participationId" = ${input.participationId} AND c."userId" = ${input.studentId}
      AND t."createdById" = c."userId" AND t."offeringId" = c."offeringId"
      AND t."taskType" = 'DOCUMENT_COLLABORATION' AND t.status = 'COMPLETED'
      AND t.input->>'requestId' = e."requestId" AND t.input->>'workspaceKind' = 'document'
      AND t.input->>'stageKey' = ${input.stageKey} AND t.input->>'conversationId' = ${input.conversationId}
      AND coalesce(m.metadata->>'conversationId','legacy') = ${input.conversationId}
      AND coalesce(m.metadata->>'visibility','student-and-teacher') = 'student-and-teacher'
      AND m.metadata->>'hiddenFromStudentAt' IS NULL
      AND starts_with(t.output #>> '{response,result,operationError}', ${retiredDeliveryError})
      AND e.actor = 'system' AND e."eventType" = 'response'
      AND e.payload #>> '{detail,kind}' = 'model-output' AND e.payload #>> '{detail,validation}' = 'valid'
      AND e.payload #>> '{detail,modelStep}' = 'single-generation'
      AND e.payload #>> '{detail,requestAttemptId}' = t.input->>'token'`;
  const texts = new Map<string, string>();
  for (const { messageId, raw } of rows) {
    let reply: Record<string, unknown>;
    try { reply = parseSingleGeneration(raw); } catch { continue; }
    if (reply.decision !== "accepted") continue;
    const delivery = object(reply.deliverable);
    const text = readableDeliveryContent(isString(delivery.content) ? delivery.content.trim() : "", delivery.documentActions);
    if (text) texts.set(messageId, text);
  }
  return messages.map(message => {
    const content = texts.get(message.id);
    if (!content || message.role !== "agent" || !message.projectSupport?.operationError?.startsWith(retiredDeliveryError)) return message;
    return { ...message, content, projectSupport: { ...message.projectSupport, operationError: undefined, nextAction: undefined } };
  });
}

function savedResult(detail: Record<string, unknown>): Pick<DocumentCollaborationResponse, "suggestion" | "deliverable"> {
  const suggestion = object(detail.suggestion);
  if (["replace", "insert"].includes(String(suggestion.operation))
    && [suggestion.title, suggestion.targetText, suggestion.replacement, suggestion.reason].every(isString)) {
    return { suggestion: suggestion as DocumentCollaborationResponse["suggestion"] };
  }
  const deliverable = object(detail.deliverable);
  if (!isString(deliverable.title) || !isString(deliverable.content) || !Array.isArray(deliverable.documentActions)) return {};
  const actions = deliverable.documentActions;
  if (!actions.every(value => {
    const action = object(value);
    return operations.has(String(action.operation)) && [action.targetText, action.content, action.description].every(isString);
  })) return {};
  return { deliverable: {
    title: deliverable.title, content: deliverable.content, summary: "", sources: [], researchMode: "none",
    documentActions: actions as DelegatedWorkDocumentAction[],
  } };
}

function withAdoptedTargets(change: DocumentChangeRecord, reported: unknown): DocumentChangeRecord {
  if (!Array.isArray(reported) || reported.length !== change.actions.length) return change;
  const actions = [];
  for (const [index, original] of change.actions.entries()) {
    const reviewed = object(reported[index]);
    if (reviewed.operation !== original.operation || reviewed.content !== original.content
      || !isString(reviewed.description) || !isString(reviewed.targetText)
      || (reviewed.anchorBlockId !== undefined && !isString(reviewed.anchorBlockId))
      || (reviewed.anchorEndBlockId !== undefined && !isString(reviewed.anchorEndBlockId))) return change;
    const targetsText = original.operation !== "none" && original.operation !== "append";
    if (targetsText ? !reviewed.targetText.trim() : reviewed.targetText !== original.targetText) return change;
    actions.push({ ...original, targetText: reviewed.targetText });
  }
  return { ...change, actions };
}

/** Restore only changes proven to belong to these visible assistant messages.
 * Canonical text remains untouched; no editor preview or write is reconstructed. */
export async function restoreDocumentChangeHistory<T extends VisibleMessage>(
  input: Identity,
  messages: T[],
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
): Promise<Array<T & { change?: DocumentChangeRecord }>> {
  const ids = messages.filter(message => message.role === "agent").map(message => message.id);
  if (!ids.length) return messages;
  const rows = await db.$queryRaw<ChangeRow[]>`
    SELECT message.id AS "messageId", response.detail,
      decision."eventType" AS "decisionType", decision.detail AS decision
    FROM "AiMessage" message
    JOIN "AiConversation" conversation ON conversation.id = message."conversationId"
    JOIN "ClassroomParticipation" participation ON participation.id = conversation."participationId"
    JOIN "Enrollment" enrollment ON enrollment.id = participation."enrollmentId"
    JOIN "ClassroomInstance" instance ON instance.id = participation."instanceId"
    JOIN "Activity" activity ON activity.id = instance."activityId"
    JOIN "Chapter" chapter ON chapter.id = activity."chapterId"
    JOIN LATERAL (
      SELECT event.payload->'detail' AS detail
      FROM "AiInteractionEvent" event
      WHERE event."participationId" = participation.id AND event."userId" = ${input.studentId}
        AND event."offeringId" = enrollment."offeringId"
        AND event.actor = 'assistant' AND event."eventType" IN ('response', 'proposal')
        AND event.payload #>> '{legacy,stageKey}' IN (${input.stageKey}, ${input.threadStageKey})
        AND coalesce(event.payload #>> '{detail,workspaceKind}', 'document') = ${input.workspaceKind}
        AND coalesce(event.payload #>> '{legacy,conversationId}', 'legacy') = ${input.conversationId}
        AND coalesce(event.payload #>> '{detail,visibility}', 'student-and-teacher') = 'student-and-teacher'
        AND (event.payload #>> '{detail,messageId}' = message.id OR (
          event.payload #>> '{detail,messageId}' IS NULL AND event."requestId" IS NOT NULL
          AND (event."requestId" = message.metadata->>'requestId' OR EXISTS (
            SELECT 1 FROM "AiTask" task
            WHERE task."conversationId" = conversation.id AND task."createdById" = ${input.studentId}
              AND task."offeringId" = enrollment."offeringId"
              AND task."taskType" = 'DOCUMENT_COLLABORATION' AND task.status = 'COMPLETED'
              AND task.input->>'requestId' = event."requestId"
              AND task.input->>'participationId' = ${input.participationId}
              AND task.input->>'stageKey' = ${input.stageKey}
              AND task.input->>'workspaceKind' = ${input.workspaceKind}
              AND task.input->>'conversationId' = ${input.conversationId}
              AND task.output #> '{response,messages}' @> jsonb_build_array(jsonb_build_object('id', message.id, 'role', 'agent'))
          ))
        ))
        AND (jsonb_typeof(event.payload #> '{detail,suggestion}') = 'object'
          OR jsonb_typeof(event.payload #> '{detail,deliverable}') = 'object')
      ORDER BY event."createdAt" DESC, event.id DESC LIMIT 1
    ) response ON TRUE
    LEFT JOIN LATERAL (
      SELECT event."eventType", event.payload->'detail' AS detail
      FROM "AiInteractionEvent" event
      WHERE event."participationId" = participation.id AND event."userId" = ${input.studentId}
        AND event."offeringId" = enrollment."offeringId"
        AND event.actor = 'student' AND event."eventType" IN ('decision', 'undo')
        AND event.payload #>> '{legacy,stageKey}' IN (${input.stageKey}, ${input.threadStageKey})
        AND coalesce(event.payload #>> '{detail,workspaceKind}', 'document') = ${input.workspaceKind}
        AND coalesce(event.payload #>> '{legacy,conversationId}', 'legacy') = ${input.conversationId}
        AND event.payload #>> '{detail,contributionId}' = response.detail->>'contributionId'
      ORDER BY event."createdAt" DESC, event.id DESC LIMIT 1
    ) decision ON TRUE
    WHERE message.id IN (${Prisma.join(ids)}) AND message.role = 'assistant'
      AND (message."userId" IS NULL OR message."userId" = ${input.studentId})
      AND conversation.id = ${companionThreadId(input.courseId, input.studentId, input.threadStageKey)}
      AND conversation."userId" = ${input.studentId} AND enrollment."userId" = ${input.studentId}
      AND conversation."participationId" = ${input.participationId} AND participation."instanceId" = ${input.courseId}
      AND conversation."offeringId" = enrollment."offeringId" AND chapter."offeringId" = enrollment."offeringId"
      AND conversation.metadata->>'legacyStageKey' = ${input.threadStageKey}
      AND coalesce(message.metadata->>'conversationId', 'legacy') = ${input.conversationId}
      AND coalesce(message.metadata->>'visibility', 'student-and-teacher') = 'student-and-teacher'
      AND message.metadata->>'hiddenFromStudentAt' IS NULL`;
  const byMessage = new Map<string, DocumentChangeRecord>();
  const visibleIds = new Set(ids);
  for (const row of rows) {
    if (!visibleIds.has(row.messageId)) continue;
    const detail = object(row.detail);
    const contributionId = detail.contributionId;
    if (!isString(contributionId) || !contributionId) continue;
    const decision = object(row.decision);
    const status: DocumentChangeRecord["status"] = row.decisionType === "undo" ? "undone"
      : decision.decision === "adopted" ? "adopted"
        : decision.decision === "revision" || (decision.decision === "rejected" && decision.reason === "revision") ? "revision"
          : decision.decision === "rejected" ? "rejected" : "pending";
    const change = buildDocumentChangeRecord(savedResult(detail), contributionId, status);
    if (change) {
      const adopted = row.decisionType === "decision" && status === "adopted" && decision.appliedToDocument !== false;
      byMessage.set(row.messageId, adopted ? withAdoptedTargets(change, decision.documentActions) : change);
    }
  }
  const visible = await restorePreviouslyBlockedText(input, messages, db);
  return visible.map(message => {
    const change = byMessage.get(message.id);
    return change ? { ...message, change } : message;
  });
}
