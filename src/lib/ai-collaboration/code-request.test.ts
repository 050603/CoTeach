import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ claim: vi.fn(), complete: vi.fn(), prepare: vi.fn(), fail: vi.fn(), receipt: vi.fn(),
  settings: vi.fn(), cache: vi.fn() }));
vi.mock("./document-request-store", () => ({ claimDocumentRequest: mocks.claim, completeDocumentRequest: mocks.complete,
  prepareDocumentRequestResponse: mocks.prepare, failDocumentRequest: mocks.fail, readDocumentRequestReceipt: mocks.receipt }));
vi.mock("@/lib/llm/settings", () => ({ getActiveAiSettings: mocks.settings }));
vi.mock("@/lib/observability/classroom-ai", () => ({ recordAiCacheEvent: mocks.cache }));
import { beginCodeRequest, resumeCodeRequest, codeBackgroundRequestId } from "./code-request";
import { documentRequestFailureDetails } from "./document-request-failure";
const input = { requestId: "code-request", participationId: "participation", courseId: "course", studentId: "student", stageKey: "make",
  workspaceKind: "code:python", conversationId: "legacy", threadStageKey: "ai-code-collaboration:make:python", fingerprint: "body-hash",
  documentVersion: "artifact-hash", message: "help", intent: "discuss", history: [] };
describe("code AI receipts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settings.mockResolvedValue({ endpoint: "provider", model: "same-model" });
    mocks.claim.mockResolvedValue({ kind: "run", token: "lease", history: [] });
    mocks.prepare.mockResolvedValue(true);
    mocks.complete.mockResolvedValue(true);
  });
  it("replays a completed request and joins an in-flight request without generating again", async () => {
    mocks.claim.mockResolvedValue({ kind: "existing", state: { status: "completed" } });
    mocks.receipt.mockResolvedValue({ status: 200, body: { result: "saved answer" } });
    expect(await (await beginCodeRequest(input)).response!.json()).toEqual({ result: "saved answer" });
    expect(mocks.complete).not.toHaveBeenCalled();
    mocks.claim.mockResolvedValue({ kind: "existing", state: { status: "processing" } });
    mocks.receipt.mockResolvedValue({ status: 202, body: { status: "processing" } });
    expect((await beginCodeRequest(input)).response!.status).toBe(202);
    expect(mocks.cache.mock.calls).toEqual([["code-collaboration", "hit"], ["code-collaboration", "joined"]]);
  });
  it("commits student-visible output, history and research audit together", async () => {
    const createdAt = "2026-08-01T00:00:00.000Z";
    mocks.claim.mockResolvedValue({ kind: "run", token: "lease", history: [], createdAt });
    const task = await beginCodeRequest(input);
    if (!('finish' in task) || typeof task.finish !== 'function') throw new Error('Expected execution claim');
    expect(task.createdAt).toBe(createdAt);
    const response = await task.finish({ result: { message: "answer" } }, [], [{ courseId: "course", studentId: "student", stageKey: "make",
      source: "sidebar", eventType: "request", actorRole: "student", content: "help" }]);
    expect(await response.json()).toMatchObject({ status: "completed", artifactVersion: "artifact-hash" });
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({ token: "lease", messages: [], auditEvents: [expect.objectContaining({ actor: "student", content: "help" })] }));
  });
  it("recovers generated output when the final receipt transaction failed", async () => {
    mocks.claim.mockResolvedValue({ kind: "run", token: "replacement", history: [],
      preparedResponse: { body: { result: "already generated" }, messages: [], events: [], singleGeneration: { fingerprint: 'model-input', raw: 'paid bytes' } } });
    const task = await beginCodeRequest(input);
    expect(await task.response!.json()).toMatchObject({ result: "already generated", status: "completed" });
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({ token: "replacement" }));
    expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ response: expect.objectContaining({
      singleGeneration: { fingerprint: 'model-input', raw: 'paid bytes' }, body: { result: 'already generated' },
    }) }));
  });
  it("never accepts an obsolete worker's answer", async () => {
    mocks.prepare.mockResolvedValue(false);
    mocks.receipt.mockResolvedValue({ status: 202, body: { status: "processing" } });
    const task = await beginCodeRequest(input);
    if (!('finish' in task) || typeof task.finish !== 'function') throw new Error('Expected execution claim');
    await expect(task.finish({ result: "obsolete" }, [])).rejects.toMatchObject({ code: 'REVIEW_SCOPE_CHANGED', status: 409, reason: 'REVIEW_LEASE_LOST' });
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it.each([
    { error: Object.assign(new Error("invalid model output"), { code: "AI_RESPONSE_INVALID_STRUCTURE" }), fallbackCode: "AI_FAILED", expectedCode: "AI_RESPONSE_INVALID_STRUCTURE" },
    { error: new Error("context changed"), fallbackCode: "AI_REQUEST_CONTEXT_CHANGED", expectedCode: "AI_REQUEST_CONTEXT_CHANGED" },
  ])("keeps a stable terminal failure code for recovered GET receipts: $expectedCode", async ({ error, fallbackCode, expectedCode }) => {
    mocks.fail.mockImplementationOnce(async ({ error: savedCode }) => {
      mocks.receipt.mockResolvedValue({ status: 503, body: { requestId: input.requestId, status: "failed", error: savedCode,
        ...documentRequestFailureDetails(savedCode) } });
      return true;
    });
    const task = await beginCodeRequest(input);
    if (!('fail' in task) || typeof task.fail !== 'function') throw new Error('Expected active execution');
    const fallback = Response.json({ error: fallbackCode, message: "请作为新消息发送。", retryable: false }, { status: 503 });
    await task.fail(error, fallback);
    expect(mocks.fail).toHaveBeenCalledWith(expect.objectContaining({ error: expectedCode }));
    mocks.claim.mockResolvedValueOnce({ kind: "existing", state: { status: "failed" } });
    const recovered = await beginCodeRequest(input);
    expect(await recovered.response!.json()).toMatchObject({ requestId: input.requestId, status: "failed", error: expectedCode, retryable: false });
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("exposes isolated prepared snapshots and merges new paid output without losing context", async () => {
    const original = { courseContext: { version: 'published' }, singleGeneration: { fingerprint: 'old-input', raw: 'old paid bytes' } };
    const task = await resumeCodeRequest(input, { token: 'worker-lease', preparedResponse: original });
    if (!task.checkpoint) throw new Error('Expected active execution');
    const snapshot = task.preparedResponse;
    (snapshot.courseContext as { version: string }).version = 'mutated by caller';
    await task.checkpoint({ singleGeneration: { fingerprint: 'current-input', raw: 'new paid bytes' } });
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.prepare).toHaveBeenCalledWith(expect.objectContaining({ token: 'worker-lease', response: {
      courseContext: { version: 'published' }, singleGeneration: { fingerprint: 'current-input', raw: 'new paid bytes' },
    } }));
    expect(task.preparedResponse).toEqual({ courseContext: { version: 'published' }, singleGeneration: { fingerprint: 'current-input', raw: 'new paid bytes' } });
    expect(original.courseContext.version).toBe('published');
    expect(original.singleGeneration.raw).toBe('old paid bytes');
  });

  it("retains paid bytes through the final output checkpoint and preserves the queue validator", async () => {
    const validate = vi.fn();
    const task = await resumeCodeRequest(input, { token: 'worker-lease', preparedResponse: { courseContext: 'immutable material' } }, validate);
    if (!task.checkpoint || !task.finish) throw new Error('Expected active execution');
    await task.checkpoint({ singleGeneration: { fingerprint: 'current-input', raw: 'paid draft' } });
    await task.finish({ result: { message: 'readable answer' } }, []);
    expect(mocks.prepare.mock.calls.at(-1)![0]).toMatchObject({ token: 'worker-lease', response: {
      courseContext: 'immutable material', singleGeneration: { fingerprint: 'current-input', raw: 'paid draft' },
      body: { result: { message: 'readable answer' } }, messages: [], events: [],
    } });
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({ token: 'worker-lease', validate }));
  });

  it("serializes independent checkpoint patches so neither discards the other", async () => {
    const task = await resumeCodeRequest(input, { token: 'worker-lease' });
    if (!task.checkpoint) throw new Error('Expected active execution');
    await Promise.all([task.checkpoint({ context: 'course material' }), task.checkpoint({ singleGeneration: { raw: 'paid output' } })]);
    expect(mocks.prepare.mock.calls.at(-1)![0].response).toEqual({ context: 'course material', singleGeneration: { raw: 'paid output' } });
  });

  it("stops all further checkpoints and completion after losing the request lease", async () => {
    mocks.prepare.mockResolvedValueOnce(false);
    const task = await resumeCodeRequest(input, { token: 'obsolete-worker', preparedResponse: { context: 'saved before takeover' } });
    if (!task.checkpoint || !task.finish) throw new Error('Expected active execution');
    await expect(task.checkpoint({ singleGeneration: { raw: 'obsolete output' } })).rejects.toMatchObject({ code: 'REVIEW_SCOPE_CHANGED', status: 409 });
    await expect(task.checkpoint({ next: 'must not write' })).rejects.toMatchObject({ reason: 'REVIEW_LEASE_LOST' });
    await expect(task.finish({ result: 'must not commit' }, [])).rejects.toMatchObject({ status: 409 });
    expect(task.preparedResponse).toEqual({ context: 'saved before takeover' });
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("keeps the last successful snapshot when persistence fails", async () => {
    mocks.prepare.mockRejectedValueOnce(new Error('checkpoint unavailable'));
    const task = await resumeCodeRequest(input, { token: 'worker-lease', preparedResponse: { context: 'saved' } });
    if (!task.checkpoint) throw new Error('Expected active execution');
    await expect(task.checkpoint({ singleGeneration: { raw: 'unconfirmed bytes' } })).rejects.toThrow('checkpoint unavailable');
    expect(task.preparedResponse).toEqual({ context: 'saved' });
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("does not write or finish after cancellation", async () => {
    const controller = new AbortController();
    const task = await resumeCodeRequest(input, { token: 'worker-lease' }, undefined, controller.signal);
    if (!task.checkpoint || !task.finish) throw new Error('Expected active execution');
    controller.abort(new Error('worker cancelled'));
    await expect(task.checkpoint({ singleGeneration: { raw: 'late output' } })).rejects.toThrow('worker cancelled');
    await expect(task.finish({ result: 'late answer' }, [])).rejects.toThrow('worker cancelled');
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("retains a successfully checkpointed paid result when cancellation arrives during persistence", async () => {
    const controller = new AbortController();
    mocks.prepare.mockImplementationOnce(async () => { controller.abort(new Error('deadline reached')); return true; });
    const task = await resumeCodeRequest(input, { token: 'worker-lease' }, undefined, controller.signal);
    if (!task.checkpoint) throw new Error('Expected active execution');
    await expect(task.checkpoint({ singleGeneration: { raw: 'paid output' } })).rejects.toThrow('deadline reached');
    expect(task.preparedResponse).toEqual({ singleGeneration: { raw: 'paid output' } });
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("invalidates background reuse when prompts, model, language or operation change", async () => {
    const context = { prompts: { system: "policy", user: "course requirements and code" }, action: "proactive-review", language: "python" };
    const original = await codeBackgroundRequestId(context);
    expect(await codeBackgroundRequestId({ ...context })).toBe(original);
    expect(await codeBackgroundRequestId({ ...context, prompts: { ...context.prompts, user: "new course requirements and code" } })).not.toBe(original);
    expect(await codeBackgroundRequestId({ ...context, action: "code-task-starters" })).not.toBe(original);
    expect(await codeBackgroundRequestId({ ...context, language: "c" })).not.toBe(original);
    const sameTruncatedPrompt = await codeBackgroundRequestId({ ...context, context: { artifact: "full code ending A", run: "complete log A" } });
    expect(await codeBackgroundRequestId({ ...context, context: { artifact: "full code ending B", run: "complete log A" } })).not.toBe(sameTruncatedPrompt);
    expect(await codeBackgroundRequestId({ ...context, context: { artifact: "full code ending A", run: "complete log B" } })).not.toBe(sameTruncatedPrompt);
    mocks.settings.mockResolvedValue({ endpoint: "provider", model: "new-model" });
    expect(await codeBackgroundRequestId(context)).not.toBe(original);
  });
});
