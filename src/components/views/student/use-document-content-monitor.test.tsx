import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { captureDocumentPasteUndo } from '@/lib/browser/document-paste-undo';
import { boundedFetch } from '@/lib/browser/bounded-fetch';
import type { ContentMonitorEvent } from '@/lib/project-practice/content-monitor-contract';
import { useDocumentContentMonitor } from './use-document-content-monitor';

vi.mock('@/lib/browser/bounded-fetch', () => ({ boundedFetch: vi.fn() }));
const fetchMock = vi.mocked(boundedFetch);
const text = '这是学生粘贴的完整项目核心方案与分析。'.repeat(30);
const base = { courseId: 'course-a', studentId: 'student-a', enabled: true, documentHtml: `<p>${text}</p>` };
const reminder = (id = 'event-a'): ContentMonitorEvent => ({
  id, requestId: id, requiresDecision: true, studentId: 'student-a', studentName: '同学', createdAt: '2026-10-25T00:00:00.000Z',
  pastedCharacters: text.length, excerpt: text.slice(0, 50), requirementQuote: '请比较方案并提出结论。',
  reason: '粘贴内容包含完整分析。', status: 'pending', contentState: 'unknown', history: [],
});
const response = (value: unknown) => Response.json(value);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => { vi.useFakeTimers(); sessionStorage.clear(); fetchMock.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
async function tick(ms = 0) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }

describe('student paste monitoring lifecycle', () => {
  it('does no work when disabled and ordinary document changes never submit checks', async () => {
    fetchMock.mockResolvedValue(response({ events: [] }));
    const view = renderHook(props => useDocumentContentMonitor(props), { initialProps: { ...base, enabled: false } });
    act(() => view.result.current.onPaste({ text, beforeText: '' }));
    view.rerender({ ...base, enabled: false, documentHtml: `<p>编辑${text}</p>` });
    await tick(); expect(fetchMock).not.toHaveBeenCalled();
    view.rerender({ ...base, enabled: true }); await tick();
    view.rerender({ ...base, enabled: true, documentHtml: `<p>AI 插入${text}</p>` }); await tick();
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method)).toBe(true);
  });

  it('posts the native paste once and leaves the displayed reminder unresolved', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body as string);
        return response({ requestId: body.requestId, status: 'flagged', event: reminder() });
      }
      if (String(url).includes('/events?')) return response({ events: [] });
      return response({ event: { ...reminder(), requiresDecision: undefined, acknowledgedAt: '2026-10-25T00:00:01.000Z' } });
    });
    const view = renderHook(props => useDocumentContentMonitor(props), { initialProps: { ...base, documentHtml: '<p>原文</p>' } });
    await tick();
    act(() => view.result.current.onPaste({ text, beforeText: '原文', blockId: 'block-a' }));
    view.rerender(base); await tick();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(post[1]!.body as string)).toMatchObject({ courseId: 'course-a', documentText: `${text}\n`, fragments: [{ text, beforeText: '原文', blockId: 'block-a' }] });
    expect(view.result.current.event?.id).toBe('event-a');
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(0);
    act(() => view.result.current.onPaste({ text, beforeText: '' })); await tick();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('retries an ambiguous post with the same request identifier', async () => {
    let posts = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return response({ events: [] });
      if (++posts === 1) throw new TypeError('offline');
      const body = JSON.parse(init.body as string);
      return response({ requestId: body.requestId, status: 'clear' });
    });
    const view = renderHook(() => useDocumentContentMonitor(base)); await tick();
    act(() => view.result.current.onPaste({ text, beforeText: '' })); await tick(); await tick(2_000);
    const payloads = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init!.body as string));
    expect(payloads).toHaveLength(2); expect(payloads[0].requestId).toBe(payloads[1].requestId);
    expect(view.result.current.event).toBeNull();
  });

  it('recovers an accepted check after the editor reloads and uses the student identity for its reminder and explanation', async () => {
    const key = 'openpbl:document-content-monitor:course-a:student-a:pending';
    sessionStorage.setItem(key, JSON.stringify(['accepted']));
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).includes('/checks?')) return response({ requestId: 'accepted', status: 'flagged', event: reminder() });
      if (init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string);
        return response({ event: { ...reminder(), requiresDecision: undefined, acknowledgedAt: '2026-10-25', studentSource: body.source, studentExplanation: body.explanation } });
      }
      return response({ events: [] });
    });
    const view = renderHook(props => useDocumentContentMonitor(props), { initialProps: { ...base, enabled: false } });
    await tick();
    expect(fetchMock).not.toHaveBeenCalled();
    view.rerender(base); await tick();
    expect(view.result.current.event?.id).toBe('event-a');
    await act(async () => view.result.current.explain('own-draft', '来自我的草稿'));
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(fetchMock.mock.calls.every(([, init]) => new Headers(init?.headers).get('X-OpenPBL-Role') === 'student')).toBe(true);
  });

  it('submits a new paste while earlier receipts are still pending', async () => {
    sessionStorage.setItem('openpbl:document-content-monitor:course-a:student-a:pending', JSON.stringify(['first', 'second']));
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') return response({ requestId: JSON.parse(init.body as string).requestId, status: 'clear' });
      if (String(url).includes('/checks?')) return response({ requestId: new URL(String(url), 'http://localhost').searchParams.get('requestId'), status: 'pending' });
      return response({ events: [] });
    });
    const view = renderHook(() => useDocumentContentMonitor(base)); await tick();
    act(() => view.result.current.onPaste({ text, beforeText: '' })); await tick(2_000);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST' && new Headers(init.headers).get('X-OpenPBL-Role') === 'student')).toBe(true);
  });

  it('resumes the same submission after queue congestion and lost submission responses', async () => {
    let posts = 0;
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method !== 'POST') return String(url).includes('/checks?') ? new Response(null, { status: 404 }) : response({ events: [] });
      posts++;
      if (posts <= 2) return new Response(null, { status: 429 });
      if (posts <= 4) throw new Error('offline');
      return response({ requestId: JSON.parse(init.body as string).requestId, status: 'clear' });
    });
    const view = renderHook(() => useDocumentContentMonitor(base)); await tick();
    act(() => view.result.current.onPaste({ text, beforeText: '' })); await tick(14_000);
    const submissions = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => init?.body);
    expect(submissions).toHaveLength(5);
    expect(new Set(submissions).size).toBe(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/checks?'))).toHaveLength(1);
    expect(sessionStorage.getItem('openpbl:document-content-monitor:course-a:student-a:pending')).toBeNull();
  });

  it('keeps an unresolved personal reminder open after an unattended refresh', async () => {
    const events = [reminder(), { ...reminder('other-student'), studentId: 'student-b' }, { ...reminder('already-read'), acknowledgedAt: '2026-10-25' }, { ...reminder('removed'), excerpt: '已删除片段', contentState: 'removed' }, { ...reminder('dismissed'), status: 'dismissed' }];
    fetchMock.mockImplementation(async (_url, init) => response(init?.method ? {} : { events }));
    const first = renderHook(() => useDocumentContentMonitor(base)); await tick();
    expect(first.result.current.event?.id).toBe('event-a'); first.unmount();
    const second = renderHook(() => useDocumentContentMonitor(base)); await tick();
    expect(second.result.current.event?.id).toBe('event-a');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('fences late responses after a classroom change or teacher disable', async () => {
    const read = deferred<Response>();
    fetchMock.mockImplementation(async url => String(url).includes('course-a') ? read.promise : response({ events: [] }));
    const view = renderHook(props => useDocumentContentMonitor(props), { initialProps: base });
    view.rerender({ ...base, courseId: 'course-b' }); await tick();
    await act(async () => read.resolve(response({ events: [reminder()] })));
    expect(view.result.current.event).toBeNull();
    act(() => view.result.current.onPaste({ text, beforeText: '' }));
    view.rerender({ ...base, courseId: 'course-b', enabled: false }); await tick();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('saves optional explanations separately and retains the reminder when saving fails', async () => {
    let fail = true;
    fetchMock.mockImplementation(async (_url, init) => {
      if (!init?.method) return response({ events: [reminder()] });
      const body = JSON.parse(init.body as string);
      if (body.action === 'explain' && fail) return new Response(null, { status: 503 });
      return response({ event: { ...reminder(), requiresDecision: undefined, acknowledgedAt: '2026-10-25T00:00:01.000Z', studentSource: body.source, studentExplanation: body.explanation } });
    });
    const view = renderHook(() => useDocumentContentMonitor(base)); await tick();
    await expect(view.result.current.explain('own-draft', '这是我之前写的草稿。')).rejects.toThrow('暂未保存');
    expect(view.result.current.event).not.toBeNull(); fail = false;
    await act(async () => view.result.current.explain('own-draft', '这是我之前写的草稿。'));
    expect(view.result.current.event).toBeNull();
  });

  it('does not accept an HTTP success with a wrong explanation receipt', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      if (!init?.method) return response({ events: [reminder()] });
      return response({ event: { ...reminder(), requiresDecision: undefined, acknowledgedAt: '2026-10-25T00:00:01.000Z' } });
    });
    const view = renderHook(() => useDocumentContentMonitor(base)); await tick();
    await expect(view.result.current.explain('quotation', '这段话来自已注明的资料。')).rejects.toThrow('尚未确认保存');
    expect(view.result.current.event?.id).toBe('event-a');
  });

  it('restores a private choice even when the draft is still loading, then reconciles a choice made elsewhere', async () => {
    const events = [{ ...reminder(), requiresDecision: true as const, requestId: 'first' }];
    let remote = events;
    fetchMock.mockImplementation(async () => response({ events: remote, privateEventsComplete: true }));
    const first = renderHook(() => useDocumentContentMonitor({ ...base, documentHtml: '' }));
    await tick();
    expect(first.result.current.event?.id).toBe('event-a');
    first.unmount();
    const second = renderHook(() => useDocumentContentMonitor({ ...base, documentHtml: '' }));
    await tick();
    expect(second.result.current.event?.id).toBe('event-a');
    remote = [];
    await tick(20_000);
    expect(second.result.current.event).toBeNull();
  });

  it('keeps the displayed choice during an offline reload and resolves it only after a successful response', async () => {
    const item = { ...reminder(), requestId: 'stored', requiresDecision: true };
    fetchMock.mockImplementation(async () => response({ events: [item], privateEventsComplete: true }));
    const first = renderHook(() => useDocumentContentMonitor(base));
    await tick();
    first.unmount();
    fetchMock.mockRejectedValue(new Error('offline'));
    const second = renderHook(() => useDocumentContentMonitor({ ...base, documentHtml: '' }));
    await tick();
    expect(second.result.current.event?.id).toBe(item.id);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    await expect(second.result.current.explain('own-draft', '')).rejects.toThrow();
    expect(second.result.current.event?.id).toBe(item.id);
    fetchMock.mockResolvedValue(response({ event: { ...reminder(), requiresDecision: undefined, acknowledgedAt: 'now', studentSource: 'own-draft', studentExplanation: '' } }));
    await act(() => second.result.current.explain('own-draft', ''));
    expect(second.result.current.event).toBeNull();
    expect(sessionStorage.getItem('openpbl:document-content-monitor:course-a:student-a:prompt')).toBeNull();
  });

  it('restores only after the matching durable withdrawal and retries a lost ACK without another edit', async () => {
    const after = '<p>我的原文</p>';
    const before = after + base.documentHtml;
    const undo = [captureDocumentPasteUndo(after, before)!];
    const item = { ...reminder(), requiresDecision: true, requestId: 'accepted', undo };
    let attempts = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method !== 'PATCH') return response({ events: attempts ? [] : [item], privateEventsComplete: true });
      expect(JSON.parse(String(init.body))).toMatchObject({ action: 'withdraw', submissionId: 'work', version: 4,
        contentHash: createHash('sha256').update(before).digest('hex') });
      if (++attempts === 1) throw new Error('offline');
      return response({ withdrawn: true, eventId: item.id, submissionId: 'work', version: 5,
        contentHash: createHash('sha256').update(after).digest('hex') });
    });
    const first = renderHook(() => useDocumentContentMonitor({ ...base, documentHtml: before }));
    await tick();
    const prepare = vi.fn().mockResolvedValue({ submissionId: 'work', version: 4, content: before });
    const apply = vi.fn();
    await expect(first.result.current.undo(prepare, apply)).rejects.toThrow();
    await tick(20_000);
    expect(first.result.current.event?.id).toBe(item.id);
    expect(apply).not.toHaveBeenCalled();
    await act(() => first.result.current.undo(prepare, apply));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ submissionId: 'work', version: 5, content: after }, { submissionId: 'work', version: 4, content: before });
    expect(first.result.current.event).toBeNull();
  });

  it('submits the applied Plate snapshot even when the outer HTML still contains the old draft', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return response({ events: [] });
      return response({ requestId: JSON.parse(init.body as string).requestId, status: 'clear' });
    });
    const view = renderHook(() => useDocumentContentMonitor({ ...base, documentHtml: '<p>旧草稿</p>' })); await tick();
    const documentText = `旧草稿\n${text}`;
    act(() => view.result.current.onPaste({ text, beforeText: '旧草稿', documentText })); await tick();
    const submitted = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(submitted[1]!.body as string).documentText).toBe(documentText);
  });

  it('keeps existing core answers as context only when pasting mixed old and new content', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return response({ events: [] });
      return response({ requestId: JSON.parse(init.body as string).requestId, status: 'clear' });
    });
    const existingCore = '已有的核心结论'.repeat(80), background = '新增背景资料'.repeat(50);
    const documentText = `${existingCore}\n${background}`;
    const view = renderHook(() => useDocumentContentMonitor({ ...base, documentHtml: `<p>${existingCore}</p>` })); await tick();
    act(() => view.result.current.onPaste({ text: documentText, beforeText: existingCore, documentText })); await tick();
    const request = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    const body = JSON.parse(request[1]!.body as string);
    expect(body.fragments.map((fragment: { text: string }) => fragment.text)).toEqual([background]);
    expect(body.documentText).toBe(documentText);
  });

  it('does not reopen historical observations which have no reversible paste', async () => {
    fetchMock.mockResolvedValue(response({ events: [{ ...reminder(), requiresDecision: undefined }] }));
    const view = renderHook(() => useDocumentContentMonitor(base));
    await tick();
    expect(view.result.current.event).toBeNull();
  });
});
