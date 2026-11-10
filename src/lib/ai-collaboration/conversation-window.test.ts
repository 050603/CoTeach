import { describe, expect, it } from "vitest";
import type { CompanionMessage } from "@/lib/session/types";
import {
  DOCUMENT_MODEL_HISTORY_BUDGET,
  LEGACY_CONVERSATION_ID,
  MODEL_HISTORY_MAX_CHARS,
  MODEL_HISTORY_MAX_MESSAGES,
  activeConversationId,
  modelConversationHistory,
  visibleConversationMessages,
} from "./conversation-window";

function message(input: Partial<CompanionMessage> & Pick<CompanionMessage, "id" | "role">): CompanionMessage {
  return {
    content: input.id,
    createdAt: "2026-08-25T00:00:00.000Z",
    visibility: "student-and-teacher",
    ...input,
  };
}

describe("AI collaboration conversation window", () => {
  it("keeps legacy messages current until a reset marker starts a new conversation", () => {
    const messages = [
      message({ id: "old", role: "student" }),
      message({
        id: "reset",
        role: "system-trigger",
        triggerKind: "conversation-reset",
        conversationId: "conversation-2",
        visibility: "teacher-only",
      }),
      message({ id: "new", role: "agent", conversationId: "conversation-2" }),
    ];
    expect(activeConversationId(messages)).toBe("conversation-2");
    expect(visibleConversationMessages(messages, "conversation-2").map((item) => item.id))
      .toEqual(["new"]);
    expect(visibleConversationMessages(messages, LEGACY_CONVERSATION_ID).map((item) => item.id))
      .toEqual(["old"]);
  });

  it("retains soft-deleted records but excludes them from UI and model context", () => {
    const messages = [
      message({ id: "visible", role: "student", conversationId: "current" }),
      message({
        id: "deleted",
        role: "agent",
        conversationId: "current",
        hiddenFromStudentAt: "2026-08-25T01:00:00.000Z",
        excludedFromAiAt: "2026-08-25T01:00:00.000Z",
      }),
    ];
    expect(visibleConversationMessages(messages, "current").map((item) => item.id))
      .toEqual(["visible"]);
    expect(modelConversationHistory(messages, "current").map((item) => item.content))
      .toEqual(["visible"]);
    expect(messages).toHaveLength(2);
  });

  it("uses only the newest bounded model context", () => {
    const messages = Array.from({ length: 12 }, (_, index) => message({
      id: `message-${index}`,
      role: index % 2 ? "agent" : "student",
      content: "字".repeat(700),
      conversationId: "current",
    }));
    const history = modelConversationHistory(messages, "current");
    expect(history.length).toBeLessThanOrEqual(MODEL_HISTORY_MAX_MESSAGES);
    expect(history.reduce((sum, item) => sum + item.content.length, 0))
      .toBeLessThanOrEqual(MODEL_HISTORY_MAX_CHARS);
    expect(history.at(-1)?.role).toBe("assistant");
    expect(history.every((item) => item.content.length <= 600)).toBe(true);
  });

  it("preserves earlier document scope and the end of a long agreed revision", () => {
    const scope = "只优化课堂导入的衔接，其他章节保持不变。";
    const revision = `${"课堂衔接方案。".repeat(160)}最后保留学生自主讨论，不替学生形成结论。`;
    const messages = [
      message({ id: "scope", role: "student", conversationId: "current", content: scope }),
      ...Array.from({ length: 6 }, (_, index) => message({
        id: `follow-up-${index}`, role: index % 2 ? "student" : "agent", conversationId: "current",
      })),
      message({ id: "revision", role: "agent", conversationId: "current", content: revision }),
      message({ id: "confirm", role: "student", conversationId: "current", content: "按这个方案改。" }),
      message({ id: "other-conversation", role: "student", conversationId: "other", content: "改写整篇。" }),
      message({ id: "deleted", role: "student", conversationId: "current", content: "删除结论。",
        excludedFromAiAt: "2026-08-25T01:00:00.000Z" }),
    ];
    const history = modelConversationHistory(messages, "current", DOCUMENT_MODEL_HISTORY_BUDGET);
    expect(history[0]).toEqual({ role: "user", content: scope });
    expect(history.at(-2)).toEqual({ role: "assistant", content: revision });
    expect(history.at(-1)?.content).toBe("按这个方案改。");
    expect(history).toHaveLength(9);
  });

  it("bounds document history by message count, per-message length and total characters", () => {
    const messages = Array.from({ length: 20 }, (_, index) => message({
      id: `document-${index}`, role: "student", conversationId: "current", content: `消息${index}`,
    }));
    const history = modelConversationHistory(messages, "current", DOCUMENT_MODEL_HISTORY_BUDGET);
    expect(history).toHaveLength(DOCUMENT_MODEL_HISTORY_BUDGET.maxMessages);
    expect(history[0].content).toBe("消息8");
    const longHistory = modelConversationHistory(messages.map((item) => ({
      ...item, content: `${item.content}${"长".repeat(10_000)}`,
    })), "current", DOCUMENT_MODEL_HISTORY_BUDGET);
    expect(longHistory.reduce((sum, item) => sum + item.content.length, 0))
      .toBe(DOCUMENT_MODEL_HISTORY_BUDGET.maxChars);
    expect(longHistory.every((item) => item.content.length <= DOCUMENT_MODEL_HISTORY_BUDGET.maxMessageChars)).toBe(true);
    expect(longHistory.at(-1)?.content).toMatch(/^消息19/u);
  });
});
