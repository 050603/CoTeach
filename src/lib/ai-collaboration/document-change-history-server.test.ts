import { beforeEach, describe, expect, it, vi } from "vitest";
import { companionThreadId } from "@/lib/companion/scoped-message-batch";
import { restoreDocumentChangeHistory } from "./document-change-history-server";

vi.mock("@/lib/db/client", () => ({ prisma: {} }));
const db = { $queryRaw: vi.fn() };
const identity = { courseId: "course", studentId: "student", participationId: "participation",
  stageKey: "make", workspaceKind: "document", threadStageKey: "ai-collaboration:make", conversationId: "current" };
const message = { id: "assistant", role: "agent" as const, content: "具体改动已准备好。" };
const suggestion = { operation: "replace", title: "明确时间", targetText: "观察几天",
  replacement: "连续三天观察", reason: "保留原有任务。" };
const row = { messageId: message.id, detail: { contributionId: "contribution", suggestion }, decisionType: null, decision: null };
beforeEach(() => { vi.resetAllMocks(); db.$queryRaw.mockResolvedValue([row]); });

describe("scoped document change history", () => {
  it.each([
    [null, null, "pending"],
    ["decision", { decision: "adopted" }, "adopted"],
    ["decision", { decision: "rejected" }, "rejected"],
    ["decision", { decision: "rejected", reason: "revision" }, "revision"],
    ["decision", { decision: "revision" }, "revision"],
    ["undo", { contributionId: "contribution" }, "undone"],
    ["decision", { decision: "unknown" }, "pending"],
  ])("restores the latest %s decision as %s", async (decisionType, decision, status) => {
    db.$queryRaw.mockResolvedValue([{ ...row, decisionType, decision }]);
    const original = structuredClone(message);
    const [restored] = await restoreDocumentChangeHistory(identity, [message], db);
    expect(restored).toMatchObject({ ...message, change: { contributionId: "contribution", status,
      actions: [{ targetText: suggestion.targetText, content: suggestion.replacement }] } });
    expect(message).toEqual(original);
  });

  it("returns no-op deliverables as reviewable history with their original text", async () => {
    db.$queryRaw.mockResolvedValue([{ ...row, detail: { contributionId: "reference", deliverable: {
      title: "资料说明", content: "完整参考资料", documentActions: [{ operation: "none", targetText: "", content: "", description: "仅供阅读" }],
    } }, decisionType: "decision", decision: { decision: "adopted", appliedToDocument: false } }]);
    const [restored] = await restoreDocumentChangeHistory(identity, [message], db);
    expect(restored.change).toMatchObject({ status: "adopted", content: "完整参考资料", actions: [{ operation: "none" }] });
  });

  it("uses visible message IDs and complete actor/workspace/conversation ownership instead of text matching", async () => {
    const student = { id: "student-message", role: "student" as const, content: "请修改" };
    await restoreDocumentChangeHistory(identity, [student, message], db);
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    const [query, ...values] = db.$queryRaw.mock.calls[0];
    const sql = query.join("");
    for (const predicate of [
      "event.actor = 'assistant'", "event.actor = 'student'", "event.\"eventType\" IN ('response', 'proposal')",
      "event.\"eventType\" IN ('decision', 'undo')", "'{detail,messageId}' = message.id", "message.metadata->>'requestId'",
      "task.status = 'COMPLETED'", "jsonb_build_object('id', message.id, 'role', 'agent')",
      "conversation.\"participationId\" =", "participation.\"instanceId\" =", "enrollment.\"userId\" =",
      "chapter.\"offeringId\" = enrollment.\"offeringId\"", "'{detail,workspaceKind}'", "'{legacy,conversationId}'",
      "message.metadata->>'hiddenFromStudentAt' IS NULL", "ORDER BY event.\"createdAt\" DESC, event.id DESC LIMIT 1",
    ]) expect(sql).toContain(predicate);
    expect(values).toEqual(expect.arrayContaining([identity.courseId, identity.studentId, identity.participationId,
      identity.stageKey, identity.workspaceKind, identity.conversationId, identity.threadStageKey,
      companionThreadId(identity.courseId, identity.studentId, identity.threadStageKey)]));
    expect(sql).not.toMatch(/event\.content\s*=/);
    const joinedIds = values.find(value => value && typeof value === "object" && "values" in value) as { values: unknown[] };
    expect(joinedIds.values).toEqual([message.id]);
  });

  it("does no query without visible assistant messages", async () => {
    const messages = [{ id: "student", role: "student" as const }];
    expect(await restoreDocumentChangeHistory(identity, messages, db)).toBe(messages);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("does not expose malformed or unassociated historical details", async () => {
    db.$queryRaw.mockResolvedValue([
      { ...row, messageId: "hidden" },
      { ...row, detail: { suggestion } },
      { ...row, detail: { contributionId: "bad", suggestion: { ...suggestion, replacement: null } } },
      { ...row, detail: { contributionId: "bad", deliverable: { title: "x", content: "x", documentActions: [{ operation: "replace" }] } } },
    ]);
    expect(await restoreDocumentChangeHistory(identity, [message], db)).toEqual([message]);
  });
});
