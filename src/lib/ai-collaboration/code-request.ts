import { createHash } from "node:crypto";
import type { CompanionMessage } from "@/lib/session/types";
import type { AiInteractionEventInput } from "./audit-store";
import { claimDocumentRequest, completeDocumentRequest, failDocumentRequest, prepareDocumentRequestResponse, readDocumentRequestReceipt, type DocumentRequestInput } from "./document-request-store";
import { getActiveAiSettings } from "@/lib/llm/settings";
import { recordAiCacheEvent } from "@/lib/observability/classroom-ai";
import type { Prisma } from '@prisma/client';

export const codeRequestDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Bind background reuse to the exact model prompts and response policy, never to a runtime course version. */
export async function codeBackgroundRequestId(input: { prompts: { system: string; user: string }; action: string; language: string; context?: unknown }) {
  const settings = await getActiveAiSettings("project-teammate");
  return `code-background:${codeRequestDigest({ ...input, policyVersion: 3,
    endpoint: settings.endpoint || process.env.OPENPBL_LLM_ENDPOINT,
    model: settings.model || process.env.OPENPBL_LLM_MODEL })}`;
}

export async function beginCodeRequest(input: DocumentRequestInput) {
  const claim = await claimDocumentRequest(input);
  if (claim.kind === "conflict") return { response: Response.json({ error: "REQUEST_ID_CONFLICT", message: "这次请求的内容已变化，请使用原请求重试。" }, { status: 409 }) };
  if (claim.kind === "existing") {
    recordAiCacheEvent("code-collaboration", claim.state.status === "completed" ? "hit" : "joined");
    const receipt = await readDocumentRequestReceipt(input);
    return { response: Response.json(receipt.body, { status: receipt.status }) };
  }
  recordAiCacheEvent("code-collaboration", "miss");
  return resumeCodeRequest(input, claim);
}

/** The queue owns the token; this path never claims again or changes its lease. */
export async function resumeCodeRequest(input: DocumentRequestInput,
  claim: { token: string; createdAt?: string; history?: DocumentRequestInput['history']; preparedResponse?: Record<string, unknown> },
  validate?: (tx: Prisma.TransactionClient) => Promise<void>, signal?: AbortSignal) {
  let preparedResponse = structuredClone(claim.preparedResponse ?? {});
  let leaseLost = false;
  let checkpointQueue = Promise.resolve();
  const assertWritable = () => {
    signal?.throwIfAborted();
    if (leaseLost) throw Object.assign(new Error('REVIEW_SCOPE_CHANGED'), {
      code: 'REVIEW_SCOPE_CHANGED', status: 409, reason: 'REVIEW_LEASE_LOST',
    });
  };
  const checkpoint = (patch: Record<string, unknown>): Promise<void> => {
    const save = checkpointQueue.then(async () => {
      assertWritable();
      const next = { ...preparedResponse, ...structuredClone(patch) };
      if (!await prepareDocumentRequestResponse({ ...input, token: claim.token, response: next })) {
        leaseLost = true;
        assertWritable();
      }
      preparedResponse = next;
      signal?.throwIfAborted();
    });
    checkpointQueue = save.catch(() => undefined);
    return save;
  };
  const finish = async (body: Record<string, unknown>, messages: CompanionMessage[], events: AiInteractionEventInput[] = []) => {
      assertWritable();
      const response = { ...body, requestId: input.requestId, status: "completed", artifactVersion: input.documentVersion };
      await checkpoint({ body, messages, events });
      signal?.throwIfAborted();
      const committed = await completeDocumentRequest({ ...input, token: claim.token, messages, response, validate,
        auditEvents: events.map((event, index) => ({
          idempotencyKey: `code-ai:${input.participationId}:${input.requestId}:${index}`,
          eventType: event.eventType, actor: event.actorRole === "ai" ? "assistant" : event.actorRole,
          content: event.content ?? "",
          payload: { schemaVersion: 1, legacy: { stageKey: input.stageKey, source: event.source,
            conversationId: event.conversationId ?? null, actorId: event.actorId ?? null }, detail: event.payload ?? {} },
        })),
      });
      if (committed) return Response.json(response);
      const receipt = await readDocumentRequestReceipt(input);
      return Response.json(receipt.body, { status: receipt.status });
  };
  if (claim.preparedResponse) {
    const { body, messages, events } = preparedResponse;
    if (body && typeof body === "object" && Array.isArray(messages) && Array.isArray(events)) {
      try { return { response: await finish(body as Record<string, unknown>, messages as CompanionMessage[], events as AiInteractionEventInput[]) }; }
      catch (error) {
        await failDocumentRequest({ ...input, token: claim.token, error: "CODE_RECEIPT_RETRY_FAILED" });
        throw error;
      }
    }
  }
  return { createdAt: claim.createdAt, history: claim.history ?? input.history, finish, checkpoint,
    get preparedResponse() { return structuredClone(preparedResponse); },
    async fail(error: unknown, fallback: Response) {
      const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code : undefined;
      const fallbackBody = code ? undefined : await fallback.clone().json().catch(() => undefined) as { error?: unknown } | undefined;
      const failureCode = code || (typeof fallbackBody?.error === "string" ? fallbackBody.error : "CODE_AI_FAILED");
      await failDocumentRequest({ ...input, token: claim.token, error: failureCode });
      // A commit may have succeeded before its acknowledgement was lost.
      const receipt = await readDocumentRequestReceipt(input);
      if (receipt.status === 200 || receipt.status === 202) return Response.json(receipt.body, { status: receipt.status });
      const terminal = receipt.body as { requestId?: unknown; status?: unknown; retryable?: unknown };
      if (terminal.requestId === input.requestId && ['failed', 'cancelled'].includes(String(terminal.status)) && terminal.retryable === false) {
        return Response.json(receipt.body, { status: receipt.status });
      }
      return fallback;
    },
  };
}
