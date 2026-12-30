import { explicitBlankTable } from "./explicit-table";
import { firstAnswerTimer } from "@/lib/observability/classroom-ai";
import { canStudentAccessStage } from "@/lib/classroom/early-project-access";
import { DOCUMENT_DISCUSSION_FIDELITY_RULE, documentDeliveryFidelityRule } from "./document-discussion-fidelity";
import { timeProgress, timeProgressSync } from "@/lib/observability/progress-request-timing";
import { documentRequestFailureDetails } from "./document-request-failure";
import { cancelRetiredDocumentReviews, isDocumentReviewScopeChanged, type QueuedDocumentReview } from "./document-review-queue";
import { DOCUMENT_COMMENT_ANCHOR_VERSION } from "@/lib/ai-collaboration/document-comment-anchor";
import { restoreDocumentCommentReplyOrder } from "@/lib/ai-collaboration/document-comment-history";
import { restoreDocumentChangeHistory } from "@/lib/ai-collaboration/document-change-history-server";
import { COLLABORATION_EXECUTION_TIMEOUT_MS, DOCUMENT_COLLABORATION_EXECUTION_TIMEOUT_MS } from "@/lib/ai-collaboration/request-budget";
import { after } from "next/server";
import { joinCollaborationStream, publishCollaborationText, streamCollaborationResponse, wantsCollaborationStream } from './response-stream';
import { createCollaborationTextProjector } from "./collaboration-text-stream";
import { SINGLE_GENERATION_VERSION, singleGeneration, parseSingleGeneration } from "./single-generation";
import { createHash, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import {
  buildDocumentCollaborationPrompts,
  documentHtmlToPlainText,
  announcesDocumentProposal,
  documentBoundaryGuidance,
  evaluateAiWorkPolicy,
  isDocumentCollaborationIntent,
  normalizeDocumentCollaborationResponse,
  protectedBoundaryForPolicy,
  separableAuxiliaryTask,
  confirmsDocumentDraftOffer,
  selectDocumentDiscussionTurns,
  relevantTextWindow,
  type DocumentCollaborationIntent,
  type DocumentCollaborationResponse,
  type AiWorkPolicyDecision,
} from "@/lib/ai-collaboration/document-policy";
import { appendDurableAiInteractionEvents } from "@/lib/ai-collaboration/audit-outbox";
import { DocumentModelStructureError, type DocumentModelMessage } from "@/lib/ai-collaboration/document-model-response";
import { type StructuredModelAttempt } from "@/lib/ai-collaboration/recorded-structured-response";
import { requestsLocatedDocumentDelivery } from "./document-member-intent";
import { readDocumentRequestHtml, readDocumentRequestMessage } from "@/lib/ai-collaboration/document-request-input";
import {
  buildDocumentCommentReplyPrompts,
  documentParagraphVersionFingerprint,
  normalizeDocumentCommentReply,
  DOCUMENT_COMMENT_REVIEW_VERSION,
} from "@/lib/ai-collaboration/document-comment-policy";
import type {
  DocumentAiComment,
  DocumentAiCommentThread,
} from "@/lib/ai-collaboration/document-comment-types";
import {
  assessmentToBoundaryResponse,
  buildDelegatedWorkAssessmentPrompts,
  explicitlyKeepsDeliveryInConversation,
  buildDelegatedWorkStarterPrompts,
  normalizeDelegatedWorkAssessment,
  normalizeDelegatedWorkDelivery,
  readableDeliveryContent,
  normalizeDelegatedWorkStarters,
} from "@/lib/ai-collaboration/delegated-work-policy";
import {
  activeConversationId,
  DOCUMENT_MODEL_HISTORY_BUDGET,
  modelConversationHistory,
  visibleConversationMessages,
} from "@/lib/ai-collaboration/conversation-window";
import {
  companionLimiter,
  getClientIp,
  rateLimitKey,
  rateLimitedResponse,
} from "@/lib/auth/rate-limit";
import {
  type StudentClaims,
} from "@/lib/auth/session";
import {
  appendCompanionMessages,
  companionMessage,
  getCompanionThread,
  getCompanionThreadPair,
  softDeleteCompanionMessage,
} from "@/lib/companion/server-store";
import { callLLM } from "@/lib/llm/client";
import { getActiveAiSettings } from "@/lib/llm/settings";
import { withClassroomAiUsage } from "@/lib/observability/classroom-ai";
import { buildDocumentSuggestionRequest, cachedDocumentSuggestions } from "@/lib/ai-collaboration/document-suggestion-cache";
import {
  LlmCallFailedError,
  LlmJsonModeUnsupportedError,
  LlmNotConfiguredError,
  LlmRateLimitError,
  LlmTimeoutError,
} from "@/lib/llm/errors";
import { getDocumentReadContext } from "@/lib/ai-collaboration/document-read-context";
import { getDocumentCourseContext } from "@/lib/ai-collaboration/document-course-context";
import { authenticateLegacyAiStudent } from "@/lib/ai-collaboration/legacy-scope";
import { CourseAdmissionTimeoutError } from "@/lib/db/transaction-retry";
import { PlatformError } from "@/lib/platform/repository";
import type { AiCompanionId } from "@/lib/ai-companions";
import { normalizePblCourseConfig } from "@/lib/pbl-course-config";
import type { CompanionMessage, Course, Student } from "@/lib/session/types";
import { normalizeProjectSupportOutput, cleanProjectReplyText, type ProjectMemoryCandidate } from "@/lib/ai-collaboration/project-support-types";
import {
  dismissProjectMemories,
  listProjectMemories,
  projectMemoryContinuation,
  resolveProjectSupportContext,
  saveProjectMemoryCandidates,
} from "@/lib/ai-collaboration/project-support-server";
import {
  collaborationWorkspaceInstruction,
  normalizeCollaborationWorkspaceKind,
  type CollaborationWorkspaceKind,
} from "@/lib/ai-collaboration/workspace-kind";
import {
  isProactiveReviewCapacityError,
  withProactiveReviewCapacity,
} from "@/lib/ai-collaboration/proactive-review-capacity";
import {
  cancelDocumentRequest,
  claimDocumentRequest,
  completeDocumentRequest,
  failDocumentRequest,
  getDocumentRequest,
  readDocumentRequestReceipt,
  prepareDocumentRequestResponse,
  listDocumentRequests,
  readFailedDocumentStudentTurns,
  readDelegatedWorkSummary,
  type DocumentRequestInput,
} from "@/lib/ai-collaboration/document-request-store";


const COLLABORATION_STAGE_KEYS = new Set(["proposal", "make"]);
const THREAD_PREFIX = "ai-collaboration";
const COMMENT_THREAD_PREFIX = "ai-collaboration-comments";
const COMMENT_META_PREFIX = "OPENPBL_DOCUMENT_COMMENT_META:";
const COMMENT_READ_PREFIX = "OPENPBL_DOCUMENT_COMMENT_READ:";
const COMMENT_STATUS_PREFIX = "OPENPBL_DOCUMENT_COMMENT_STATUS:";
const COMMENT_SUGGESTION_PREFIX = "OPENPBL_DOCUMENT_COMMENT_SUGGESTION:";
const COMMENT_REVIEW_PREFIX = "OPENPBL_DOCUMENT_COMMENT_REVIEW:";
const COLLABORATION_TRANSIENT_RETRIES = 2;
const activeDocumentRequests = new Map<string, AbortController>();

function proactiveReviewEnabled(): boolean {
  return false;
}

function documentRequestKey(participationId: string, requestId: string): string {
  return `${participationId}:${requestId}`;
}

async function persistedDocumentRequestResponse(input: DocumentRequestInput): Promise<Response> {
  const receipt = await readDocumentRequestReceipt(input);
  return Response.json(receipt.body, { status: receipt.status });
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function hasDocumentDraft(value: Record<string, unknown>) {
  const replacement = jsonRecord(value.suggestion)?.replacement;
  return typeof replacement === "string" && Boolean(replacement.trim());
}

function setDraftIntroIfNeeded(value: Record<string, unknown>, workspaceKind: CollaborationWorkspaceKind) {
  if (workspaceKind === "document" && hasDocumentDraft(value) && !(typeof value.message === "string" && value.message.trim())) {
    value.message = "这是一版供你审阅的草稿。";
  }
}

async function callStructuredCollaborationModel(
  messages: Array<{ role: "system" | "user"; content: string }>,
  signal: AbortSignal,
  valid: (value: Record<string, unknown>) => boolean,
  record: (attempt: StructuredModelAttempt) => Promise<void>,
  durable?: { prepared?: Record<string, unknown>; allowTextReply?: boolean; checkpoint: (patch: Record<string, unknown>) => Promise<void> },
): Promise<Record<string, unknown>> {
  if (durable) {
    const value = await singleGeneration({
      fingerprint: digest({ version: SINGLE_GENERATION_VERSION, messages }), prepared: durable.prepared,
      generate: () => callCollaborationModel(messages, signal), checkpoint: durable.checkpoint, record, signal, allowTextReply: durable.allowTextReply,
    });
    if (!valid(value)) throw new DocumentModelStructureError(1, "INVALID_KIND");
    return value;
  }
  const raw = await callCollaborationModel(messages, signal);
  const attempt = { raw, sha256: digest(raw), attempt: 1 };
  let value: Record<string, unknown>;
  try { value = parseSingleGeneration(raw); }
  catch (error) { await record({ ...attempt, validation: "invalid-json" }); throw error; }
  const passed = valid(value);
  await record({ ...attempt, validation: passed ? "valid" : "invalid-schema" });
  if (!passed) throw new DocumentModelStructureError(1, "INVALID_KIND");
  return value;
}

async function recordInteractionEvents(
  events: Parameters<typeof appendDurableAiInteractionEvents>[0],
  workspaceKind?: CollaborationWorkspaceKind,
): Promise<void> {
  await appendDurableAiInteractionEvents(workspaceKind
    ? events.map(event => ({ ...event, payload: { ...(event.payload ?? {}), workspaceKind } }))
    : events);
}

type DocumentCollaborationRequest = {
  courseId?: unknown;
  studentId?: unknown;
  stageKey?: unknown;
  intent?: unknown;
  message?: unknown;
  documentHtml?: unknown;
  selectedText?: unknown;
  history?: unknown;
  proactive?: unknown;
  action?: unknown;
  conversationId?: unknown;
  revisionOf?: unknown;
  commentThreadId?: unknown;
  targetText?: unknown;
  blockIndex?: unknown;
  blockId?: unknown;
  paragraphs?: unknown;
  contributionId?: unknown;
  workspaceKind?: unknown;
  requestId?: unknown;
  status?: unknown;
};

function boundedString(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function collaborationThreadKey(
  stageKey: string,
  workspaceKind: CollaborationWorkspaceKind = "document",
): string {
  return workspaceKind === "external-artifact"
    ? `${THREAD_PREFIX}:external-artifact:${stageKey}`
    : `${THREAD_PREFIX}:${stageKey}`;
}

function documentCommentThreadKey(
  stageKey: string,
  workspaceKind: CollaborationWorkspaceKind = "document",
): string {
  return workspaceKind === "external-artifact"
    ? `${COMMENT_THREAD_PREFIX}:external-artifact:${stageKey}`
    : `${COMMENT_THREAD_PREFIX}:${stageKey}`;
}

function withWorkspaceInstruction(
  system: string,
  workspaceKind: CollaborationWorkspaceKind,
): string {
  const instruction = collaborationWorkspaceInstruction(workspaceKind);
  return instruction ? `${system}\n\n${instruction}` : system;
}

type DocumentCommentMeta = {
  id: string;
  blockId?: string;
  anchorVersion?: 1;
  blockIndex: number;
  blockText?: string;
  targetText: string;
  issueType?: string;
  issueKey?: string;
  severity?: "critical" | "improvement" | "style";
  evidenceSource?: "document" | "course";
  evidenceQuote?: string;
  impact?: string;
  relatedAnchors?: Array<{ blockId?: string; blockIndex: number; targetText: string }>;
  createdAt: string;
  reviewVersion?: number;
};

type DocumentReviewCheckpoint = {
  fingerprint: string;
  blockId?: string;
  blockIndex: number;
  reviewedAt: string;
  reviewVersion: number;
};

function parseDocumentReviewCheckpoint(message: CompanionMessage): DocumentReviewCheckpoint | null {
  if (message.role !== "system-trigger" || !message.content.startsWith(COMMENT_REVIEW_PREFIX)) {
    return null;
  }
  try {
    const raw = JSON.parse(message.content.slice(COMMENT_REVIEW_PREFIX.length)) as Record<string, unknown>;
    const fingerprint = boundedString(raw.fingerprint, 120);
    const blockId = boundedString(raw.blockId, 160) || undefined;
    const blockIndex = Number(raw.blockIndex);
    const reviewedAt = boundedString(raw.reviewedAt, 80) || message.createdAt;
    const reviewVersion = Number(raw.reviewVersion);
    if (
      !fingerprint
      || !Number.isInteger(blockIndex)
      || blockIndex < 0
      || !Number.isInteger(reviewVersion)
      || reviewVersion < 1
    ) return null;
    return { fingerprint, blockId, blockIndex, reviewedAt, reviewVersion };
  } catch {
    return null;
  }
}

function documentReviewedParagraphFingerprints(messages: CompanionMessage[]): string[] {
  const fingerprints = new Set(messages
    .map(parseDocumentReviewCheckpoint)
    .filter((checkpoint): checkpoint is DocumentReviewCheckpoint =>
      Boolean(checkpoint && checkpoint.reviewVersion === DOCUMENT_COMMENT_REVIEW_VERSION)
    )
    .map((checkpoint) => checkpoint.fingerprint));

  documentCommentThreads(messages)
    .filter((thread) =>
      thread.reviewVersion === DOCUMENT_COMMENT_REVIEW_VERSION
      && Boolean(thread.blockText)
    )
    .forEach((thread) => {
      fingerprints.add(documentParagraphVersionFingerprint(thread.blockText ?? ""));
    });
  return [...fingerprints];
}

function parseDocumentCommentMeta(message: CompanionMessage): DocumentCommentMeta | null {
  if (message.role !== "system-trigger" || !message.content.startsWith(COMMENT_META_PREFIX)) {
    return null;
  }
  try {
    const raw = JSON.parse(message.content.slice(COMMENT_META_PREFIX.length)) as Record<string, unknown>;
    const id = boundedString(raw.id, 160);
    const blockId = boundedString(raw.blockId, 160) || undefined;
    const blockText = boundedString(raw.blockText, 3_000) || undefined;
    const targetText = boundedString(raw.targetText, 3_000);
    const issueType = boundedString(raw.issueType, 40) || undefined;
    const issueKey = boundedString(raw.issueKey, 160) || undefined;
    const severity = raw.severity === "critical" || raw.severity === "improvement" || raw.severity === "style"
      ? raw.severity : undefined;
    const evidenceSource = raw.evidenceSource === "document" || raw.evidenceSource === "course"
      ? raw.evidenceSource : undefined;
    const evidenceQuote = boundedString(raw.evidenceQuote, 500) || undefined;
    const impact = boundedString(raw.impact, 500) || undefined;
    const relatedAnchors = Array.isArray(raw.relatedAnchors)
      ? raw.relatedAnchors.slice(0, 16).flatMap((anchor) => {
          const item = jsonRecord(anchor);
          const index = Number(item?.blockIndex);
          const text = boundedString(item?.targetText, 3_000);
          return Number.isInteger(index) && index >= 0 && text
            ? [{ blockId: boundedString(item?.blockId, 160) || undefined, blockIndex: index, targetText: text }]
            : [];
        }) : undefined;
    const blockIndex = Number(raw.blockIndex);
    const createdAt = boundedString(raw.createdAt, 80) || message.createdAt;
    const reviewVersion = Number(raw.reviewVersion);
    if (!id || !targetText || !Number.isInteger(blockIndex) || blockIndex < 0) return null;
    return {
      id,
      blockId,
      anchorVersion: raw.anchorVersion === DOCUMENT_COMMENT_ANCHOR_VERSION ? DOCUMENT_COMMENT_ANCHOR_VERSION : undefined,
      blockText,
      targetText,
      issueType,
      issueKey,
      severity,
      evidenceSource,
      evidenceQuote,
      impact,
      relatedAnchors,
      blockIndex,
      createdAt,
      reviewVersion: Number.isInteger(reviewVersion) && reviewVersion > 0
        ? reviewVersion
        : undefined,
    };
  } catch {
    return null;
  }
}

function parseDocumentCommentRead(message: CompanionMessage): { id: string; readAt: string } | null {
  if (message.role !== "system-trigger" || !message.content.startsWith(COMMENT_READ_PREFIX)) {
    return null;
  }
  try {
    const raw = JSON.parse(message.content.slice(COMMENT_READ_PREFIX.length)) as Record<string, unknown>;
    const id = boundedString(raw.id, 160);
    const readAt = boundedString(raw.readAt, 80) || message.createdAt;
    return id ? { id, readAt } : null;
  } catch {
    return null;
  }
}

type CommentStatus = "open" | "resolved" | "deferred" | "not-applicable" | "invalidated";

function parseDocumentCommentStatus(message: CompanionMessage): { id: string; status: CommentStatus } | null {
  if (message.role !== "system-trigger" || !message.content.startsWith(COMMENT_STATUS_PREFIX)) return null;
  try {
    const raw = JSON.parse(message.content.slice(COMMENT_STATUS_PREFIX.length)) as Record<string, unknown>;
    const id = boundedString(raw.id, 160);
    const status = raw.status;
    return id && (status === "open" || status === "resolved" || status === "deferred"
      || status === "not-applicable" || status === "invalidated")
      ? { id, status } : null;
  } catch {
    return null;
  }
}

function documentCommentThreads(messages: CompanionMessage[]): DocumentAiCommentThread[] {
  const metas = messages.map(parseDocumentCommentMeta).filter((meta): meta is DocumentCommentMeta => !!meta);
  const reads = messages.map(parseDocumentCommentRead).filter((read): read is { id: string; readAt: string } => !!read);
  const statuses = new Map(messages.map(parseDocumentCommentStatus)
    .filter((status): status is { id: string; status: CommentStatus } => !!status)
    .map((status) => [status.id, status.status] as const));
  return metas.map((meta) => {
    const readAt = reads
      .filter((read) => read.id === meta.id)
      .map((read) => read.readAt)
      .sort((left, right) => Date.parse(right) - Date.parse(left))[0];
    return {
      ...meta,
      readAt,
      status: statuses.get(meta.id) ?? "open",
      comments: messages
      .filter((message) =>
        message.conversationId === meta.id
        && (message.role === "student" || message.role === "agent")
        && (message.visibility ?? "student-and-teacher") === "student-and-teacher"
        && !message.hiddenFromStudentAt
      )
      .map((message): DocumentAiComment => ({
        id: message.id,
        role: message.role === "student" ? "student" : "assistant",
        content: message.content,
        support: message.projectSupport,
        createdAt: message.createdAt,
      })),
    };
  }).filter((thread) => thread.comments.length > 0);
}

function companionForIntent(intent: DocumentCollaborationIntent): AiCompanionId {
  if (intent === "delegate") return "knowledge";
  if (intent === "check") return "critic";
  if (intent === "summarize" || intent === "organize" || intent === "edit") {
    return "recorder";
  }
  return "planner";
}

type DelegatedWorkRevision = { title: string; content: string };

function parseDelegatedWorkRevision(value: unknown): DelegatedWorkRevision | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const title = boundedString(record.title, 120);
  const content = boundedString(record.content, 8_000);
  return title && content ? { title, content } : undefined;
}

function assistantRecordForResult(result: DocumentCollaborationResponse): string {
  if (result.support?.responseVersion === 2) return result.message;
  if (result.deliverable) {
    const sources = result.deliverable.sources.length
      ? `\n来源：${result.deliverable.sources.map((source) => [source.title, source.locator, source.url].filter(Boolean).join(" ")).join("；")}`
      : "";
    const actions = result.deliverable.documentActions
      .map((action) => action.description)
      .join("；");
    return `${result.message}\n组员交付「${result.deliverable.title}」：\n${result.deliverable.content}\n文档操作计划：${actions}${sources}`;
  }
  return [
    result.message,
    result.suggestion
      ? `修改建议「${result.suggestion.title}」：${result.suggestion.replacement}`
      : undefined,
  ].filter(Boolean).join("\n");
}

async function executeDelegatedWork(input: {
  course: Course;
  student: Student;
  stageKey: string;
  request: string;
  auxiliaryRequest?: string;
  documentText: string;
  documentHeadings: Array<{ text: string; level: number }>;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  signal: AbortSignal;
  revisionOf?: DelegatedWorkRevision;
  workspaceKind: CollaborationWorkspaceKind;
  projectSupportContext: Awaited<ReturnType<typeof resolveProjectSupportContext>>;
  deliveredWorkSummary: string;
  prepared?: Record<string, unknown>;
  checkpoint: (value: Record<string, unknown>) => Promise<void>;
  recordModel: (step: string, attempt: StructuredModelAttempt) => Promise<void>;
}): Promise<DocumentCollaborationResponse> {
  const prompts = buildDelegatedWorkAssessmentPrompts({
    course: input.course, studentId: input.student.id, studentName: input.student.name,
    stageKey: input.stageKey, request: input.request, auxiliaryRequest: input.auxiliaryRequest,
    documentText: input.documentText, documentHeadings: input.documentHeadings,
    history: input.history, revisionOf: input.revisionOf, deliveredWorkSummary: input.deliveredWorkSummary,
    includeDelivery: true, workspaceKind: input.workspaceKind, researchContext: input.projectSupportContext.promptContext,
  });
  prompts.system += `\n${input.workspaceKind === "document" ? documentDeliveryFidelityRule(prompts.user) : DOCUMENT_DISCUSSION_FIDELITY_RULE}`;
  const messages: DocumentModelMessage[] = [
    { role: "system", content: withWorkspaceInstruction(prompts.system, input.workspaceKind) },
    { role: "user", content: prompts.user },
  ];
  const text = createCollaborationTextProjector(publishCollaborationText, {
    responseVersion: 2, documentTypeField: input.workspaceKind === "document" ? "decision" : undefined,
  });
  const raw = await singleGeneration({
    allowTextReply: true,
    fingerprint: digest({ version: SINGLE_GENERATION_VERSION, messages }), prepared: input.prepared,
    generate: () => timeProgress("document-model-initial", () => callCollaborationModel(messages, input.signal,
      { onTextDelta: delta => text.push(delta), onTextReset: text.reset })),
    checkpoint: input.checkpoint, signal: input.signal,
    record: attempt => input.recordModel("single-generation", attempt),
  });
  const message = cleanProjectReplyText(typeof raw.message === "string" ? raw.message
    : typeof raw.studentMessage === "string" ? raw.studentMessage : "", { maxLength: Number.MAX_SAFE_INTEGER });
  const delivery = jsonRecord(raw.deliverable);
  const guidance = documentBoundaryGuidance(message, input, raw.guidance);
  if (!message && !delivery && !guidance) throw new DocumentModelStructureError(1, "EMPTY_MESSAGE");
  const support = normalizeProjectSupportOutput({ ...(jsonRecord(raw.support) ?? {}), responseVersion: 2 }, input.projectSupportContext.sources,
    input.projectSupportContext, input.projectSupportContext.knowledgePointLabels).details;
  if (!["accepted", "protected", "clarify"].includes(String(raw.decision))) {
    const body = readableDeliveryContent(typeof delivery?.content === "string" ? delivery.content : "", delivery?.documentActions);
    const reply = body && !message.includes(body) ? [message, body].filter(Boolean).join("\n\n") : message || guidance;
    if (!reply) throw new DocumentModelStructureError(1, "EMPTY_MESSAGE");
    return { kind: "discussion", focus: "本轮交付", message: reply, support };
  }
  const assessment = normalizeDelegatedWorkAssessment(raw);
  if (assessment.decision !== "accepted") return { ...assessmentToBoundaryResponse(assessment),
    message: assessment.decision === "protected" ? guidance : message, support };
  const result = normalizeDelegatedWorkDelivery({ raw, assessment, documentText: input.documentText,
    documentRequest: input.request,
    sources: input.projectSupportContext.sources.flatMap(source => source.type === "textbook"
      ? [{ id: source.id, type: "textbook" as const, title: source.title, locator: source.locator, note: source.excerpt }] : []),
    researchMode: "model" });
  return { ...result, support };
}

function collaborationFailureResponse(
  error: unknown,
  intent?: DocumentCollaborationIntent,
): Response {
  if (error instanceof PlatformError) return Response.json({ error: error.code, message: error.message, retryable: false }, { status: error.status });
  if (error instanceof CourseAdmissionTimeoutError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof DocumentModelStructureError || (error instanceof Error && error.message === "AI_RESPONSE_INVALID_STRUCTURE")) {
    const code = error instanceof DocumentModelStructureError && error.reason === "EMPTY_MESSAGE"
      ? "AI_RESPONSE_EMPTY" : "AI_RESPONSE_INVALID_STRUCTURE";
    const details = documentRequestFailureDetails(code);
    return Response.json({ error: code, message: details.failureMessage, retryable: details.retryable }, { status: 503 });
  }
  if (error instanceof Error && error.message === "AI_DELEGATED_DELIVERY_INCOMPLETE") {
    const details = documentRequestFailureDetails("AI_DELEGATED_DELIVERY_INCOMPLETE");
    return Response.json({ error: "AI_DELEGATED_DELIVERY_INCOMPLETE", message: details.failureMessage, retryable: details.retryable }, { status: 503 });
  }
  if (error instanceof Error && error.message === "AI_DISCUSSION_REVIEW_FAILED") {
    const details = documentRequestFailureDetails("AI_DISCUSSION_REVIEW_FAILED");
    return Response.json({ error: "AI_DISCUSSION_REVIEW_FAILED", message: details.failureMessage, retryable: details.retryable }, { status: 503 });
  }
  if (error instanceof Error && error.message === "DOCUMENT_DELEGATION_HISTORY_UNAVAILABLE") {
    return Response.json({ error: "DOCUMENT_DELEGATION_HISTORY_UNAVAILABLE", message: "暂时无法读取项目协作记录，尚未执行这项工作。你的消息已保留，请稍后重试。" }, { status: 503 });
  }
  if (error instanceof LlmRateLimitError) {
    const retryAfterSeconds = Math.max(1, Math.ceil(error.retryAfterMs / 1_000));
    return Response.json(
      {
        error: "AI_COLLABORATION_RATE_LIMITED",
        message: `AI 服务当前请求较多，请在 ${retryAfterSeconds} 秒后重试。本次没有修改文档。`,
      },
      {
        status: 429,
        headers: { "Retry-After": String(retryAfterSeconds) },
      },
    );
  }
  if (error instanceof LlmTimeoutError) {
    return Response.json(
      {
        error: "AI_COLLABORATION_TIMEOUT",
        message: "AI 组员本次思考超时，请重新发送任务。本次没有修改文档。",
      },
      { status: 504 },
    );
  }
  if (error instanceof LlmNotConfiguredError) {
    return Response.json(
      {
        error: "AI_COLLABORATION_NOT_CONFIGURED",
        message: "AI 服务尚未配置，请联系教师或系统管理员。本次没有修改文档。",
      },
      { status: 503 },
    );
  }
  if (error instanceof LlmCallFailedError) {
    if (error.status === 401 || error.status === 403) {
      const code = "AI_PROVIDER_ACCESS_DENIED";
      const details = documentRequestFailureDetails(code);
      return Response.json({ error: code, message: details.failureMessage, retryable: details.retryable }, { status: 503 });
    }
    if (error.status === 400) {
      const category = upstreamFailureCategory(error);
      if (category !== "context-limit" && category !== "content-policy") {
        return Response.json({
          error: "AI_COLLABORATION_UPSTREAM_FAILED",
          message: "这次回答没能完成，你的消息已保留。可以重新尝试。",
        }, { status: 503 });
      }
      return Response.json(
        {
          error: "AI_COLLABORATION_INPUT_REJECTED",
          message: category === "content-policy"
            ? "这项请求未通过模型服务的内容检查。你可以换一种具体的表述后重试。"
            : intent === "delegate"
            ? "当前工作范围过大或描述不够明确。请把它缩小为一项可核验的辅助工作后重试；本次没有修改文档。"
            : "当前任务内容未被模型接受。请缩小选区或新建对话后重试；本次没有修改文档。",
        },
        { status: 422 },
      );
    }
    return Response.json(
      {
        error: "AI_COLLABORATION_UPSTREAM_FAILED",
        message: "AI 服务刚才出现短暂波动，请重新发送任务。本次没有修改文档。",
      },
      { status: error.status === 429 ? 429 : 503 },
    );
  }
  return Response.json(
    {
      error: "AI_COLLABORATION_FAILED",
      message: "AI 组员暂时无法回应，请稍后重试。本次没有修改文档。",
    },
    { status: 503 },
  );
}

function documentRequestFailure(error: unknown, requestId: string): Response {
  if (isDocumentReviewScopeChanged(error)) return Response.json({ error: error.message, requestId, status: "failed", retryable: false }, { status: 409 });
  if (error instanceof CourseAdmissionTimeoutError || error instanceof PlatformError) {
    return Response.json({ error: error.code, message: error.message, requestId,
      status: "failed", retryable: error.status >= 500 }, { status: error.status });
  }
  console.error("[ai-collaboration/document] request unavailable", { requestId,
    name: error instanceof Error ? error.name : "UnknownError" });
  return Response.json({ error: "DATABASE_UNAVAILABLE", message: "课堂数据暂时不可用，请重试",
    requestId, status: "failed", retryable: true }, { status: 503 });
}

function upstreamFailureCategory(error: unknown): string | undefined {
  if (!(error instanceof LlmCallFailedError)) return undefined;
  const summary = error.upstreamSummary.toLowerCase();
  if (/context|token|maximum.{0,20}length|too long|上下文|长度/.test(summary)) {
    return "context-limit";
  }
  if (/content|safety|moderation|policy|敏感|审核/.test(summary)) {
    return "content-policy";
  }
  if (/parameter|invalid|request|参数/.test(summary)) return "invalid-request";
  return error.status === 400 ? "input-rejected" : "upstream-failure";
}

async function callCollaborationModel(
  messages: DocumentModelMessage[],
  signal: AbortSignal,
  options: { onTextDelta?: (delta: string) => void; onTextReset?: () => void } = {},
): Promise<string> {
  try {
    return await callLLM(messages, {
      ...options,
      jsonMode: true,
      abortSignal: signal,
      thinkingScenario: "project-teammate",
      maxTransientRetries: COLLABORATION_TRANSIENT_RETRIES,
    });
  } catch (error) {
    if (!(error instanceof LlmJsonModeUnsupportedError)) throw error;
    return callLLM(messages, {
      ...options,
      jsonMode: false,
      abortSignal: signal,
      thinkingScenario: "project-teammate",
      maxTransientRetries: COLLABORATION_TRANSIENT_RETRIES,
    });
  }
}

async function authenticateStudent(
  request: Request,
  courseId: string,
  requestedStudentId: string,
): Promise<{ claims: StudentClaims; studentId: string; participationId: string } | Response> {
  return authenticateLegacyAiStudent(request, courseId, requestedStudentId);
}

async function loadCollaborationScope(input: {
  request: Request;
  courseId: string;
  requestedStudentId: string;
  stageKey: string;
  workspaceKind: CollaborationWorkspaceKind;
}) {
  if (!COLLABORATION_STAGE_KEYS.has(input.stageKey)) {
    return Response.json(
      { error: "STAGE_NOT_SUPPORTED", message: "AI 协作实验目前仅支持方案与制作阶段。" },
      { status: 400 },
    );
  }
  const authentication = await authenticateStudent(
    input.request,
    input.courseId,
    input.requestedStudentId,
  );
  if (authentication instanceof Response) return authentication;
  const course = await getDocumentCourseContext(input.courseId, authentication.studentId);
  if (!course) return Response.json({ error: "COURSE_NOT_FOUND" }, { status: 404 });
  const configuredMode = normalizePblCourseConfig(course.pblConfig).makeArtifactMode;
  if (input.workspaceKind === "external-artifact") {
    if (input.stageKey !== "make" || configuredMode !== "other") {
      return Response.json(
        { error: "WORKSPACE_NOT_AVAILABLE", message: "当前课程尚未开放其他成果协作空间。" },
        { status: 409 },
      );
    }
  } else if (input.stageKey === "make" && configuredMode === "other") {
    return Response.json(
      { error: "WORKSPACE_CHANGED", message: "当前课程已切换为其他成果协作空间，请重新进入项目实践。" },
      { status: 409 },
    );
  }
  const student = course.students.find((item) => item.id === authentication.studentId);
  if (!student) {
    return Response.json({ error: "STUDENT_NOT_IN_COURSE" }, { status: 403 });
  }
  if (!canStudentAccessStage(course, authentication.studentId, input.stageKey)) {
    return Response.json(
      { error: "STAGE_CHANGED", message: "课堂阶段已经变化，请返回课堂后重新进入 AI 协作。" },
      { status: 409 },
    );
  }
  return { authentication, course, student };
}

// History reads need live guards, not model prompt evidence. POST/DELETE keep
// their existing complete context path.
async function loadDocumentHistoryScope(input: {
  request: Request;
  courseId: string;
  requestedStudentId: string;
  stageKey: string;
  workspaceKind: CollaborationWorkspaceKind;
}) {
  if (!COLLABORATION_STAGE_KEYS.has(input.stageKey)) {
    return Response.json(
      { error: "STAGE_NOT_SUPPORTED", message: "AI 协作实验目前仅支持方案与制作阶段。" },
      { status: 400 },
    );
  }
  const authentication = await timeProgress("document-history-auth", () => authenticateStudent(
    input.request,
    input.courseId,
    input.requestedStudentId,
  ));
  if (authentication instanceof Response) return authentication;
  const course = await timeProgress("document-history-context", () => getDocumentReadContext(input.courseId, authentication.studentId));
  if (!course) return Response.json({ error: "COURSE_NOT_FOUND" }, { status: 404 });
  const configuredMode = course.makeArtifactMode;
  if (input.workspaceKind === "external-artifact") {
    if (input.stageKey !== "make" || configuredMode !== "other") {
      return Response.json(
        { error: "WORKSPACE_NOT_AVAILABLE", message: "当前课程尚未开放其他成果协作空间。" },
        { status: 409 },
      );
    }
  } else if (input.stageKey === "make" && configuredMode === "other") {
    return Response.json(
      { error: "WORKSPACE_CHANGED", message: "当前课程已切换为其他成果协作空间，请重新进入项目实践。" },
      { status: 409 },
    );
  }
  const student = course.student;
  if (!student) {
    return Response.json({ error: "STUDENT_NOT_IN_COURSE" }, { status: 403 });
  }
  const activeStageKey = course.currentStageKey;
  if (activeStageKey !== input.stageKey) {
    return Response.json(
      { error: "STAGE_CHANGED", message: "课堂阶段已经变化，请返回课堂后重新进入 AI 协作。" },
      { status: 409 },
    );
  }
  return { authentication, student };
}

/** Compatibility entrypoint: retired document review work never calls the model. */
export async function executeQueuedDocumentReview(job: QueuedDocumentReview, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted();
  await cancelRetiredDocumentReviews(job);
  return Response.json({ requestId: job.snapshot.task.requestId, status: "cancelled",
    error: "DOCUMENT_AUTOMATIC_REVIEW_RETIRED", proactiveReviewEnabled: false }, { status: 410 });
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const courseId = boundedString(url.searchParams.get("courseId"), 120);
  const studentId = boundedString(url.searchParams.get("studentId"), 120);
  const stageKey = boundedString(url.searchParams.get("stageKey"), 80);
  const workspaceKind = normalizeCollaborationWorkspaceKind(url.searchParams.get("workspaceKind"));
  const requestId = boundedString(url.searchParams.get("requestId"), 160);
  try {
  if (!courseId || !stageKey) {
    return Response.json({ error: "MISSING_PARAMETERS" }, { status: 400 });
  }
  if (requestId) {
    if (!COLLABORATION_STAGE_KEYS.has(stageKey)) return Response.json({ error: "STAGE_NOT_SUPPORTED" }, { status: 400 });
    const authentication = await authenticateStudent(request, courseId, studentId);
    if (authentication instanceof Response) return authentication;
    const state = await getDocumentRequest({
      requestId,
      participationId: authentication.participationId,
      courseId,
      studentId: authentication.studentId,
      stageKey,
      workspaceKind,
      conversationId: "",
    });
    if (!state) return Response.json({ error: "REQUEST_NOT_FOUND" }, { status: 404 });
    if (!["comment-reply", "proactive-document-comment", "proactive-document-comments", "suggest-delegated-work"].includes(state.intent) && state.status !== "completed") {
      const current = await getCompanionThread(
        courseId, authentication.studentId, collaborationThreadKey(stageKey, workspaceKind),
      );
      if (state.conversationId !== activeConversationId(current?.messages ?? [])) {
        return Response.json({ error: "CONVERSATION_CHANGED", requestId }, { status: 409 });
      }
    }
    if (state.status === "processing" && wantsCollaborationStream(request)) {
      const live = joinCollaborationStream(documentRequestKey(authentication.participationId, requestId));
      if (live) return live;
    }
    return Response.json(state.status === "completed"
      ? { ...state.response, requestId, status: state.status, conversationId: state.conversationId, documentVersion: state.documentVersion }
      : { ...state, retryable: state.retryable ?? state.status === "failed" });
  }
  const scope = await loadDocumentHistoryScope({
    request,
    courseId,
    requestedStudentId: studentId,
    stageKey,
    workspaceKind,
  });
  if (scope instanceof Response) return scope;
  const commentHistory = (messages: CompanionMessage[]) => restoreDocumentCommentReplyOrder({
    courseId, studentId: scope.student.id, participationId: scope.authentication.participationId,
    stageKey, workspaceKind, threadStageKey: documentCommentThreadKey(stageKey, workspaceKind),
  }, documentCommentThreads(messages));
  const [thread, commentStore] = await timeProgress("document-history-threads", () => getCompanionThreadPair(
    courseId, scope.student.id,
    [collaborationThreadKey(stageKey, workspaceKind), documentCommentThreadKey(stageKey, workspaceKind)],
  ));
  const conversationId = activeConversationId(thread?.messages ?? []);
  const messages = await timeProgress("document-history-changes", () => restoreDocumentChangeHistory({
    courseId, studentId: scope.student.id, participationId: scope.authentication.participationId,
    stageKey, workspaceKind, threadStageKey: collaborationThreadKey(stageKey, workspaceKind), conversationId,
  }, visibleConversationMessages(thread?.messages ?? [], conversationId).slice(-40)));
  let memoriesAvailable = true;
  const memories = await timeProgress("document-memory-read", () => listProjectMemories(scope.authentication.participationId)).catch((error) => {
    memoriesAvailable = false;
    console.warn("[ai-collaboration] project memory read unavailable", error);
    return [];
  });
  const requests = await timeProgress("document-history-requests", () => listDocumentRequests({
    participationId: scope.authentication.participationId,
    courseId,
    studentId: scope.student.id,
    stageKey,
    workspaceKind,
    conversationId,
  }));
  const responseBody = {
    messages,
    requests,
    memories,
    memoriesAvailable,
    proactiveReviewEnabled: proactiveReviewEnabled(),
    continuation: projectMemoryContinuation(memories),
    conversationId,
    workspaceKind,
    commentThreads: await timeProgress("document-history-comments", () => commentHistory(commentStore?.messages ?? [])),
    reviewedParagraphFingerprints: documentReviewedParagraphFingerprints(
      commentStore?.messages ?? [],
    ),
  };
  return timeProgressSync("document-history-serialization", () => Response.json(responseBody));
  } catch (error) { return documentRequestFailure(error, requestId); }
}

export async function DELETE(request: NextRequest) {
  const url = new URL(request.url);
  const courseId = boundedString(url.searchParams.get("courseId"), 120);
  const requestedStudentId = boundedString(url.searchParams.get("studentId"), 120);
  const stageKey = boundedString(url.searchParams.get("stageKey"), 80);
  const workspaceKind = normalizeCollaborationWorkspaceKind(url.searchParams.get("workspaceKind"));
  const messageId = boundedString(url.searchParams.get("messageId"), 160);
  const requestedConversationId = boundedString(url.searchParams.get("conversationId"), 160);
  if (!courseId || !stageKey || !messageId || !requestedConversationId) {
    return Response.json({ error: "MISSING_PARAMETERS" }, { status: 400 });
  }
  const scope = await loadCollaborationScope({
    request,
    courseId,
    requestedStudentId,
    stageKey,
    workspaceKind,
  });
  if (scope instanceof Response) return scope;
  const thread = await getCompanionThread(courseId, scope.student.id, collaborationThreadKey(stageKey, workspaceKind));
  const currentConversationId = activeConversationId(thread?.messages ?? []);
  if (requestedConversationId !== currentConversationId) {
    return Response.json(
      { error: "CONVERSATION_CHANGED", message: "当前对话已经变化，请刷新后重试。" },
      { status: 409 },
    );
  }
  const changed = await softDeleteCompanionMessage({
    courseId,
    studentId: scope.student.id,
    stageKey: collaborationThreadKey(stageKey, workspaceKind),
    messageId,
    conversationId: currentConversationId,
  });
  if (changed) {
    await dismissProjectMemories({
      participationId: scope.authentication.participationId,
      sourceMessageId: messageId,
    });
  }
  return Response.json({ ok: true, changed });
}

export async function POST(request: NextRequest) {
  const observe = firstAnswerTimer("document-collaboration");
  let body: DocumentCollaborationRequest;
  try {
    body = await request.json() as DocumentCollaborationRequest;
  } catch {
    return Response.json({ error: "INVALID_JSON" }, { status: 400 });
  }
  const requestId = boundedString(body.requestId, 160)
    || boundedString(request.headers.get("x-request-id"), 160)
    || randomUUID();

  try {
  const courseId = boundedString(body.courseId, 120);
  const requestedStudentId = boundedString(body.studentId, 120);
  const stageKey = boundedString(body.stageKey, 80);
  const workspaceKind = normalizeCollaborationWorkspaceKind(body.workspaceKind);
  const action = boundedString(body.action, 80);
  const messageInput = readDocumentRequestMessage(body.message);
  if (!messageInput.ok) return Response.json({ error: "AI_MESSAGE_TOO_LONG", message: "一次最多发送 1200 字，请缩短后作为新消息发送。" }, { status: 400 });
  const message = messageInput.message;
  const documentInput = readDocumentRequestHtml(body.documentHtml);
  if (!documentInput.ok) return Response.json({ error: "DOCUMENT_CONTEXT_TOO_LONG", message: "文档超过本次 AI 协作的 120000 字符上限，请缩短提供给 AI 的内容后重试。" }, { status: 413 });
  const documentHtml = documentInput.documentHtml;
  const selectedText = boundedString(body.selectedText, 12_000);
  const proactive = body.proactive === true;
  const commentThreadId = boundedString(body.commentThreadId, 160);
  const targetText = boundedString(body.targetText, 3_000);
  const contributionId = boundedString(body.contributionId, 160) || undefined;
  if (!courseId || !stageKey) {
    return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }
  if (!action && (!message || !isDocumentCollaborationIntent(body.intent))) {
    return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }
  if (selectedText.length >= 6_000) {
    return Response.json(
      { error: "SELECTION_TOO_LONG", message: "一次最多处理约 6000 字，请缩小选区后再布置任务。" },
      { status: 413 },
    );
  }
  if (body.intent === "edit" && !selectedText) {
    return Response.json(
      { error: "SELECTION_REQUIRED", message: "请先在文档中选中需要 AI 协作修改的文字。" },
      { status: 422 },
    );
  }

  const scope = await loadCollaborationScope({
    request,
    courseId,
    requestedStudentId,
    stageKey,
    workspaceKind,
  });
  if (scope instanceof Response) return scope;
  const commentHistory = (messages: CompanionMessage[]) => restoreDocumentCommentReplyOrder({
    courseId, studentId: scope.student.id, participationId: scope.authentication.participationId,
    stageKey, workspaceKind, threadStageKey: documentCommentThreadKey(stageKey, workspaceKind),
  }, documentCommentThreads(messages));

  return await withClassroomAiUsage({ feature: "document-collaboration", courseId, studentId: scope.student.id, requestId }, async () => {

  if (["proactive-document-comments", "proactive-document-comment", "resume-proactive-review"].includes(action)) {
    return Response.json({ error: "DOCUMENT_AUTOMATIC_REVIEW_RETIRED", requestId,
      status: "cancelled", proactiveReviewEnabled: false }, { status: 410 });
  }

  const thread = await getCompanionThread(
    courseId,
    scope.student.id,
    collaborationThreadKey(stageKey, workspaceKind),
  );
  const currentConversationId = activeConversationId(thread?.messages ?? []);
  if (action === "cancel-request") {
    if (!boundedString(body.requestId, 160)) {
      return Response.json({ error: "REQUEST_ID_REQUIRED" }, { status: 400 });
    }
    const state = await cancelDocumentRequest({
      requestId,
      participationId: scope.authentication.participationId,
      courseId,
      studentId: scope.student.id,
      stageKey,
      workspaceKind,
      conversationId: commentThreadId || currentConversationId,
    });
    if (!state) return Response.json({ error: "REQUEST_NOT_FOUND" }, { status: 404 });
    activeDocumentRequests.get(documentRequestKey(scope.authentication.participationId, requestId))?.abort();
    return Response.json({ requestId, status: state.status });
  }
  if (action === "reset-conversation") {
    const conversationId = `ai-conversation-${randomUUID()}`;
    await appendCompanionMessages({
      courseId,
      studentId: scope.student.id,
      stageKey: collaborationThreadKey(stageKey, workspaceKind),
      messages: [companionMessage({
        role: "system-trigger",
        content: "学生在 AI 协作界面开始了新对话；此前记录保留用于学习过程分析。",
        visibility: "teacher-only",
        triggerKind: "conversation-reset",
        conversationId,
        authorName: "系统",
      })],
    });
    await recordInteractionEvents([{
      courseId,
      studentId: scope.student.id,
      stageKey,
      conversationId,
      source: "system",
      eventType: "comment",
      actorRole: "system",
      content: "学生开始了新的 AI 协作对话，旧记录保留。",
      payload: { action: "reset-conversation" },
      requestId,
    }], workspaceKind);
    return Response.json({ ok: true, conversationId, workspaceKind });
  }
  if (action === "read-document-comment") {
    if (!commentThreadId) {
      return Response.json({ error: "INVALID_COMMENT_THREAD" }, { status: 400 });
    }
    const commentStore = await getCompanionThread(
      courseId,
      scope.student.id,
      documentCommentThreadKey(stageKey, workspaceKind),
    );
    const existing = (await commentHistory(commentStore?.messages ?? []))
      .find((item) => item.id === commentThreadId);
    if (!existing) {
      return Response.json({ error: "COMMENT_THREAD_NOT_FOUND" }, { status: 404 });
    }
    const latestAssistantAt = existing.comments
      .filter((comment) => comment.role === "assistant")
      .map((comment) => comment.createdAt)
      .sort((left, right) => Date.parse(right) - Date.parse(left))[0];
    if (existing.readAt && latestAssistantAt && Date.parse(existing.readAt) >= Date.parse(latestAssistantAt)) {
      return Response.json({ ok: true, readAt: existing.readAt });
    }
    const readAt = new Date().toISOString();
    await appendCompanionMessages({
      courseId,
      studentId: scope.student.id,
      stageKey: documentCommentThreadKey(stageKey, workspaceKind),
      messages: [companionMessage({
        role: "system-trigger",
        content: `${COMMENT_READ_PREFIX}${JSON.stringify({ id: commentThreadId, readAt })}`,
        visibility: "teacher-only",
        triggerKind: "document-comment-read",
        conversationId: commentThreadId,
        authorName: "系统",
      })],
    });
    return Response.json({ ok: true, readAt });
  }
  if (action === "set-document-comment-status") {
    const status = boundedString(body.status, 32);
    if (!commentThreadId || !["open", "resolved", "deferred", "not-applicable"].includes(status)) {
      return Response.json({ error: "INVALID_COMMENT_STATUS" }, { status: 400 });
    }
    const commentStore = await getCompanionThread(
      courseId,
      scope.student.id,
      documentCommentThreadKey(stageKey, workspaceKind),
    );
    const existing = (await commentHistory(commentStore?.messages ?? []))
      .find((item) => item.id === commentThreadId);
    if (!existing) return Response.json({ error: "COMMENT_THREAD_NOT_FOUND" }, { status: 404 });
    if (existing.status === status) return Response.json({ commentThread: existing });
    await appendCompanionMessages({
      courseId,
      studentId: scope.student.id,
      stageKey: documentCommentThreadKey(stageKey, workspaceKind),
      messages: [companionMessage({
        role: "system-trigger",
        content: `${COMMENT_STATUS_PREFIX}${JSON.stringify({ id: commentThreadId, status })}`,
        visibility: "teacher-only",
        triggerKind: "document-comment-read",
        conversationId: commentThreadId,
        authorName: "系统",
      })],
    });
    return Response.json({ commentThread: { ...existing, status } });
  }
  const userKey = scope.authentication.claims?.sub || getClientIp(request);
  const limit = companionLimiter.check(rateLimitKey(request, userKey));
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterMs);

  if (action === "reply-document-comment") {
    if (!commentThreadId || !message) {
      return Response.json({ error: "INVALID_COMMENT_REPLY" }, { status: 400 });
    }
    const commentStore = await getCompanionThread(
      courseId,
      scope.student.id,
      documentCommentThreadKey(stageKey, workspaceKind),
    );
    const existing = (await commentHistory(commentStore?.messages ?? []))
      .find((item) => item.id === commentThreadId);
    if (!existing) {
      return Response.json({ error: "COMMENT_THREAD_NOT_FOUND" }, { status: 404 });
    }
    const documentVersion = digest(documentHtml);
    const eligibleCommentIds = new Set(visibleConversationMessages(commentStore?.messages ?? [], commentThreadId)
      .filter(item => !item.excludedFromAiAt).map(item => item.id));
    const discussion = selectDocumentDiscussionTurns(existing.comments.filter(item => eligibleCommentIds.has(item.id)),
      message, existing.targetText, DOCUMENT_MODEL_HISTORY_BUDGET.maxMessages);
    const replyTask: DocumentRequestInput = {
      requestId,
      participationId: scope.authentication.participationId,
      courseId,
      studentId: scope.student.id,
      stageKey,
      workspaceKind,
      threadStageKey: documentCommentThreadKey(stageKey, workspaceKind),
      conversationId: commentThreadId,
      documentVersion,
      message,
      intent: "comment-reply",
      history: discussion.map((comment) => ({
        role: comment.role === "student" ? "user" as const : "assistant" as const,
        content: comment.content,
      })),
      fingerprint: digest({ action, commentThreadId, message, documentHtml, targetText, contributionId }),
    };
    const replyClaim = await claimDocumentRequest(replyTask);
    if (replyClaim.kind === "conflict") return Response.json({ error: "REQUEST_ID_CONFLICT", requestId }, { status: 409 });
    if (replyClaim.kind === "existing") {
      if (replyClaim.state.status === "completed") {
        return Response.json({ ...replyClaim.state.response, requestId, status: "completed", documentVersion });
      }
      if (replyClaim.state.status === "cancelled") return Response.json({ requestId, status: "cancelled" }, { status: 409 });
      return Response.json({ requestId, status: "processing", retryAfterMs: 1_000 }, { status: 202 });
    }
    const replyController = new AbortController();
    const replyDeadline = AbortSignal.timeout(85_000);
    const replySignal = AbortSignal.any([replyController.signal, replyDeadline]);
    const activeKey = documentRequestKey(scope.authentication.participationId, requestId);
    activeDocumentRequests.set(activeKey, replyController);
    try {
      const documentText = documentHtmlToPlainText(documentHtml);
      const commentPolicy = evaluateAiWorkPolicy({
        intent: "check",
        request: message,
        scope: "paragraph",
        hasStudentArtifact: Boolean(targetText || existing.blockText || existing.targetText),
        proactive: true,
        selectedText: existing.targetText,
      });
      const commentBoundary = protectedBoundaryForPolicy(commentPolicy, message);
      const storedCommentSupport = jsonRecord(replyClaim.preparedResponse?.courseSupportSnapshot);
      const commentSupport = storedCommentSupport && typeof storedCommentSupport.promptContext === "string"
        ? storedCommentSupport as unknown as Awaited<ReturnType<typeof resolveProjectSupportContext>> : await resolveProjectSupportContext({
        course: scope.course, studentId: scope.student.id, participationId: scope.authentication.participationId,
        message, selectedText: existing.targetText, artifactText: documentText,
        history: replyClaim.history, workspace: workspaceKind, allowRetrieval: true, signal: replySignal,
      });
      const prompts = buildDocumentCommentReplyPrompts({
        course: scope.course,
        studentId: scope.student.id,
        stageKey,
        documentText,
        targetText: existing.targetText,
        history: replyClaim.history.map((turn, index) => ({
          id: `request-history-${index}`,
          role: turn.role === "user" ? "student" as const : "assistant" as const,
          content: turn.content,
          createdAt: existing.createdAt,
        })),
        studentReply: message, workspaceKind,
        protectedBoundary: commentBoundary,
        projectSupportContext: commentSupport.promptContext,
      });
      const parsed = await callStructuredCollaborationModel([
        { role: "system", content: withWorkspaceInstruction(prompts.system, workspaceKind) },
        { role: "user", content: prompts.user },
      ], replySignal, (value) => (typeof value.message === "string" && Boolean(value.message.trim()))
        || (workspaceKind === "document" && hasDocumentDraft(value)),
      attempt => recordInteractionEvents([{
        id: `document-reply-model:${replyClaim.token}:${attempt.attempt}`, courseId, studentId: scope.student.id,
        participationId: scope.authentication.participationId, stageKey, conversationId: commentThreadId,
        source: "proactive-comment", eventType: "response", actorRole: "system", requestId, content: attempt.raw,
        payload: { kind: "model-output", action, requestAttemptId: replyClaim.token, modelAttempt: attempt.attempt,
          validation: attempt.validation, rawSha256: attempt.sha256, rawLength: attempt.raw.length, documentVersion },
      }], workspaceKind), {
        prepared: replyClaim.preparedResponse,
        allowTextReply: workspaceKind === "document",
        checkpoint: async patch => {
          if (!await prepareDocumentRequestResponse({ ...replyTask, token: replyClaim.token,
            response: { ...replyClaim.preparedResponse, ...patch, courseSupportSnapshot: commentSupport } })) {
            throw new PlatformError("AI_REQUEST_CONTEXT_CHANGED", "这次请求的状态已变化，请回到当前任务后重新发送。", 409);
          }
        },
      });
      setDraftIntroIfNeeded(parsed, workspaceKind);
      parsed.support = { ...(jsonRecord(parsed.support) ?? {}), responseVersion: 2 };
      const reply = normalizeDocumentCommentReply(
        parsed,
        existing.targetText,
        commentBoundary,
        { request: message, documentText, workspaceKind, history: replyClaim.history, readOnly: explicitlyKeepsDeliveryInConversation(message) },
      );
      if (!reply) throw new Error("EMPTY_DOCUMENT_COMMENT_REPLY");
      reply.support = normalizeProjectSupportOutput(parsed.support, commentSupport.sources,
        commentSupport, commentSupport.knowledgePointLabels).details;
      if (workspaceKind === "document" && reply.kind === "boundary") reply.support.nextAction = undefined;
      if (reply.operationError) reply.support.operationError = reply.operationError;
      const studentMessage = companionMessage({
        // The persisted request predates model execution; do not timestamp
        // the student's question with the answer's completion time.
        createdAt: replyClaim.createdAt,
        role: "student",
        content: message,
        visibility: "student-and-teacher",
        authorId: scope.student.id,
        authorName: scope.student.name,
        conversationId: commentThreadId,
      });
      const agentMessage = companionMessage({
        role: "agent",
        content: workspaceKind === "document" && reply.suggestion?.replacement && !reply.message.includes(reply.suggestion.replacement)
          ? `${reply.message}\n\n${reply.suggestion.replacement}` : reply.message,
        projectSupport: reply.support,
        visibility: "student-and-teacher",
        companionId: "critic",
        authorName: "AI 组员",
        conversationId: commentThreadId,
      });
      const messages = [
        studentMessage,
        agentMessage,
        ...(reply.suggestion ? [companionMessage({
          role: "system-trigger",
          content: `${COMMENT_SUGGESTION_PREFIX}${JSON.stringify(reply.suggestion)}`,
          visibility: "teacher-only",
          triggerKind: "document-saved",
          authorName: "系统",
          conversationId: commentThreadId,
        })] : []),
      ];
      replySignal.throwIfAborted();
      const response = {
        commentThread: {
          ...existing,
          comments: [
            ...existing.comments,
            {
              id: studentMessage.id,
              role: "student" as const,
              content: studentMessage.content,
              createdAt: studentMessage.createdAt,
            },
            {
              id: agentMessage.id,
              role: "assistant" as const,
              content: agentMessage.content,
              support: agentMessage.projectSupport,
              createdAt: agentMessage.createdAt,
            },
          ],
        } satisfies DocumentAiCommentThread,
        result: reply,
        requestId,
        status: "completed",
        documentVersion,
      };
      const committed = await completeDocumentRequest({ ...replyTask, token: replyClaim.token, messages, response,
        messageFacts: {
          [studentMessage.id]: { eventType: "request", source: "proactive-comment",
            detail: { commentThreadId, targetText: existing.targetText } },
          [agentMessage.id]: { eventType: reply.suggestion ? "proposal" : "response", source: "proactive-comment",
            detail: { commentThreadId, contributionId, kind: reply.kind, suggestion: reply.suggestion ?? null } },
        },
      });
      if (!committed) return persistedDocumentRequestResponse(replyTask);
      return Response.json(response);
    } catch (error) {
      if (replyController.signal.aborted) return persistedDocumentRequestResponse(replyTask);
      const failure = collaborationFailureResponse(replyDeadline.aborted ? new LlmTimeoutError(85_000) : error, "discuss");
      const failureBody = await failure.json() as Record<string, unknown>;
      await failDocumentRequest({ ...replyTask, token: replyClaim.token, error: String(failureBody.error ?? "AI_COLLABORATION_FAILED") })
        .catch((taskError) => console.error("[ai-collaboration] comment reply receipt unavailable", taskError));
      return Response.json({ ...failureBody, requestId, status: "failed", retryable: failureBody.retryable !== false, documentVersion }, {
        status: failure.status,
        headers: failure.headers,
      });
    } finally {
      if (activeDocumentRequests.get(activeKey) === replyController) activeDocumentRequests.delete(activeKey);
    }
  }
  if (action === "suggest-delegated-work") {
    const suggestionContext = {
      course: scope.course,
      studentId: scope.student.id,
      stageKey,
      documentText: documentHtmlToPlainText(documentHtml),
    };
    const preparePrompts = (prompts: { system: string; user: string }) => ({
      ...prompts, system: withWorkspaceInstruction(prompts.system, workspaceKind),
    });
    const prompts = preparePrompts(buildDelegatedWorkStarterPrompts(suggestionContext));
    try {
      const task = buildDocumentSuggestionRequest({
        courseId, studentId: scope.student.id, participationId: scope.authentication.participationId,
        stageKey, workspaceKind, threadStageKey: collaborationThreadKey(stageKey, workspaceKind), documentHtml,
        generationPrompts: prompts,
        model: await getActiveAiSettings("project-teammate"),
      });
      const receipt = await cachedDocumentSuggestions(task, async (token, candidateStarters) => {
        // A disconnected browser may retrieve the completed durable result on retry.
        // A single generation shares the durable lease with receipt persistence.
        const suggestionSignal = AbortSignal.timeout(COLLABORATION_EXECUTION_TIMEOUT_MS);
        try { return await withProactiveReviewCapacity(async () => {
          const generate = (step: "generation", messages: { system: string; user: string }) =>
            callStructuredCollaborationModel([
              { role: "system", content: messages.system },
              { role: "user", content: messages.user },
            ], suggestionSignal,
            value => Array.isArray(value.starters) && value.starters.every(item => typeof item === "string"),
            attempt => recordInteractionEvents([{
              id: `document-suggestions-model:${token}:${step}:${attempt.attempt}`,
              courseId, studentId: scope.student.id, participationId: scope.authentication.participationId,
              stageKey, source: "sidebar", eventType: "response", actorRole: "system",
              requestId: task.requestId, content: attempt.raw,
              payload: { kind: "model-output", action, modelStep: step, requestAttemptId: token,
                modelAttempt: attempt.attempt, validation: attempt.validation, rawSha256: attempt.sha256,
                rawLength: attempt.raw.length, documentVersion: task.documentVersion },
            }], workspaceKind));
          const candidates = candidateStarters ?? normalizeDelegatedWorkStarters(await generate("generation", prompts));
          if (!candidateStarters && !await prepareDocumentRequestResponse({ ...task, token, response: { candidateStarters: candidates } })) {
            throw new Error("SUGGESTION_LEASE_LOST");
          }
          if (!candidates.length) return [];
          return candidates;
        }, JSON.stringify(["document", courseId, scope.student.id, stageKey, workspaceKind, action, task.requestId])); } catch (error) {
          throw suggestionSignal.aborted ? new LlmTimeoutError(COLLABORATION_EXECUTION_TIMEOUT_MS) : error;
        }
      });
      return Response.json(receipt.body, { status: receipt.status });
    } catch (error) {
      if (isProactiveReviewCapacityError(error)) {
        return Response.json({ error: "AI_PROACTIVE_REVIEW_BUSY", message: "当前主动求助较多，稍后会重新准备任务建议。" }, {
          status: 503,
          headers: { "Retry-After": String(Math.max(1, Math.ceil(error.retryAfterMs / 1_000))) },
        });
      }
      return collaborationFailureResponse(error, "delegate");
    }
  }
  if (action) {
    return Response.json({ error: "INVALID_ACTION" }, { status: 400 });
  }
  if (!message || !isDocumentCollaborationIntent(body.intent)) {
    return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }
  const intent = body.intent;
  // A selection-triggered request is always local. Older clients may still
  // label an organise/collect request as `delegate`; reinterpret that label
  // here so a stale browser can never escalate a selected paragraph into a
  // document-wide delegated operation.
  const entryIntent: DocumentCollaborationIntent = selectedText && intent === "delegate"
    ? "organize"
    : intent;
  const requestedConversationId = boundedString(body.conversationId, 160);
  if (requestedConversationId && requestedConversationId !== currentConversationId) {
    return Response.json(
      {
        error: "CONVERSATION_CHANGED",
        message: "当前对话已经更新，请重新发送。本次没有修改文档。",
        conversationId: currentConversationId,
      },
      { status: 409 },
    );
  }

  // The server, not the browser, owns the model context. This prevents old,
  // cleared, or client-injected turns from leaking back into a new task.
  const visible = visibleConversationMessages(thread?.messages ?? [], currentConversationId).filter(item => !item.excludedFromAiAt);
  const failedTurns = workspaceKind === "document" ? await readFailedDocumentStudentTurns({
    requestId, courseId, studentId: scope.student.id, participationId: scope.authentication.participationId,
    stageKey, workspaceKind, conversationId: currentConversationId, threadStageKey: collaborationThreadKey(stageKey, workspaceKind),
  }, DOCUMENT_MODEL_HISTORY_BUDGET.maxMessages) : [];
  const previousTurns = failedTurns.length ? [...visible, ...failedTurns].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : visible;
  const recentMessages = selectDocumentDiscussionTurns(previousTurns, message, selectedText, DOCUMENT_MODEL_HISTORY_BUDGET.maxMessages);
  const restoredMessages = await timeProgress("document-history-changes", () => restoreDocumentChangeHistory({
    courseId, studentId: scope.student.id, participationId: scope.authentication.participationId,
    stageKey, workspaceKind, threadStageKey: collaborationThreadKey(stageKey, workspaceKind), conversationId: currentConversationId,
  }, recentMessages)).catch(() => {
    throw new PlatformError("DOCUMENT_DELEGATION_HISTORY_UNAVAILABLE",
      "暂时无法读取项目协作记录，尚未执行这项工作。你的消息已保留，请稍后重试。", 503);
  });
  // Enrich only the model projection. Visible v2 message text stays canonical;
  // revisionOf is client input and cannot establish the provenance of a proposal.
  const history = modelConversationHistory(restoredMessages.map(item => {
    if (!item.change) return item;
    const contents = [...new Set([item.change.content, ...item.change.actions.map(action => action.content)]
      .filter((content): content is string => Boolean(content?.trim())))];
    return { ...item, content: [item.content,
      `【服务端保存的交付：${item.change.title}；状态：${item.change.status}。提案本身不代表学生已采纳或事实已验证】`,
      ...contents,
    ].join("\n\n") };
  }), currentConversationId, DOCUMENT_MODEL_HISTORY_BUDGET,
  (content, limit) => relevantTextWindow(message, content, limit));
  const documentText = documentHtmlToPlainText(documentHtml);
  const revisionOf = parseDelegatedWorkRevision(body.revisionOf);
  const documentVersion = digest(documentHtml);
  const respondAsync = request.headers.get("prefer")?.split(",")
    .some(value => value.trim().toLowerCase() === "respond-async") === true;
  const taskInput: DocumentRequestInput = {
    studentInitiated: !proactive,
    ...(respondAsync ? { executionMode: "background" as const } : {}),
    requestId,
    participationId: scope.authentication.participationId,
    courseId,
    studentId: scope.student.id,
    stageKey,
    workspaceKind,
    threadStageKey: collaborationThreadKey(stageKey, workspaceKind),
    conversationId: currentConversationId,
    documentVersion,
    message,
    intent: entryIntent,
    history,
    fingerprint: digest({
      courseId, stageKey, workspaceKind, currentConversationId, message,
      documentHtml, selectedText, proactive, intent, effectiveIntent: entryIntent, revisionOf,
      contributionId,
    }),
  };
  const claim = await claimDocumentRequest(taskInput);
  if (claim.kind === "conflict") {
    return Response.json({
      error: "REQUEST_ID_CONFLICT",
      message: "这条请求标识已用于另一项内容，请编辑后作为新消息发送。",
      requestId,
    }, { status: 409 });
  }
  if (claim.kind === "existing") {
    if (claim.state.status === "completed") {
      return Response.json({ ...claim.state.response, requestId, status: "completed", documentVersion });
    }
    if (claim.state.status === "cancelled") {
      return Response.json({ requestId, status: "cancelled", documentVersion }, { status: 409 });
    }
    if (wantsCollaborationStream(request)) {
      const live = joinCollaborationStream(documentRequestKey(scope.authentication.participationId, requestId));
      if (live) return live;
    }
    return Response.json({ requestId, status: "processing", documentVersion, retryAfterMs: 1_000 }, { status: 202 });
  }
  const requestHistory = claim.history;
  // Use the history frozen with this request. A later exchange on reconnect
  // cannot turn the same acknowledgement into a different paid operation.
  const acceptedOffer = entryIntent === "discuss" && !proactive && confirmsDocumentDraftOffer(message, requestHistory);
  const sidebarWrite = workspaceKind === "document" && entryIntent === "discuss" && !selectedText && !proactive
    && !explicitlyKeepsDeliveryInConversation(message) && requestsLocatedDocumentDelivery(message);
  const effectiveIntent: DocumentCollaborationIntent = acceptedOffer || sidebarWrite ? (selectedText ? "edit" : "delegate") : entryIntent;
  const policyDecision: AiWorkPolicyDecision = evaluateAiWorkPolicy({
    intent: effectiveIntent, request: message, scope: selectedText ? "selection" : "document",
    hasStudentArtifact: Boolean(documentText), selectedText, proactive,
  });
  const protectedBoundary = protectedBoundaryForPolicy(policyDecision, message);
  const contextualDelegation = policyDecision.contextualBoundaryAssessment === true;

  const executionMs = respondAsync ? DOCUMENT_COLLABORATION_EXECUTION_TIMEOUT_MS
    : effectiveIntent === "delegate" ? 105_000 : 85_000;
  const deadlineSignal = AbortSignal.timeout(executionMs);
  const controller = new AbortController();
  const taskSignal = AbortSignal.any([deadlineSignal, controller.signal]);
  const activeKey = documentRequestKey(scope.authentication.participationId, requestId);
  activeDocumentRequests.set(activeKey, controller);
  let preparedCheckpoint: Record<string, unknown> = { ...claim.preparedResponse };
  const checkpoint = async (patch: Record<string, unknown>) => {
    preparedCheckpoint = { ...preparedCheckpoint, ...patch };
    if (!await prepareDocumentRequestResponse({ ...taskInput, token: claim.token, response: preparedCheckpoint })) {
      controller.abort(); taskSignal.throwIfAborted();
    }
  };

  const execute = async () => {
  try {
    taskSignal.throwIfAborted();
    // These are operation boundaries, not provider-only or DB-only time: support
    // includes memory/retrieval, model calls retain their existing retries, and
    // durable audits may fall back to the file outbox. Keep the original signal.
    const savedSupport = jsonRecord(claim.preparedResponse?.courseSupportSnapshot);
    const reusableSupport = savedSupport && typeof savedSupport.promptContext === "string" && Array.isArray(savedSupport.sources)
      ? savedSupport as unknown as Awaited<ReturnType<typeof resolveProjectSupportContext>> : undefined;
    const table = !proactive && !selectedText && !revisionOf && !claim.preparedResponse?.singleGeneration
      && (effectiveIntent === "delegate" || effectiveIntent === "discuss")
      ? explicitBlankTable(message, scope.course, scope.student.id, stageKey) : undefined;
    const [projectSupportContext, deliveredWorkSummary] = await Promise.all([
      timeProgress("document-support-context", () => reusableSupport ? Promise.resolve(reusableSupport) : resolveProjectSupportContext({
      course: scope.course,
      studentId: scope.student.id,
      participationId: scope.authentication.participationId,
      message,
      selectedText, artifactText: documentText,
      history: requestHistory,
      workspace: workspaceKind,
      allowRetrieval: !table && !proactive && (workspaceKind === "document" && effectiveIntent === "edit"
        ? "explicit-sources" : ["discuss", "check", "delegate"].includes(effectiveIntent)),
      signal: taskSignal,
      })),
      contextualDelegation && !table
        ? timeProgress("document-delegation-history", () => readDelegatedWorkSummary(taskInput, { signal: taskSignal }))
        : Promise.resolve(""),
    ]);
    let result: DocumentCollaborationResponse;
    let memoryCandidates: ProjectMemoryCandidate[] = [];
    if (table) {
      const { details } = normalizeProjectSupportOutput({ responseVersion: 2 }, [], projectSupportContext);
      result = { kind: "discussion", focus: "按指定列名排表", message: table, support: details };
    } else if (contextualDelegation) {
      result = await executeDelegatedWork({
        course: scope.course,
        student: scope.student,
        stageKey,
        request: message,
        auxiliaryRequest: separableAuxiliaryTask(message) ?? undefined,
        documentText,
        // Plain text deliberately omits markup; preserve heading identity for
        // formatting requests so prose cannot silently become a new heading.
        documentHeadings: [...documentHtml.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)]
          .map((match) => ({ text: documentHtmlToPlainText(match[2]), level: Number(match[1]) })),
        history: requestHistory,
        signal: taskSignal,
        revisionOf,
        workspaceKind,
        projectSupportContext,
        deliveredWorkSummary,
        prepared: claim.preparedResponse,
        checkpoint: patch => checkpoint({ ...patch, courseSupportSnapshot: projectSupportContext }),
        recordModel: (step, attempt) => recordInteractionEvents([{
          id: `document-delegation-model:${claim.token}:${step}:${attempt.attempt}`, courseId, studentId: scope.student.id,
          participationId: scope.authentication.participationId, stageKey, conversationId: currentConversationId,
          source: "sidebar", eventType: "response", actorRole: "system", requestId, content: attempt.raw,
          payload: { kind: "model-output", modelStep: step, requestAttemptId: claim.token, modelAttempt: attempt.attempt,
            validation: attempt.validation, rawSha256: attempt.sha256, rawLength: attempt.raw.length, documentVersion },
        }], workspaceKind),
      });

    } else {
      const prompts = buildDocumentCollaborationPrompts({
        course: scope.course,
        studentId: scope.student.id,
        studentName: scope.student.name,
        stageKey,
        intent: effectiveIntent,
        request: message,
        documentText,
        documentHtml,
        selectedText,
        history: requestHistory, workspaceKind,
        protectedBoundary,
        proactive,
        projectSupportContext: projectSupportContext.promptContext,
      });
      const llmMessages: DocumentModelMessage[] = [
        { role: "system", content: withWorkspaceInstruction(prompts.system, workspaceKind) },
        { role: "user", content: prompts.user },
      ];
      const text = createCollaborationTextProjector(publishCollaborationText, {
        responseVersion: 2, documentTypeField: workspaceKind === "document" ? "kind" : undefined,
      });
      const parsed = await singleGeneration({
        fingerprint: digest({ version: SINGLE_GENERATION_VERSION, messages: llmMessages }),
        allowTextReply: workspaceKind === "document",
        prepared: claim.preparedResponse, checkpoint: patch => checkpoint({ ...patch, courseSupportSnapshot: projectSupportContext }), signal: taskSignal,
        generate: () => timeProgress("document-model-initial", () => callCollaborationModel(llmMessages, taskSignal,
          { onTextDelta: delta => text.push(delta), onTextReset: text.reset })),
        record: attempt => recordInteractionEvents([{
          id: `document-model:${claim.token}:${attempt.attempt}`, courseId, studentId: scope.student.id,
          participationId: scope.authentication.participationId, stageKey, conversationId: currentConversationId,
          source: selectedText || intent === "edit" ? "selection" : "sidebar", eventType: "response", actorRole: "system",
          requestId, content: attempt.raw,
          payload: { kind: "model-output", modelStep: "single-generation", requestAttemptId: claim.token,
            modelAttempt: attempt.attempt, validation: attempt.validation, rawSha256: attempt.sha256,
            rawLength: attempt.raw.length, documentVersion },
        }], workspaceKind),
      });
      setDraftIntroIfNeeded(parsed, workspaceKind);
      if (typeof parsed.message !== "string" || !parsed.message.trim()) throw new DocumentModelStructureError(1, "EMPTY_MESSAGE");
      parsed.support = { ...(jsonRecord(parsed.support) ?? {}), responseVersion: 2 };
      result = normalizeDocumentCollaborationResponse(
        parsed,
        selectedText,
        protectedBoundary,
        effectiveIntent,
        !proactive || workspaceKind === "document" ? { request: message, documentText, workspaceKind, history: requestHistory } : undefined,
      );
      const normalizedSupport = normalizeProjectSupportOutput(
        { ...(jsonRecord(parsed.support) ?? {}), responseVersion: 2 },
        projectSupportContext.sources,
        projectSupportContext,
        projectSupportContext.knowledgePointLabels,
      );
      result.support = normalizedSupport.details;
      memoryCandidates = normalizedSupport.memoryCandidates;
    }
    if (result.deliverable || result.suggestion || (workspaceKind === "document" && result.kind === "boundary")) result.support!.nextAction = undefined;
    if (result.operationError) {
      if (workspaceKind === "external-artifact" && announcesDocumentProposal(result.message)) {
        result.message = "我还没有可供审阅的修改稿，这次操作需要重新核对。";
      }
      result.support = { ...result.support!, nextAction: undefined, operationError: result.operationError };
    }
    const companionId = companionForIntent(effectiveIntent);
    const assistantRecord = assistantRecordForResult(result);
    const persistedMessages = [
      ...(!proactive ? [companionMessage({
        createdAt: claim.createdAt,
        role: "student" as const,
        content: message,
        visibility: "student-and-teacher" as const,
        authorId: scope.student.id,
        authorName: scope.student.name,
        conversationId: currentConversationId,
      })] : []),
      companionMessage({
        role: "agent",
        content: assistantRecord,
        visibility: "student-and-teacher",
        companionId,
        authorName: "AI 组员",
        conversationId: currentConversationId,
        projectSupport: result.support,
      }),
    ];
    // Once a valid answer exists, optional memory must not consume its right to commit.
    taskSignal.throwIfAborted();
    const memories = projectSupportContext.memories ?? [];
    const response = {
      result,
      companionId,
      conversationId: currentConversationId,
      workspaceKind,
      messages: persistedMessages,
      ...(memories ? { memories } : {}),
      requestId,
      status: "completed",
      documentVersion,
    };
    controller.signal.throwIfAborted();
    const source = selectedText || intent === "edit" ? "selection" : "sidebar";
    const actualPolicy: AiWorkPolicyDecision = protectedBoundary && result.suggestion ? {
      ...policyDecision, outcome: "local_suggestion", allowedOperations: ["replace"], requiresConfirmation: true,
      reason: "按学生已经表达并可定位的判断准备选区替换，由学生审阅。",
    } : policyDecision;
    const committed = await completeDocumentRequest({
      ...taskInput,
      token: claim.token,
      messages: persistedMessages,
      response,
      messageFacts: Object.fromEntries(persistedMessages.map(item => [item.id, {
        source,
        detail: item.role === "student"
          ? { intent, effectiveIntent, selectedText, documentLength: documentText.length }
          : { kind: result.kind, companionId, contributionId, suggestion: result.suggestion ?? null,
              deliverable: result.deliverable ?? null, support: result.support ?? null },
      }])),
      auditEvents: [{
        idempotencyKey: `document-policy:${taskInput.participationId}:${requestId}`,
        eventType: "policy", actor: "system", content: actualPolicy.reason,
        payload: { schemaVersion: 1, legacy: { stageKey, source, conversationId: currentConversationId },
          detail: { ...actualPolicy, workspaceKind, ...(table ? { execution: "local-blank-table" } : {}) } },
      }],
    });
    if (!committed) {
      return persistedDocumentRequestResponse(taskInput);
    }
    // The same message was streamed; operations only become available after commit.
    if (!proactive) publishCollaborationText(result.message);
    if (!proactive && memoryCandidates.length) {
      after(() => saveProjectMemoryCandidates({
        participationId: scope.authentication.participationId,
        stageKey,
        studentId: scope.student.id,
        studentMessage: message,
        sourceMessageIds: persistedMessages.map((item) => item.id),
        candidates: memoryCandidates,
      }).catch((memoryError) => {
        console.warn("[ai-collaboration] project memory write unavailable", memoryError);
      }));
    }
    return Response.json(response);
  } catch (error) {
    if (controller.signal.aborted) return persistedDocumentRequestResponse(taskInput);
    const failure = deadlineSignal.aborted ? new LlmTimeoutError(executionMs) : error;
    console.error(
      "[ai-collaboration/document] generation failed:",
      {
        requestId,
        name: failure instanceof Error ? failure.name : "UnknownError",
        status: failure instanceof LlmCallFailedError ? failure.status ?? "unknown" : undefined,
        category: failure instanceof DocumentModelStructureError ? failure.reason : upstreamFailureCategory(failure),
        modelAttempts: failure instanceof DocumentModelStructureError ? failure.attempts : undefined,
      },
    );
    const failureResponse = collaborationFailureResponse(failure, effectiveIntent);
    const failureBody = await failureResponse.json() as Record<string, unknown>;
    await failDocumentRequest({
      ...taskInput,
      token: claim.token,
      error: String(failureBody.error ?? "AI_COLLABORATION_FAILED"),
    }).catch((taskError) => console.error("[ai-collaboration] task failure receipt unavailable", taskError));
    await recordInteractionEvents([{
      courseId: scope.course.id,
      studentId: scope.student.id,
      stageKey,
      conversationId: currentConversationId,
      source: selectedText || intent === "edit" ? "selection" : "sidebar",
      eventType: "request",
      actorRole: "student",
      actorId: scope.student.id,
      content: message,
      payload: { intent, effectiveIntent, selectedText, documentLength: documentText.length },
      requestId,
    }, {
      id: `document-failure:${claim.token}`,
      courseId: scope.course.id,
      studentId: scope.student.id,
      stageKey,
      conversationId: currentConversationId,
      source: selectedText || intent === "edit" ? "selection" : "sidebar",
      eventType: "error",
      actorRole: "system",
      content: failure instanceof Error ? failure.message : "AI 组员请求失败",
      payload: { intent, effectiveIntent, requestAttemptId: claim.token,
        ...(failure instanceof DocumentModelStructureError ? { code: failureBody.error, reason: failure.reason, modelAttempts: failure.attempts } : {}) },
      requestId,
    }], workspaceKind);
    return Response.json({
      ...failureBody,
      requestId,
      status: "failed",
      retryable: typeof failureBody.retryable === "boolean" ? failureBody.retryable : failureResponse.status !== 422,
      documentVersion,
    }, { status: failureResponse.status, headers: failureResponse.headers });
  } finally {
    if (activeDocumentRequests.get(activeKey) === controller) activeDocumentRequests.delete(activeKey);
  }
  };
  if (wantsCollaborationStream(request)) return streamCollaborationResponse(execute, { key: activeKey, observe });
  if (respondAsync) {
    // Register with Next's response lifecycle. A short acknowledgement must not
    // cancel model work; explicit cancellation still uses the same controller.
    after(() => withClassroomAiUsage({ feature: "document-collaboration", courseId,
      studentId: scope.student.id, requestId }, async () => {
      try { await execute(); }
      catch (error) {
        // execute persists model failures itself. Persistence failures must also
        // be consumed after the response; the lease permits later recovery.
        console.error("[ai-collaboration/document] background receipt failed", {
          requestId, name: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }));
    return Response.json({ requestId, status: "processing", phase: "running",
      documentVersion, retryAfterMs: 1_500 }, {
      status: 202, headers: { "Preference-Applied": "respond-async" },
    });
  }
  return execute();
  });
  } catch (error) { return documentRequestFailure(error, requestId); }
}
