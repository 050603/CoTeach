import { NextRequest } from "next/server";
import type { AiInteractionEvent, CompanionMessage } from "@/lib/session/types";
import { buildStudentAiInteractionTurns } from "@/lib/ai-collaboration/interaction-transcript";
import { companionLimiter, getClientIp, rateLimitKey } from "@/lib/auth/rate-limit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { register } from 'prom-client';
const mocks = vi.hoisted(() => ({ claim: vi.fn(), receipt: vi.fn(), model: vi.fn(), scope: vi.fn(), readScope: vi.fn(), authentication: vi.fn(), audit: vi.fn(), complete: vi.fn(), fail: vi.fn(), thread: vi.fn(), pair: vi.fn(), requests: vi.fn(), historicalReceipts: vi.fn(), messageIds: [] as string[], replyPrompts: vi.fn(), cancel: vi.fn(), enqueue: vi.fn(), prepare: vi.fn(), support: vi.fn(), memories: vi.fn() }));
vi.mock("@/lib/ai-collaboration/document-review-queue", async original => ({
  ...await original<typeof import("@/lib/ai-collaboration/document-review-queue")>(),
  enqueueDocumentReview: mocks.enqueue, assertDocumentReviewScope: vi.fn(),
}));
vi.mock("@/lib/ai-collaboration/legacy-scope", () => ({ authenticateLegacyAiStudent: mocks.authentication }));
vi.mock("@/lib/ai-collaboration/document-course-context", () => ({ getDocumentCourseContext: mocks.scope }));
vi.mock("@/lib/ai-collaboration/document-read-context", () => ({ getDocumentReadContext: mocks.readScope }));
vi.mock("@/lib/db/client", () => ({ prisma: { $queryRaw: mocks.historicalReceipts }, isDatabaseConfigured: () => true }));
vi.mock("@/lib/companion/server-store", () => ({ getCompanionThread: mocks.thread, getCompanionThreadPair: mocks.pair,
  appendCompanionMessages: vi.fn(), softDeleteCompanionMessage: vi.fn(),
  companionMessage: (message: { createdAt?: string }) => ({ ...message, id: mocks.messageIds.shift() ?? crypto.randomUUID(), createdAt: message.createdAt ?? new Date().toISOString() }) }));
vi.mock("@/lib/ai-collaboration/document-policy", async original => ({
  ...await original<typeof import("@/lib/ai-collaboration/document-policy")>(),
  buildDocumentCollaborationPrompts: () => ({ system: "policy", user: "request" }),
}));
vi.mock("@/lib/ai-collaboration/document-comment-policy", async original => {
  const actual = await original<typeof import("@/lib/ai-collaboration/document-comment-policy")>();
  return { ...actual, buildDocumentCommentReplyPrompts: (...args: Parameters<typeof actual.buildDocumentCommentReplyPrompts>) => {
    const controlled = mocks.replyPrompts(...args);
    return controlled ?? actual.buildDocumentCommentReplyPrompts(...args);
  } };
});
vi.mock("@/lib/ai-collaboration/project-support-server", () => ({
  resolveProjectSupportContext: mocks.support,
  listProjectMemories: mocks.memories, projectMemoryContinuation: () => null, dismissProjectMemories: vi.fn(), saveProjectMemoryCandidates: vi.fn(),
}));
vi.mock("@/lib/ai-collaboration/project-support-types", () => ({ normalizeProjectSupportOutput: () => ({ details: {}, memoryCandidates: [] }) }));
vi.mock("@/lib/ai-collaboration/audit-outbox", () => ({ appendDurableAiInteractionEvents: mocks.audit }));
vi.mock("@/lib/llm/client", () => ({ callLLM: mocks.model, parseLLMJson: JSON.parse }));
vi.mock("@/lib/observability/classroom-ai", () => ({ recordAiCacheEvent: vi.fn(), withClassroomAiUsage: (_scope: unknown, operation: () => unknown) => operation() }));
vi.mock("@/lib/ai-collaboration/document-request-store", () => ({ claimDocumentRequest: mocks.claim, getDocumentRequest: mocks.receipt,
  cancelDocumentRequest: mocks.cancel, completeDocumentRequest: mocks.complete, failDocumentRequest: mocks.fail,
  readDocumentRequestReceipt: vi.fn(), prepareDocumentRequestResponse: mocks.prepare, listDocumentRequests: mocks.requests }));
import { LlmCallFailedError } from "@/lib/llm/errors";
import { CourseAdmissionTimeoutError } from "@/lib/db/transaction-retry";
import { PlatformError } from "@/lib/platform/repository";
import { GET, POST } from "./route";
import { executeQueuedDocumentReview } from "@/lib/ai-collaboration/document-handlers";
import type { DocumentReviewSnapshot } from "@/lib/ai-collaboration/document-review-queue";
import { DOCUMENT_COMMENT_REVIEW_VERSION } from "@/lib/ai-collaboration/document-comment-policy";

// Quality regressions cross both boundaries explicitly: POST only accepts the
// immutable input, then the worker executes it independently of that request.
async function submitAndExecuteReview(request: NextRequest) {
  const accepted = await POST(request);
  expect(accepted.status).toBe(202);
  const input = mocks.enqueue.mock.calls.at(-1)![0];
  const claim = await mocks.claim(input.task);
  return executeQueuedDocumentReview({ id: "test-review-task", token: claim.token, attemptCount: 1,
    snapshot: { version: 1, ...input, guard: { templateVersionId: "template", stageVersion: 1, stageIndex: 0, offeringId: "offering" } } as DocumentReviewSnapshot,
  }, new AbortController().signal);
}

const body = { courseId: "course", studentId: "student", stageKey: "make", requestId: "request-1", intent: "check",
  conversationId: "legacy", message: "请检查证据", documentHtml: "<p>我的观察记录</p>" };
const post = () => POST(new NextRequest("http://localhost/api/ai-collaboration/document", { method: "POST", body: JSON.stringify(body) }));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.support.mockResolvedValue({ promptContext: "support", sources: [], knowledgePointLabels: [] });
  mocks.memories.mockResolvedValue([]);
  mocks.authentication.mockResolvedValue({ studentId: "student", participationId: "participation", claims: { sub: "student", role: "student", sv: 1 } });
  mocks.readScope.mockResolvedValue({ student: { id: "student" }, currentStageKey: "make", makeArtifactMode: "document" });
  const identityRequest = new Request("http://localhost");
  companionLimiter.reset(rateLimitKey(identityRequest, getClientIp(identityRequest)));
  companionLimiter.reset(rateLimitKey(identityRequest, 'student'));
  mocks.messageIds.length = 0;
  mocks.historicalReceipts.mockResolvedValue([]);
  mocks.thread.mockResolvedValue({ messages: [] });
  mocks.pair.mockResolvedValue([{ messages: [] }, { messages: [] }]);
  mocks.fail.mockResolvedValue(true);
  mocks.prepare.mockResolvedValue(true);
  mocks.enqueue.mockImplementation(async ({ task }) => ({ kind: "queued", state: { requestId: task.requestId, status: "processing", phase: "queued", documentVersion: task.documentVersion, retryable: false } }));
  mocks.cancel.mockResolvedValue({ status: "cancelled" });
  mocks.scope.mockResolvedValue({ id: "course", name: "观察课", students: [{ id: "student", name: "Student" }],
    stages: [{ key: "make" }], currentStageIndex: 0, content: {} });
});
afterEach(() => vi.restoreAllMocks());

describe("document route request admission and replay", () => {
  it("returns the real busy code and request identity when claim admission rejects", async () => {
    mocks.claim.mockRejectedValue(new CourseAdmissionTimeoutError());
    const response = await post();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "COURSE_BUSY", requestId: "request-1", status: "failed", retryable: true });
    expect(mocks.model).not.toHaveBeenCalled();
  });

  it("replays the immutable completed response without another model call", async () => {
    mocks.claim.mockResolvedValue({ kind: "existing", state: { status: "completed", response: { result: { kind: "discussion", message: "核对原始记录" } } } });
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ requestId: "request-1", status: "completed", result: { message: "核对原始记录" } });
    expect(mocks.model).not.toHaveBeenCalled();
  });

  it("preserves scope rejection instead of acknowledging a receipt", async () => {
    mocks.scope.mockRejectedValue(new PlatformError("FORBIDDEN", "无权访问该课堂", 403));
    const response = await post();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "FORBIDDEN", requestId: "request-1", status: "failed", retryable: false });
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it("keeps unexpected claim errors as failures without exposing internal details", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.claim.mockRejectedValue(new Error("private infrastructure detail"));
    const response = await post();
    expect(response.status).toBe(503);
    const result = await response.json();
    expect(result).toMatchObject({ error: "DATABASE_UNAVAILABLE", requestId: "request-1", status: "failed" });
    expect(JSON.stringify(result)).not.toContain("private infrastructure detail");
  });

  it("returns a structured polling failure when reading the receipt is unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.receipt.mockRejectedValue(new Error("connection unavailable"));
    const response = await GET(new NextRequest("http://localhost/api/ai-collaboration/document?courseId=course&studentId=student&stageKey=make&requestId=request-1"));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "DATABASE_UNAVAILABLE", requestId: "request-1", status: "failed" });
  });

  it("retains a failed question in its error batch and uses the identical request fact after a successful retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.claim.mockResolvedValueOnce({ kind: "run", token: "attempt-1", history: [] })
      .mockResolvedValueOnce({ kind: "run", token: "attempt-2", history: [] });
    mocks.model.mockRejectedValueOnce(new Error("provider unavailable"))
      .mockResolvedValueOnce(JSON.stringify({ kind: "discussion", message: "核对原始记录", focus: "证据" }));
    mocks.complete.mockResolvedValue(true);
    const failure = await post();
    expect(failure.status).toBe(503);
    const failedBatch = mocks.audit.mock.calls.at(-1)![0];
    expect(failedBatch).toEqual([
      expect.objectContaining({ eventType: "request", actorRole: "student", content: body.message, requestId: body.requestId }),
      expect.objectContaining({ eventType: "error", id: "document-failure:attempt-1", payload: expect.objectContaining({ requestAttemptId: "attempt-1" }) }),
    ]);
    expect(failedBatch[0]).not.toHaveProperty("id");
    const success = await post();
    expect(success.status).toBe(200);
    const successfulBatch = mocks.audit.mock.calls.at(-1)![0];
    expect(successfulBatch.find((event: { eventType: string }) => event.eventType === "request")).toEqual(failedBatch[0]);
    // audit-store hashes these exact fields; its separate persistence regression
    // verifies that replaying the identical fact creates no second question.
    expect(mocks.model).toHaveBeenCalledTimes(2);
  });
});


describe("document comment reply chronology", () => {
  it("keeps POST, stored refresh and export in question/answer order when completion timestamps and reverse IDs would tie", async () => {
    const requestedAt = "2026-10-16T03:56:13.000Z";
    const completedAt = "2026-10-16T03:56:21.093Z";
    const initialAt = "2026-10-16T03:56:12.672Z";
    const commentId = "comment-1";
    const initial = { id: "initial-comment", role: "agent" as const, content: "请核对原始日志。",
      createdAt: initialAt, visibility: "student-and-teacher" as const, conversationId: commentId };
    const persisted: CompanionMessage[] = [
      { id: "meta", role: "system-trigger", content: `OPENPBL_DOCUMENT_COMMENT_META:${JSON.stringify({
        id: commentId, blockIndex: 0, targetText: "原始日志", createdAt: initialAt,
      })}`, createdAt: initialAt, visibility: "teacher-only", conversationId: commentId }, initial,
    ];
    const storedThread = async (_course: string, _student: string, stage: string) => ({
      messages: stage === "ai-collaboration-comments:make" ? [...persisted].sort((left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)) : [],
    });
    mocks.thread.mockImplementation(storedThread);
    mocks.pair.mockImplementation((course: string, student: string, keys: readonly string[]) =>
      Promise.all(keys.map(stage => storedThread(course, student, stage))));
    mocks.messageIds.push("z-student-question", "a-ai-answer");
    mocks.claim.mockResolvedValue({ kind: "run", token: "reply-attempt", createdAt: requestedAt,
      history: [{ role: "assistant", content: initial.content }] });
    mocks.model.mockResolvedValue(JSON.stringify({ kind: "discussion", message: "先检查原始记录中的两个数字。" }));
    mocks.complete.mockImplementation(async ({ messages }: { messages: CompanionMessage[] }) => {
      persisted.push(...structuredClone(messages)); return true;
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(completedAt));
    try {
      const response = await POST(new NextRequest("http://localhost/api/ai-collaboration/document", {
        method: "POST", body: JSON.stringify({ ...body, action: "reply-document-comment", commentThreadId: commentId,
          requestId: "reply-request", message: "请只说明需要核验的数字，不修改正文。", documentHtml: "<p>我的原始日志</p>" }),
      }));
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result.commentThread.comments.map((message: { role: string; createdAt: string }) => [message.role, message.createdAt]))
        .toEqual([["assistant", initialAt], ["student", requestedAt], ["assistant", completedAt]]);
      const storedReply = mocks.complete.mock.calls[0][0].messages;
      expect(storedReply.map((message: CompanionMessage) => [message.id, message.createdAt]))
        .toEqual([["z-student-question", requestedAt], ["a-ai-answer", completedAt]]);
      const refresh = await GET(new NextRequest("http://localhost/api/ai-collaboration/document?courseId=course&studentId=student&stageKey=make"));
      expect(refresh.status).toBe(200);
      const history = await refresh.json();
      expect(history.commentThreads.find((thread: { id: string }) => thread.id === commentId).comments)
        .toEqual(result.commentThread.comments);
      const audit = mocks.audit.mock.calls.at(-1)![0] as AiInteractionEvent[];
      expect(audit.map(event => [event.actorRole, event.createdAt])).toEqual([["student", requestedAt], ["ai", completedAt]]);
      // audit-store stores the real occurrence time in legacy.occurredAt;
      // database receipt timestamps can still tie and sort by reverse IDs.
      const exported = audit.map((event, index) => ({ ...event, id: index ? "a-answer-event" : "z-question-event",
        createdAt: completedAt, payload: { ...event.payload, occurredAt: event.createdAt } }));
      const [turn] = buildStudentAiInteractionTurns(exported);
      expect(turn.messages.map(message => [message.role, message.content, message.occurredAt]))
        .toEqual(result.commentThread.comments.slice(-2).map((message: { role: string; content: string; createdAt: string }) =>
          [message.role === "assistant" ? "ai" : "student", message.content, message.createdAt]));
      expect(mocks.model).toHaveBeenCalledOnce();
      expect(mocks.complete).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
});


describe("old comment reply history uses its durable receipt", () => {
  it("restores the actual old tied IDs for GET and the next reply prompt without rewriting old records", async () => {
    const at = "2026-10-16T03:56:21.093Z";
    const commentId = "document-comment-3f66d651-129f-42f2-9d7d-f07970e634a6";
    const oldRequestId = "document-comment-ai-request-mvafqx5o-ztvej";
    const question = { id: "companion-message-d093f88b-154c-4333-ba14-1d1bb0794536", role: "student" as const,
      content: "请核对已有数字。", createdAt: at };
    const answer = { id: "companion-message-5f1fc50b-3eb2-454b-a1e7-de3de098ca36", role: "assistant" as const,
      content: "先看原始日志。", createdAt: at };
    const stored = [answer, question].map(comment => ({ ...comment, role: comment.role === "assistant" ? "agent" : "student",
      visibility: "student-and-teacher", conversationId: commentId }));
    const before = structuredClone(stored);
    const storedThread = async (_course: string, _student: string, stage: string) => ({
      messages: stage === "ai-collaboration-comments:make" ? [
        { id: "meta", role: "system-trigger", visibility: "teacher-only", createdAt: at,
          content: `OPENPBL_DOCUMENT_COMMENT_META:${JSON.stringify({ id: commentId, blockIndex: 0, targetText: "原始日志", createdAt: at })}` },
        ...stored,
      ] : [],
    });
    mocks.thread.mockImplementation(storedThread);
    mocks.pair.mockImplementation((course: string, student: string, keys: readonly string[]) =>
      Promise.all(keys.map(stage => storedThread(course, student, stage))));
    mocks.historicalReceipts.mockResolvedValue([{ taskId: "old-task", requestId: oldRequestId, responseRequestId: oldRequestId,
      threadId: commentId, responseThreadId: commentId, question, answer }]);
    const refreshed = await GET(new NextRequest("http://localhost/api/ai-collaboration/document?courseId=course&studentId=student&stageKey=make"));
    expect(refreshed.status).toBe(200);
    const history = await refreshed.json();
    expect(history.commentThreads[0].comments).toEqual([question, answer]);
    mocks.claim.mockImplementation(async input => ({ kind: "run", token: "next-attempt", createdAt: "2026-10-16T03:57:00.000Z", history: input.history }));
    mocks.model.mockResolvedValue(JSON.stringify({ kind: "discussion", message: "请继续核对既有记录。" }));
    mocks.complete.mockResolvedValue(true);
    const reply = await POST(new NextRequest("http://localhost/api/ai-collaboration/document", { method: "POST", body: JSON.stringify({
      ...body, action: "reply-document-comment", requestId: "next-request", commentThreadId: commentId,
      message: "请只说明下一步，不修改正文。", documentHtml: "<p>我的原始日志</p>",
    }) }));
    expect(reply.status).toBe(200);
    expect(mocks.claim.mock.calls[0][0].history).toEqual([{ role: "user", content: question.content }, { role: "assistant", content: answer.content }]);
    expect((await reply.json()).commentThread.comments.slice(0, 2)).toEqual([question, answer]);
    expect(stored).toEqual(before); expect(mocks.historicalReceipts).toHaveBeenCalledTimes(2);
  });
});


const reviewPost = () => submitAndExecuteReview(new NextRequest("http://localhost/api/ai-collaboration/document", {
  method: "POST", body: JSON.stringify({ ...body, requestId: "review-next", action: "proactive-document-comments",
    paragraphs: [{ candidateId: "block:one", blockId: "one", blockIndex: 0, targetText: "我们在校园记录了两次鸟类数量，需要核对相同观察时长和原始数据。" }] }),
}));

describe("background admission and comment preparation cleanup", () => {
  it("allows a review alongside a pending manual request when the real priority pool has room", async () => {
    let finish!: (value: string) => void;
    mocks.claim.mockResolvedValue({ kind: "run", token: "attempt", history: [] });
    mocks.complete.mockResolvedValue(true);
    mocks.model.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(JSON.stringify({ checkedCandidateIds: ["block:one"], complete: true, comments: [] }));
    const manual = post();
    try {
      await vi.waitFor(() => expect(mocks.model).toHaveBeenCalledTimes(1));
      const review = await reviewPost();
      expect(review.status).toBe(200);
      expect(mocks.model).toHaveBeenCalledTimes(2);
    } finally {
      finish?.(JSON.stringify({ kind: "discussion", message: "核对原始记录", focus: "证据" }));
      await manual;
    }
  });

  it("fails a claimed reply when prompt construction throws and removes its cancellation controller", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const at = "2026-01-01T00:00:00.000Z";
    mocks.thread.mockResolvedValue({ messages: [
      { id: "meta", role: "system-trigger", createdAt: at,
        content: 'OPENPBL_DOCUMENT_COMMENT_META:' + JSON.stringify({ id: "comment-one", blockIndex: 0, targetText: "原始记录", createdAt: at }) },
      { id: "comment", role: "agent", conversationId: "comment-one", content: "请核对原始记录", createdAt: at },
    ] });
    mocks.claim.mockResolvedValue({ kind: "run", token: "reply-attempt", history: [] });
    mocks.replyPrompts.mockImplementationOnce(() => { throw new Error("synthetic prompt construction failure"); });
    const payload = { ...body, action: "reply-document-comment", commentThreadId: "comment-one", requestId: "reply-fault" };
    const response = await POST(new NextRequest("http://localhost/api/ai-collaboration/document", { method: "POST", body: JSON.stringify(payload) }));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await response.json()).toMatchObject({ requestId: "reply-fault", status: "failed" });
    expect(mocks.fail).toHaveBeenCalledWith(expect.objectContaining({ requestId: "reply-fault", token: "reply-attempt" }));
    expect(mocks.model).not.toHaveBeenCalled();
    // The existing cancellation API reveals whether a stale controller survived.
    const abort = vi.spyOn(AbortController.prototype, "abort");
    const cancelled = await POST(new NextRequest("http://localhost/api/ai-collaboration/document", { method: "POST", body: JSON.stringify({ ...payload, action: "cancel-request" }) }));
    expect(cancelled.status).toBe(200);
    expect(abort).not.toHaveBeenCalled();
    mocks.thread.mockResolvedValue({ messages: [] });
    mocks.complete.mockResolvedValue(true);
    mocks.model.mockResolvedValue(JSON.stringify({ checkedCandidateIds: ["block:one"], complete: true, comments: [] }));
    expect((await reviewPost()).status).toBe(200);
  });
});


describe("persisted comment anchor projection", () => {
  it.each([undefined, 1] as const)("retains anchor version %s through the existing scoped history route", async anchorVersion => {
    const at = "2026-10-16T05:01:11.391Z";
    mocks.pair.mockResolvedValue([{ messages: [] }, { messages: [
      { id: "anchor-meta", role: "system-trigger", createdAt: at,
        content: "OPENPBL_DOCUMENT_COMMENT_META:" + JSON.stringify({ id: "anchor-thread", blockId: "saved-block", anchorVersion,
          blockIndex: 0, blockText: "原始日志4只，汇总40只。", targetText: "汇总40只", createdAt: at }) },
      { id: "anchor-answer", role: "agent", conversationId: "anchor-thread", createdAt: at, content: "请核对日志与汇总数字。" },
    ] }]);
    const response = await GET(new NextRequest("http://localhost/api/ai-collaboration/document?courseId=course&studentId=student&stageKey=make"));
    expect(response.status).toBe(200);
    const thread = (await response.json()).commentThreads.find((item: { id: string }) => item.id === "anchor-thread");
    expect(thread).toMatchObject({ blockId: "saved-block", blockText: "原始日志4只，汇总40只。" });
    expect(thread.anchorVersion).toBe(anchorVersion);
    expect(mocks.model).not.toHaveBeenCalled();
  });
});


it.each([false, true])("binds a new comment to persistent identity only when reviewed HTML contains it (persisted=%s)", async persisted => {
  const paragraph = "调查记录显示8人中5人支持。我们却据此确定所有同学都支持该方案，准备把这个结论直接放进汇报稿。";
  mocks.claim.mockResolvedValue({ kind: "run", token: "anchor-review", history: [] });
  mocks.complete.mockResolvedValue(true);
  mocks.model.mockResolvedValue(JSON.stringify({ checkedCandidateIds: ["block:one"], complete: true, comments: [{
    candidateId: "block:one", severity: "critical", needsInterventionNow: true, issueType: "数据矛盾",
    quotedText: "所有同学都支持该方案", evidenceSource: "document", evidenceQuote: "8人中5人支持",
    impact: "汇报会把局部支持夸大为全体结论", comment: "记录是8人中5人支持，这里写所有同学都支持。请先核对人数和结论范围。",
  }] }));
  const response = await submitAndExecuteReview(new NextRequest("http://localhost/api/ai-collaboration/document", { method: "POST", body: JSON.stringify({
    ...body, action: "proactive-document-comments", requestId: "new-anchor-review",
    documentHtml: `<p${persisted ? ' data-openpbl-block-id="one"' : ''}>${paragraph}</p>`,
    paragraphs: [{ candidateId: "block:one", blockId: "one", blockIndex: 0, targetText: paragraph }],
  }) }));
  expect(response.status).toBe(200);
  const payload = await response.json(); expect(payload.commentThreads).toHaveLength(1);
  expect(payload.commentThreads[0].anchorVersion).toBe(persisted ? 1 : undefined);
  const committed = mocks.complete.mock.calls.at(-1)![0];
  const metaMessage = committed.messages.find((message: CompanionMessage) => message.content.startsWith("OPENPBL_DOCUMENT_COMMENT_META:"));
  expect(JSON.parse(metaMessage.content.slice("OPENPBL_DOCUMENT_COMMENT_META:".length)).anchorVersion).toBe(persisted ? 1 : undefined);
});


describe("batch review required JSON fields and bounded repair", () => {
  const paragraph = "观察表记载东侧40只、西侧7只。汇报稿准备直接使用两个地点总计44只作为最终结论。";
  const comment = {
    candidateId: "block:one", severity: "critical", needsInterventionNow: true, issueType: "数据矛盾",
    quotedText: "两个地点总计44只", evidenceSource: "document", evidenceQuote: "东侧40只、西侧7只",
    impact: "错误总数会直接进入汇报稿并影响验证结果", comment: "40加7是47，与总计44对不上。可以先核对分项和总计，再确定汇报数字。",
  };
  const batch = (comments: unknown[]) => ({ checkedCandidateIds: ["block:one"], complete: true, comments });
  const request = () => submitAndExecuteReview(new NextRequest("http://localhost/api/ai-collaboration/document", { method: "POST", body: JSON.stringify({
    ...body, action: "proactive-document-comments", requestId: "required-field-review",
    documentHtml: `<p data-openpbl-block-id="one">${paragraph}</p>`,
    paragraphs: [{ candidateId: "block:one", blockId: "one", blockIndex: 0, targetText: paragraph }],
  }) }));
  const prepare = () => {
    mocks.claim.mockResolvedValue({ kind: "run", token: "required-field-attempt", history: [] });
    mocks.complete.mockResolvedValue(true);
  };

  it("repairs missing evidenceSource using the existing second call while retaining both raw outputs", async () => {
    prepare();
    const incomplete: Record<string, unknown> = { ...comment }; delete incomplete.evidenceSource;
    const firstRaw = JSON.stringify(batch([incomplete])); const repairedRaw = JSON.stringify(batch([comment]));
    mocks.model.mockResolvedValueOnce(firstRaw).mockResolvedValueOnce(repairedRaw);
    const response = await request(); expect(response.status).toBe(200);
    const result = await response.json(); expect(result.commentThreads).toHaveLength(1);
    expect(result.commentThreads[0]).toMatchObject({ targetText: comment.quotedText, evidenceSource: "document", evidenceQuote: comment.evidenceQuote });
    expect(result.reviewDecision.rawOutputs).toEqual([
      expect.objectContaining({ attempt: 1, validation: "invalid-schema", schemaIssues: ["comments[0].evidenceSource:EXPECTED_DOCUMENT_OR_COURSE"] }),
      expect.objectContaining({ attempt: 2, validation: "valid" }),
    ]);
    expect(mocks.audit).toHaveBeenNthCalledWith(1, [expect.objectContaining({ content: firstRaw,
      payload: expect.objectContaining({ validation: "invalid-schema", schemaIssues: ["comments[0].evidenceSource:EXPECTED_DOCUMENT_OR_COURSE"] }) })]);
    expect(mocks.audit).toHaveBeenNthCalledWith(2, [expect.objectContaining({ content: repairedRaw,
      payload: expect.objectContaining({ validation: "valid" }) })]);
    expect(mocks.model).toHaveBeenCalledTimes(2); expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(mocks.model.mock.calls[1][1].abortSignal).toBe(mocks.model.mock.calls[0][1].abortSignal);
    expect(mocks.complete).toHaveBeenCalledTimes(1); expect(mocks.fail).not.toHaveBeenCalled();
  });

  it("keeps an actual empty comments array valid without another model call", async () => {
    prepare(); mocks.model.mockResolvedValue(JSON.stringify(batch([])));
    const response = await request(); expect(response.status).toBe(200);
    const result = await response.json(); expect(result.commentThreads).toEqual([]);
    expect(result.reviewDecision).toMatchObject({ outcome: "no-comment", reasonCodes: ["MODEL_NO_COMMENT"] });
    expect(result.reviewDecision.rawOutputs).toEqual([expect.objectContaining({ attempt: 1, validation: "valid" })]);
    expect(mocks.model).toHaveBeenCalledTimes(1); expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it.each([
    { patch: { evidenceSource: "invented" }, issue: "comments[0].evidenceSource:EXPECTED_DOCUMENT_OR_COURSE" },
    { patch: { quotedText: undefined }, issue: "comments[0].quotedText:REQUIRED_STRING" },
    { patch: { severity: "urgent" }, issue: "comments[0].severity:EXPECTED_CRITICAL_IMPROVEMENT_OR_STYLE" },
  ])("retains invalid field $issue after exhausting only the existing two attempts", async ({ patch, issue }) => {
    prepare(); vi.spyOn(console, "error").mockImplementation(() => undefined);
    const raw = JSON.stringify(batch([{ ...comment, ...patch }])); mocks.model.mockResolvedValue(raw);
    const response = await request(); expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mocks.model).toHaveBeenCalledTimes(2); expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.fail).toHaveBeenCalledWith(expect.objectContaining({ requestId: "required-field-review", error: "AI_RESPONSE_INVALID_STRUCTURE" }));
    const errorEvents = mocks.audit.mock.calls.flatMap(([events]) => events)
      .filter(event => event.eventType === "error");
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].payload).toMatchObject({ failureKind: "invalid-output", rawOutputs: [
      expect.objectContaining({ attempt: 1, validation: "invalid-schema", schemaIssues: [issue] }),
      expect.objectContaining({ attempt: 2, validation: "invalid-schema", schemaIssues: [issue] }),
    ] });
  });

  it("does not start a repair after the original execution deadline has expired", async () => {
    prepare(); const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const incomplete: Record<string, unknown> = { ...comment }; delete incomplete.evidenceSource;
    mocks.model.mockResolvedValue(JSON.stringify(batch([incomplete])));
    mocks.audit.mockImplementationOnce(async () => { controller.abort(); });
    const response = await request(); expect(response.status).toBe(504);
    expect(timeout).toHaveBeenCalledWith(110000); expect(mocks.model).toHaveBeenCalledTimes(1);
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.fail).toHaveBeenCalledWith(expect.objectContaining({ error: "AI_COLLABORATION_TIMEOUT" }));
  });

  it("leaves independent-evidence rejection to the unchanged normalizer rather than forcing a comment", async () => {
    prepare(); mocks.model.mockResolvedValue(JSON.stringify(batch([{ ...comment, evidenceQuote: comment.quotedText }])));
    const response = await request(); expect(response.status).toBe(200);
    const result = await response.json(); expect(result.commentThreads).toEqual([]);
    expect(result.reviewDecision).toMatchObject({ outcome: "no-comment", reasonCodes: ["NORMALIZATION_FILTERED"] });
    expect(mocks.model).toHaveBeenCalledTimes(1); expect(mocks.fail).not.toHaveBeenCalled();
  });
});


describe("durable batch review HTTP contract", () => {
  const request = () => new NextRequest("http://localhost/api/ai-collaboration/document", { method: "POST", body: JSON.stringify({
    ...body, action: "proactive-document-comments", paragraphs: [{ candidateId: "block:one", blockId: "one", blockIndex: 0, targetText: "观察表记载东侧40只、西侧7只，需要核对合计数。" }],
  }) });
  it("returns 202 without claiming a model execution or calling the provider", async () => {
    const response = await POST(request());
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ requestId: "request-1", status: "processing", phase: "queued", retryAfterMs: 5000 });
    expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ documentHtml: body.documentHtml,
      course: expect.objectContaining({ id: "course" }), task: expect.objectContaining({ requestId: "request-1" }) }), 1);
    expect(mocks.claim).not.toHaveBeenCalled(); expect(mocks.model).not.toHaveBeenCalled(); expect(mocks.fail).not.toHaveBeenCalled();
  });
  it("preserves a completed receipt without another execution", async () => {
    mocks.enqueue.mockResolvedValue({ kind: "existing", state: { status: "completed", response: { status: "completed", requestId: "request-1", complete: true } } });
    const response = await POST(request()); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ requestId: "request-1", complete: true });
    expect(mocks.model).not.toHaveBeenCalled();
  });
  it("reports full admission without fabricating a failed task or model audit", async () => {
    mocks.enqueue.mockResolvedValue({ kind: "full" });
    const response = await POST(request()); expect(response.status).toBe(503); expect(response.headers.get("Retry-After")).toBe("10");
    expect(mocks.fail).not.toHaveBeenCalled(); expect(mocks.audit).not.toHaveBeenCalled(); expect(mocks.model).not.toHaveBeenCalled();
  });
  it("reads an owned task after stage changes without rebuilding prompt context", async () => {
    mocks.scope.mockRejectedValue(new Error("Mutable classroom context must not be read"));
    mocks.receipt.mockResolvedValue({ requestId: "request-1", status: "processing", phase: "queued", intent: "proactive-document-comments", retryable: false });
    const response = await GET(new NextRequest("http://localhost/api/ai-collaboration/document?courseId=course&studentId=student&stageKey=make&requestId=request-1"));
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ phase: "queued", retryable: false });
    expect(mocks.scope).not.toHaveBeenCalled(); expect(mocks.claim).not.toHaveBeenCalled();
  });
  it("commits a prepared receipt after recovery without calling the model or generating new IDs", async () => {
    mocks.complete.mockResolvedValue(true);
    await POST(request()); const input = mocks.enqueue.mock.calls.at(-1)![0];
    const prepared = { receipt: { requestId: "request-1", status: "completed" }, messages: [], auditEvents: [] };
    const response = await executeQueuedDocumentReview({ id: "task", token: "new-lease", attemptCount: 2,
      snapshot: { version: 1, ...input, guard: {} } as DocumentReviewSnapshot, preparedResponse: { preparedReview: prepared },
    }, new AbortController().signal);
    expect(response.status).toBe(200); expect(mocks.model).not.toHaveBeenCalled(); expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({ token: "new-lease", response: prepared.receipt, messages: prepared.messages }));
  });
  it('counts prepared commit retries/failures separately without repeating the model', async () => {
    const count = async (event: string) => (await register.getSingleMetric('openpbl_document_review_lifecycle_total')!.get()).values
      .find(value => value.labels?.event === event)?.value ?? 0;
    const retries = await count('prepared_commit_retry'); const failures = await count('prepared_commit_failed');
    await POST(request()); const input = mocks.enqueue.mock.calls.at(-1)![0];
    const prepared = { receipt: { requestId: 'request-1', status: 'completed' }, messages: [], auditEvents: [] };
    const job = { id: 'task', token: 'new-lease', attemptCount: 2,
      snapshot: { version: 1, ...input, guard: {} } as DocumentReviewSnapshot, preparedResponse: { preparedReview: prepared } };
    mocks.complete.mockRejectedValueOnce(new Error('commit unavailable')).mockResolvedValueOnce(true);
    await expect(executeQueuedDocumentReview(job, new AbortController().signal)).rejects.toThrow('commit unavailable');
    expect((await executeQueuedDocumentReview(job, new AbortController().signal)).status).toBe(200);
    expect(await count('prepared_commit_retry')).toBe(retries + 2);
    expect(await count('prepared_commit_failed')).toBe(failures + 1);
    expect(mocks.model).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
  });
});

it.each(['running', 'queued'])('GET preserves recoverable failure phase %s without turning it into a terminal HTTP receipt', async phase => {
  mocks.receipt.mockResolvedValue({ requestId: 'request-1', status: 'processing', phase,
    intent: 'proactive-document-comments', retryable: false, error: 'AI_RESPONSE_INVALID_STRUCTURE', retryAfterMs: 5000 });
  const response = await GET(new NextRequest('http://localhost/api/ai-collaboration/document?courseId=course&studentId=student&stageKey=make&requestId=request-1'));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ requestId: 'request-1', status: 'processing', phase,
    retryable: false, error: 'AI_RESPONSE_INVALID_STRUCTURE', retryAfterMs: 5000 });
  expect(mocks.claim).not.toHaveBeenCalled(); expect(mocks.model).not.toHaveBeenCalled();
});


describe("document history-only scope", () => {
  const history = (query = "") => GET(new NextRequest(`http://localhost/api/ai-collaboration/document?courseId=course&studentId=student&stageKey=make${query}`));
  it("returns the original history contract without loading prompt context", async () => {
    const response = await history(); expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ messages: [], memories: [], memoriesAvailable: true, proactiveReviewEnabled: true,
      continuation: null, conversationId: "legacy", workspaceKind: "document", commentThreads: [], reviewedParagraphFingerprints: [] });
    expect(mocks.scope).not.toHaveBeenCalled(); expect(mocks.thread).not.toHaveBeenCalled();
    expect(mocks.pair).toHaveBeenCalledExactlyOnceWith("course", "student", ["ai-collaboration:make", "ai-collaboration-comments:make"]);
    expect(mocks.readScope).toHaveBeenCalledWith("course", "student");
  });
  it("keeps actor-bound complete history, resets, comment state and reviewed evidence through one pair read", async () => {
    const at = "2026-10-17T00:00:00.000Z";
    const base = { visibility: "student-and-teacher" as const, createdAt: at };
    const visible = Array.from({ length: 45 }, (_, index): CompanionMessage => ({ ...base,
      id: `message-${index}`, role: index % 2 ? "agent" : "student", conversationId: "active",
      content: `Retained original ${index}`, ...(index === 44 ? { excludedFromAiAt: at } : {}),
    }));
    const main: CompanionMessage[] = [
      { ...base, id: "legacy", role: "student", conversationId: "legacy", content: "Older conversation" },
      { ...base, id: "reset", role: "system-trigger", triggerKind: "conversation-reset", conversationId: "active", content: "" },
      ...visible,
      { ...base, id: "hidden", role: "agent", conversationId: "active", content: "hidden-private", hiddenFromStudentAt: at },
      { ...base, id: "private", role: "agent", conversationId: "active", content: "teacher-private", visibility: "teacher-only" },
    ];
    const comments: CompanionMessage[] = [
      { ...base, id: "meta", role: "system-trigger", visibility: "teacher-only", content: "OPENPBL_DOCUMENT_COMMENT_META:" + JSON.stringify({
        id: "comment", blockId: "block", anchorVersion: 1, blockIndex: 0, targetText: "Original evidence", createdAt: at,
      }) },
      { ...base, id: "answer", role: "agent", conversationId: "comment", content: "Retained comment" },
      { ...base, id: "question", role: "student", conversationId: "comment", content: "Retained question", createdAt: "2026-10-17T00:00:01.000Z" },
      { ...base, id: "hidden-comment", role: "agent", conversationId: "comment", content: "hidden-comment-private", hiddenFromStudentAt: at },
      { ...base, id: "read", role: "system-trigger", visibility: "teacher-only", content: `OPENPBL_DOCUMENT_COMMENT_READ:${JSON.stringify({ id: "comment", readAt: at })}` },
      { ...base, id: "status", role: "system-trigger", visibility: "teacher-only", content: `OPENPBL_DOCUMENT_COMMENT_STATUS:${JSON.stringify({ id: "comment", status: "resolved" })}` },
      { ...base, id: "checkpoint", role: "system-trigger", visibility: "teacher-only", content: `OPENPBL_DOCUMENT_COMMENT_REVIEW:${JSON.stringify({ fingerprint: "confirmed-fingerprint", blockIndex: 1, reviewVersion: DOCUMENT_COMMENT_REVIEW_VERSION })}` },
    ];
    const original = structuredClone({ main, comments });
    const memories = [{ id: "memory", kind: "project-goal", content: "Retained memory" }];
    const requests = [{ requestId: "pending", status: "processing", conversationId: "active", documentVersion: "v1" }];
    mocks.authentication.mockResolvedValue({ studentId: "signed", participationId: "signed-participation", claims: { sub: "signed", role: "student", sv: 1 } });
    mocks.readScope.mockResolvedValue({ student: { id: "signed" }, currentStageKey: "make", makeArtifactMode: "document" });
    mocks.pair.mockResolvedValue([{ messages: main }, { messages: comments }]);
    mocks.memories.mockResolvedValue(memories); mocks.requests.mockResolvedValue(requests);
    const response = await GET(new NextRequest("http://localhost/api/ai-collaboration/document?courseId=course&stageKey=make&conversationId=untrusted"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      messages: visible.slice(-40), requests, memories, memoriesAvailable: true,
      proactiveReviewEnabled: true, continuation: null, conversationId: "active", workspaceKind: "document",
      commentThreads: [{ id: "comment", blockId: "block", anchorVersion: 1, blockIndex: 0, targetText: "Original evidence",
        createdAt: at, readAt: at, status: "resolved", comments: [
          { id: "answer", role: "assistant", content: "Retained comment", createdAt: at },
          { id: "question", role: "student", content: "Retained question", createdAt: "2026-10-17T00:00:01.000Z" },
        ] }],
      reviewedParagraphFingerprints: ["confirmed-fingerprint"],
    });
    expect(mocks.pair).toHaveBeenCalledExactlyOnceWith("course", "signed", ["ai-collaboration:make", "ai-collaboration-comments:make"]);
    expect(mocks.thread).not.toHaveBeenCalled(); expect(mocks.scope).not.toHaveBeenCalled();
    expect(mocks.memories).toHaveBeenCalledWith("signed-participation");
    expect(mocks.requests).toHaveBeenCalledWith({ courseId: "course", studentId: "signed", participationId: "signed-participation",
      stageKey: "make", workspaceKind: "document", conversationId: "active" });
    expect({ main, comments }).toEqual(original);
    expect(mocks.model).not.toHaveBeenCalled();
  });
  it("keeps a failed current pair ownership check ahead of memory and task history", async () => {
    mocks.pair.mockRejectedValueOnce(new PlatformError("STUDENT_SCOPE_MISMATCH", "协作记录不属于该课堂", 403));
    const response = await history();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "STUDENT_SCOPE_MISMATCH", status: "failed", retryable: false });
    expect(mocks.thread).not.toHaveBeenCalled(); expect(mocks.memories).not.toHaveBeenCalled();
    expect(mocks.requests).not.toHaveBeenCalled(); expect(mocks.model).not.toHaveBeenCalled();
  });
  it("keeps complete history and HTTP 200 but marks an unavailable memory read for client fallback", async () => {
    const message = { id: "history-message", role: "student", visibility: "student-and-teacher", content: "保留已有协作问题", createdAt: "2026-10-17T00:00:00.000Z" };
    mocks.pair.mockResolvedValue([{ messages: [message] }, { messages: [] }]);
    const original = await (await history()).json();
    expect(original.messages).toEqual([message]);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.memories.mockRejectedValueOnce(new Error("temporary memory read failure"));
    const response = await history();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...original, memories: [], memoriesAvailable: false });
    expect(mocks.memories).toHaveBeenLastCalledWith("participation");
  });
  it.each([
    [undefined, "", 404, "COURSE_NOT_FOUND"],
    [{ student: { id: "student" }, currentStageKey: "make", makeArtifactMode: "document" }, "&workspaceKind=external-artifact", 409, "WORKSPACE_NOT_AVAILABLE"],
    [{ student: undefined, currentStageKey: "proposal", makeArtifactMode: "other" }, "", 409, "WORKSPACE_CHANGED"],
    [{ student: undefined, currentStageKey: "proposal", makeArtifactMode: "document" }, "", 403, "STUDENT_NOT_IN_COURSE"],
    [{ student: { id: "student" }, currentStageKey: "proposal", makeArtifactMode: "document" }, "", 409, "STAGE_CHANGED"],
  ])("preserves scope guard ordering and status", async (context, query, status, error) => {
    mocks.readScope.mockResolvedValue(context); const response = await history(String(query));
    expect(response.status).toBe(status); expect(await response.json()).toMatchObject({ error });
    expect(mocks.thread).not.toHaveBeenCalled(); expect(mocks.pair).not.toHaveBeenCalled(); expect(mocks.scope).not.toHaveBeenCalled();
  });
  it("keeps unsupported-stage and live authentication rejection ahead of context reads", async () => {
    const invalid = await GET(new NextRequest("http://localhost/api/ai-collaboration/document?courseId=course&stageKey=unknown"));
    expect(invalid.status).toBe(400); expect(mocks.authentication).not.toHaveBeenCalled();
    for (const status of [401, 403]) {
      mocks.authentication.mockResolvedValue(Response.json({ error: "FORBIDDEN" }, { status }));
      expect((await history()).status).toBe(status);
    }
    expect(mocks.readScope).not.toHaveBeenCalled(); expect(mocks.pair).not.toHaveBeenCalled(); expect(mocks.scope).not.toHaveBeenCalled();
  });
  it("retains changed runtime mode and does not redirect proactive receipt polls through history", async () => {
    mocks.readScope.mockResolvedValue({ student: { id: "student" }, currentStageKey: "make", makeArtifactMode: "other" });
    expect((await history("&workspaceKind=external-artifact")).status).toBe(200);
    mocks.readScope.mockClear(); mocks.thread.mockClear(); mocks.pair.mockClear();
    mocks.receipt.mockResolvedValue({ requestId: "request", intent: "proactive-document-comments", status: "processing", phase: "queued" });
    expect((await history("&requestId=request")).status).toBe(200);
    expect(mocks.readScope).not.toHaveBeenCalled(); expect(mocks.scope).not.toHaveBeenCalled(); expect(mocks.thread).not.toHaveBeenCalled(); expect(mocks.pair).not.toHaveBeenCalled();
  });
});


describe("interactive document timing boundaries", () => {
  const valid = JSON.stringify({ kind: "discussion", message: "private model answer", focus: "证据" });
  const phases = (response: Response) => [...(response.headers.get("Server-Timing") ?? "").matchAll(/(document-[a-z-]+);dur=([\d.]+);desc="start=([\d.]+);end=([\d.]+);outcome=(ok|error)"/g)]
    .map(([, phase, duration, start, end, outcome]) => ({ phase, duration: Number(duration), start: Number(start), end: Number(end), outcome }));
  beforeEach(() => {
    mocks.claim.mockResolvedValue({ kind: "run", token: "timing-attempt", history: [] });
    mocks.complete.mockResolvedValue(true);
    mocks.model.mockResolvedValue(valid);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it.each(["support", "initial"] as const)("retains interrupted %s duration on the original 85s timeout response", async stage => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const abort = (signal: AbortSignal) => {
      expect(signal.aborted).toBe(false);
      deadline.abort(new DOMException("private timeout detail", "TimeoutError"));
      signal.throwIfAborted();
    };
    if (stage === "support") mocks.support.mockImplementation(async ({ signal }) => abort(signal));
    else mocks.model.mockImplementation(async (_messages, { abortSignal }) => abort(abortSignal));
    const response = await post();
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ error: "AI_COLLABORATION_TIMEOUT", requestId: body.requestId });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(85_000);
    const spans = phases(response);
    expect(spans.map(({ phase, outcome }) => [phase, outcome])).toEqual(stage === "support"
      ? [["document-support-context", "error"]]
      : [["document-support-context", "ok"], ["document-model-initial", "error"]]);
    for (const span of spans) { expect(span.end).toBeGreaterThanOrEqual(span.start); expect(span.duration).toBeGreaterThanOrEqual(0); }
    expect(mocks.model).toHaveBeenCalledTimes(stage === "support" ? 0 : 1);
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(response.headers.get("Server-Timing")).not.toContain("private timeout detail");
  });

  it("separates context retry, repairs and durable audits in order without changing signals or retry budgets", async () => {
    mocks.model.mockRejectedValueOnce(new LlmCallFailedError("private vendor detail", { status: 400, upstreamSummary: "context length exceeded" }))
      .mockResolvedValueOnce("private malformed output").mockResolvedValueOnce("[]").mockResolvedValueOnce(valid);
    const response = await post();
    expect(response.status).toBe(200);
    expect(phases(response).map(({ phase, outcome }) => [phase, outcome])).toEqual([
      ["document-support-context", "ok"], ["document-model-initial", "error"],
      ["document-model-context-retry", "ok"], ["document-audit-invalid", "ok"],
      ["document-model-repair", "ok"], ["document-audit-invalid", "ok"],
      ["document-model-repair", "ok"], ["document-audit-success", "ok"], ["document-memory-read", "ok"],
    ]);
    expect(mocks.model).toHaveBeenCalledTimes(4);
    const signal = mocks.support.mock.calls[0][0].signal;
    for (const [, options] of mocks.model.mock.calls) expect(options).toMatchObject({ abortSignal: signal, maxTransientRetries: 2 });
    expect(mocks.model.mock.calls.map(([, options]) => options.jsonMode)).toEqual([true, false, true, true]);
    const spans = phases(response);
    for (let index = 1; index < spans.length; index += 1) expect(spans[index].start).toBeGreaterThanOrEqual(spans[index - 1].end);
    const header = response.headers.get("Server-Timing")!;
    for (const secret of ["private vendor detail", "private malformed output", "private model answer", body.message, body.requestId]) expect(header).not.toContain(secret);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it.each(["success", "invalid"] as const)("distinguishes %s audit failure from model execution and does not generate again", async kind => {
    mocks.model.mockResolvedValueOnce(kind === "success" ? valid : "invalid-json");
    mocks.audit.mockRejectedValueOnce(new Error("private persistence detail"));
    const response = await post();
    expect(response.status).toBe(503);
    expect(phases(response).map(({ phase, outcome }) => [phase, outcome])).toEqual([
      ["document-support-context", "ok"], ["document-model-initial", "ok"], [`document-audit-${kind}`, "error"],
    ]);
    expect(mocks.model).toHaveBeenCalledTimes(1);
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(response.headers.get("Server-Timing")).not.toContain("private persistence detail");
  });

  it("records failed optional memory reads even when the existing fallback completes the request", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.memories.mockRejectedValueOnce(new Error("private memory failure"));
    const response = await post();
    expect(response.status).toBe(200);
    expect(phases(response).at(-1)).toMatchObject({ phase: "document-memory-read", outcome: "error" });
    expect(mocks.model).toHaveBeenCalledTimes(1);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });
});
