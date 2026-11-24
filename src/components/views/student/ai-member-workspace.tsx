"use client";

import responsiveStyles from "./collaboration-responsive.module.css";

import { Fragment, useEffect, useState, type Ref } from "react";
import Image from "next/image";
import {
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  FileInput,
  FilePenLine,
  LoaderCircle,
  MessageSquarePlus,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type {
  DelegatedWorkDocumentAction,
  DelegatedWorkSource,
  DocumentCollaborationResponse,
} from "@/lib/ai-collaboration/document-policy";
import { cn } from "@/lib/utils";
import type { ProjectMemoryEntry, ProjectSupportDetails } from "@/lib/ai-collaboration/project-support-types";
import { ProjectCitedMarkdown, ProjectMemoryPanel, ProjectReplyContent, ProjectSourceNumber, ProjectSupportCard, projectSourceAnchorId } from "./project-support-cards";
import { AiMemberComposer } from "./ai-member-composer";
import { AiMemberProcessingBubble } from "./ai-member-processing-bubble";
import { AiMemberStreamingAnswer } from './ai-member-streaming-answer';
import { useAiChatScroll } from '@/components/ai/use-ai-chat-scroll';
import { AiChatScrollButton } from '@/components/ai/ai-chat-scroll-button';
import type { DocumentChangeRecord } from '@/lib/ai-collaboration/document-change-history';
import { DocumentChangeSummary } from './document-change-summary';

export type AiMemberWorkspaceMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  kind?: DocumentCollaborationResponse["kind"];
  support?: ProjectSupportDetails;
  requestId?: string;
  requestStatus?: "sending" | "processing" | "recovering" | "unconfirmed" | "failed" | "cancelled";
  requestPhase?: "queued" | "running";
  requestError?: string;
  canAskAgain?: boolean;
  delegated?: boolean;
  retryable?: boolean;
  animate?: boolean;
  change?: DocumentChangeRecord;
};

function showChangeRecord(message: AiMemberWorkspaceMessage) {
  const change = message.change;
  if (!change || change.status !== "reference") return Boolean(change);
  const drafts = [change.content, ...change.actions.map(action => action.content)].filter((draft): draft is string => Boolean(draft));
  return !drafts.length || drafts.some(draft => !message.content.includes(draft));
}

export type AiMemberPendingChange = {
  title: string;
  reason: string;
  operation: "replace" | "insert";
  presentation: "inline" | "blocks";
  error?: string | null;
};

export type AiMemberPendingDelivery = {
  title: string;
  summary: string;
  content: string;
  documentActions: DelegatedWorkDocumentAction[];
  sources: DelegatedWorkSource[];
  researchMode: "web" | "textbook" | "model" | "none";
  previewReady?: boolean;
  reviewNotice?: string;
  error?: string | null;
};

type AiMemberWorkspaceProps = {
  busy: boolean;
  streamingText?: string;
  draft: string;
  quotedText?: string;
  onRemoveQuote?: () => void;
  activeReviewContributionId?: string;
  error: string | null;
  historyLoaded: boolean;
  messages: AiMemberWorkspaceMessage[];
  pendingChange: AiMemberPendingChange | null;
  pendingDelivery: AiMemberPendingDelivery | null;
  projectTitle: string;
  memories: ProjectMemoryEntry[];
  memoryContinuation?: string;
  onAcceptChange: () => void;
  onAdoptDelivery: () => void;
  onChangeDraft: (value: string) => void;
  onClose: () => void;
  onDismissError: () => void;
  onDeleteMessage: (messageId: string) => void;
  onRetryMessage: (requestId: string) => void;
  onEditMessage: (messageId: string) => void;
  onCancelMessage: (requestId: string) => void;
  onNewConversation: () => void;
  onRejectDelivery: () => void;
  onRejectChange: () => void;
  onReviseDelivery: () => void;
  onSubmit: () => void;
  onUpdateMemory: (id: string, content: string) => void;
  onDeleteMemory: (id: string) => void;
  onClearMemories: () => void;
  /** Label for the editable proxy ("文档" for document mode). */
  workspaceLabel?: string;
  panelId?: string;
  avatarRef?: Ref<HTMLSpanElement>;
  headingRef?: Ref<HTMLHeadingElement>;
  avatarHidden?: boolean;
  onViewDocument?: () => void;
};

function formatMessageTime(value: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(time);
}

function AiMemberRequestProgress({ message, workspaceLabel, streaming }: {
  streaming: boolean;
  message: AiMemberWorkspaceMessage;
  workspaceLabel: string;
}) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const createdAt = Date.parse(message.createdAt);
    const startedAt = Number.isFinite(createdAt) ? createdAt : Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1_000)));
    const syncVisibility = () => {
      clearInterval(timer);
      timer = undefined;
      if (document.hidden) return;
      update();
      timer = setInterval(update, 1_000);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [message.createdAt]);

  const elapsed = elapsedSeconds < 60
    ? `${elapsedSeconds} 秒`
    : `${Math.floor(elapsedSeconds / 60)} 分 ${elapsedSeconds % 60} 秒`;

  return <>
    {!streaming && <AiMemberProcessingBubble recovering={message.requestStatus === "recovering"} phase={message.requestPhase ?? (message.requestStatus === "sending" ? "sending" : undefined)} />}
    <p aria-live="off" className="mt-1 px-2 text-[11px] leading-5 text-[var(--pbl-text-muted)]">
      {streaming ? "正在准备完整交付，" : ""}已等待 {elapsed}，你可以继续编辑{workspaceLabel}。
    </p>
  </>;
}

export function AiMemberWorkspace({
  busy,
  streamingText = '',
  draft,
  quotedText,
  onRemoveQuote,
  activeReviewContributionId,
  error,
  historyLoaded,
  messages,
  pendingChange,
  pendingDelivery,
  projectTitle,
  memories,
  memoryContinuation,
  onAcceptChange,
  onAdoptDelivery,
  onChangeDraft,
  onClose,
  onDismissError,
  onDeleteMessage,
  onRetryMessage,
  onEditMessage,
  onCancelMessage,
  onNewConversation,
  onRejectDelivery,
  onRejectChange,
  onReviseDelivery,
  onSubmit,
  onUpdateMemory,
  onDeleteMemory,
  onClearMemories,
  workspaceLabel = "文档",
  panelId,
  avatarRef,
  headingRef,
  avatarHidden = false,
  onViewDocument,
}: AiMemberWorkspaceProps) {
  const { scrollRef, contentRef, showJump, jumpToLatest, onScroll } = useAiChatScroll({
    enabled: historyLoaded,
    contentKey: [messages, streamingText, pendingChange, pendingDelivery],
  });
  const [confirmNewConversation, setConfirmNewConversation] = useState(false);
  const hasStreamingAnswer = Boolean(streamingText.trim());
  const deliveryChangesDocument = pendingDelivery?.documentActions
    .some((action) => action.operation !== "none") ?? false;

  return (
    <section
      aria-label="AI 组员工作区"
      className={`${responsiveStyles.memberPanel} flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--pbl-surface)] text-[var(--pbl-text-strong)]`}
      id={panelId}
    >
      <header className="relative shrink-0 border-b border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 py-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="block size-8 shrink-0" ref={avatarRef} style={{ visibility: avatarHidden ? "hidden" : undefined }}>
              <Image alt="AI 组员头像" className="size-8 rounded-full object-cover" height={32} src="/openmaic/avatars/ai-teammate.webp" width={32} />
            </span>
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="shrink-0 text-sm font-semibold outline-none" ref={headingRef} tabIndex={-1}>AI 组员</h2>
              <span aria-hidden="true" className="text-[var(--pbl-text-subtle)]">·</span>
              <p className="truncate text-[11px] text-[var(--pbl-text-muted)]">{projectTitle}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              aria-label="开始新对话"
              className="grid size-11 place-items-center rounded-lg text-[var(--pbl-text-muted)] transition hover:bg-[var(--pbl-surface-soft)] hover:text-[var(--pbl-text-strong)] disabled:opacity-40"
              disabled={busy || Boolean(pendingChange) || Boolean(pendingDelivery)}
              onClick={() => setConfirmNewConversation(true)}
              title="开始新对话"
              type="button"
            >
              <MessageSquarePlus size={15} />
            </button>
            <button
              aria-label="收起 AI 组员"
              className="grid size-11 place-items-center rounded-lg text-[var(--pbl-text-muted)] transition hover:bg-[var(--pbl-surface-soft)] hover:text-[var(--pbl-text-strong)]"
              onClick={onClose}
              type="button"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {confirmNewConversation ? (
          <div className="absolute right-3 top-11 z-30 w-[min(320px,calc(100vw-40px))] rounded-xl border border-[var(--pbl-border)] bg-[var(--pbl-surface)] p-3 text-xs leading-5 text-[var(--pbl-text-muted)] shadow-xl">
            <p className="font-semibold text-[var(--pbl-text-strong)]">开始一段新对话？</p>
            <p className="mt-0.5">当前消息将从这里清空，不再发送给 AI；项目记忆会继续保留，可在记忆面板中修改或清除。</p>
            <div className="mt-2 flex justify-end gap-2">
              <button className="rounded-lg px-2.5 py-1.5 font-medium hover:bg-stone-200" onClick={() => setConfirmNewConversation(false)} type="button">取消</button>
              <button className="rounded-lg bg-stone-950 px-2.5 py-1.5 font-semibold text-white hover:bg-stone-800" onClick={() => { setConfirmNewConversation(false); onNewConversation(); }} type="button">开始新对话</button>
            </div>
          </div>
        ) : null}

        {memories.length > 0 ? (
          <ProjectMemoryPanel
            continuation={memoryContinuation}
            memories={memories}
            onClear={onClearMemories}
            onDelete={onDeleteMemory}
            onUpdate={onUpdateMemory}
          />
        ) : null}

      </header>

      <div aria-label="协作消息" className="relative min-h-0 flex-1 overflow-y-auto bg-[var(--pbl-surface-soft)]/60 px-3 py-3 text-[13px] leading-5" onScroll={onScroll} ref={scrollRef} role="log" aria-live="polite">
        <div ref={contentRef}>
        {!historyLoaded ? (
          <div className="grid min-h-32 place-items-center text-xs text-[var(--pbl-text-muted)]">
            <span className="inline-flex items-center gap-2"><LoaderCircle className="animate-spin" size={14} />加载协作记录…</span>
          </div>
        ) : null}

        {historyLoaded && !messages.length ? (
          <div className="grid min-h-28 place-items-center px-6 text-center">
            <div>
            <p className="mt-1 max-w-72 text-sm leading-6 text-[var(--pbl-text-muted)]">
              {workspaceLabel === '文档'
                ? '可以一起比较想法，也可以把你已经想清楚的理由写成一段。'
                : '可以一起比较想法，也可以让我帮你整理已有记录。'}
            </p>
            {workspaceLabel === '文档' && !draft && !busy ? <button type="button"
              className="mt-2 min-h-11 rounded-md px-2 text-xs font-medium text-emerald-800 underline decoration-emerald-200 underline-offset-4 hover:bg-emerald-50"
              onClick={() => onChangeDraft('看看这段有没有把猜测写成事实。')}>看看这段有没有把猜测写成事实</button> : null}
            </div>
          </div>
        ) : null}

        <div className="space-y-2.5">
          {messages.map((message) => (
            <Fragment key={message.id}>
            <article
              className={cn(
                "group max-w-[94%] rounded-xl border px-3 py-2.5 text-[13px] leading-5",
                message.role === "user"
                  ? "ml-auto rounded-br-md border-[var(--pbl-border)] bg-stone-900 text-white"
                  : "rounded-bl-md border-[var(--pbl-border)] bg-[var(--pbl-surface)] text-[var(--pbl-text-strong)]",
              )}
              id={message.id}
            >
              <div className={cn(
                "mb-1 flex items-center justify-between gap-3 text-[10px] font-medium",
                message.role === "user" ? "text-[var(--pbl-text-subtle)]" : "text-[var(--pbl-text-muted)]",
              )}>
                <span>{message.role === "user" ? "我" : "AI 组员"}</span>
                <span className="flex items-center gap-1.5">
                  <time>{formatMessageTime(message.createdAt)}</time>
                  <button
                    aria-label="从当前对话中移除这条消息"
                    className={cn(
                      "grid size-5 place-items-center rounded opacity-60 transition hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100",
                      message.role === "user" ? "hover:bg-white/15 hover:text-white" : "hover:bg-[var(--pbl-surface-soft)] hover:text-[var(--pbl-text-strong)]",
                    )}
                    onClick={() => onDeleteMessage(message.id)}
                    title="移除后不再发送给 AI，后台仍保留记录"
                    type="button"
                  >
                    <Trash2 size={11} />
                  </button>
                </span>
              </div>
              {message.role === "assistant" ? (
                <>
                  <ProjectReplyContent active={message.animate} citationScope={`document-${message.id}`} content={message.content} formatDocumentReply={message.change?.status !== "reference"} completeContent={message.change?.status === "reference"} support={message.support} />
                  <ProjectSupportCard citationScope={`document-${message.id}`} replyContent={message.content} support={message.support} />
                  {message.change && showChangeRecord(message) && (message.change.contributionId === activeReviewContributionId
                    ? <details className="mt-2 text-xs text-[var(--pbl-text-muted)]">
                        <summary className="cursor-pointer">查看这次交付的修改明细</summary>
                        <DocumentChangeSummary change={message.change} />
                      </details>
                    : <DocumentChangeSummary change={message.change} />)}
                </>
              ) : (
                <>
                  <p className="whitespace-pre-wrap">{message.content}</p>
                  {message.requestStatus === "failed" || message.requestStatus === "unconfirmed" || message.requestStatus === "cancelled" ? (
                    <div className="mt-2 border-t border-white/20 pt-2 text-[11px] text-stone-200">
                      {message.requestStatus === "cancelled" ? "已取消" : null}
                      {message.requestStatus === "failed" || message.requestStatus === "unconfirmed" ? (
                        <>
                          <p role="alert">{message.requestError || "这次回答没能完成，你的消息已保留。可以重新尝试。"}</p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {message.requestStatus === "unconfirmed" && message.requestId ? <>
                              <button className="min-h-11 rounded-md border border-white/40 px-2 py-1 font-medium text-white hover:bg-white/15" onClick={() => onRetryMessage(message.requestId!)} type="button">查询结果</button>
                              <button className="min-h-11 rounded-md border border-white/40 px-2 py-1 font-medium text-white hover:bg-white/15" onClick={() => onCancelMessage(message.requestId!)} type="button">取消这次请求</button>
                            </> : null}
                            {message.retryable && message.requestId ? <button className="rounded-md border border-white/40 px-2 py-1 font-medium text-white hover:bg-white/15" onClick={() => onRetryMessage(message.requestId!)} type="button">重新尝试</button> : null}
                            {message.requestStatus === "failed" && message.canAskAgain && message.requestId && message === messages.at(-1) && !draft && !quotedText
                              ? <button disabled={busy} className="min-h-11 rounded-md border border-white/40 px-2 py-1 font-medium text-white hover:bg-white/15" onClick={() => onRetryMessage(message.requestId!)} type="button">用原问题再问一次</button> : null}
                            {message.requestStatus === "failed" ? <button className="rounded-md border border-white/40 px-2 py-1 font-medium text-white hover:bg-white/15" onClick={() => onEditMessage(message.id)} type="button">编辑后发送</button> : null}
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </article>
            {message.role === "user" && (message.requestStatus === "sending" || message.requestStatus === "processing" || message.requestStatus === "recovering") ? <div>
              {!hasStreamingAnswer || message.delegated ? <AiMemberRequestProgress message={message} workspaceLabel={workspaceLabel} streaming={hasStreamingAnswer} /> : null}
              {message.requestId ? <button className="mt-1 min-h-8 rounded-md px-2 text-[11px] font-medium text-[var(--pbl-text-muted)] hover:bg-[var(--pbl-surface-soft)] hover:text-[var(--pbl-text-strong)]" onClick={() => onCancelMessage(message.requestId!)} type="button">取消这次请求</button> : null}
            </div> : null}
            </Fragment>
          ))}

          {busy && hasStreamingAnswer ? <AiMemberStreamingAnswer text={streamingText} /> : null}

          {pendingChange ? (
            <section className="rounded-xl border border-[var(--pbl-border)] bg-[var(--pbl-surface)] p-3" aria-label="待确认的 AI 修改">
              {onViewDocument ? <button className="mb-2 min-h-11 text-xs font-semibold text-emerald-800 underline underline-offset-4" onClick={onViewDocument} type="button">查看正文中的修改</button> : null}
              <div className="flex items-start gap-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-stone-900 text-white"><FilePenLine size={14} /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-semibold text-[var(--pbl-text-muted)]">待确认的修改</p>
                  <h3 className="mt-0.5 text-sm font-semibold text-[var(--pbl-text-strong)]">{pendingChange.title}</h3>
                  <p className="mt-0.5 text-xs leading-5 text-[var(--pbl-text-muted)]">{pendingChange.reason}</p>
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-[var(--pbl-surface-soft)] px-2.5 py-2 text-[10px] text-[var(--pbl-text-muted)]">
                <p className="font-medium text-[var(--pbl-text-muted)]">
                  {pendingChange.operation === "insert"
                    ? "新增内容已在正文中标出"
                    : pendingChange.presentation === "blocks"
                      ? "较大修改已按段落在正文中标出"
                      : "局部修改已按字词在正文中标出"}
                </p>
                <span className="inline-flex items-center gap-1"><i className="size-2 rounded-sm bg-red-200 ring-1 ring-red-300" />拟删除</span>
                <span className="inline-flex items-center gap-1"><i className="size-2 rounded-sm bg-emerald-200 ring-1 ring-emerald-300" />拟新增</span>
              </div>

              {pendingChange.error ? (
                <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700" role="alert">{pendingChange.error}</p>
              ) : null}

              <div className="mt-2.5 grid grid-cols-2 gap-2">
                <button className="rounded-lg border border-[var(--pbl-border-strong)] bg-[var(--pbl-surface)] px-3 py-2 text-xs font-semibold text-[var(--pbl-text-muted)] transition hover:bg-[var(--pbl-surface-soft)]" onClick={onRejectChange} type="button">保留原文</button>
                <button className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-stone-950 px-3 py-2 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-40" disabled={Boolean(pendingChange.error)} onClick={onAcceptChange} type="button"><CheckCircle2 size={14} />接受并写入</button>
              </div>
            </section>
          ) : null}

          {pendingDelivery ? (
            <section className="overflow-hidden rounded-xl border border-sky-200 bg-[var(--pbl-surface)]" aria-label="待审阅的 AI 组员交付物">
              {pendingDelivery.previewReady ? <div className="border-b border-sky-100 px-3 py-2">
                {onViewDocument ? <button className="min-h-11 text-xs font-semibold text-emerald-800 underline underline-offset-4" onClick={onViewDocument} type="button">查看正文中的修改</button> : null}
                <p className="text-xs leading-5 text-[var(--pbl-text-muted)]">{pendingDelivery.reviewNotice ?? "修改尚未应用，请查看正文标记后决定。"}</p>
                <div className="mt-1 flex gap-3 text-[10px] text-[var(--pbl-text-muted)]">
                  <span className="inline-flex items-center gap-1"><i className="size-2 rounded-sm bg-red-200 ring-1 ring-red-300" />拟删除</span>
                  <span className="inline-flex items-center gap-1"><i className="size-2 rounded-sm bg-emerald-200 ring-1 ring-emerald-300" />拟新增</span>
                </div>
              </div> : null}
              <div className="border-b border-sky-100 bg-sky-50/70 px-3 py-3">
                <div className="flex items-start gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sky-600 text-white"><ClipboardCheck size={15} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold text-sky-700">组员交付 · 待你审阅</p>
                    <h3 className="mt-0.5 text-sm font-bold text-[var(--pbl-text-strong)]">{pendingDelivery.title}</h3>
                    <p className="mt-0.5 text-xs leading-5 text-[var(--pbl-text-muted)]">{pendingDelivery.summary}</p>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5 p-3">
                <div className="max-h-72 overflow-y-auto rounded-lg border border-[var(--pbl-border)] bg-[var(--pbl-surface-soft)] px-3 py-2.5">
                  <div className="prose prose-sm max-w-none text-[var(--pbl-text-strong)] prose-headings:mb-2 prose-headings:mt-3 prose-p:my-2 prose-li:my-0.5 prose-table:text-xs prose-th:bg-[var(--pbl-surface-soft)] prose-th:p-2 prose-td:p-2">
                    <ProjectCitedMarkdown citationScope="document-pending-delivery" content={pendingDelivery.content} sources={pendingDelivery.sources} />
                  </div>
                </div>

                {pendingDelivery.sources.length ? (
                  <div className="rounded-lg border border-[var(--pbl-border)] bg-[var(--pbl-surface)] p-2.5">
                    <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--pbl-text-muted)]"><ExternalLink size={12} />使用的资料来源</p>
                    <div className="mt-2 space-y-2">
                      {pendingDelivery.sources.map((source, index) => {
                        const sourceContent = <>
                          <span className="font-semibold text-sky-700">{source.title}</span>
                          {source.locator ? <span className="ml-1 text-[10px] text-[var(--pbl-text-muted)]">{source.locator}</span> : null}
                          {source.note ? <span className="mt-0.5 block line-clamp-2 text-[10px] leading-4 text-[var(--pbl-text-muted)]">{source.note}</span> : null}
                        </>;
                        return source.url
                          ? <a className="flex scroll-mt-24 items-start gap-2 rounded-lg bg-[var(--pbl-surface-soft)] px-2.5 py-2 text-xs text-[var(--pbl-text-muted)] transition hover:bg-[var(--pbl-surface-soft)]" href={source.url} id={projectSourceAnchorId("document-pending-delivery", index)} key={source.id ?? source.url} rel="noreferrer" target="_blank"><ProjectSourceNumber number={index + 1} /><span className="min-w-0 flex-1">{sourceContent}</span></a>
                          : <div className="flex scroll-mt-24 items-start gap-2 rounded-lg bg-[var(--pbl-surface-soft)] px-2.5 py-2 text-xs text-[var(--pbl-text-muted)]" id={projectSourceAnchorId("document-pending-delivery", index)} key={source.id ?? index} tabIndex={-1}><ProjectSourceNumber number={index + 1} /><span className="min-w-0 flex-1">{sourceContent}</span></div>;
                      })}
                    </div>
                  </div>
                ) : null}

                <div className="rounded-lg border border-[var(--pbl-border)] bg-[var(--pbl-surface-soft)]/80 p-2.5">
                <p className="flex items-center gap-1.5 text-[10px] font-bold text-[var(--pbl-text-muted)]"><FileInput size={12} />计划应用到{workspaceLabel}</p>
                  <div className="mt-1.5 space-y-1.5">
                    {pendingDelivery.documentActions.map((action, index) => (
                      <div className="rounded-md border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-2.5 py-1.5" key={`${action.operation}-${index}`}>
                        <p className="text-xs font-semibold leading-5 text-[var(--pbl-text-strong)]">{action.description}</p>
                        {action.targetText ? (
                          <p className={cn("mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-[var(--pbl-text-muted)]", !pendingDelivery.reviewNotice && "line-clamp-2")}>
                            {pendingDelivery.reviewNotice ? "当前原文：" : "定位段落："}{action.targetText}
                          </p>
                        ) : null}
                        {pendingDelivery.reviewNotice && action.content && action.operation !== "delete" ?
                          <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-emerald-900">拟写入：{action.content}</p> : null}
                      </div>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[10px] leading-4 text-[var(--pbl-text-muted)]">
                    {deliveryChangesDocument
                      ? "位置和内容已经由 AI 确定；确认后会一次性应用，仍可撤销。"
                      : `这次交付只提供资料，不会修改当前${workspaceLabel}。`}
                  </p>
                </div>
                {pendingDelivery.error ? <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700" role="alert">{pendingDelivery.error}</p> : null}

                <div className="grid grid-cols-2 gap-2">
                  <button className="rounded-lg border border-[var(--pbl-border-strong)] bg-[var(--pbl-surface)] px-3 py-2 text-xs font-semibold text-[var(--pbl-text-muted)] transition hover:bg-[var(--pbl-surface-soft)]" onClick={onRejectDelivery} type="button">暂不采用</button>
                  <button className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--pbl-border-strong)] bg-[var(--pbl-surface)] px-3 py-2 text-xs font-semibold text-[var(--pbl-text-muted)] transition hover:bg-[var(--pbl-surface-soft)]" onClick={onReviseDelivery} type="button"><Undo2 size={13} />退回修改</button>
                  <button className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-stone-950 px-3 py-2.5 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-40" disabled={Boolean(pendingDelivery.error)} onClick={onAdoptDelivery} type="button"><CheckCircle2 size={14} />{deliveryChangesDocument ? `确认并应用到${workspaceLabel}` : "完成审阅"}</button>
                </div>
              </div>
            </section>
          ) : null}
        </div>
        </div>
      </div>
      <AiChatScrollButton onClick={jumpToLatest} scrollRef={scrollRef} show={showJump} />

      <div className="shrink-0 border-t border-[var(--pbl-border)]/80 bg-[var(--pbl-surface)] p-2.5">
        {error ? (
          <div className="mb-2 flex items-start justify-between gap-3 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs leading-5 text-amber-800" role="alert">
            <span>{error}</span>
            <button aria-label="关闭提示" className="mt-0.5 shrink-0" onClick={onDismissError} type="button"><X size={13} /></button>
          </div>
        ) : null}

        {quotedText ? <div className="mb-2 flex items-center gap-2 rounded-md border-l-2 border-emerald-600 bg-[var(--pbl-surface-soft)] pl-2.5 text-xs">
          <div className="min-w-0 flex-1 py-1.5">
            <p className="font-medium text-[var(--pbl-text-muted)]">引用的原文</p>
            <p className="line-clamp-2 break-words text-[var(--pbl-text-strong)]">{quotedText}</p>
          </div>
          <button aria-label="取消引用原文" className="grid size-11 shrink-0 place-items-center" onClick={onRemoveQuote} type="button"><X size={14} /></button>
        </div> : null}
        <AiMemberComposer
          light
          busy={busy}
          disabled={busy}
          draft={draft}
          maxLength={1200}
          onChangeDraft={onChangeDraft}
          onSubmit={onSubmit}
          placeholder="把你的判断、疑问或希望 AI 组员协助的工作告诉它…"
        />
      </div>
    </section>
  );
}
