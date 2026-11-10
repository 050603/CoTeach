import type { CompanionMessage } from "@/lib/session/types";

export const LEGACY_CONVERSATION_ID = "legacy";
export const MODEL_HISTORY_MAX_MESSAGES = 6;
export const MODEL_HISTORY_MAX_CHARS = 2_400;
const MODEL_HISTORY_MAX_MESSAGE_CHARS = 600;

export type ConversationHistoryBudget = {
  maxMessages: number;
  maxChars: number;
  maxMessageChars: number;
};

const DEFAULT_MODEL_HISTORY_BUDGET: ConversationHistoryBudget = {
  maxMessages: MODEL_HISTORY_MAX_MESSAGES,
  maxChars: MODEL_HISTORY_MAX_CHARS,
  maxMessageChars: MODEL_HISTORY_MAX_MESSAGE_CHARS,
};

// Document editing needs the agreed scope and the full proposed revision,
// which often span more than the compact general conversation window.
export const DOCUMENT_MODEL_HISTORY_BUDGET: Readonly<ConversationHistoryBudget> = {
  maxMessages: 12,
  maxChars: 24_000,
  maxMessageChars: 8_000,
};

function belongsToConversation(message: CompanionMessage, conversationId: string): boolean {
  if (conversationId === LEGACY_CONVERSATION_ID) {
    return !message.conversationId || message.conversationId === LEGACY_CONVERSATION_ID;
  }
  return message.conversationId === conversationId;
}

export function activeConversationId(messages: CompanionMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.triggerKind === "conversation-reset" && message.conversationId) {
      return message.conversationId;
    }
  }
  return LEGACY_CONVERSATION_ID;
}

export function visibleConversationMessages(
  messages: CompanionMessage[],
  conversationId: string,
): CompanionMessage[] {
  return messages.filter((message) =>
    belongsToConversation(message, conversationId)
    && !message.hiddenFromStudentAt
    && message.visibility === "student-and-teacher"
    && (message.role === "student" || message.role === "agent"));
}

export function modelConversationHistory(
  messages: CompanionMessage[],
  conversationId: string,
  budget: Readonly<ConversationHistoryBudget> = DEFAULT_MODEL_HISTORY_BUDGET,
): Array<{ role: "user" | "assistant"; content: string }> {
  const candidates = messages.filter((message) =>
    belongsToConversation(message, conversationId)
    && !message.excludedFromAiAt
    && (message.role === "student" || message.role === "agent"));
  const selected: Array<{ role: "user" | "assistant"; content: string }> = [];
  let remainingChars = budget.maxChars;

  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    if (selected.length >= budget.maxMessages || remainingChars <= 0) break;
    const message = candidates[index];
    const content = message.content.trim().slice(0, Math.min(
      budget.maxMessageChars,
      remainingChars,
    ));
    if (!content) continue;
    selected.push({
      role: message.role === "student" ? "user" : "assistant",
      content,
    });
    remainingChars -= content.length;
  }

  return selected.reverse();
}
