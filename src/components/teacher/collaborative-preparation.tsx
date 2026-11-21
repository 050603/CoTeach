"use client";

import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, LoaderCircle, MessageSquare, Send, Sparkles } from "lucide-react";
import { PREPARATION_CLASSROOM_FORMAT } from "@/lib/collaborative-preparation/classroom-format";
import type { ConfirmedPreparation, PreparationMutationInput, PreparationSessionSnapshot, PreparationTextbook } from "@/lib/collaborative-preparation/types";
import type { CourseTextbookSelection } from "@/lib/textbook/course-evidence-types";
import { readJsonResponse } from "@/lib/http/read-json-response";
import { GENERATION_SUPPORT_MESSAGE, teacherCourseRequestError } from "@/lib/course-generation/teacher-generation-feedback";
import { PreparationDiscussionHistory } from "./preparation-discussion-history";
import { PreparationPlanSidebar } from "./preparation-plan-summary";
import { PreparationPlanReview } from "./preparation-plan-review";
import styles from "./collaborative-preparation.module.css";
import { InkStreamMarkdown } from "@/components/ai/ink-stream";
import { AiThinkingStatus } from "@/components/ai/ai-thinking-status";

type Reference = { id: string; fileName: string; mimeType?: string };
type SessionResponse = { session?: PreparationSessionSnapshot | null; error?: string; detail?: string; message?: string };
const primary = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--pbl-teacher)] px-5 py-2 text-sm font-semibold text-white enabled:hover:bg-[var(--pbl-teacher-hover)] disabled:cursor-not-allowed disabled:opacity-45";
const secondary = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 enabled:hover:bg-[var(--pbl-surface-soft)] disabled:opacity-45";
const AUTO_START_SECONDS = 15;

function GenerationCountdown({ id, onElapsed }: { id: string; onElapsed: () => void }) {
  const [seconds, setSeconds] = useState(AUTO_START_SECONDS);
  const startGeneration = useEffectEvent(onElapsed);
  useEffect(() => {
    let remaining = AUTO_START_SECONDS;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      remaining -= 1;
      setSeconds(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
        startGeneration();
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return <p id={id} role="timer" className={styles.countdown}><strong>{seconds}</strong> 秒后自动开始生成</p>;
}

function sourceIdentity(referenceIds: string[], selections: CourseTextbookSelection[]): string {
  return JSON.stringify({
    referenceIds: [...new Set(referenceIds)].sort(),
    textbookSelections: selections.map(({ revisionId, primary, sectionIds }) => ({
      revisionId, primary, sectionIds: [...sectionIds].sort(),
    })).sort((left, right) => left.revisionId.localeCompare(right.revisionId)),
  });
}

function TextbookList({ books }: { books: PreparationTextbook[] }) {
  return <ul className={styles.textbookList}>{[...books].sort((a, b) => Number(b.primary) - Number(a.primary)).map((book) => <li key={book.revisionId}>
    <span>{book.primary ? "主参考" : "补充参考"}</span> {book.title}
    {book.sectionTitles?.length ? ` · ${book.sectionTitles.join("、")}` : ""}
  </li>)}</ul>;
}

export function CollaborativePreparation({ courseId, teacherId, referenceMaterials, textbookSelections, textbookControls, sourceControls, generationSettings, autoStartEnabled = true, disabled = false, onRestoreSources, onConfirmed, initialMessage, onInitialMessageConsumed }: {
  courseId: string;
  teacherId?: string;
  referenceMaterials: Reference[];
  textbookSelections: CourseTextbookSelection[];
  textbookControls?: ReactNode;
  sourceControls: ReactNode;
  generationSettings: ReactNode;
  autoStartEnabled?: boolean;
  disabled?: boolean;
  onRestoreSources: (references: Reference[], textbooks: CourseTextbookSelection[]) => void;
  onConfirmed: (snapshot: ConfirmedPreparation) => Promise<void>;
  initialMessage?: string;
  onInitialMessageConsumed?: () => void;
}) {
  const endpoint = `/api/courses/${encodeURIComponent(courseId)}/collaborative-preparation`;
  const draftKey = teacherId ? `openpbl:preparation-message:v1:${encodeURIComponent(teacherId)}:${encodeURIComponent(courseId)}` : "";
  const [session, setSession] = useState<PreparationSessionSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [operation, setOperation] = useState<"discussion" | "generation" | null>(null);
  const busy = operation !== null;
  const starting = operation === "generation";
  const [error, setError] = useState("");
  const [message, setMessage] = useState(initialMessage ?? "");
  const initialSubmission = useRef(initialMessage);
  const initialSubmissionConsumed = useRef(false);
  const [selected, setSelected] = useState("");
  const [review, setReview] = useState(false);
  const [editing, setEditing] = useState(false);
  const [autoStartPausedRevision, setAutoStartPausedRevision] = useState<number>();
  const [retryPending, setRetryPending] = useState(false);
  const [planDetailsOpen, setPlanDetailsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const decisionPanel = useRef<HTMLElement>(null);
  const currentQuestion = useRef<HTMLDivElement>(null);
  const focusAfterReply = useRef(false);
  const inputId = useId();
  const decisionStatusId = useId();
  const restoredSources = useRef(false);
  const restoreSources = useRef(onRestoreSources);
  const pending = useRef<{ method: "POST" | "PATCH"; body: PreparationMutationInput } | null>(null);
  const inFlight = useRef(false);
  const receivedSession = useRef(false);
  const receivedAssistantId = useRef<string | undefined>(undefined);
  const [freshAssistantId, setFreshAssistantId] = useState<string | undefined>(undefined);
  const processing = session?.status === "processing";
  const locked = disabled || busy || processing || !loaded;
  useEffect(() => { restoreSources.current = onRestoreSources; }, [onRestoreSources]);

  const acceptSession = useCallback((next: PreparationSessionSnapshot | null) => {
    const assistantId = next?.turns.findLast(turn => turn.role === "assistant")?.id;
    if (receivedSession.current && assistantId && assistantId !== receivedAssistantId.current) setFreshAssistantId(assistantId);
    receivedAssistantId.current = assistantId;
    receivedSession.current = true;
    setSession(next);
    if (!restoredSources.current) {
      restoredSources.current = true;
      if (next) restoreSources.current(next.referenceIds.map((id) => next.referenceMaterials?.find((item) => item.id === id)
        ?? { id, fileName: "已保存的参考资料" }), next.textbookSelections);
    }
    setLoaded(true);
  }, []);
  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(endpoint, { cache: "no-store", signal });
    const payload = await readJsonResponse<SessionResponse>(response, "备课会话读取失败，请重试。");
    if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail || payload.message, "暂时无法读取备课会话"));
    if (!signal?.aborted) acceptSession(payload.session ?? null);
  }, [acceptSession, endpoint]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal).catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取备课会话"); }), 0);
    if (draftKey && !initialSubmission.current) try { const saved = window.sessionStorage.getItem(draftKey); if (saved) queueMicrotask(() => setMessage(saved)); } catch { /* Browser draft is optional. */ }
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [draftKey, load]);
  useEffect(() => {
    if (!loaded || !draftKey) return;
    try { window.sessionStorage.setItem(draftKey, message); } catch { /* Server saves submitted turns. */ }
  }, [draftKey, loaded, message]);
  useEffect(() => {
    if (!processing) return;
    const controller = new AbortController();
    let timer = window.setTimeout(poll, 2_000);
    async function poll() {
      try {
        await load(controller.signal);
        if (!controller.signal.aborted) setError("");
      }
      catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "会话同步失败，请重试"); }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 2_000);
    }
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [load, processing]);

  const latestAssistant = session?.turns.findLast((turn) => turn.role === "assistant");
  const latestAnswer = session?.turns.findLast((turn) => turn.role === "user");
  const questionIdentity = `${latestAssistant?.id ?? ""}:${session?.currentQuestion?.id ?? ""}`;
  const originalQuestion = latestAssistant?.question;
  const activeQuestion = session?.currentQuestion;
  const questionChanged = originalQuestion && (originalQuestion.id !== activeQuestion?.id || originalQuestion.options.length !== activeQuestion?.options.length);
  const currentExplanation = questionChanged ? undefined : latestAssistant;
  const ready = Boolean(session?.readyToConfirm && (session.status === "ready" || session.status === "confirmed"));
  const showDecision = review || (ready && !editing && operation !== "discussion");
  const canSubmit = !locked && Boolean(message.trim() || (selected && selected !== "other"));
  useEffect(() => {
    if (!loaded || historyOpen || planDetailsOpen || busy || processing) return;
    const frame = requestAnimationFrame(() => {
      const body = currentQuestion.current;
      if (body) body.scrollTop = 0;
      const element = showDecision ? decisionPanel.current : panel.current;
      if (element) {
        const rect = element.getBoundingClientRect();
        const top = Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
        if (rect.top < top || rect.bottom > window.innerHeight) element.scrollIntoView?.({ block: "start", behavior: "instant" });
      }
      if (focusAfterReply.current) {
        (showDecision ? element : body)?.focus({ preventScroll: true });
        focusAfterReply.current = false;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [loaded, review, showDecision, historyOpen, planDetailsOpen, busy, processing, questionIdentity, error]);

  const sourcesChanged = Boolean(session) && sourceIdentity(session!.referenceIds, session!.textbookSelections) !== sourceIdentity(referenceMaterials.map((item) => item.id), textbookSelections);
  const textbooksChanged = Boolean(session) && sourceIdentity([], session!.textbookSelections) !== sourceIdentity([], textbookSelections);
  const resolvedTextbooks = textbooksChanged ? undefined : session?.resolvedTextbooks;
  const textbookStatus = textbookSelections.length ? `已选 ${textbookSelections.length} 本`
    : resolvedTextbooks?.length ? "已自动匹配"
      : resolvedTextbooks ? "暂未匹配到相关教材" : "未选时自动匹配";
  const submit = useCallback(async (action?: PreparationMutationInput["action"], customMessage?: string, replay = false) => {
    if (inFlight.current || disabled || processing || !loaded) return;
    const selectedOption = session?.currentQuestion?.options.find((option) => option.id === selected);
    const answer = customMessage ?? [selectedOption?.label, message.trim()].filter(Boolean).join("\n补充：");
    if (!replay && !action && !answer) return;
    const request = replay ? pending.current : {
      method: action ? "PATCH" as const : "POST" as const,
      body: { revision: session?.revision ?? 0, requestId: crypto.randomUUID(), ...(action ? { action } : {}), ...(answer ? { message: answer } : {}), ...(!action && selectedOption ? { selectedOptionId: selectedOption.id } : {}), referenceIds: referenceMaterials.map((item) => item.id), textbookSelections },
    };
    if (!request) return;
    focusAfterReply.current = request.body.action !== "confirm";
    inFlight.current = true;
    setOperation(request.body.action === "confirm" ? "generation" : "discussion");
    setError(""); pending.current = request; setRetryPending(true);
    try {
      const response = await fetch(endpoint, { method: request.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body) });
      const payload = await readJsonResponse<SessionResponse>(response, "没有收到备课服务的响应，请重试本次提交。");
      if (!response.ok) {
        if (payload.session) acceptSession(payload.session);
        if (response.status === 409) { pending.current = null; setRetryPending(false); await load(); }
        throw new Error(teacherCourseRequestError(response.status, payload.detail || payload.message, "暂时无法保存备课信息"));
      }
      if (!payload.session) throw new Error("备课服务没有返回保存结果，请重试本次提交。");
      acceptSession(payload.session); pending.current = null; setRetryPending(false); setSelected("");
      if (request.body.action === "confirm" && payload.session.confirmed) await onConfirmed(payload.session.confirmed);
      else { setMessage(""); setEditing(false); setReview(false); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "备课提交失败，请重试"); }
    finally { inFlight.current = false; setOperation(null); }
  }, [disabled, processing, loaded, session, selected, message, referenceMaterials, textbookSelections, endpoint, acceptSession, load, onConfirmed]);
  useEffect(() => {
    const firstMessage = initialSubmission.current;
    if (!firstMessage || !loaded || disabled || initialSubmissionConsumed.current) return;
    initialSubmissionConsumed.current = true;
    onInitialMessageConsumed?.();
    // A restored discussion is authoritative; keep the idea as an unsent draft.
    if (!session) void submit(undefined, firstMessage);
  }, [loaded, disabled, session, submit, onInitialMessageConsumed]);
  function pauseAutoStart() {
    if (session) setAutoStartPausedRevision(session.revision);
  }

  async function confirm() {
    if (!session || !ready || sourcesChanged || locked || inFlight.current) return;
    pauseAutoStart();
    if (!session.confirmed) {
      const pendingConfirmation = pending.current?.body.action === "confirm" && pending.current.body.revision === session.revision;
      return submit("confirm", undefined, pendingConfirmation);
    }
    inFlight.current = true;
    setOperation("generation"); setError("");
    try { await onConfirmed(session.confirmed); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法开始课程生成"); }
    finally { inFlight.current = false; setOperation(null); }
  }
  const autoStart = autoStartEnabled && session?.status === "ready" && ready && !activeQuestion
    && Boolean(freshAssistantId && freshAssistantId === latestAssistant?.id)
    && autoStartPausedRevision !== session.revision && !review && !editing && !historyOpen && !planDetailsOpen
    && !locked && !error && !sourcesChanged && !message.trim();
  const decisionBar = showDecision && session ? (
    <section ref={decisionPanel} tabIndex={-1} aria-label="课程生成操作" aria-describedby={decisionStatusId} className={styles.decision}>
      <div className={styles.decisionHeading}>
        <span className={styles.decisionIcon}><Sparkles aria-hidden="true" /></span>
        <div className="min-w-0">
          <h2>{review ? "确认课程方案" : "课程方案已就绪"}</h2>
          {starting ? <p id={decisionStatusId} role="status">正在提交课程生成</p> : autoStart ? (
            <GenerationCountdown id={decisionStatusId} key={session.revision} onElapsed={() => void confirm()} />
          ) : <p id={decisionStatusId} className="truncate">{session.plan.courseName}</p>}
        </div>
      </div>
      <div className={styles.decisionActions}>
        {review ? <button className={secondary} disabled={locked} onClick={() => {
          focusAfterReply.current = true;
          setReview(false);
        }} type="button"><ArrowLeft className="size-4" aria-hidden="true" />返回讨论</button> : <>
          <button className={secondary} disabled={locked} onClick={() => {
            pauseAutoStart();
            void submit("continue", message.trim() || "请保留已经明确的课程要求，围绕最值得深入的一项教学决策继续与我讨论。");
          }} type="button">继续讨论</button>
          <button className={secondary} disabled={locked || sourcesChanged} onClick={() => {
            pauseAutoStart();
            focusAfterReply.current = true;
            setReview(true);
          }} type="button">方案与设置</button>
        </>}
        <button className={primary} disabled={locked || !ready || sourcesChanged} onClick={() => void confirm()} type="button">
          {review ? "确认方案并开始生成" : "开始生成"}
          {starting ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <ArrowRight className="size-4" aria-hidden="true" />}
        </button>
      </div>
    </section>
  ) : null;
  const retryAction = session?.retryRequiresGeneration ? "regenerate" : "retry";
  const feedback = <>
    {error || session?.status === "failed" ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm leading-6 text-red-800"><p>{error || session?.error || `本轮备课讨论未完成，已保存的备课内容仍可查看。${GENERATION_SUPPORT_MESSAGE}`}</p><button className="mt-2 min-h-11 font-semibold underline" disabled={busy || disabled} onClick={() => void (pending.current ? submit(undefined, undefined, true) : session?.status === "failed" ? submit(retryAction) : load().then(() => setError("")).catch((cause) => setError(cause instanceof Error ? cause.message : GENERATION_SUPPORT_MESSAGE)))} type="button">{retryPending ? "重试本次提交" : session?.status === "failed" ? (retryAction === "regenerate" ? "重新生成本轮回答" : "恢复本轮讨论") : "重新读取会话"}</button></div> : null}
    {sourcesChanged && <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900"><p>资料已调整，请更新方案后再确认生成。</p><button className="mt-2 min-h-11 font-semibold underline" disabled={locked} onClick={() => void submit("revise", "请根据本次选用的教材和参考资料更新课程方案，保留此前明确的教师要求，并说明需要进一步讨论的变化。")} type="button">根据新资料更新方案</button></div>}
  </>;

  if (review && session) return <div className="space-y-5">
    {decisionBar}
    {feedback}
    <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-7"><PreparationPlanReview plan={session.plan} fieldOrigins={session.fieldOrigins} confirmed={Boolean(session.confirmed)} /></div>
    <section aria-label="采用资料" className="rounded-xl border border-slate-200 bg-white p-5 text-sm leading-7 sm:p-6">
      <h3 className="text-base font-semibold text-slate-900">采用资料</h3>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <div><h4 className="font-medium text-slate-700">参考资料</h4>{referenceMaterials.length ? <ul className="mt-1 list-disc break-words pl-5 text-slate-600">{referenceMaterials.map((item) => <li key={item.id}>{item.fileName}</li>)}</ul> : <p className="text-slate-500">未上传参考资料</p>}</div>
        <div>
          <h4 className="font-medium text-slate-700">参考教材</h4>
          <p className="text-slate-600">{resolvedTextbooks?.length || textbookSelections.length ? textbookStatus : "当前方案未采用教材"}</p>
          {resolvedTextbooks?.length ? <TextbookList books={resolvedTextbooks} /> : null}
        </div>
      </div>
      {session.plan.stagePlan?.stages.some(({ key }) => key === "launch") && <p className="mt-4 border-t border-slate-100 pt-3 text-slate-500">项目启动使用教学方案说明卡，可在生成后补充启动 PPT。</p>}
    </section>
    {session.suggestions.length > 0 && <section className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm leading-7"><h3 className="font-semibold">需要留意的教学取舍</h3><ul className="list-disc pl-5">{session.suggestions.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
    <fieldset className="min-w-0" disabled={locked}>{generationSettings}</fieldset>
  </div>;

  const discussion = <div className={styles.workspace}>
    <div className={styles.main}>
      <section ref={panel} className={styles.conversation} aria-label="AI 协同备课对话" data-preparation-conversation data-ready={showDecision || undefined}>
        <div className={styles.heading}>
          <div><h2><MessageSquare size={19} />一起推敲这节课</h2><p className={styles.classroomFormat}>{PREPARATION_CLASSROOM_FORMAT}</p></div>
          <PreparationDiscussionHistory turns={session?.turns ?? []} open={historyOpen} onOpenChange={(open) => { if (open) { pauseAutoStart(); focusAfterReply.current = false; } setHistoryOpen(open); }} />
        </div>
        <div ref={currentQuestion} className={styles.current} role="region" aria-label="当前备课问题" tabIndex={-1} data-preparation-current-scroll>
          {!showDecision && <div className="space-y-3 empty:hidden">{feedback}</div>}
          {textbookControls && <div className={styles.textbookSources}>
            <details>
              <summary onClick={pauseAutoStart}>选择参考教材 <span>{textbookStatus}</span></summary>
              <fieldset className="min-w-0" disabled={locked}>{textbookControls}</fieldset>
            </details>
            {resolvedTextbooks?.length ? <TextbookList books={resolvedTextbooks} /> : null}
          </div>}
          {!loaded && !error && <AiThinkingStatus className={styles.status} phase="recovering" label="正在恢复备课会话…" />}
          {processing || operation === "discussion" ? <>
            <AiThinkingStatus className={styles.status} label="正在推敲你的回答，下一问会显示在这里。已提交的讨论会自动保存。" />
            {latestAnswer && <div className={styles.lastAnswer}><strong>你最近的想法</strong><p>{latestAnswer.content}</p></div>}
          </> : editing ? <div className={styles.ready}><p className={styles.eyebrow}>调整课程方案</p><h3>告诉 AI 哪些理解需要修改</h3><p>直接说明需要调整的内容。已有讨论会保留，AI 将结合你的修改继续完善方案。</p></div>
            : session?.currentQuestion ? <>
              <p className={styles.eyebrow}>当前问题 · 选择一个方向，也可以直接输入</p>
              <fieldset className={styles.question} disabled={locked}>
                <legend><h3>{session.currentQuestion.prompt}</h3></legend>
                {session.currentQuestion.reason && <p className={styles.reason}>{session.currentQuestion.reason}</p>}
                <div className={styles.options}>
                  {session.currentQuestion.options.map((option) => <label key={option.id} className={styles.option} data-pbl-focus-surface data-selected={selected === option.id || undefined}>
                    <input name={`preparation-question-${session.currentQuestion!.id}`} type="radio" value={option.id} checked={selected === option.id} onChange={() => setSelected(option.id)} />
                    <span><strong>{option.label}</strong><small>{option.description}</small></span>
                  </label>)}
                  <label className={styles.option} data-pbl-focus-surface data-selected={selected === "other" || undefined}><input name={`preparation-question-${session.currentQuestion.id}`} type="radio" aria-label="其他／自己输入" value="other" checked={selected === "other"} onChange={() => setSelected("other")} /><span><strong>其他／自己输入</strong><small>在下方写下你的想法或问题。</small></span></label>
                </div>
              </fieldset>
              {currentExplanation?.content && currentExplanation.content !== session.currentQuestion.prompt && <details className={styles.explanation}><summary>AI 对这轮讨论的说明</summary><InkStreamMarkdown reveal={currentExplanation.id === freshAssistantId} className="text-sm leading-7">{currentExplanation.content}</InkStreamMarkdown></details>}
            </> : loaded && !session ? <div className={styles.ready}><p className={styles.eyebrow}>从你的教学想法开始</p><h3>这次想和学生一起学什么？</h3><p>可以先说主题、学生情况，或一条你想尝试的教学思路。AI 会逐题与你讨论，不需要一次写完整教案。</p></div>
              : !session?.readyToConfirm && latestAssistant ? <InkStreamMarkdown reveal={latestAssistant.id === freshAssistantId} className="text-sm leading-7">{latestAssistant.content}</InkStreamMarkdown> : null}
          {showDecision && !activeQuestion && currentExplanation?.content ? <InkStreamMarkdown reveal={currentExplanation.id === freshAssistantId} className="text-sm leading-7">{currentExplanation.content}</InkStreamMarkdown> : null}
        </div>
        <form className={styles.composer} onSubmit={(event) => { event.preventDefault(); if (canSubmit) void submit(editing ? "revise" : undefined); }}>
          <label htmlFor={inputId}>{editing ? "修改你的课程设想" : selected && selected !== "other" ? "补充说明（可选）" : session ? "你的想法或问题" : "描述你的课程想法"}<span>Ctrl / ⌘ + Enter 提交 · Enter 换行</span></label>
          <textarea id={inputId} aria-label={editing ? "修改课程设想" : "备课想法"} maxLength={12000} disabled={locked} value={message} onFocus={pauseAutoStart} onChange={(event) => { pauseAutoStart(); setMessage(event.target.value); }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                if (canSubmit) void submit(editing ? "revise" : undefined);
              }
            }}
            placeholder={selected && selected !== "other" ? "已选好方向，可直接提交；也可以补充理由。" : session ? "补充理由、提出不同方案，或问 AI 为什么这样安排。" : "例如：我想给初一学生上数据分析课，用图表解释生活中的问题。"} />
          <div className={styles.composerActions}>
            {session && !editing && <button className={secondary} type="button" disabled={locked} onClick={() => { pauseAutoStart(); setEditing(true); setSelected(""); }}>修改已有理解</button>}
            {editing && <button className={secondary} type="button" disabled={locked} onClick={() => setEditing(false)}>取消修改</button>}
            <button className={primary} disabled={!canSubmit} type="submit">{busy || processing ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}{session ? "提交回答" : "开始协同备课"}</button>
          </div>
        </form>
      </section>
      <details className={styles.sources}><summary onClick={pauseAutoStart}>参考资料{referenceMaterials.length > 0 ? ` · ${referenceMaterials.length} 份` : ""}</summary><fieldset className="min-w-0" disabled={locked}>{sourceControls}</fieldset></details>
    </div>
    <PreparationPlanSidebar plan={session?.plan ?? {}} fieldOrigins={session?.fieldOrigins} confirmed={Boolean(session?.confirmed)} missingFields={session?.missingFields ?? []} onDetailsOpenChange={(open) => { setPlanDetailsOpen(open); if (open) { pauseAutoStart(); focusAfterReply.current = false; } }} />
  </div>;
  return <div className="space-y-5">
    {decisionBar}
    {showDecision ? feedback : null}
    {discussion}
  </div>;
}
