'use client';

import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ArrowUp, BookOpen, ChevronDown, History, MousePointer2, Play, RotateCcw, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { InkStreamMarkdown } from '@/components/ai/ink-stream';
import { AiThinkingStatus } from '@/components/ai/ai-thinking-status';
import { useAiChatScroll } from '@/components/ai/use-ai-chat-scroll';
import { AiChatScrollButton } from '@/components/ai/ai-chat-scroll-button';
import type { EngineMode } from '@openmaic/lib/playback';
import { dispatchPlaybackModalBlock } from '@openmaic/lib/playback/activity-events';
import { renderQuizMathText } from '@openmaic/lib/quiz/math-text';
import { useStageStore } from '@openmaic/lib/store';
import type {
  LectureChatCitation,
  LectureChatHistory,
  LectureChatInput,
  LectureChatMessage,
  LectureChatPage,
  LectureChatPosition,
  LectureChatReference,
  LectureChatStreamEvent,
  LectureChatThread,
} from '@/lib/courses/lecture-chat-types';
import { resolveLectureChatPage, useLectureChatScope, useLectureChatSelection } from './lecture-chat-context';
import { lectureReferenceElement, MAX_LECTURE_REFERENCES } from '@/lib/courses/lecture-chat-references';
import referenceStyles from './lecture-chat-references.module.css';
import { browserRandomUUID } from '@/lib/browser/random-uuid';
import styles from '@/components/openmaic/roundtable/lecture-subtitle-dock.module.css';

type LectureChatSlots = {
  entry: ReactNode;
  transcript: ReactNode;
  expanded: boolean;
  active: boolean;
  hasContext: boolean;
  onPlayPause: (() => void) | undefined;
};

type LectureChatProps = {
  activeActionIndex: number;
  mediaTimeMs?: number | null;
  knowledgeLabel?: string;
  engineMode: EngineMode;
  onPlayPause?: () => void;
  onReplaySentence?: () => boolean;
  children: (slots: LectureChatSlots) => ReactNode;
};

type PendingQuestion = { input: LectureChatInput; terminal: boolean; references?: LectureChatReference[] };
type SavedQuestion = {
  draft: string;
  position?: LectureChatPosition;
  pending?: PendingQuestion;
  referenceElementIds?: string[];
  referencePageFingerprint?: string;
  references?: LectureChatReference[];
};
type PageReferenceElement = Omit<LectureChatReference, 'pageFingerprint'>;

const MAX_QUESTION_LENGTH = 1000;
const RECOVERY_TIMEOUT_MS = 180_000;
const SAVE_FAILED = 'LECTURE_CHAT_SAVE_FAILED';
const TERMINAL_REQUEST_ERRORS = new Set([
  'AI_PROVIDER_ACCESS_DENIED', 'REQUEST_INTERRUPTED', 'IDEMPOTENCY_CONFLICT', 'INVALID_POSITION', 'INVALID_LECTURE_CHAT_INPUT',
  'LECTURE_CHAT_CONTEXT_CHANGED', 'LECTURE_CHAT_REQUEST_EXPIRED', 'LECTURE_CHAT_REQUEST_FAILED',
  'LECTURE_CHAT_REFERENCE_CHANGED', 'INVALID_LECTURE_CHAT_REFERENCE',
  'LECTURE_CHAT_TIMEOUT', 'LECTURE_CHAT_GENERATION_FAILED', 'LECTURE_CHAT_INCOMPLETE_OUTPUT', 'LECTURE_CHAT_EMPTY_OUTPUT',
]);

function requestFailureMessage(code?: string): string {
  if (code === 'AI_PROVIDER_ACCESS_DENIED') return 'AI 答疑暂时不可用，请联系教师检查模型服务授权。问题已保留。';
  if (code === 'LECTURE_CHAT_REFERENCE_CHANGED') return '页面内容已更新，请重新选择引用内容后再提问。';
  if (code === 'INVALID_LECTURE_CHAT_REFERENCE') return '引用内容已不可用，请重新选择页面内容。';
  if (code === SAVE_FAILED) return '答复保存失败，请重试以恢复已经生成的回答。';
  return code && !/^[A-Z_]+$/.test(code) ? code : '这次答复未完成，可以重新提问。';
}

function storageKey(studentId: string, courseId: string, page: LectureChatPage): string {
  return `openpbl:lecture-chat:${encodeURIComponent(studentId)}:${encodeURIComponent(courseId)}:${encodeURIComponent(page.classroomId)}:${encodeURIComponent(page.sceneId)}`;
}

function readSavedQuestion(key: string): SavedQuestion {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return { draft: '' };
    const value = JSON.parse(raw) as SavedQuestion;
    return {
      draft: typeof value.draft === 'string' ? value.draft.slice(0, MAX_QUESTION_LENGTH) : '',
      position: value.position,
      referenceElementIds: Array.isArray(value.referenceElementIds)
        ? [...new Set(value.referenceElementIds.filter((id) => typeof id === 'string'))].slice(0, MAX_LECTURE_REFERENCES) : undefined,
      referencePageFingerprint: typeof value.referencePageFingerprint === 'string' ? value.referencePageFingerprint : undefined,
      references: Array.isArray(value.references) ? value.references.slice(0, MAX_LECTURE_REFERENCES) : undefined,
      pending: value.pending?.input?.requestId ? value.pending : undefined,
    };
  } catch {
    return { draft: '' };
  }
}

function saveQuestion(key: string, question: SavedQuestion): void {
  try {
    if (!question.draft && !question.pending && !question.referenceElementIds) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(question));
  } catch {
    // Private browsing/storage limits must not prevent a question from being sent.
  }
}

function getPosition(actionIndex: number, mediaTimeMs?: number | null): LectureChatPosition {
  return {
    actionIndex: Math.max(0, Number.isFinite(actionIndex) ? Math.floor(actionIndex) : 0),
    ...(typeof mediaTimeMs === 'number' && Number.isFinite(mediaTimeMs)
      ? { mediaTimeMs: Math.max(0, Math.round(mediaTimeMs)) }
      : {}),
  };
}

async function responseFailure(response: Response): Promise<{ message: string; code?: string }> {
  try {
    const data = await response.json() as { message?: string; error?: string; code?: string };
    const code = data.code || data.error;
    if (data.message || data.error) return { message: data.message || requestFailureMessage(data.error), code };
  } catch { /* The HTTP status still identifies a non-JSON failure. */ }
  return { message: response.status === 403 ? '当前课堂暂不可提问。' : '暂时无法读取答疑，请重试。' };
}

async function pollDelay(signal: AbortSignal, delayMs = 1500): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delayMs);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

/** Adds only the student-side control surface; the server resolves all teaching evidence. */
export function LectureChat(props: LectureChatProps) {
  const scope = useLectureChatScope();
  const scene = useStageStore((state) => state.getCurrentScene());
  const page = scope ? resolveLectureChatPage(scene, scope.classroomId) : null;
  const referenceElements = useMemo(() => scene?.type === 'slide' && scene.content.type === 'slide'
    ? scene.content.canvas.elements.map(lectureReferenceElement).filter((element): element is NonNullable<typeof element> => element !== null)
    : [], [scene]);
  if (!scope || !page) {
    return props.children({ entry: null, transcript: null, expanded: false, active: false, hasContext: false, onPlayPause: props.onPlayPause });
  }
  return <PageLectureChat {...props} courseId={scope.courseId} studentId={scope.studentId} page={page} readOnly={scope.readOnly} teacherPreview={scope.teacherPreview}
    key={`${storageKey(scope.studentId, scope.courseId, page)}:${scene?.id}:${scope.readOnly ? 'review' : 'learning'}`} pageTitle={scene?.title || '当前讲解'} referenceElements={referenceElements} />;
}

function PageLectureChat({
  courseId, studentId, page, pageTitle, referenceElements, readOnly = false, teacherPreview = false, activeActionIndex, mediaTimeMs, knowledgeLabel, engineMode, onPlayPause, onReplaySentence, children,
}: LectureChatProps & { courseId: string; studentId: string; page: LectureChatPage; pageTitle: string; referenceElements: PageReferenceElement[]; readOnly?: boolean; teacherPreview?: boolean }) {
  const key = storageKey(studentId, courseId, page);
  const pageKey = JSON.stringify([page.classroomId, page.sceneId]);
  const selection = useLectureChatSelection();
  const setSelectionPage = selection?.setSelectionPage;
  const finishSelection = selection?.finishSelection;
  const [saved, setSaved] = useState<SavedQuestion>(() => readOnly ? { draft: '' } : readSavedQuestion(key));
  const initialReferenceIds = useRef(saved.referenceElementIds ?? []);
  const [selectionReady, setSelectionReady] = useState(false);
  const [pageFingerprint, setPageFingerprint] = useState<string>();
  const [thread, setThread] = useState<LectureChatThread | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [streamText, setStreamText] = useState('');
  const [writable, setWritable] = useState(!readOnly);
  const controllerRef = useRef<AbortController | null>(null);
  const blockedRef = useRef(false);
  const composingRef = useRef(false);
  const { scrollRef, contentRef, showJump, jumpToLatest, onScroll } = useAiChatScroll({
    contentKey: streamText || thread, enabled: expanded, resetKey: expanded,
  });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const resizeInput = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const scrollTop = input.scrollTop;
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
    input.scrollTop = scrollTop;
  }, []);

  useLayoutEffect(() => { resizeInput(); }, [resizeInput, saved.draft]);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || typeof ResizeObserver === 'undefined') return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      resizeInput();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [resizeInput]);
  useEffect(() => {
    setSelectionPage?.(pageKey, initialReferenceIds.current);
    // Hydrate the shared canvas selection before accepting its change events.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectionReady(true);
    return () => finishSelection?.();
  }, [finishSelection, pageKey, setSelectionPage]);

  const selectedIds = selection?.pageKey === pageKey ? selection.referenceElementIds : null;
  useEffect(() => {
    if (!selectionReady || !selectedIds || readOnly) return;
    // Canvas clicks update the shared provider; persist those external selection changes with the draft.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaved((previous) => {
      if (JSON.stringify(previous.referenceElementIds ?? []) === JSON.stringify(selectedIds)) return previous;
      const fingerprint = previous.referencePageFingerprint || pageFingerprint;
      const references = selectedIds.flatMap((id) => {
        const element = referenceElements.find((item) => item.elementId === id);
        return element && fingerprint ? [{ ...element, pageFingerprint: fingerprint }] : [];
      });
      return { ...previous, referenceElementIds: selectedIds, referencePageFingerprint: fingerprint, references,
        position: previous.position ?? getPosition(activeActionIndex, mediaTimeMs) };
    });
  }, [activeActionIndex, mediaTimeMs, pageFingerprint, readOnly, referenceElements, selectedIds, selectionReady]);

  const endpoint = `/api/courses/${encodeURIComponent(courseId)}/lecture-chat`;
  const historyUrl = `${endpoint}?${new URLSearchParams({ ...page, ...(teacherPreview ? { teacherPreview: 'true' } : {}) }).toString()}`;

  const blockPlayback = useCallback(() => {
    if (!blockedRef.current) {
      blockedRef.current = true;
      dispatchPlaybackModalBlock({ blocked: true, source: 'lecture-chat', restorePlayback: false });
    }
  }, []);

  const releasePlayback = useCallback(() => {
    if (blockedRef.current) {
      blockedRef.current = false;
      dispatchPlaybackModalBlock({ blocked: false, source: 'lecture-chat', restorePlayback: false });
    }
  }, []);

  // Restored drafts never own playback. A disabled textarea can lose focus
  // without a blur event while the initial history request is settling.
  useEffect(() => {
    if (!writable) finishSelection?.();
    if (!expanded && (!writable || busy)) releasePlayback();
  }, [busy, expanded, finishSelection, releasePlayback, writable]);

  const readHistory = useCallback(async (signal: AbortSignal): Promise<LectureChatHistory> => {
    for (let attempt = 0; ; attempt++) {
      let response: Response | undefined;
      try {
        response = await fetch(historyUrl, { signal, cache: 'no-store', ...(teacherPreview ? { headers: { 'X-OpenPBL-Role': 'teacher' } } : {}) });
      } catch (error) {
        if (!(error instanceof TypeError) || signal.aborted) throw error;
      }
      if (response?.ok) {
        const history = await response.json() as LectureChatHistory;
        signal.throwIfAborted();
        setThread(history.thread);
        setPageFingerprint(history.pageFingerprint);
        setWritable(!readOnly && history.writable);
        return history;
      }
      // Only retry history GETs across a brief gateway restart. Sending the
      // question has separate request-id and recovery semantics.
      if (attempt >= 4 || (response && ![502, 503, 504].includes(response.status))) {
        throw new Error(response ? (await responseFailure(response)).message : '暂时无法读取答疑，请重试。');
      }
      await pollDelay(signal, 1000 * 2 ** attempt);
    }
  }, [historyUrl, readOnly, teacherPreview]);

  const reconcile = useCallback((history: LectureChatHistory, question: PendingQuestion) => {
    const request = history.requests.find((item) => item.requestId === question.input.requestId);
    if (request?.status === 'COMPLETED') {
      setSaved((previous) => ({ ...previous, pending: undefined }));
      setStreamText('');
      setBusy(false);
      setStatus('');
      setError('');
      return 'complete';
    }
    if (request?.status === 'FAILED' || request?.status === 'CANCELLED') {
      setSaved((previous) => ({ ...previous, pending: { ...question, terminal: request.error !== SAVE_FAILED } }));
      setBusy(false);
      setStatus('');
      setError(requestFailureMessage(request.error));
      return 'failed';
    }
    return request?.status === 'RUNNING' ? 'running' : 'unknown';
  }, []);

  const recover = useCallback(async (question: PendingQuestion, signal: AbortSignal) => {
    const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
    setBusy(true);
    setStatus('正在恢复答复');
    while (!signal.aborted && Date.now() < deadline) {
      const history = await readHistory(signal);
      const result = reconcile(history, question);
      if (result === 'complete' || result === 'failed') return;
      if (result === 'unknown') throw new Error('这次提问尚未确认，点击重试恢复提问。');
      await pollDelay(signal);
    }
    if (!signal.aborted) throw new Error('答复仍未完成，点击重试查看处理结果。');
  }, [readHistory, reconcile]);

  useEffect(() => {
    if (!readOnly) saveQuestion(key, saved);
  }, [key, readOnly, saved]);

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    const stored = readSavedQuestion(key);
    void (async () => {
      const history = await readHistory(controller.signal);
      if (readOnly) return;
      const running = history.requests.find((request) => request.status === 'RUNNING');
      const requestId = stored.pending?.input.requestId ?? running?.requestId;
      const student = requestId ? history.thread.messages.find((message) => message.role === 'student'
        && message.requestId === requestId) : undefined;
      const pending = stored.pending ? { ...stored.pending, references: stored.pending.references ?? student?.references } : (student ? {
        input: { classroomId: page.classroomId, sceneId: page.sceneId, ...student.position,
          message: student.content, requestId: student.requestId,
          ...(student.references?.length ? { referenceElementIds: student.references.map((reference) => reference.elementId),
            referencePageFingerprint: student.references[0].pageFingerprint } : {}) },
        references: student.references,
        terminal: false,
      } : undefined);
      if (!pending) return;
      setSaved((previous) => ({ ...previous, pending }));
      const result = reconcile(history, pending);
      if (result === 'running') await recover(pending, controller.signal);
      else if (result === 'unknown') setError('这次提问尚未确认，点击重试恢复提问。');
    })().catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      setBusy(false);
      setStatus('');
      setError(failure instanceof Error ? failure.message : '暂时无法读取答疑，请重试。');
    });
    return () => {
      controller.abort();
      controllerRef.current?.abort();
      releasePlayback();
    };
  }, [key, page.classroomId, page.sceneId, readHistory, readOnly, reconcile, recover, releasePlayback]);

  const closeChat = () => {
    finishSelection?.();
    setExpanded(false);
    releasePlayback();
    inputRef.current?.blur();
  };

  const continueLearning = () => {
    closeChat();
    if (engineMode !== 'playing') onPlayPause?.();
  };

  const beginReferences = () => {
    if (!selection || !writable || !pageFingerprint || busy) return;
    const ids = saved.referencePageFingerprint === pageFingerprint ? saved.referenceElementIds ?? [] : [];
    blockPlayback();
    setExpanded(true);
    setSaved((previous) => ({ ...previous, referenceElementIds: ids, referencePageFingerprint: pageFingerprint,
      references: ids.length ? previous.references : [],
      draft: previous.draft || (previous.pending?.terminal && previous.pending.input.referenceElementIds?.length ? previous.pending.input.message : ''),
      position: previous.draft || previous.referenceElementIds?.length
        ? previous.position ?? getPosition(activeActionIndex, mediaTimeMs) : getPosition(activeActionIndex, mediaTimeMs) }));
    selection.beginSelection(pageKey, ids);
  };

  const finishReferences = () => {
    finishSelection?.();
    inputRef.current?.focus();
  };

  const clearReferences = () => {
    setSelectionPage?.(pageKey, []);
    setSaved((previous) => ({ ...previous, referenceElementIds: [], references: [], referencePageFingerprint: undefined }));
  };

  const submitQuestion = async (question: PendingQuestion) => {
    const replay = saved.pending?.input.requestId === question.input.requestId;
    if (readOnly || busy || (!writable && !replay)) return;
    blockPlayback();
    setExpanded(true);
    jumpToLatest();
    setError('');
    setStreamText('');
    setBusy(true);
    setStatus('正在组织回答');
    finishSelection?.();
    selection?.clearSelection();
    const pending = { ...question, terminal: false };
    const nextSaved = { draft: '', position: getPosition(question.input.actionIndex, question.input.mediaTimeMs), pending };
    setSaved(nextSaved);
    // Persist before the request, including the id, so a refresh can safely retry it.
    saveQuestion(key, nextSaved);
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(RECOVERY_TIMEOUT_MS)]);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(teacherPreview ? { 'X-OpenPBL-Role': 'teacher' } : {}) },
        body: JSON.stringify({ ...question.input, ...(teacherPreview ? { teacherPreview: true } : {}) }),
        signal: requestSignal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 202) {
        await recover(pending, requestSignal);
        return;
      }
      if (!response.ok) {
        const failure = await responseFailure(response);
        if (failure.code && TERMINAL_REQUEST_ERRORS.has(failure.code)) {
          setSaved((previous) => ({ ...previous, pending: { ...pending, terminal: true } }));
          throw new Error(failure.message);
        }
        if (response.status === 409) {
          const history = await readHistory(requestSignal);
          const result = reconcile(history, pending);
          if (result === 'complete' || result === 'failed') return;
          if (result === 'running') {
            await recover(pending, requestSignal);
            return;
          }
        }
        throw new Error(failure.message);
      }
      if (!response.body) throw new Error('答复连接未建立，点击重试恢复提问。');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finished = false;
      const consume = (line: string) => {
        if (!line.trim()) return;
        const event = JSON.parse(line) as LectureChatStreamEvent;
        if (event.type === 'status') setStatus(event.message);
        else if (event.type === 'delta') setStreamText((previous) => previous + event.text);
        else if (event.type === 'done') {
          finished = true;
          setThread(event.thread);
          setSaved((previous) => ({ ...previous, pending: undefined }));
          setStreamText('');
          setBusy(false);
          setStatus('');
          setError('');
        } else if (event.type === 'error') {
          finished = true;
          setSaved((previous) => ({ ...previous, pending: { ...pending, terminal: event.error !== SAVE_FAILED } }));
          setBusy(false);
          setStatus('');
          setError(event.message);
        }
      };
      try {
        while (!controller.signal.aborted) {
          const part = await reader.read();
          if (controller.signal.aborted) return;
          buffer += decoder.decode(part.value, { stream: !part.done });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          lines.forEach(consume);
          if (part.done) {
            consume(buffer);
            break;
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      if (!finished && !controller.signal.aborted) throw new Error('答复连接已中断，点击重试查看或恢复这次提问。');
    } catch (failure) {
      if (controller.signal.aborted) return;
      setBusy(false);
      setStatus('');
      setError(requestSignal.aborted ? '等待答复超时，点击重试查看或恢复这次提问。'
        : failure instanceof Error ? failure.message : '暂时无法答复，点击重试恢复提问。');
    }
  };

  const sendDraft = () => {
    const message = saved.draft.trim();
    if (!message || busy || (saved.pending && !saved.pending.terminal) || !writable) return;
    if (saved.referenceElementIds?.length && (!pageFingerprint || saved.referencePageFingerprint !== pageFingerprint)) {
      setError(requestFailureMessage('LECTURE_CHAT_REFERENCE_CHANGED'));
      return;
    }
    void submitQuestion({
      input: { ...page, ...(saved.position ?? getPosition(activeActionIndex, mediaTimeMs)),
        message, requestId: browserRandomUUID(),
        ...(saved.referenceElementIds ? { referenceElementIds: [...saved.referenceElementIds],
          ...(saved.referenceElementIds.length ? { referencePageFingerprint: saved.referencePageFingerprint } : {}) } : {}) },
      references: saved.references,
      terminal: false,
    });
  };

  const retry = () => {
    if (busy) return;
    if (!readOnly && saved.pending && (writable || !saved.pending.terminal)) {
      const input = saved.pending.terminal
        ? { ...saved.pending.input, ...(!saved.pending.input.referenceElementIds?.length ? getPosition(activeActionIndex, mediaTimeMs) : {}),
          requestId: browserRandomUUID() }
        : saved.pending.input;
      void submitQuestion({ input, terminal: false, references: saved.pending.references });
    } else {
      setError('');
      const controller = new AbortController();
      controllerRef.current?.abort();
      controllerRef.current = controller;
      void readHistory(controller.signal).then((history) => {
        if (saved.pending) reconcile(history, saved.pending);
      }).catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : '暂时无法读取答疑，请重试。');
      });
    }
  };

  const messages = thread?.messages ?? [];
  const pendingInput = saved.pending?.input;
  const visibleMessages: LectureChatMessage[] = pendingInput
    && !messages.some((message) => message.role === 'student' && message.requestId === pendingInput.requestId)
    ? [...messages, { id: `pending:${pendingInput.requestId}`, role: 'student', content: pendingInput.message,
      requestId: pendingInput.requestId, position: pendingInput, createdAt: '', references: saved.pending?.references }]
    : messages;
  const hasSavedAnswer = pendingInput && messages.some((message) => message.role === 'assistant'
    && message.requestId === pendingInput.requestId);
  const hasQuestions = visibleMessages.some((message) => message.role === 'student');
  const label = knowledgeLabel || thread?.pageTitle || pageTitle;
  const hasContext = Boolean(saved.draft || saved.referenceElementIds?.length || expanded);
  const canReference = !readOnly && writable && referenceElements.length > 0;
  const historyEntry = hasQuestions && !expanded ? <button type="button" className={`${styles.chatAction} ${styles.chatHistory}`}
    aria-label="查看本页问答记录" title="查看本页问答记录" onClick={() => {
      blockPlayback(); setExpanded(true);
    }}>
    <History size={16} strokeWidth={1.6} aria-hidden="true" />
  </button> : null;
  const transcript = expanded ? <section aria-label="本页随课问答" className={styles.chatPanel}
    onKeyDown={(event) => event.stopPropagation()} onKeyUp={(event) => event.stopPropagation()}>
    <div className="flex shrink-0 items-center justify-between gap-2 pb-2">
      <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">本页随课问答</h4>
      <button type="button" onClick={closeChat}
        className="inline-flex min-h-11 items-center gap-1 rounded-md px-1.5 text-[11px] text-slate-400 hover:text-teal-700 dark:hover:text-teal-300">
        收起答疑 <ChevronDown size={13} />
      </button>
    </div>
    <div aria-live="polite" aria-relevant="additions" className={styles.chatMessages} role="log" ref={scrollRef}
      onScroll={onScroll} onWheel={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()} tabIndex={0}>
      <div ref={contentRef}>
      {visibleMessages.map((message) => <article key={message.id}
        data-lecture-chat-answer={message.role === 'assistant' ? 'true' : undefined}
        data-request-id={message.requestId} data-answer-complete={message.role === 'assistant' ? 'true' : undefined}
        className={message.role === 'student' ? styles.chatQuestion : styles.chatAnswer}>
        <p className="mb-1 text-[10px] font-medium text-slate-400">{message.role === 'student' ? '我的问题' : '随课答疑'}</p>
        {message.references?.length ? <ReferenceList references={message.references} /> : null}
        {message.role === 'student' ? <p className="whitespace-pre-wrap text-[13px] leading-5 [overflow-wrap:anywhere]">{message.content}</p>
          : <LectureChatMarkdown content={message.content} />}
        {message.citations?.length ? <CitationList citations={message.citations} /> : null}
      </article>)}
      {pendingInput && streamText.trim() && !hasSavedAnswer ? <article className={styles.chatAnswer} data-incomplete-answer
        data-lecture-chat-answer="true" data-request-id={pendingInput.requestId} data-answer-complete="false">
        <p className="mb-1 text-[10px] font-medium text-slate-400">随课答疑 · {busy ? '正在回答' : '答复尚未完成'}</p>
        <LectureChatMarkdown content={streamText} active={busy} />
      </article> : null}
      {busy && !streamText.trim() && !hasSavedAnswer ? <AiThinkingStatus className="pb-2 text-xs text-teal-700 dark:text-teal-300"
        phase={status.includes('恢复') ? 'recovering' : 'thinking'} label={status || '正在回答'} /> : null}
      </div>
    </div>
    <AiChatScrollButton scrollRef={scrollRef} show={showJump} onClick={jumpToLatest} />
  </section> : null;
  const entry = <div className={styles.chatEntry} data-lecture-chat-entry data-lecture-chat-entry-context={expanded ? 'true' : undefined}
    onKeyDown={(event) => event.stopPropagation()} onKeyUp={(event) => event.stopPropagation()}>
    {expanded ? <div className={styles.chatContext}>
      <p className="min-w-0 truncate text-[11px] text-slate-400" title={`关于：${label}`}>关于：{label}</p>
      <div className="flex shrink-0 items-center gap-1">
        {onReplaySentence && <button type="button" className={styles.chatAction}
          onClick={() => { closeChat(); onReplaySentence(); }}><RotateCcw size={12} aria-hidden="true" />重听本句</button>}
        <button type="button" className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-1 text-[11px] font-medium text-teal-700 hover:text-teal-900 dark:text-teal-300"
          onClick={continueLearning}><Play size={11} fill="currentColor" aria-hidden="true" />继续学习</button>
      </div>
    </div> : null}
    {error ? <div className="mb-1 flex items-start gap-2 text-[11px] leading-4 text-amber-700 dark:text-amber-300" role="alert">
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</p>
      <button className="min-h-11 shrink-0 underline underline-offset-2 disabled:opacity-40" disabled={busy}
        onClick={retry} type="button">重试</button>
    </div> : null}
    {!writable ? <p className="mb-1 text-[11px] text-slate-400">当前课堂暂不可提问，已有问答仍可回看。</p> : null}
    {canReference || historyEntry ? <div className={styles.chatToolbar} data-lecture-chat-toolbar>
      {canReference ? <div className={styles.chatReferenceActions}>
      <button type="button" className={styles.chatAction} onClick={beginReferences}
        disabled={busy || !pageFingerprint} aria-pressed={Boolean(selection?.selecting && selection.pageKey === pageKey)}>
        <MousePointer2 size={16} strokeWidth={1.6} aria-hidden="true" />{saved.referenceElementIds?.length ? '继续选择' : '引用页面内容'}
      </button>
      {selection?.selecting && selection.pageKey === pageKey ? <>
        <span className={referenceStyles.count} aria-live="polite">{saved.referenceElementIds?.length ?? 0}/{MAX_LECTURE_REFERENCES}</span>
        <button type="button" className={styles.chatAction} onClick={finishReferences}>完成选择</button>
      </> : null}
      {saved.referenceElementIds?.length ? <button type="button" className={styles.chatAction}
        onClick={clearReferences} disabled={busy}>清空引用</button> : null}
      </div> : null}
      {historyEntry}
    </div> : null}
    {!readOnly && saved.references?.length ? <ReferenceList references={saved.references}
      onRemove={busy ? undefined : (id) => selection?.removeReference(id)} /> : null}
    {!readOnly && <form className={styles.chatComposer} data-pbl-focus-surface onSubmit={(event) => { event.preventDefault(); sendDraft(); }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing
          && !composingRef.current && event.keyCode !== 229) {
          event.preventDefault();
          sendDraft();
        }
      }} onKeyUp={(event) => event.stopPropagation()}>
      <label className="sr-only" htmlFor={`lecture-question-${encodeURIComponent(key)}`}>向这页 PPT 提问</label>
      <textarea className={styles.chatInput} id={`lecture-question-${encodeURIComponent(key)}`} rows={1}
        maxLength={MAX_QUESTION_LENGTH} placeholder="这页没听懂？随手问问"
        ref={inputRef} value={saved.draft} disabled={busy || !writable}
        onFocus={blockPlayback}
        onBlur={() => { if (!expanded) releasePlayback(); }}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onChange={(event) => {
          const draft = event.currentTarget.value;
          const position = saved.draft || saved.referenceElementIds?.length ? saved.position ?? getPosition(activeActionIndex, mediaTimeMs)
            : getPosition(activeActionIndex, mediaTimeMs);
          setSaved((previous) => ({ ...previous, draft, position }));
        }} />
      <button type="submit" aria-label="发送问题" disabled={!saved.draft.trim() || busy || Boolean(saved.pending && !saved.pending.terminal) || !writable}
        className={styles.chatSend}>
        <ArrowUp aria-hidden="true" size={16} strokeWidth={1.8} />
      </button>
    </form>}
  </div>;
  // Slots contain DOM refs and callbacks, but the render function only places the slots in the dock.
  // eslint-disable-next-line react-hooks/refs
  return children({ entry, transcript, expanded, active: expanded, hasContext,
    onPlayPause: engineMode === 'playing' ? onPlayPause : continueLearning });
}

function ReferenceList({ references, onRemove }: { references: LectureChatReference[]; onRemove?: (elementId: string) => void }) {
  return <ol className={referenceStyles.references} aria-label={onRemove ? '已选引用' : '问题引用'}>
    {references.map((reference, index) => <li className={referenceStyles.reference} key={reference.elementId}
      data-reference-element-id={reference.elementId}>
      <span className={referenceStyles.number} aria-hidden="true">{index + 1}</span>
      <p className={referenceStyles.text} title={reference.text}>{reference.text}</p>
      {onRemove ? <button type="button" className={referenceStyles.remove} aria-label={`移除引用 ${index + 1}`}
        onClick={() => onRemove(reference.elementId)}><X size={13} aria-hidden="true" /></button> : null}
    </li>)}
  </ol>;
}

function MathChildren({ children }: { children?: ReactNode }) {
  const renderMath = (text: string) => renderQuizMathText(text).map((segment, index) => segment.type === 'text' ? segment.value
      : <span key={index} className={segment.displayMode ? styles.chatDisplayMath : styles.chatInlineMath}
        aria-label={segment.value} dangerouslySetInnerHTML={{ __html: segment.html }} />);
  const result: ReactNode[] = [];
  let run: ReactNode[] = [];
  let text = '';
  const flush = () => {
    // Entrance spans split prose into characters. Reassemble a text run before
    // parsing formulas so delimiters and LaTeX remain intact. Math stays still.
    if (run.length) result.push(...(renderQuizMathText(text).some(segment => segment.type === 'math') ? renderMath(text) : run));
    run = []; text = '';
  };
  Children.forEach(children, child => {
    if (typeof child === 'string') { run.push(child); text += child; return; }
    if (isValidElement<{ children?: ReactNode; 'data-sd-animate'?: unknown }>(child)
      && child.props['data-sd-animate'] !== undefined && typeof child.props.children === 'string') {
      run.push(child); text += child.props.children; return;
    }
    flush(); result.push(child);
  });
  flush();
  return result;
}

const markdownComponents = {
  p: ({ children }: { children?: ReactNode }) => <p><MathChildren>{children}</MathChildren></p>,
  li: ({ children }: { children?: ReactNode }) => <li><MathChildren>{children}</MathChildren></li>,
  strong: ({ children }: { children?: ReactNode }) => <strong><MathChildren>{children}</MathChildren></strong>,
  em: ({ children }: { children?: ReactNode }) => <em><MathChildren>{children}</MathChildren></em>,
  td: ({ children }: { children?: ReactNode }) => <td><MathChildren>{children}</MathChildren></td>,
  th: ({ children }: { children?: ReactNode }) => <th><MathChildren>{children}</MathChildren></th>,
  img: () => null,
};

function LectureChatMarkdown({ content, active = false }: { content: string; active?: boolean }) {
  return <InkStreamMarkdown active={active} className={styles.chatMarkdown} components={markdownComponents} controls={false}
    skipHtml>{content}</InkStreamMarkdown>;
}

function CitationList({ citations }: { citations: LectureChatCitation[] }) {
  const books = new Map<string, LectureChatCitation[]>();
  for (const citation of citations) {
    const group = books.get(citation.revisionId) ?? [];
    group.push(citation);
    books.set(citation.revisionId, group);
  }
  return <div className={styles.chatSources} role="group" aria-label="教材出处">
    {[...books.entries()].map(([revisionId, sources], index) => <CitationBook key={revisionId} citations={sources}
      index={books.size > 1 ? index + 1 : undefined} />)}
  </div>;
}

function CitationBook({ citations, index }: { citations: LectureChatCitation[]; index?: number }) {
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(false);
  const restoreFocusRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearClose = () => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };
  useEffect(() => () => { if (closeTimerRef.current) clearTimeout(closeTimerRef.current); }, []);
  const changeOpen = (next: boolean) => {
    clearClose();
    if (!next) pinnedRef.current = false;
    setOpen(next);
  };
  const hover = (event: PointerEvent) => {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    clearClose();
    setOpen(true);
  };
  const leave = () => {
    clearClose();
    if (!pinnedRef.current) closeTimerRef.current = setTimeout(() => {
      if (!pinnedRef.current) setOpen(false);
    }, 180);
  };
  const pin = () => { pinnedRef.current = true; restoreFocusRef.current = true; clearClose(); };
  return <Popover.Root open={open} onOpenChange={changeOpen}>
    <Popover.Trigger asChild>
      <button type="button" aria-label={`查看教材来源：${citations[0].textbookTitle}`} className={styles.chatSourceButton}
        onPointerEnter={hover} onPointerLeave={leave} onClick={(event) => {
          event.preventDefault();
          if (pinnedRef.current) changeOpen(false);
          else {
            pin(); setOpen(true);
            if (open && event.detail === 0) contentRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
          }
        }}>
        <BookOpen size={15} aria-hidden="true" strokeWidth={1.7} />
        {index ? <span aria-hidden="true" className={styles.chatSourceIndex}>{index}</span> : null}
      </button>
    </Popover.Trigger>
    <Popover.Portal container={open && typeof document !== 'undefined' ? document.fullscreenElement : undefined}>
      <Popover.Content ref={contentRef} aria-label="教材来源" className={styles.chatSourcePopover} side="top" align="end"
        sideOffset={6} collisionPadding={12} onPointerEnter={hover} onPointerLeave={leave}
        onPointerDown={pin} onKeyDown={(event) => { if (event.key !== 'Escape') pin(); event.stopPropagation(); }}
        onKeyUp={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => { if (!pinnedRef.current) event.preventDefault(); }} onCloseAutoFocus={(event) => {
          if (!restoreFocusRef.current) event.preventDefault();
          restoreFocusRef.current = false;
        }}>
        <div className={styles.chatSourceHeader}>
          <h5>{citations[0].textbookTitle}</h5>
          <button type="button" aria-label="关闭教材来源" className={styles.chatSourceClose} onClick={() => changeOpen(false)}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        {citations.map(citation => <section key={citation.id} className={styles.chatSourceSection}>
          <p className={styles.chatSourcePath}>{citation.sectionPath.join(' › ') || '教材原文'}</p>
          <details className={styles.chatCitation}>
            <summary>查看原文 <ChevronDown size={12} aria-hidden="true" /></summary>
            <blockquote><MathChildren>{citation.quote}</MathChildren></blockquote>
          </details>
        </section>)}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
