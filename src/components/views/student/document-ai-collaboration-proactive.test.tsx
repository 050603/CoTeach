import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { Course } from '@/lib/session/types';
import type { PendingDocumentReview } from '@/lib/browser/document-review';
import { emitDocumentReviewCompletion } from '@/lib/browser/document-review-notifications';
import type { PlateDocumentEditor } from '@/components/plate-document-editor';
import type { AiMemberWorkspace } from '@/components/views/student/ai-member-workspace';
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';

const state = vi.hoisted(() => ({ course: undefined as unknown as Course,
  editor: undefined as unknown as ComponentProps<typeof PlateDocumentEditor>,
  member: undefined as unknown as ComponentProps<typeof AiMemberWorkspace>,
  persist: vi.fn(), post: vi.fn(), review: vi.fn(), manual: vi.fn(), pending: [] as PendingDocumentReview[] }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('@/lib/session/store', () => ({
  useCourse: () => state.course, useHydrated: () => true,
  useSession: () => ({ studentId: 'student-1', studentName: '学生', user: { name: '学生' }, saveState: 'saved', persistSubmission: state.persist,
    upsertAiContribution: vi.fn(), addCompanionProcessRecord: vi.fn(), upsertCompanionConfirmation: () => ({ id: 'confirmation-1' }) }),
}));
vi.mock('@/hooks/use-course-presence', () => ({ useCoursePresence: vi.fn() }));
vi.mock('@/components/views/student/use-project-memory', () => {
  const memory = { memories: [], replaceMemories: vi.fn(), refresh: vi.fn(async () => undefined) };
  return { useProjectMemory: () => memory };
});
vi.mock('@/lib/resource-package/course-requirements', () => ({ getCourseStageRequirements: () => undefined }));
vi.mock('@/components/dashboard-shell', () => ({ DashboardTopBar: () => null }));
vi.mock('@/components/classroom/student-classroom-header-status', () => ({ StudentClassroomHeaderStatus: () => null }));
vi.mock('@/components/views/student/collaboration-project-details', () => ({ CollaborationProjectDetails: () => null }));
vi.mock('@/components/views/student/final-artifact-submission', () => ({ FinalArtifactSubmission: () => null }));
vi.mock('@/components/views/student/external-artifact-submission', () => ({ ExternalArtifactSubmission: () => null }));
vi.mock('@/components/views/student/ai-member-workspace', () => ({ AiMemberWorkspace: (props: ComponentProps<typeof AiMemberWorkspace>) => { state.member = props; return null; } }));
vi.mock('@/lib/browser/ai-event-outbox', () => ({ flushAiInteractionEvents: async () => undefined, queueAiInteractionEvent: vi.fn() }));
vi.mock('@/lib/browser/document-review', () => ({
  readPendingDocumentReviews: (scope: string) => state.pending.filter(row => row.scope === scope),
  queueDocumentReview: (body: unknown) => ({ body: JSON.stringify(body), requestId: 'review-1' }),
  acknowledgeDocumentReview: async (_row: unknown, payload: { status?: string }) => payload.status !== 'processing',
}));
vi.mock('@/components/plate-document-editor', async () => {
  const { useImperativeHandle } = await import('react');
  return { PlateDocumentEditor: (props: ComponentProps<typeof PlateDocumentEditor>) => {
    state.editor = props;
    useImperativeHandle(props.ref, () => ({
      getBlockCandidates: () => [{ blockId: 'p1', blockIndex: 0, type: 'p', text: props.value.replace(/<[^>]*>/g, '') }],
      previewAiSuggestion: () => ({ ok: true, presentation: 'inline' }),
      resolveCommentSelection: () => null,
      replaceRange: () => { throw new Error('Unexpected document mutation'); },
      insertAtCursor: () => { throw new Error('Unexpected document mutation'); },
      applyDelegatedWorkPlan: () => { throw new Error('Unexpected document mutation'); },
      resolveAiSuggestion: () => { throw new Error('Unexpected document mutation'); },
      focus: vi.fn(),
    }));
    return <div data-testid="document">{props.value}</div>;
  } };
});
import { DocumentAiCollaboration } from '@/components/views/student/document-ai-collaboration';

const html = '<p>甲地观察记录为十二次，乙地观察记录为六次，比较两个地点应采用相同观察时长。</p>';
const scope = 'course-1:student-1:make:document';
const settle = 20_000 + [...scope].reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) % 10_000, 0);
function fixture(id = 'course-1'): Course {
  return { ...createPblTemplateCourse(id), name: '课堂', status: 'teaching', version: 1,
    stages: [{ key: 'make', label: '项目实践', view: 'project-making', description: '' }], currentStageIndex: 0, groups: [],
    submissions: [{ id: 'document-1', studentId: 'student-1', studentName: '学生', courseId: id, stageKey: 'make', type: 'document', title: '观察记录', content: html, version: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }],
  };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-01-01T00:00:00Z')); vi.spyOn(Math, 'random').mockReturnValue(0);
  state.pending = []; state.course = fixture(); state.post.mockReset(); state.review.mockReset(); state.persist.mockReset(); state.manual.mockReset();
  state.persist.mockImplementation(async (input) => ({ ...input, version: 2 }));
  state.review.mockImplementation(() => new Promise(() => undefined));
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/ai-collaboration/document?')) return Response.json({ messages: [], commentThreads: [], proactiveReviewEnabled: true });
    if (url === '/api/ai-collaboration/document' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)); state.post(body);
      if (body.action === 'proactive-document-comments') { state.review(body); return new Promise<Response>(() => undefined); }
      return state.manual(body) as Promise<Response>;
    }
    throw new Error(`Unexpected request ${url}`);
  }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });
async function tick(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function mount() {
  const view = render(<DocumentAiCollaboration courseId={state.course.id} />);
  await tick(0); expect(screen.getByTestId('document').textContent).toBe(html);
  return view;
}

it.each(['peer save', 'projection', 'same-version refresh'])('reviews unchanged saved text by its original deadline despite %s snapshots every five seconds', async (change) => {
  const view = await mount();
  for (let elapsed = 5_000; elapsed < settle; elapsed += 5_000) {
    await tick(5_000);
    state.course = { ...state.course,
      version: change === 'same-version refresh' ? state.course.version : (state.course.version ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      ...(change === 'projection' ? { uiState: { projectionVersion: elapsed } } : {}),
    };
    view.rerender(<DocumentAiCollaboration courseId="course-1" />);
  }
  await tick(settle % 5_000);
  expect(state.review).toHaveBeenCalledTimes(1);
  expect(state.review).toHaveBeenCalledWith(expect.objectContaining({ courseId: 'course-1', documentHtml: html }));
});

async function askMember() {
  act(() => state.editor.onOpenAiMember?.());
  act(() => state.member.onChangeDraft('请检查当前观察记录。'));
  act(() => state.member.onSubmit());
  await tick(0);
}

it('cancels the queued review while a manual request is busy and starts a fresh wait after it completes', async () => {
  let finish!: (response: Response) => void;
  state.manual.mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
  await mount(); await tick(settle - 1); await askMember();
  expect(state.member.busy).toBe(true);
  await tick(60_000); expect(state.review).not.toHaveBeenCalled();
  await act(async () => { finish(Response.json({ status: 'completed', result: { kind: 'discussion', message: '可以比较相同观察时长内的次数。' } })); });
  expect(state.member.busy).toBe(false);
  await tick(settle - 1); expect(state.review).not.toHaveBeenCalled();
  await tick(1); expect(state.review).toHaveBeenCalledTimes(1);
});

it.each(['suggestion', 'delivery'])('keeps automatic review cancelled while a %s awaits the student’s decision', async (pending) => {
  state.manual.mockResolvedValue(Response.json({ status: 'completed', result: {
    kind: pending === 'suggestion' ? 'edit-suggestion' : 'work-delivery', message: '请先检查这项建议。',
    ...(pending === 'suggestion'
      ? { suggestion: { title: '补充核验说明', reason: '核对观察时长', operation: 'insert', targetText: '', replacement: '补充相同观察时长的比较。' } }
      : { deliverable: { title: '待确认的观察清单', summary: '核验比较条件', content: '记录观察时长。', documentActions: [], sources: [] } }),
  } }));
  await mount(); await tick(settle - 1); await askMember();
  expect(state.member.busy).toBe(false);
  expect(pending === 'suggestion' ? state.member.pendingChange : state.member.pendingDelivery).toBeTruthy();
  await tick(60_000); expect(state.review).not.toHaveBeenCalled();
});

it('restarts the settle period for the student’s own new text after its save is acknowledged', async () => {
  await mount(); await tick(10_000);
  const revised = '<p>最新的独立正文已补充新的观察数据，需要重新等待保存和稳定。</p>';
  act(() => state.editor.onChange(revised));
  await tick(900); expect(state.persist).toHaveBeenCalledTimes(1);
  await tick(settle - 1); expect(state.review).not.toHaveBeenCalled();
  await tick(1); expect(state.review).toHaveBeenCalledWith(expect.objectContaining({ documentHtml: revised }));
});

it('cancels the old course deadline on a course switch', async () => {
  const view = await mount(); await tick(settle - 1);
  state.course = fixture('course-2'); view.rerender(<DocumentAiCollaboration courseId="course-2" />);
  await tick(1); expect(state.review).not.toHaveBeenCalled();
  await tick(30_000); expect(state.review).toHaveBeenCalledTimes(1);
  expect(state.review).toHaveBeenCalledWith(expect.objectContaining({ courseId: 'course-2' }));
});

it.each(['finished', 'different-stage', 'unmount'])('cancels queued review on %s', async (change) => {
  const view = await mount(); await tick(settle - 1);
  if (change === 'unmount') view.unmount();
  else {
    state.course = change === 'finished' ? { ...state.course, status: 'finished' }
      : { ...state.course, stages: [{ key: 'reflection', label: '反思', view: 'reflection', description: '' }] };
    view.rerender(<DocumentAiCollaboration courseId="course-1" />);
  }
  await tick(60_000); expect(state.review).not.toHaveBeenCalled();
});


it('uses an owned completion hint for one read-only receipt query while keeping unrelated hints and fallback polling safe', async () => {
  const pending: PendingDocumentReview = { key: 'review-key', scope, requestId: 'persisted-review', createdAt: Date.now(), body: JSON.stringify({
    requestId: 'persisted-review', action: 'proactive-document-comments', courseId: 'course-1', studentId: 'student-1', stageKey: 'make', workspaceKind: 'document',
    documentHtml: html, paragraphs: [{ candidateId: 'block:p1', blockId: 'p1', blockIndex: 0, targetText: html.replace(/<[^>]*>/g, '') }],
  }) };
  state.pending = [pending];
  const previousFetch = globalThis.fetch; const receipt = vi.fn(async () => Response.json({ requestId: pending.requestId, status: 'processing', retryAfterMs: 5000 }));
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).includes('requestId=persisted-review')
    ? receipt() : previousFetch(input, init)));
  const view = await mount(); await tick(1000); expect(receipt).toHaveBeenCalledOnce();
  const hint = { source: 'ai-interaction-event', scope: 'student', studentId: 'student-1', requestId: pending.requestId };
  await act(async () => {
    emitDocumentReviewCompletion('other-course', hint);
    emitDocumentReviewCompletion('course-1', { ...hint, studentId: 'other-student' });
    emitDocumentReviewCompletion('course-1', { ...hint, requestId: 'old-request' });
  });
  await tick(1000); expect(receipt).toHaveBeenCalledOnce();
  await act(async () => { emitDocumentReviewCompletion('course-1', hint); emitDocumentReviewCompletion('course-1', hint); });
  await tick(0); await tick(1000); expect(receipt).toHaveBeenCalledTimes(2);
  expect(state.post).not.toHaveBeenCalled(); expect(state.pending).toEqual([pending]);
  await tick(7500); await tick(1000); expect(receipt).toHaveBeenCalledTimes(3);
  receipt.mockResolvedValueOnce(Response.json({ error: 'REQUEST_NOT_FOUND' }, { status: 404 }));
  await act(async () => { emitDocumentReviewCompletion('course-1', hint); });
  await tick(0); await tick(1000); expect(receipt).toHaveBeenCalledTimes(4);
  expect(state.post).not.toHaveBeenCalled(); expect(state.pending).toEqual([pending]);
  view.unmount();
});

it.each(['running', 'queued'])('continues read-only polling after recoverable failure diagnostics in phase %s', async phase => {
  const pending: PendingDocumentReview = { key: 'review-key', scope, requestId: 'persisted-review', createdAt: Date.now(), body: JSON.stringify({
    requestId: 'persisted-review', action: 'proactive-document-comments', courseId: 'course-1', studentId: 'student-1', stageKey: 'make', workspaceKind: 'document',
    documentHtml: html, paragraphs: [{ candidateId: 'block:p1', blockId: 'p1', blockIndex: 0, targetText: html.replace(/<[^>]*>/g, '') }],
  }) };
  state.pending = [pending];
  const previousFetch = globalThis.fetch;
  const receipt = vi.fn(async () => Response.json({ requestId: pending.requestId, status: 'processing', phase,
    retryable: false, error: 'AI_RESPONSE_INVALID_STRUCTURE', retryAfterMs: 5000 }));
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).includes('requestId=persisted-review')
    ? receipt() : previousFetch(input, init)));
  const view = await mount(); await tick(1000); expect(receipt).toHaveBeenCalledOnce();
  await tick(5000); await tick(1000); expect(receipt).toHaveBeenCalledTimes(2);
  expect(state.post).not.toHaveBeenCalled(); expect(state.pending).toEqual([pending]);
  expect(screen.queryByText('自动审阅暂未完成，原请求和文档已保留。')).toBeNull();
  view.unmount();
});
