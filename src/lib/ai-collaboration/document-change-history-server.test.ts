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

  const proposed = [
    { operation: "replace", targetText: "观察几天", content: "连续三天观察", description: "明确时间", anchorBlockId: "first" },
    { operation: "delete", targetText: "再次记录", content: "", description: "去除重复" },
  ];
  const reviewed = proposed.map(action => ({ ...action, targetText: action.targetText + "。", description: "客户端说明", anchorBlockId: "client" }));
  async function restoreWithActions(documentActions: unknown, decision = "adopted", decisionType = "decision", appliedToDocument = true) {
    db.$queryRaw.mockResolvedValue([{ ...row, detail: { contributionId: "proposal", deliverable: {
      title: "修改稿", content: "交付正文", documentActions: proposed,
    } }, decisionType, decision: { decision, documentActions, appliedToDocument } }]);
    const [restored] = await restoreDocumentChangeHistory(identity, [message], db);
    return restored.change;
  }

  it("records the approved current excerpts while retaining the original edit and description", async () => {
    const change = await restoreWithActions(reviewed);
    expect(change).toEqual({ contributionId: "proposal", status: "adopted", title: "修改稿", content: "交付正文",
      actions: proposed.map((action, i) => ({ ...action, targetText: reviewed[i].targetText })) });
  });

  it.each([
    ["legacy event", undefined],
    ["malformed list", {}],
    ["missing action", reviewed.slice(0, 1)],
    ["changed order", [...reviewed].reverse()],
    ["changed operation", [reviewed[0], { ...reviewed[1], operation: "replace" }]],
    ["changed content", [reviewed[0], { ...reviewed[1], content: "客户端提交的正文" }]],
    ["missing target", [reviewed[0], { ...reviewed[1], targetText: "  " }]],
    ["invalid description", [reviewed[0], { ...reviewed[1], description: null }]],
    ["invalid anchor", [reviewed[0], { ...reviewed[1], anchorBlockId: 42 }]],
  ])("retains all original excerpts for %s", async (_, actions) => {
    expect((await restoreWithActions(actions))?.actions).toEqual(proposed);
  });

  it("ignores reported targets on decisions that did not apply the edit", async () => {
    expect((await restoreWithActions(reviewed, "rejected"))?.actions).toEqual(proposed);
    expect((await restoreWithActions(reviewed, "adopted", "undo"))?.actions).toEqual(proposed);
    expect((await restoreWithActions(reviewed, "adopted", "decision", false))?.actions).toEqual(proposed);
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

  it("restores the complete original checklist only to its visible failed receipt, without an edit", async () => {
    const error = "本次修改未通过材料与位置校验，未准备写入。交付内容引入材料中没有的数字：一";
    const blocked = { ...message, projectSupport: { operationError: error, nextAction: "请重新核对。",
      sources: [], knowledgePoints: [], knowledgePointIds: [], retrievalStatus: "not-needed" as const } };
    const other = { ...blocked, id: "another", projectSupport: { ...blocked.projectSupport, operationError: undefined } };
    const body = "逐句审阅清单\n\n一项变化尚待验证。";
    const raw = JSON.stringify({ decision: "accepted", reason: "内部判断", deliverable: {
      content: body, documentActions: [{ operation: "none", content: "" }, { operation: "replace", content: "另一段已写好的草稿。" }],
    } });
    db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { messageId: blocked.id, raw }, { messageId: other.id, raw },
    ]);
    const [restored, untouched] = await restoreDocumentChangeHistory(identity, [blocked, other], db);
    expect(restored.content).toBe(body + "\n\n另一段已写好的草稿。");
    expect(restored.change).toBeUndefined();
    expect(restored.projectSupport.operationError).toBeUndefined();
    expect(restored.projectSupport.nextAction).toBeUndefined();
    expect(untouched).toEqual(other);
    const [query, ...values] = db.$queryRaw.mock.calls[1];
    expect(query.join("")).toContain("'{detail,requestAttemptId}' = t.input->>'token'");
    expect(values).toContain(identity.conversationId);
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
