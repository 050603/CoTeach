import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { Course } from '@/lib/session/types';
import type { PlateDocumentEditor } from '@/components/plate-document-editor';
import type { AiMemberWorkspace } from './ai-member-workspace';
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';

const state = vi.hoisted(() => ({
  course: undefined as unknown as Course,
  editor: undefined as unknown as ComponentProps<typeof PlateDocumentEditor>,
  member: undefined as unknown as ComponentProps<typeof AiMemberWorkspace>,
  post: vi.fn<(requestId: string) => Promise<Response>>(),
  receipt: vi.fn<(requestId: string) => Promise<Response>>(),
  history: vi.fn<() => Promise<Response>>(),
  persist: vi.fn(), apply: vi.fn(), preview: vi.fn(), resolve: vi.fn(), blocks: vi.fn(), relocate: vi.fn(), commentSelection: vi.fn(), rebase: vi.fn(), reviewBase: vi.fn(),
  confirm: vi.fn(), decision: vi.fn(), audit: vi.fn(),
}));
const beforeHtml = '<p>周一记录了 3.5 升，周二记录了 8 升。</p>';
const afterHtml = '<table><tr><td>周一</td><td>3.5 升</td></tr><tr><td>周二</td><td>8 升</td></tr></table>';
const scope = 'course-1:student-1:make:document';
const request = '请把文档中的现有记录整理成表格，保留原始数据。';
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('@/lib/session/store', () => ({
  useCourse: () => state.course, useHydrated: () => true,
  useSession: () => ({ studentId: 'student-1', studentName: '学生', user: { name: '学生' }, saveState: 'saved',
    submissionSaveConflicts: [], persistSubmission: state.persist,
    upsertAiContribution: vi.fn(), addCompanionProcessRecord: vi.fn(),
    upsertCompanionConfirmation: () => ({ id: 'confirmation-1' }),
    resolveCompanionConfirmation: state.confirm, recordStudentAiDecision: state.decision,
  }),
}));
vi.mock('@/hooks/use-course-presence', () => ({ useCoursePresence: vi.fn() }));
vi.mock('./use-project-memory', () => {
  const memory = { memories: [], replaceMemories: vi.fn(), refresh: vi.fn(async () => undefined) };
  return { useProjectMemory: () => memory };
});
vi.mock('@/lib/resource-package/course-requirements', () => ({ getCourseStageRequirements: () => undefined }));
vi.mock('@/components/dashboard-shell', () => ({ DashboardTopBar: () => null }));
vi.mock('@/components/classroom/student-classroom-header-status', () => ({ StudentClassroomHeaderStatus: () => null }));
vi.mock('./collaboration-project-details', () => ({ CollaborationProjectDetails: () => null }));
vi.mock('./final-artifact-submission', () => ({ FinalArtifactSubmission: () => null }));
vi.mock('./external-artifact-submission', () => ({ ExternalArtifactSubmission: () => null }));
vi.mock('@/lib/browser/ai-event-outbox', () => ({ flushAiInteractionEvents: async () => undefined, queueAiInteractionEvent: state.audit }));
vi.mock('./ai-member-workspace', () => ({ AiMemberWorkspace: (props: ComponentProps<typeof AiMemberWorkspace>) => {
  state.member = props;
  return null;
} }));
vi.mock('@/components/plate-document-editor', async () => {
  const { useImperativeHandle } = await import('react');
  return { PlateDocumentEditor: (props: ComponentProps<typeof PlateDocumentEditor>) => {
    state.editor = props;
    useImperativeHandle(props.ref, () => ({
      getBlockCandidates: state.blocks, rebaseDocumentSelection: state.relocate, rebaseDocumentActions: state.rebase, getReviewBaseHtml: state.reviewBase, resolveCommentSelection: state.commentSelection,
      replaceRange: vi.fn(), insertAtCursor: vi.fn(),
      applyDelegatedWorkPlan: state.apply, previewDelegatedWorkPlan: state.preview, previewAiSuggestion: state.preview, resolveAiSuggestion: state.resolve,
      focus: vi.fn(),
    }));
    return <>
      <div data-testid="document">{props.value}</div>
      {props.appliedAiEdit && <button onClick={props.appliedAiEdit.onUndo}>撤销 AI 修改</button>}
    </>;
  } };
});
import { DocumentAiCollaboration } from './document-ai-collaboration';

function delivery(requestId: string, mutate = true) {
  return Response.json({ requestId, status: 'completed', conversationId: 'legacy', result: {
    kind: 'work-delivery', message: '已整理现有记录。', deliverable: {
      title: '整理观察记录', summary: '保留原始数值', content: '周一：3.5 升；周二：8 升。',
      documentActions: mutate ? [{ operation: 'replace', targetText: '周一记录了 3.5 升，周二记录了 8 升。',
        content: '| 日期 | 记录 |\n| --- | --- |\n| 周一 | 3.5 升 |\n| 周二 | 8 升 |', description: '把现有记录排成表格' }] : [{ operation: 'none' }],
      sources: [], researchMode: 'model',
    },
  } });
}
function suggestion(requestId: string) {
  return Response.json({ requestId, status: 'completed', conversationId: 'legacy', result: {
    kind: 'edit-suggestion', message: '统一了日期用词。', suggestion: {
      operation: 'replace', title: '统一日期用词', targetText: '周一', replacement: '星期一', reason: '保留原意。',
    },
  } });
}
async function tick() { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); }
async function mount() {
  const mounted = render(<DocumentAiCollaboration courseId="course-1" />); await tick();
  act(() => state.editor.onOpenAiMember?.());
  return mounted;
}
async function submit(message = request) {
  act(() => state.member.onChangeDraft(message));
  act(() => state.member.onSubmit()); await tick();
}
async function undoAndWaitForSave(content: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '撤销 AI 修改' }));
    await vi.waitFor(() => expect(state.persist).toHaveBeenLastCalledWith(expect.objectContaining({
      content, aiRevisionSource: expect.objectContaining({ action: 'undo' }),
    })));
  });
}
function postedBodies() {
  return vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url) === '/api/ai-collaboration/document' && init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)));
}
function selectDocumentText(text: string) {
  const node = screen.getByTestId('document').firstChild!;
  const start = node.textContent!.indexOf(text);
  const range = document.createRange();
  range.setStart(node, start); range.setEnd(node, start + text.length);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  act(() => state.editor.onSelectionChange?.({ text, anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: text.length } }));
}
async function recoverSelectionSuggestion() {
  sessionStorage.setItem(`openpbl:document-collaboration:requests:${scope}`, JSON.stringify([{
    requestId: 'selection-request', messageId: 'selection-message', contributionId: 'selection-contribution',
    createdAt: new Date().toISOString(), conversationId: 'legacy', intent: 'edit',
    message: '把周一改为星期一。', documentHtml: beforeHtml,
    selection: { text: '周一', anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 2 } },
  }]));
  state.history.mockImplementation(async () => Response.json({ conversationId: 'legacy', messages: [],
    requests: [{ requestId: 'selection-request', status: 'processing', message: '把周一改为星期一。', intent: 'edit' }],
  }));
  state.receipt.mockImplementation(async requestId => suggestion(requestId));
  await mount(); await tick();
}
beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear();
  state.post.mockReset(); state.receipt.mockReset(); state.history.mockReset();
  state.persist.mockReset(); state.apply.mockReset(); state.preview.mockReset(); state.resolve.mockReset();
  state.blocks.mockReset().mockReturnValue([]); state.rebase.mockReset().mockReturnValue(null); state.relocate.mockReset().mockReturnValue(null); state.commentSelection.mockReset(); state.reviewBase.mockReset();
  state.confirm.mockReset(); state.decision.mockReset(); state.audit.mockReset();
  state.course = { ...createPblTemplateCourse('course-1'), name: '观察课堂', status: 'teaching', version: 1,
    stages: [{ key: 'make', label: '项目实践', view: 'project-making', description: '' }], currentStageIndex: 0, groups: [],
    submissions: [{ id: 'document-1', courseId: 'course-1', studentId: 'student-1', stageKey: 'make',
      studentName: '学生', title: '观察记录', type: 'document', content: beforeHtml, version: 1,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }],
  };
  state.persist.mockImplementation(async input => ({ ...input, version: 2 }));
  // Deliberately omit onChange: the host must synchronize the successful editor
  // result immediately, before the real editor's deferred change notification.
  state.apply.mockReturnValue({ ok: true, beforeHtml, afterHtml });
  state.preview.mockReturnValue({ ok: true, presentation: 'inline' });
  state.resolve.mockReturnValue({ ok: true, beforeHtml, afterHtml });
  state.post.mockImplementation(async requestId => delivery(requestId));
  state.receipt.mockImplementation(async requestId => delivery(requestId));
  state.history.mockImplementation(async () => Response.json({ conversationId: 'legacy', messages: [], requests: [] }));
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).startsWith('/api/ai-collaboration/document?')) {
      const requestId = new URL(String(url), 'http://localhost').searchParams.get('requestId');
      return requestId ? state.receipt(requestId) : state.history();
    }
    if (String(url) === '/api/ai-collaboration/document' && init?.method === 'POST') {
      return state.post(JSON.parse(String(init.body)).requestId);
    }
    throw new Error(`Unexpected request ${String(url)}`);
  }));
});
afterEach(() => { window.getSelection()?.removeAllRanges(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });

it('previews an explicit instruction and only persists after the student applies it, with auditable undo', async () => {
  await mount(); await submit();
  expect(state.preview).toHaveBeenCalledOnce();
  expect(state.apply).not.toHaveBeenCalled();
  expect(state.resolve).not.toHaveBeenCalled();
  expect(state.persist).not.toHaveBeenCalled();
  expect(state.confirm).not.toHaveBeenCalled();
  expect(state.decision).not.toHaveBeenCalled();
  expect(state.member.pendingDelivery?.previewReady).toBe(true);
  expect(state.member.messages.at(-1)?.change).toMatchObject({
    title: '整理观察记录', status: 'pending',
    actions: [expect.objectContaining({ operation: 'replace', targetText: '周一记录了 3.5 升，周二记录了 8 升。' })],
  });
  expect(screen.getByTestId('document')).toHaveTextContent(beforeHtml);
  act(() => state.member.onAdoptDelivery()); await tick();
  expect(state.resolve).toHaveBeenCalledWith('accepted');
  expect(screen.getByTestId('document')).toHaveTextContent(afterHtml);
  expect(state.persist).toHaveBeenCalledWith(expect.objectContaining({ content: afterHtml, expectedVersion: 1 }));
  expect(state.member.pendingDelivery).toBeNull();
  expect(state.member.messages.at(-1)?.change?.status).toBe('adopted');
  expect(state.member.messages.at(-1)?.change?.actions[0].content).toContain('3.5 升');
  expect(state.member.messages.at(-1)?.content).not.toContain('已按你的要求修改文档');
  expect(state.confirm).toHaveBeenCalledWith('course-1', 'confirmation-1', 'confirmed');
  expect(state.decision).toHaveBeenCalledWith(expect.objectContaining({ decision: 'adopted', reason: expect.stringContaining('审阅独立交付') }));
  expect(state.audit).toHaveBeenCalledWith(scope, expect.objectContaining({ eventType: 'decision',
    payload: expect.objectContaining({ authorization: 'reviewed', appliedToDocument: true }) }));
  await undoAndWaitForSave(beforeHtml);
  expect(screen.getByTestId('document')).toHaveTextContent(beforeHtml);
  expect(state.persist).toHaveBeenLastCalledWith(expect.objectContaining({ content: beforeHtml, expectedVersion: 2 }));
  expect(state.decision).toHaveBeenLastCalledWith(expect.objectContaining({ decision: 'rejected', reason: expect.stringContaining('撤销') }));
  expect(state.confirm).toHaveBeenCalledOnce();
  expect(state.member.messages.at(-1)?.change?.status).toBe('undone');
});

it('recovers a saved selected-text edit and keeps it pending until acceptance', async () => {
  state.post.mockImplementation(async requestId => suggestion(requestId));
  state.resolve.mockReturnValue({ ok: true, beforeHtml, afterHtml: beforeHtml.replace('周一', '星期一') });
  await recoverSelectionSuggestion();
  expect(state.preview).toHaveBeenCalledOnce();
  expect(state.resolve).not.toHaveBeenCalled();
  expect(state.member.pendingChange?.title).toBe('统一日期用词');
  expect(state.preview).toHaveBeenCalledWith(expect.objectContaining({ text: '周一', replacement: '星期一',
    anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 2 } }));
  expect(state.persist).not.toHaveBeenCalled();
  act(() => state.member.onAcceptChange()); await tick();
  expect(state.resolve).toHaveBeenCalledWith('accepted');
  expect(state.apply).not.toHaveBeenCalled();
  expect(state.member.pendingChange).toBeNull();
  expect(state.member.messages.at(-1)?.change).toMatchObject({
    status: 'adopted', actions: [expect.objectContaining({ targetText: '周一', content: '星期一' })],
  });
  expect(screen.getByTestId('document')).toHaveTextContent('星期一');
  expect(state.persist).toHaveBeenCalledWith(expect.objectContaining({ content: beforeHtml.replace('周一', '星期一') }));
});

it.each(['先给我建议，不要应用。', '先审阅，不要直接写入文档。', '只在对话中提供，不要修改文档。', '先给我看。', '我确认以后再改。', '先不要动正文。', '不要改文档。'])(
  'retains review for an explicitly requested preview: %s', async suffix => {
    await mount(); await submit(`${request}${suffix}`);
    expect(state.apply).not.toHaveBeenCalled();
    expect(state.member.pendingDelivery?.title).toBe('整理观察记录');
    expect(state.persist).not.toHaveBeenCalled();
    act(() => state.member.onAdoptDelivery()); await tick();
    expect(state.apply).not.toHaveBeenCalled();
    expect(state.resolve).toHaveBeenCalledWith('accepted');
    expect(state.decision).toHaveBeenCalledWith(expect.objectContaining({ reason: expect.stringContaining('审阅独立交付') }));
  },
);

it('shows the complete draft in chat when a document operation cannot be located', async () => {
  state.preview.mockReturnValue({ ok: false, reason: '文档中存在多个相同的目标段落。' });
  await mount(); await submit();
  expect(state.member.pendingDelivery).toBeNull();
  expect(state.member.messages.at(-1)?.content).toContain('| 周二 | 8 升 |');
  expect(state.member.messages.at(-1)?.change?.status).toBe('reference');
  expect(screen.getByTestId('document')).toHaveTextContent(beforeHtml);
  expect(state.persist).not.toHaveBeenCalled(); expect(state.confirm).not.toHaveBeenCalled();
  expect(state.decision).not.toHaveBeenCalled();
  expect(state.member.messages.at(-1)?.content).not.toContain('已按你的要求修改文档');
});

it('does not accept a recovered selected-text edit when its original selection is stale', async () => {
  state.post.mockImplementation(async requestId => suggestion(requestId));
  state.preview.mockReturnValue({ ok: false, reason: '原选区已经失效。' });
  await recoverSelectionSuggestion();
  expect(state.resolve).not.toHaveBeenCalled();
  expect(state.member.pendingChange).toBeNull();
  expect(state.member.messages.at(-1)?.content).toContain('星期一');
  expect(state.persist).not.toHaveBeenCalled();
});

it('closes a failed confirmation and retains the draft without recording a student rejection', async () => {
  state.post.mockImplementation(async requestId => suggestion(requestId));
  state.resolve.mockReturnValue({ ok: false, reason: '修改确认失败，已恢复生成建议前的文档。' });
  await recoverSelectionSuggestion();
  act(() => state.member.onAcceptChange()); await tick();
  expect(state.member.pendingChange).toBeNull();
  expect(state.member.messages.at(-1)?.content).toContain('星期一');
  expect(state.persist).not.toHaveBeenCalled();
  expect(state.decision).not.toHaveBeenCalled();
  expect(state.resolve).toHaveBeenCalledOnce();
  expect(state.member.pendingChange).toBeNull();
  expect(state.confirm).toHaveBeenCalledWith('course-1', 'confirmation-1', 'rejected');
});

it('preserves student edits made while the AI response is in flight', async () => {
  let finish!: (value: Response) => void;
  state.post.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await mount(); await submit();
  const newerHtml = '<p>学生新增了一项真实记录。</p>';
  act(() => state.editor.onChange(newerHtml));
  await act(async () => { finish(delivery('request-1')); }); await tick();
  expect(state.apply).not.toHaveBeenCalled(); expect(state.member.pendingDelivery).toBeNull();
  expect(screen.getByTestId('document')).toHaveTextContent(newerHtml);
  expect(state.member.messages.at(-1)?.content).toContain('文稿或对话已更新');
  expect(state.member.messages.at(-1)?.change?.status).toBe('reference');
});

it('uses the current selection coordinates when another paragraph changes during generation', async () => {
  const original = { text: '周一', anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 2 } };
  const relocated = { text: '周一午休', anchor: { path: [1, 0], offset: 0 }, focus: { path: [1, 0], offset: 4 } };
  state.relocate.mockReturnValue(relocated);
  const pending = Promise.withResolvers<Response>();
  state.post.mockReturnValue(pending.promise);
  await mount();
  act(() => state.editor.onDiscussSelection?.(original));
  await submit('把这处改为星期一。');
  act(() => state.editor.onChange('<p>增加一段旁注。</p>' + beforeHtml));
  await act(async () => pending.resolve(suggestion('request-1'))); await tick();
  expect(state.relocate).toHaveBeenCalledWith(original, []);
  expect(state.preview).toHaveBeenCalledWith(expect.objectContaining({ ...relocated, replacement: '星期一' }));
  expect(state.persist).not.toHaveBeenCalled();
  act(() => state.member.onAcceptChange()); await tick();
  expect(state.audit).toHaveBeenCalledWith(scope, expect.objectContaining({ payload: expect.objectContaining({
    documentActions: [{ operation: 'replace', targetText: relocated.text, content: '星期一', description: '保留原意。' }],
  }) }));
});

it('previews a comment reply when its own anchor still resolves after an unrelated edit', async () => {
  const anchor = { text: '周一', anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 2 } };
  const thread = { id: 'thread-1', targetText: '周一', blockIndex: 0, comments: [] };
  state.history.mockResolvedValue(Response.json({ conversationId: 'legacy', messages: [], requests: [], commentThreads: [thread] }));
  state.commentSelection.mockReturnValue(anchor);
  const pending = Promise.withResolvers<Response>();
  state.post.mockReturnValue(pending.promise);
  await mount();
  const details = screen.getByText('已有批注（1）').closest('details')!;
  act(() => { details.open = true; fireEvent(details, new Event('toggle')); });
  expect(state.editor.onAiCommentReply).toBeDefined();
  let request: Promise<void> | undefined;
  act(() => { request = state.editor.onAiCommentReply?.({ threadId: thread.id, message: '把这里改为星期一。' }); });
  act(() => state.editor.onChange(beforeHtml + '<p>我新增了下一段。</p>'));
  const { result } = await suggestion('unused').json();
  await act(async () => {
    pending.resolve(Response.json({ status: 'completed', result, commentThread: { ...thread, comments: [{ id: 'reply', role: 'assistant', content: '文稿草稿。' }] } }));
    await request;
  });
  expect(state.editor.pendingAiCommentSuggestion?.replacement).toBe('星期一');
  expect(state.preview).toHaveBeenCalledWith(expect.objectContaining({ ...anchor, replacement: '星期一' }));
  expect(state.persist).not.toHaveBeenCalled();
});

it('reviews a uniquely relocated live delivery against the new text and keeps unrelated edits on adoption', async () => {
  let finish!: (value: Response) => void;
  state.post.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const newTarget = '周一记录了 3.5 升，周二记录了 8 升。午休核对。';
  const updated = `<p>${newTarget}</p><p>学生新增旁注。</p>`;
  const currentAction = { operation: 'replace', targetText: newTarget, content: '保留已有记录的表格', description: '把记录排成表格' };
  const blocks = [{ blockId: 'observation', blockIndex: 0, type: 'p', text: '原来的观察' }];
  state.blocks.mockReturnValue(blocks);
  state.rebase.mockReturnValue([currentAction]);
  state.preview.mockReturnValue({ ok: true, presentation: 'blocks', beforeHtml: updated });
  state.reviewBase.mockReturnValue(updated);
  state.resolve.mockReturnValue({ ok: true, beforeHtml: updated, afterHtml: '<p>保留已有记录的表格</p><p>学生新增旁注。</p>' });
  await mount(); await submit();
  act(() => state.editor.onChange(updated));
  await act(async () => { finish(delivery('request-1')); }); await tick();
  expect(state.rebase).toHaveBeenCalledWith(expect.any(Array), blocks);
  expect(state.member.pendingDelivery?.documentActions).toEqual([currentAction]);
  expect(state.member.pendingDelivery?.reviewNotice).toContain('当前原文');
  expect(state.persist).not.toHaveBeenCalled();
  act(() => state.member.onAdoptDelivery()); await tick();
  expect(screen.getByTestId('document')).toHaveTextContent('学生新增旁注');
  expect(state.resolve).toHaveBeenCalledWith('accepted');
  await undoAndWaitForSave(updated);
  expect(state.persist).toHaveBeenLastCalledWith(expect.objectContaining({ content: updated }));
});

it.each([true, false])('requires another approval only if the reviewed target changed: %s', async targetChanged => {
  const originalTarget = '周一记录了 3.5 升，周二记录了 8 升。';
  const nextTarget = targetChanged ? originalTarget + '只记录午休。' : originalTarget;
  const updated = `<p>${nextTarget}</p><p>学生新加的其他内容。</p>`;
  const saved = '<p>按原数值整理的表格。</p><p>学生新加的其他内容。</p>';
  const updatedAction = { operation: 'replace', targetText: nextTarget, content: '按原数值整理的表格。', description: '排表' };
  state.preview.mockReturnValueOnce({ ok: true, beforeHtml }).mockReturnValue({ ok: true, beforeHtml: updated });
  state.rebase.mockReturnValue([updatedAction]);
  state.resolve.mockImplementation(decision => decision === 'rejected' ? { ok: true, afterHtml: updated } : { ok: true, beforeHtml: updated, afterHtml: saved });
  await mount(); await submit();
  state.reviewBase.mockReturnValue(updated);
  act(() => state.member.onAdoptDelivery()); await tick();
  if (targetChanged) {
    expect(state.member.pendingDelivery?.documentActions?.[0].targetText).toBe(nextTarget);
    expect(state.member.pendingDelivery?.reviewNotice).toContain('再确认一次');
    expect(state.resolve).not.toHaveBeenCalledWith('accepted');
    expect(state.persist).not.toHaveBeenCalled();
    act(() => state.member.onAdoptDelivery()); await tick();
  }
  expect(state.resolve).toHaveBeenCalledWith('accepted');
  expect(state.member.pendingDelivery).toBeNull();
  expect(state.persist).toHaveBeenCalledWith(expect.objectContaining({ content: saved }));
});

it('recovers an explicit request after refresh as a reviewable result without automatically writing again', async () => {
  sessionStorage.setItem(`openpbl:document-collaboration:requests:${scope}`, JSON.stringify([{
    requestId: 'recovered-request', messageId: 'student-message', contributionId: 'contribution-1',
    createdAt: new Date().toISOString(), conversationId: 'legacy', intent: 'delegate',
    message: request, documentHtml: beforeHtml, selection: null,
  }]));
  state.history.mockImplementation(async () => Response.json({ conversationId: 'legacy', messages: [],
    requests: [{ requestId: 'recovered-request', status: 'processing', message: request, intent: 'delegate' }],
  }));
  await mount(); await tick();
  expect(state.receipt).toHaveBeenCalledWith('recovered-request');
  expect(state.post).not.toHaveBeenCalled(); expect(state.apply).not.toHaveBeenCalled();
  expect(state.member.pendingDelivery?.title).toBe('整理观察记录');
  expect(state.persist).not.toHaveBeenCalled();
});

it('keeps a completed retry reviewable instead of automatically repeating the requested write', async () => {
  state.post.mockImplementationOnce(async requestId => Response.json({ requestId, status: 'failed', retryable: true, error: 'REQUEST_INTERRUPTED' }));
  state.receipt.mockImplementationOnce(async requestId => Response.json({ requestId, status: 'failed', retryable: true, error: 'REQUEST_INTERRUPTED' }));
  await mount(); await submit();
  const requestId = state.member.messages.find(message => message.requestId)?.requestId;
  expect(requestId).toBeTruthy();
  act(() => state.member.onRetryMessage(requestId!)); await tick();
  expect(state.post).toHaveBeenCalledTimes(2);
  expect(state.apply).not.toHaveBeenCalled();
  expect(state.member.pendingDelivery?.title).toBe('整理观察记录');
});

it('retains a read-only change record when recovering a request without a local snapshot', async () => {
  state.history.mockImplementation(async () => Response.json({ conversationId: 'legacy', messages: [],
    requests: [{ requestId: 'other-tab-request', status: 'processing', message: request, intent: 'delegate' }],
  }));
  await mount(); await tick();
  expect(state.receipt).toHaveBeenCalledWith('other-tab-request');
  expect(state.member.messages.at(-1)?.change).toMatchObject({
    status: 'reference', title: '整理观察记录', actions: [expect.objectContaining({ operation: 'replace' })],
  });
  expect(state.member.pendingDelivery).toBeNull();
  expect(state.persist).not.toHaveBeenCalled();
});

it('does not claim a document edit when the returned delivery contains no document operations', async () => {
  state.post.mockImplementation(async requestId => delivery(requestId, false));
  await mount(); await submit();
  expect(state.apply).not.toHaveBeenCalled(); expect(state.confirm).not.toHaveBeenCalled();
  expect(state.member.pendingDelivery).toBeNull();
  expect(state.member.messages.at(-1)?.content).toContain('周一：3.5 升；周二：8 升。');
  expect(state.member.messages.at(-1)?.content).not.toContain('已按你的要求修改文档');
});

it('can populate an empty document and undo back to the empty state', async () => {
  state.course.submissions![0].content = '';
  state.resolve.mockReturnValue({ ok: true, beforeHtml: '', afterHtml });
  await mount(); await submit('请在文档末尾添加空白记录表。');
  expect(state.persist).not.toHaveBeenCalled();
  act(() => state.member.onAdoptDelivery()); await tick();
  expect(state.confirm).toHaveBeenCalledOnce();
  expect(screen.getByTestId('document')).toHaveTextContent(afterHtml);
  await undoAndWaitForSave('');
  expect(state.persist).toHaveBeenLastCalledWith(expect.objectContaining({ content: '' }));
});

it.each(['reject', 'revise', 'document-control'] as const)('rejects a delivery preview through %s without saving an AI edit', async decision => {
  await mount(); await submit();
  expect(state.member.pendingDelivery?.previewReady).toBe(true);
  act(() => {
    if (decision === 'reject') state.member.onRejectDelivery();
    else if (decision === 'revise') state.member.onReviseDelivery();
    else state.editor.onAiSuggestionDecision?.('rejected');
  }); await tick();
  expect(state.resolve).toHaveBeenCalledWith('rejected');
  expect(state.member.pendingDelivery).toBeNull();
  expect(state.confirm).toHaveBeenCalledWith('course-1', 'confirmation-1', 'rejected');
  expect(state.persist).not.toHaveBeenCalled();
  expect(screen.getByTestId('document')).toHaveTextContent(beforeHtml);
  expect(state.member.messages.at(-1)?.change?.status).toBe(decision === 'revise' ? 'revision' : 'rejected');
  expect(state.member.messages.at(-1)?.change?.actions[0].content).toContain('3.5 升');
});

it('restores the recorded change and its decision with conversation history', async () => {
  state.history.mockImplementation(async () => Response.json({ conversationId: 'legacy', requests: [], messages: [{
    id: 'old-edit', role: 'agent', content: '具体改动已准备好。', createdAt: '2026-10-29T01:00:00Z',
    change: { contributionId: 'old-contribution', title: '补充日期', status: 'rejected',
      actions: [{ operation: 'append', targetText: '', content: '记录日期：周一。', description: '补充日期' }] },
  }] }));
  await mount();
  expect(state.member.messages).toEqual([expect.objectContaining({
    id: 'old-edit', change: expect.objectContaining({ status: 'rejected', actions: [expect.objectContaining({ content: '记录日期：周一。' })] }),
  })]);
  expect(state.member.pendingDelivery).toBeNull();
  expect(state.persist).not.toHaveBeenCalled();
});


it('uses the sidebar request to locate document edits independently of an active editor selection', async () => {
  state.course.submissions![0].content = '<p>保留这一段。</p>' + beforeHtml;
  await mount(); selectDocumentText('保留这一段');
  expect(window.getSelection()?.toString()).toBe('保留这一段');
  await submit();
  expect(postedBodies()[0]).toMatchObject({ intent: 'delegate', documentHtml: '<p>保留这一段。</p>' + beforeHtml });
  expect(postedBodies()[0]).not.toHaveProperty('selectedText');
  expect(state.preview).toHaveBeenCalledWith([expect.objectContaining({
    operation: 'replace', targetText: '周一记录了 3.5 升，周二记录了 8 升。',
  })]);
  expect(state.member.pendingDelivery?.previewReady).toBe(true);
  expect(state.member.pendingChange).toBeNull();
});

it('keeps sidebar retries independent of the selection made after the original request', async () => {
  state.post.mockImplementationOnce(async requestId => Response.json({ requestId, status: 'failed', retryable: true, error: 'REQUEST_INTERRUPTED' }));
  state.receipt.mockImplementationOnce(async requestId => Response.json({ requestId, status: 'failed', retryable: true, error: 'REQUEST_INTERRUPTED' }));
  await mount(); await submit();
  const requestId = state.member.messages.find(message => message.requestId)!.requestId!;
  selectDocumentText('周一');
  act(() => state.member.onRetryMessage(requestId)); await tick();
  expect(postedBodies()).toHaveLength(2);
  for (const body of postedBodies()) {
    expect(body).toMatchObject({ requestId, intent: 'delegate', documentHtml: beforeHtml });
    expect(body).not.toHaveProperty('selectedText');
  }
  expect(state.member.pendingDelivery?.previewReady).toBe(true);
});

it('revises a sidebar delivery with its previous content rather than the active selection', async () => {
  await mount(); await submit();
  act(() => state.member.onReviseDelivery()); await tick();
  selectDocumentText('周一');
  await submit(state.member.draft + '只调整表格样式，保留数据。');
  expect(postedBodies()[1]).toMatchObject({ intent: 'delegate', revisionOf: {
    title: '整理观察记录', content: '周一：3.5 升；周二：8 升。',
  } });
  expect(postedBodies()[1]).not.toHaveProperty('selectedText');
  expect(state.member.pendingDelivery?.previewReady).toBe(true);
});
