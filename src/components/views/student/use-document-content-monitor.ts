'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { applyDocumentPasteUndo } from '@/lib/browser/document-paste-undo';
import type { PlateDocumentPaste } from '@/components/plate-document-editor';
import { boundedFetch } from '@/lib/browser/bounded-fetch';
import { DocumentPasteCandidates, documentHtmlText } from '@/lib/browser/document-paste-candidates';
import {
  CONTENT_MONITOR_MAX_TEXT,
  type ContentMonitorCheckInput,
  type ContentMonitorEvent,
  type ContentMonitorReceipt,
  type ContentMonitorSource,
} from '@/lib/project-practice/content-monitor-contract';
import { clientUUID } from '@/lib/uuid';

const ENDPOINT = '/api/project-practice/content-monitor';
const STORAGE_PREFIX = 'openpbl:document-content-monitor:';
const STUDENT_HEADERS = { 'X-OpenPBL-Role': 'student' };
type PendingCheck = { requestId: string; input?: ContentMonitorCheckInput; posts: number; startedAt: number };
export type DocumentPasteUndoReceipt = { submissionId: string; version: number; content: string };
type PrepareUndo = () => Promise<DocumentPasteUndoReceipt>;
type ApplySavedUndo = (saved: DocumentPasteUndoReceipt, before: DocumentPasteUndoReceipt) => void;
type Runtime = {
  scope: string;
  observe: (paste: PlateDocumentPaste) => void;
  undo: (event: ContentMonitorEvent, prepare: PrepareUndo, applySaved: ApplySavedUndo) => Promise<void>;
  explain: (id: string, source: ContentMonitorSource, explanation: string) => Promise<void>;
};

function readIds(key: string): string[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(stored) ? stored.filter((value): value is string => typeof value === 'string').slice(-200) : [];
  } catch { return []; }
}

function writeIds(key: string, ids: Iterable<string>): void {
  try {
    const values = [...ids].slice(-200);
    if (values.length) sessionStorage.setItem(key, JSON.stringify(values));
    else sessionStorage.removeItem(key);
  } catch { /* The server remains authoritative if browser storage is unavailable. */ }
}

// Keep just the visible prompt until the server confirms a choice. The original
// document and rich-text undo data stay out of this refresh marker.
function cachePrompt(scope: string, event: ContentMonitorEvent | null) {
  try {
    const key = STORAGE_PREFIX + scope + ':prompt';
    if (!event?.requiresDecision) { sessionStorage.removeItem(key); return; }
    const { id, studentId, createdAt, excerpt, reason, requirementQuote, requestId, pastedCharacters } = event;
    sessionStorage.setItem(key, JSON.stringify({ id, studentId, createdAt, excerpt, reason, requirementQuote, requestId, pastedCharacters }));
  } catch { /* The student's private server queue also survives a reload. */ }
}

function cachedPrompt(scope: string, studentId: string): ContentMonitorEvent | undefined {
  try {
    const item = JSON.parse(sessionStorage.getItem(STORAGE_PREFIX + scope + ':prompt') || 'null');
    if (item?.studentId === studentId && ['id', 'excerpt', 'reason', 'requirementQuote', 'requestId'].every(k => typeof item[k] === 'string')) {
      return { ...item, studentName: '', status: 'pending', history: [], contentState: 'unknown', requiresDecision: true };
    }
  } catch { /* Invalid or unavailable local data is restored from the server. */ }
}

const contentDigest = (content: string) => bytesToHex(sha256(content));

export function useDocumentContentMonitor(input: {
  courseId: string;
  studentId: string;
  enabled: boolean;
  documentHtml: string;
}) {
  const { courseId, studentId, enabled, documentHtml } = input;
  const scope = `${courseId}:${studentId}`;
  const documentRef = useRef('');
  documentRef.current = documentHtml;
  const runtimeRef = useRef<Runtime | null>(null);
  const [reminders, setReminders] = useState<{ scope: string; events: ContentMonitorEvent[] }>({ scope: '', events: [] });
  const [notice, setNotice] = useState<{ scope: string; text: string } | null>(null);

  useEffect(() => {
    const pendingKey = `${STORAGE_PREFIX}${scope}:pending`;
    // The editor also starts disabled while its saved document is loading.
    if (!enabled || !courseId || !studentId) return;
    const controller = new AbortController();
    const candidates = new DocumentPasteCandidates();
    const resolved = new Set<string>();
    const knownPrivate = new Set<string>();
    // A lost withdrawal ACK may mean that the server already changed the
    // draft. Keep the original request and predicted result for a safe retry.
    let pendingUndo: { id: string; before: DocumentPasteUndoReceipt; after: string } | undefined;
    const checks = new Map<string, PendingCheck>(readIds(pendingKey).map(requestId => [requestId, { requestId, posts: 2, startedAt: Date.now() }]));
    const scheduled = new Set<ReturnType<typeof setTimeout>>();
    let draining = false;
    let readingEvents = false;
    let lastEventRead = 0;
    const restored = cachedPrompt(scope, studentId);
    if (restored) knownPrivate.add(restored.id);
    const isCurrent = () => !controller.signal.aborted;
    queueMicrotask(() => {
      if (!isCurrent()) return;
      setReminders({ scope, events: restored ? [restored] : [] });
      setNotice(null);
    });
    const savePending = () => writeIds(pendingKey, checks.keys());
    const finish = (id: string) => {
      if (!isCurrent()) return;
      resolved.add(id);
      knownPrivate.delete(id);
      if (pendingUndo?.id === id) pendingUndo = undefined;
      cachePrompt(scope, null);
      setReminders(previous => previous.scope === scope ? { scope, events: previous.events.filter(item => item.id !== id) } : previous);
    };
    const receive = (events: ContentMonitorEvent[], privateAtRead?: Set<string>) => {
      if (!isCurrent()) return;
      const owned = events.filter(event => event.studentId === studentId && !resolved.has(event.id));
      // Published legacy observations cannot reconstruct a complete native paste.
      // Only a private, unresolved choice can block the editor.
      const eligible = owned.filter(event => event.requiresDecision && event.status === 'pending' && !event.acknowledgedAt);
      const updates = new Map(owned.map(event => [event.id, event]));
      for (const item of eligible) if (item.requiresDecision) knownPrivate.add(item.id);
      const retired = new Set<string>();
      // A paginated teacher history or one check receipt can't remove another
      // dialog. Only a complete personal pending list can resolve it remotely.
      for (const id of privateAtRead ?? []) {
        if (!updates.get(id)?.requiresDecision && id !== pendingUndo?.id) {
          retired.add(id);
          knownPrivate.delete(id);
        }
      }
      setReminders(previous => {
        if (!isCurrent()) return previous;
        const current = previous.scope === scope ? previous.events : [];
        const retained = current.flatMap(event => {
          if (retired.has(event.id) || resolved.has(event.id)) return [];
          const latest = updates.get(event.id);
          if (!latest) return [event];
          return latest.requiresDecision && latest.status === 'pending' && !latest.acknowledgedAt ? [latest] : [];
        });
        const known = new Set(retained.map(event => event.id));
        return { scope, events: [...retained, ...eligible.filter(event => !known.has(event.id) && !resolved.has(event.id))] };
      });
    };
    const readEvents = async () => {
      if (readingEvents || !isCurrent()) return;
      readingEvents = true;
      lastEventRead = Date.now();
      const privateAtRead = new Set(knownPrivate);
      try {
        const query = new URLSearchParams({ courseId });
        const response = await boundedFetch(`${ENDPOINT}/events?${query}`, { cache: 'no-store', headers: STUDENT_HEADERS, signal: controller.signal });
        if (response.ok) {
          const payload = await response.json() as { events?: ContentMonitorEvent[]; privateEventsComplete?: boolean };
          receive(payload.events ?? [], payload.privateEventsComplete ? privateAtRead : undefined);
        }
      } catch { /* Recover on the next read or when the browser reconnects. */ }
      finally { readingEvents = false; }
    };
    const drain = async () => {
      if (draining || !isCurrent()) return;
      draining = true;
      try {
        for (const check of [...checks.values()].slice(0, 2)) {
          if (!isCurrent()) break;
          if (Date.now() - check.startedAt > 180_000) {
            checks.delete(check.requestId); savePending();
            setNotice({ scope, text: '部分粘贴检查暂未完成，不影响编辑、保存或提交。' });
            continue;
          }
          // Give the next two checks a turn even if these receipts remain pending.
          checks.delete(check.requestId);
          checks.set(check.requestId, check);
          const post = check.input && check.posts < 2;
          try {
            const query = new URLSearchParams({ courseId, requestId: check.requestId });
            const response = post
              ? await boundedFetch(`${ENDPOINT}/checks`, {
                method: 'POST', headers: { ...STUDENT_HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify(check.input), signal: controller.signal,
              })
              : await boundedFetch(`${ENDPOINT}/checks?${query}`, { cache: 'no-store', headers: STUDENT_HEADERS, signal: controller.signal });
            if (!isCurrent()) break;
            if (!response.ok) {
              if (response.status === 429) continue;
              // Both submission responses may have been lost before delivery.
              // A missing receipt allows the same in-memory input and ID to be retried.
              if (!post && response.status === 404 && check.input) { check.posts = 0; continue; }
              if (response.status >= 400 && response.status < 500) {
                checks.delete(check.requestId); savePending();
                setNotice({ scope, text: '部分粘贴检查未完成，不影响编辑、保存或提交。' });
                continue;
              }
              throw new Error('检查暂未完成');
            }
            const receipt = await response.json() as ContentMonitorReceipt;
            if (!isCurrent()) break;
            if (receipt.requestId !== check.requestId
              || !['pending', 'clear', 'flagged', 'incomplete', 'cancelled'].includes(receipt.status)) {
              throw new Error('检查回执无效');
            }
            check.input = undefined; // Release paste text as soon as the server accepts it.
            if (receipt.status !== 'pending') {
              checks.delete(check.requestId); savePending();
              if (receipt.status === 'incomplete') setNotice({ scope, text: '部分粘贴检查未完成，不影响编辑、保存或提交。' });
            }
            if (receipt.event) receive([receipt.event]);
          } catch {
            if (post) check.posts += 1;
          }
        }
      } finally { draining = false; }
    };
    runtimeRef.current = {
      scope,
      observe(paste) {
        if (!isCurrent()) return;
        if (paste.text.length > CONTENT_MONITOR_MAX_TEXT) {
          setNotice({ scope, text: '本次粘贴过长，未完成检测；不影响编辑、保存或提交。' });
          return;
        }
        const batches = candidates.add(paste);
        if (!batches.length) return;
        // Let Plate finish its own paste and React update the current document.
        const timer = setTimeout(() => {
          scheduled.delete(timer);
          if (!isCurrent()) return;
          for (const batch of batches) {
            const fragments = batch.map(({ text, beforeText, blockId }) => ({ text, beforeText, ...(blockId ? { blockId } : {}) }));
            const undo = batch.flatMap(fragment => fragment.undo ? [fragment.undo] : []);
            const requestId = clientUUID();
            const documentText = paste.documentText ?? documentHtmlText(documentRef.current);
            const anchor = paste.text.split(/\r?\n/).map(line => line.trim()).find(line => line.length >= 16)?.slice(0, 80) ?? paste.text.slice(0, 80);
            const pastedAt = anchor ? documentText.indexOf(anchor) : -1;
            const contextStart = pastedAt > 4_000 ? pastedAt - 2_000 : 0;
            checks.set(requestId, {
              requestId, posts: 0, startedAt: Date.now(),
              input: { courseId, requestId, fragments, ...(undo.length === batch.length ? { undo } : {}), documentText: documentText.slice(contextStart, contextStart + CONTENT_MONITOR_MAX_TEXT) },
            });
          }
          savePending(); void drain();
        }, 0);
        scheduled.add(timer);
      },
      async explain(id, source, explanation) {
        const response = await boundedFetch(`${ENDPOINT}/events/${encodeURIComponent(id)}`, {
          method: 'PATCH', headers: { ...STUDENT_HEADERS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ courseId, action: 'explain', source, explanation }), signal: controller.signal,
        });
        if (!response.ok) throw new Error('来源说明暂未保存，请重试。');
        const { event } = await response.json() as { event?: ContentMonitorEvent };
        if (event?.id !== id || event.studentId !== studentId || !event.acknowledgedAt
          || event.studentSource !== source || event.studentExplanation !== explanation || event.requiresDecision) {
          throw new Error('来源说明尚未确认保存，请重试。');
        }
        finish(id);
      },
      async undo(event, prepare, applySaved) {
        if (pendingUndo?.id !== event.id) {
          let operations = event.undo;
          if (!operations?.length && event.requestId) {
            const query = new URLSearchParams({ courseId, requestId: event.requestId });
            const response = await boundedFetch(`${ENDPOINT}/checks?${query}`, { cache: 'no-store', headers: STUDENT_HEADERS, signal: controller.signal });
            if (!response.ok) throw new Error('暂时无法读取粘贴记录，请重试。');
            const receipt = await response.json() as ContentMonitorReceipt;
            if (receipt.event?.id === event.id && receipt.event.studentId === studentId) operations = receipt.event.undo;
          }
          if (!operations?.length) throw new Error('这条记录缺少原始粘贴位置。请说明来源后继续，文稿会保留。');
          const before = await prepare();
          if (!isCurrent()) return;
          const after = applyDocumentPasteUndo(before.content, operations);
          if (after === null) throw new Error('粘贴位置已发生变化，无法安全撤销。你可以说明来源并保留当前文稿。');
          pendingUndo = { id: event.id, before, after };
        }
        const { before, after } = pendingUndo;
        const response = await boundedFetch(`${ENDPOINT}/events/${encodeURIComponent(event.id)}`, {
          method: 'PATCH', headers: { ...STUDENT_HEADERS, 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ courseId, action: 'withdraw', submissionId: before.submissionId, version: before.version, contentHash: contentDigest(before.content) }),
        });
        if (!response.ok) {
          if (response.status === 409) { pendingUndo = undefined; void readEvents(); }
          throw new Error(response.status === 409 ? '文稿或提醒已在其他窗口更新，请刷新后重试。' : '撤销尚未确认，请重试。');
        }
        const saved = await response.json();
        if (!saved.withdrawn || saved.eventId !== event.id || saved.submissionId !== before.submissionId
          || !Number.isSafeInteger(saved.version) || saved.version < before.version || saved.contentHash !== contentDigest(after)) {
          throw new Error('撤销回执与文稿不一致，请刷新核对。');
        }
        if (!isCurrent()) return;
        applySaved({ content: after, version: saved.version, submissionId: saved.submissionId }, before);
        candidates.forgetRemovedAfterUndo(documentHtmlText(after));
        finish(event.id);
      },
    };
    const tick = () => { void drain(); if (Date.now() - lastEventRead >= 20_000) void readEvents(); };
    const reconnect = () => { void drain(); void readEvents(); };
    const timer = setInterval(tick, 2_000);
    window.addEventListener('online', reconnect);
    window.addEventListener('focus', reconnect);
    void readEvents(); void drain();
    return () => {
      controller.abort(); clearInterval(timer); scheduled.forEach(clearTimeout);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('focus', reconnect);
      if (runtimeRef.current?.scope === scope) runtimeRef.current = null;
    };
  }, [courseId, studentId, enabled, scope]);

  const event = enabled && reminders.scope === scope && runtimeRef.current?.scope === scope
    ? reminders.events[0] ?? null : null;
  useEffect(() => {
    if (enabled && reminders.scope === scope && runtimeRef.current?.scope === scope) cachePrompt(scope, event);
  }, [enabled, event, scope, reminders.scope]);
  const onPaste = useCallback((paste: PlateDocumentPaste) => {
    if (enabled && runtimeRef.current?.scope === scope) runtimeRef.current.observe(paste);
  }, [enabled, scope]);
  const undo = useCallback(async (prepare: PrepareUndo, applySaved: ApplySavedUndo) => {
    if (!event || runtimeRef.current?.scope !== scope) throw new Error('课堂已切换，请刷新核对。');
    await runtimeRef.current.undo(event, prepare, applySaved);
  }, [event, scope]);
  const explain = useCallback(async (source: ContentMonitorSource, explanation: string) => {
    if (!event || runtimeRef.current?.scope !== scope) return;
    await runtimeRef.current.explain(event.id, source, explanation);
  }, [event, scope]);
  return { event, onPaste, undo, explain, notice: enabled && notice?.scope === scope ? notice.text : null };
}
