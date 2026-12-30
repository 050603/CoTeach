// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformError } from '@/lib/platform/repository';
import type { LectureChatContext } from '@/lib/courses/lecture-chat-context';
import type { LectureChatInput, LectureChatStreamEvent, LectureChatThread } from '@/lib/courses/lecture-chat-types';
import type { LectureChatRequest } from '@/lib/courses/lecture-chat-store';
import { createLectureChatTextFilter, lectureChatAnswer } from '@/lib/courses/lecture-chat-answer';
import type { Scene } from '@openmaic/lib/types/stage';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), origin: vi.fn(), context: vi.fn(), evidence: vi.fn(),
  previewContext: vi.fn(), claim: vi.fn(), history: vi.fn(), retain: vi.fn(), finish: vi.fn(), fail: vi.fn(), model: vi.fn(), stream: vi.fn(), capacity: vi.fn(), images: vi.fn(), mediaAccess: vi.fn(), upload: vi.fn() }));
vi.mock('@/lib/auth/request-guards', () => ({ authenticateRequest: mocks.auth, requireSameOrigin: mocks.origin }));
vi.mock('@/lib/courses/lecture-chat-context', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/courses/lecture-chat-context')>(),
  loadLectureChatContext: mocks.context, resolveLectureChatEvidence: mocks.evidence }));
vi.mock('@/lib/courses/lecture-chat-reference-images', () => ({ resolveLectureChatReferenceImages: mocks.images }));
vi.mock('@/lib/courses/teacher-preview-context', () => ({ loadTeacherPreviewLectureChatContext: mocks.previewContext }));
vi.mock('@/lib/platform/classroom-media-access', () => ({ authorizeClassroomMediaRead: mocks.mediaAccess }));
vi.mock('@/app/api/uploads/[id]/route', () => ({ GET: mocks.upload }));
vi.mock('@/lib/courses/lecture-chat-store', () => ({ claimLectureChatRequest: mocks.claim, readLectureChatHistory: mocks.history,
  retainLectureChatAnswer: mocks.retain, finishLectureChatRequest: mocks.finish, failLectureChatRequest: mocks.fail }));
vi.mock('@/lib/courses/knowledge-explanations', () => ({ resolveKnowledgeTutorModel: mocks.model }));
vi.mock('@openmaic/lib/ai/llm', () => ({ streamLLM: mocks.stream }));
vi.mock('@/lib/llm/classroom-capacity', () => ({ withClassroomAiCapacity: mocks.capacity }));
vi.mock('@/lib/observability/http', () => ({ withHttpMetrics: (_method: string, _route: string, handler: unknown) => handler }));
vi.mock('@/lib/observability/classroom-ai', () => ({ firstAnswerTimer: () => vi.fn(), withClassroomAiUsage: (_scope: unknown, operation: () => unknown) => operation() }));
vi.mock('@/lib/observability/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

import { GET, POST } from './route';
const route = { params: Promise.resolve({ courseId: 'course' }) };
const input: LectureChatInput = { classroomId: 'lecture', sceneId: 'scene', requestId: 'request',
  actionIndex: 3, mediaTimeMs: 600, message: '这里是什么意思？' };
const context: LectureChatContext = { courseId: 'course', studentId: 'authenticated-student', participationId: 'participation',
  offeringId: 'offering', templateVersionId: 'version', sessionVersion: 2, classroomId: 'lecture', sceneId: 'scene',
  pageTitle: '教材当前页', position: { actionIndex: 3, mediaTimeMs: 600 }, sceneFingerprint: 'page-fingerprint',
  writable: true, blockedByQuiz: false, knowledgePointNames: ['当前知识点'], knowledgePointIds: ['knowledge'],
  teachingUnitIds: ['unit'], pageText: '页面服务器内容', narration: '服务器讲稿', currentSpeech: '正在讲的句子',
  content: { _openmaicClassroomId: 'lecture' } };
const citation = { id: 'source-1234abcdef', textbookTitle: '课程教材', revisionId: 'revision', sectionPath: ['第一章'], quote: '真实教材原文' };
const thread: LectureChatThread = { id: 'private-thread', page: { classroomId: 'lecture', sceneId: 'scene' }, pageTitle: '教材当前页', messages: [] };
const tx = { transaction: 'fresh-scope' };

function request(body: unknown = input, extra: RequestInit = {}) {
  return new Request('https://app.test/api/courses/course/lecture-chat', { method: 'POST',
    headers: { 'Content-Type': 'application/json', origin: 'https://app.test' }, body: JSON.stringify(body), ...extra });
}
async function events(response: Response): Promise<LectureChatStreamEvent[]> {
  return (await response.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}
function answerStream(parts = ['教材解释[S', '1]。'], reason = 'stop', finished = true) {
  return { fullStream: (async function* () {
    for (const text of parts) yield { type: 'text-delta', text };
    if (finished) yield { type: 'finish', finishReason: reason };
  })(), finishReason: Promise.resolve(reason) };
}

it.each([
  ['第二代是啥', '本轮只问一个名称或指代'],
  ['这个概念是什么，之前讲过了吗？', '用一小段先答完问题'],
  ['详细讲一下自回归解码', '按学生点名的内容展开'],
])('uses the current question to set the scope of the model answer for %s', async (message, guidance) => {
  const response = await POST(request({ ...input, message }), route);
  expect((await events(response)).at(-1)?.type).toBe('done');
  expect(mocks.stream.mock.calls[0][0].system).toContain(guidance);
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ claims: { sub: 'authenticated-student', role: 'student', sv: 2 } });
  mocks.origin.mockReturnValue(null);
  mocks.context.mockResolvedValue(context);
  mocks.evidence.mockResolvedValue({ citations: [citation], prompt: '真实教材原文', degraded: false });
  mocks.claim.mockImplementation(async (_input: unknown, guard: (db: unknown) => Promise<void>) => {
    await guard(tx);
    return { run: true, token: 'owner' };
  });
  mocks.history.mockImplementation(async (_scope: unknown, writable: boolean) => ({ thread, requests: [], writable }));
  mocks.retain.mockImplementation(async (_input: unknown, _token: string, _answer: unknown, guard: (db: unknown) => Promise<void>) => guard(tx));
  mocks.finish.mockImplementation(async (stored: LectureChatRequest, _token: string, content: string, citations: unknown,
    _raw: string, guard: (db: unknown) => Promise<void>) => {
    await guard(tx);
    return { ...thread, messages: [{ id: 'assistant', role: 'assistant', content, requestId: stored.requestId,
      createdAt: new Date().toISOString(), position: stored.position, citations }] };
  });
  mocks.fail.mockResolvedValue(undefined);
  mocks.model.mockResolvedValue({ model: 'configured-tutor-model', thinkingConfig: { enabled: false } });
  mocks.stream.mockImplementation(() => answerStream());
  mocks.capacity.mockImplementation((operation: () => Promise<unknown>) => operation());
  mocks.images.mockResolvedValue([{ label: '页面概览', image: Buffer.from('real-image') }]);
  mocks.mediaAccess.mockResolvedValue(null);
});

function referenceContext(): LectureChatContext {
  return { ...context, slideScene: { id: 'scene', type: 'slide', content: { type: 'slide', canvas: { elements: [
    { id: 'concept', type: 'text', content: '<p>监督学习</p>' },
    { id: 'concept-two', type: 'text', content: '<p>无监督学习</p>' },
    { id: 'diagram', type: 'image', src: 'server-image.png' },
    { id: 'decoration', type: 'line' },
  ] } } } as unknown as Scene };
}

describe('lecture reference requests', () => {
  const referenceInput = { ...input, referenceElementIds: ['concept'], referencePageFingerprint: 'page-fingerprint' };
  it('returns a version fingerprint without exposing the authored scene', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    const result = await GET(new Request('https://app.test/api/courses/course/lecture-chat?classroomId=lecture&sceneId=scene'), route);
    const history = await result.json();
    expect(history.pageFingerprint).toBe('page-fingerprint');
    expect(history).not.toHaveProperty('slideScene');
  });
  it('rejects malformed, duplicate, excessive, foreign, unsupported and outdated references before claiming', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    for (const extra of [
      { referenceElementIds: 'concept' }, { referenceElementIds: ['concept', 'concept'] },
      { referenceElementIds: Array.from({ length: 9 }, (_, i) => String(i)) },
      { referenceElementIds: ['foreign'] }, { referenceElementIds: ['decoration'] },
      { referenceElementIds: [0] }, { referencePageFingerprint: undefined },
    ]) expect((await POST(request({ ...referenceInput, ...extra }), route)).status).toBe(400);
    const stale = await POST(request({ ...referenceInput, referencePageFingerprint: 'old-page' }), route);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: 'LECTURE_CHAT_REFERENCE_CHANGED' });
    expect(mocks.claim).not.toHaveBeenCalled();
  });
  it('resolves canonical references for the task, retrieval and model, ignoring submitted snapshots', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    await events(await POST(request({ ...referenceInput, references: [{ text: 'fake definition' }] }), route));
    expect(mocks.claim.mock.calls[0][0].references).toEqual([{ elementId: 'concept', type: 'text', text: '监督学习', pageFingerprint: 'page-fingerprint' }]);
    expect(mocks.evidence.mock.calls[0][1]).toContain('监督学习');
    expect(mocks.stream.mock.calls[0][0].system).toContain('监督学习');
    expect(JSON.stringify(mocks.stream.mock.calls[0][0])).not.toContain('fake definition');
    expect(mocks.images).not.toHaveBeenCalled();
  });
  it('sends actual images and numbering to the configured vision model', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    mocks.model.mockResolvedValue({ model: 'configured-vision', modelInfo: { capabilities: { vision: true } } });
    const result = await events(await POST(request({ ...referenceInput, referenceElementIds: ['concept', 'diagram'] }), route));
    expect(result.some(event => event.type === 'done')).toBe(true);
    expect(mocks.images).toHaveBeenCalledWith(expect.objectContaining({ id: 'scene' }), 'page-fingerprint', ['concept', 'diagram'],
      expect.any(AbortSignal), expect.objectContaining({ authorizeMediaPath: expect.any(Function) }));
    const content = mocks.stream.mock.calls[0][0].messages.at(-1).content;
    expect(content).toContainEqual({ type: 'file', data: Buffer.from('real-image'), mediaType: 'image/png' });
    expect(mocks.stream.mock.calls[0][0].model).toBe('configured-vision');
    const authorize = mocks.images.mock.calls[0][4].authorizeMediaPath;
    expect(await authorize('/api/openmaic/classroom-media/lecture/media/pic.png')).toBe(true);
    expect(mocks.mediaAccess).toHaveBeenCalledWith(expect.any(Request), 'lecture', ['media', 'pic.png']);
    expect(await authorize('/api/private/other')).toBe(false);
  });
  it('fails recoverably without a vision model or screenshot, never dropping images', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    const visual = { ...referenceInput, referenceElementIds: ['diagram'] };
    const unsupported = await events(await POST(request(visual), route));
    expect(unsupported.find(event => event.type === 'error')).toMatchObject({ error: 'LECTURE_CHAT_VISION_UNAVAILABLE' });
    expect(mocks.stream).not.toHaveBeenCalled();
    mocks.model.mockResolvedValue({ model: 'configured-vision', modelInfo: { capabilities: { vision: true } } });
    mocks.images.mockRejectedValue(new Error('capture failed'));
    const failed = await events(await POST(request(visual), route));
    expect(failed.find(event => event.type === 'error')).toMatchObject({ error: 'LECTURE_CHAT_REFERENCE_CAPTURE_FAILED' });
    expect(mocks.stream).not.toHaveBeenCalled();
  });
  it('reads protected upload images through the existing student download authorization without privileged headers', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    mocks.model.mockResolvedValue({ model: 'configured-vision', modelInfo: { capabilities: { vision: true } } });
    await events(await POST(request({ ...referenceInput, referenceElementIds: ['diagram'] }, { headers: {
      'Content-Type': 'application/json', origin: 'https://app.test', cookie: 'openpbl_student=student-cookie; openpbl_teacher=teacher-cookie',
      'x-openpbl-role': 'teacher', range: 'bytes=1-2', 'x-openpbl-accel-redirect': '1',
    } }), route));
    const reader = mocks.images.mock.calls[0][4].readUploadAsset;
    mocks.upload.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } }));
    const pathname = '/api/uploads/00000000-0000-4000-8000-000000000001';
    expect((await reader(pathname, new AbortController().signal)).status).toBe(200);
    const forwarded = mocks.upload.mock.calls[0][0] as Request;
    expect(forwarded.url).toBe(`https://app.test${pathname}`);
    expect(forwarded.headers.get('cookie')).toContain('openpbl_student=student-cookie');
    expect(forwarded.headers.get('x-openpbl-role')).toBe('student');
    expect(forwarded.headers.has('range')).toBe(false);
    expect(forwarded.headers.has('x-openpbl-accel-redirect')).toBe(false);
    expect((await reader('/api/uploads/../private', new AbortController().signal)).status).toBe(404);
    expect(mocks.upload).toHaveBeenCalledOnce();
  });
  it('retains the previous referenced concept for a follow-up and gives a new selection priority', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    mocks.history.mockResolvedValue({ thread: { ...thread, messages: [
      { id: 'q', role: 'student', content: '举个例子', requestId: 'previous', position: context.position, createdAt: '',
        references: [{ elementId: 'concept', type: 'text', text: '监督学习', pageFingerprint: 'page-fingerprint' }] },
      { id: 'a', role: 'assistant', content: '例如分类。', requestId: 'previous', position: context.position, createdAt: '' },
    ] }, requests: [], writable: true });
    await events(await POST(request({ ...input, message: '再举一个例子' }), route));
    expect(mocks.claim.mock.calls[0][0].references).toMatchObject([{ elementId: 'concept', text: '监督学习' }]);
    expect(mocks.stream.mock.calls[0][0].system).toContain('引用 1（text）：监督学习');
    expect(mocks.stream.mock.calls[0][0].messages[0].content).toContain('监督学习');
    await events(await POST(request({ ...referenceInput, referenceElementIds: ['concept-two'] }), route));
    const system = mocks.stream.mock.calls.at(-1)![0].system;
    expect(system).toContain('引用 1（text）：无监督学习');
    expect(system).not.toContain('引用 1（text）：监督学习');
  });
  it('freezes inherited references for retry even after a later turn selects a different concept', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    const reference = { elementId: 'concept', type: 'text', text: '监督学习', pageFingerprint: 'page-fingerprint' };
    mocks.history.mockResolvedValue({ thread: { ...thread, messages: [
      { id: 'failed', role: 'student', content: input.message, requestId: input.requestId, position: context.position, createdAt: '', references: [reference] },
      { id: 'new', role: 'student', content: '另一个概念', requestId: 'later', position: context.position, createdAt: '',
        references: [{ ...reference, elementId: 'concept-two', text: '无监督学习' }] },
      { id: 'new-answer', role: 'assistant', content: '另一个解释', requestId: 'later', position: context.position, createdAt: '' },
    ] }, requests: [], writable: true });
    await events(await POST(request(), route));
    expect(mocks.claim.mock.calls[0][0].references).toEqual([reference]);
    expect(mocks.stream.mock.calls[0][0].system).toContain('引用 1（text）：监督学习');
    expect(mocks.stream.mock.calls[0][0].system).not.toContain('引用 1（text）：无监督学习');
  });
  it('honors an explicit clear instead of reattaching an earlier reference to a new question', async () => {
    mocks.context.mockResolvedValue(referenceContext());
    mocks.history.mockResolvedValue({ thread: { ...thread, messages: [
      { id: 'q', role: 'student', content: '举例', requestId: 'previous', position: context.position, createdAt: '',
        references: [{ elementId: 'concept', type: 'text', text: '监督学习', pageFingerprint: 'page-fingerprint' }] },
      { id: 'a', role: 'assistant', content: '分类。', requestId: 'previous', position: context.position, createdAt: '' },
    ] }, requests: [], writable: true });
    await events(await POST(request({ ...input, referenceElementIds: [] }), route));
    expect(mocks.claim.mock.calls[0][0].references).toBeUndefined();
    expect(mocks.stream.mock.calls[0][0].system).not.toContain('学生本轮所指页面内容');
    expect(mocks.stream.mock.calls[0][0].messages[0].content).toContain('监督学习');
    expect(mocks.images).not.toHaveBeenCalled();
    const previous = await mocks.history();
    previous.thread.messages.push(
      { id: 'cleared-q', role: 'student', content: '新问题', requestId: 'cleared', position: context.position, createdAt: '' },
      { id: 'cleared-a', role: 'assistant', content: '新回答', requestId: 'cleared', position: context.position, createdAt: '' },
    );
    await events(await POST(request({ ...input, requestId: 'after-clear' }), route));
    expect(mocks.model).toHaveBeenCalledWith('lecture-chat');
    expect(mocks.claim.mock.calls.at(-1)![0].references).toBeUndefined();
    expect(mocks.stream.mock.calls.at(-1)![0].system).not.toContain('学生本轮所指页面内容');
    previous.thread.messages = previous.thread.messages.filter((message: { id: string }) => message.id !== 'cleared-a');
    await events(await POST(request({ ...input, requestId: 'after-failed-clear' }), route));
    expect(mocks.claim.mock.calls.at(-1)![0].references).toBeUndefined();
  });
});

describe('private page-scoped lecture chat route', () => {
  it('requires explicit teacher preview and uses the authenticated teacher for isolated durable history and replies', async () => {
    mocks.auth.mockResolvedValue({ claims: { sub: 'teacher', role: 'teacher', sv: 2 } });
    mocks.previewContext.mockResolvedValue({ ...context, teacherPreview: true, studentId: 'teacher', participationId: null, offeringId: null });
    const history = await GET(new Request('https://app.test/api/courses/course/lecture-chat?teacherPreview=true&classroomId=lecture&sceneId=scene&studentId=intruder'), route);
    expect(history.status).toBe(200);
    expect(mocks.auth).toHaveBeenLastCalledWith(expect.any(Request), 'teacher');
    expect(mocks.history).toHaveBeenLastCalledWith(expect.objectContaining({ teacherPreview: true, studentId: 'teacher' }), true);
    const response = await POST(request({ ...input, teacherPreview: true, studentId: 'intruder' }), route);
    expect((await events(response)).at(-1)?.type).toBe('done');
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.model).toHaveBeenCalledWith(undefined);
    expect(mocks.claim.mock.calls[0][0]).toMatchObject({ teacherPreview: true, studentId: 'teacher', participationId: null, offeringId: null });
    expect(mocks.previewContext).toHaveBeenCalledWith('course', { sub: 'teacher', role: 'teacher', sv: 2 }, expect.anything(), expect.anything(), tx);
    expect(mocks.stream.mock.calls[0][0].system).toContain('已授权的任课教师');
  });

  it('rejects a student trying to enter teacher preview and passes through fresh preview authorization failures', async () => {
    expect((await POST(request({ ...input, teacherPreview: true }), route)).status).toBe(403);
    expect(mocks.previewContext).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValue({ claims: { sub: 'teacher', role: 'teacher', sv: 2 } });
    mocks.previewContext.mockRejectedValue(new PlatformError('FORBIDDEN_PAGE', '不属于当前课程', 403));
    expect((await POST(request({ ...input, teacherPreview: true }), route)).status).toBe(403);
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('keeps teacher quiz histories and all fresh write guards on the selected question', async () => {
    mocks.auth.mockResolvedValue({ claims: { sub: 'teacher', role: 'teacher', sv: 2 } });
    mocks.previewContext.mockResolvedValue({ ...context, teacherPreview: true, studentId: 'teacher', participationId: null, offeringId: null });
    expect((await GET(new Request('https://app.test/api/courses/course/lecture-chat?teacherPreview=true&classroomId=lecture&sceneId=scene&teacherPreviewQuestionId=question-one'), route)).status).toBe(200);
    expect(mocks.previewContext).toHaveBeenLastCalledWith('course', expect.anything(),
      { classroomId: 'lecture', sceneId: 'scene', teacherPreviewQuestionId: 'question-one' }, { actionIndex: 0 });
    mocks.previewContext.mockClear();
    const response = await POST(request({ ...input, teacherPreview: true, teacherPreviewQuestionId: 'question-one' }), route);
    expect((await events(response)).at(-1)?.type).toBe('done');
    for (const call of mocks.previewContext.mock.calls) expect(call[2]).toMatchObject({ teacherPreviewQuestionId: 'question-one' });
    expect(mocks.context).not.toHaveBeenCalled();
  });

  it('requires a student session and same-origin requests before reading the course', async () => {
    mocks.auth.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
    expect((await POST(request(), route)).status).toBe(401);
    mocks.origin.mockReturnValueOnce(new Response(null, { status: 403 }));
    expect((await POST(request(), route)).status).toBe(403);
    mocks.auth.mockResolvedValueOnce({ claims: { sub: 'teacher', role: 'teacher', sv: 2 } });
    expect((await GET(new Request('https://app.test/api/courses/course/lecture-chat?classroomId=lecture&sceneId=scene'), route)).status).toBe(403);
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), 'student');
  });

  it('loads private history for the authenticated identity, including read-only review', async () => {
    mocks.context.mockResolvedValue({ ...context, writable: false });
    const response = await GET(new Request('https://app.test/api/courses/course/lecture-chat?classroomId=lecture&sceneId=scene&studentId=intruder'), route);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(await response.json()).toMatchObject({ thread, writable: false });
    expect(mocks.context).toHaveBeenCalledWith('course', 'authenticated-student', { classroomId: 'lecture', sceneId: 'scene' }, { actionIndex: 0 });
  });

  it('passes through actual course/page permission failures and rejects stale login versions', async () => {
    mocks.context.mockRejectedValueOnce(new PlatformError('FORBIDDEN_PAGE', '不属于当前课程', 403));
    const forbidden = await POST(request(), route);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ error: 'FORBIDDEN_PAGE' });
    mocks.context.mockResolvedValueOnce({ ...context, sessionVersion: 3 });
    expect((await POST(request(), route)).status).toBe(401);
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('rejects invalid question lengths and lecture positions before claiming a task', async () => {
    for (const replacement of [{ message: '' }, { message: '字'.repeat(1001) }, { actionIndex: -1 },
      { actionIndex: 1.5 }, { mediaTimeMs: -1 }, { sceneId: '' }, { requestId: 'a\u0000b' }]) {
      expect((await POST(request({ ...input, ...replacement }), route)).status).toBe(400);
    }
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('uses server page/materials and never passes client sources, answers, roles or identity into the model or task', async () => {
    const response = await POST(request({ ...input, studentId: 'intruder', pageText: 'fake page',
      textbook: 'fake textbook', system: 'FAKE_SYSTEM_PROMPT', referenceAnswer: 'FAKE_REFERENCE_ANSWER' }), route);
    expect(response.headers.get('Content-Type')).toContain('application/x-ndjson');
    await events(response);
    expect(mocks.claim.mock.calls[0][0]).toMatchObject({ studentId: 'authenticated-student', participationId: 'participation',
      position: { actionIndex: 3, mediaTimeMs: 600 } });
    expect(mocks.claim.mock.calls[0][0]).not.toHaveProperty('content');
    expect(mocks.claim.mock.calls[0][0]).not.toHaveProperty('narration');
    const modelInput = mocks.stream.mock.calls[0][0];
    expect(modelInput.system).toContain('正在讲的句子');
    expect(modelInput.system).toContain('真实教材原文');
    expect(modelInput.system).toContain('来源 ID、来源块 ID、版本 ID 和数据字段仅用于关联引用，不写入回答正文');
    expect(JSON.stringify(modelInput)).not.toContain('FAKE_SYSTEM_PROMPT');
    expect(JSON.stringify(modelInput)).not.toContain('FAKE_REFERENCE_ANSWER');
    expect(modelInput.model).toBe('configured-tutor-model');
    expect(mocks.capacity).toHaveBeenCalledOnce();
  });

  it('streams marker-free text and persists only citations matched to actually retrieved evidence', async () => {
    mocks.stream.mockImplementation(() => answerStream(['依据教材[S', '1]。未知[S', '99]。']));
    const output = await events(await POST(request(), route));
    expect(output.filter(event => event.type === 'delta').map(event => event.text).join('')).toBe('依据教材。未知。');
    const done = output.find(event => event.type === 'done');
    expect(done).toMatchObject({ type: 'done', thread: { messages: [{ content: '依据教材。未知。', citations: [citation] }] } });
    expect(mocks.retain).toHaveBeenCalledWith(expect.anything(), 'owner',
      { answer: '依据教材。未知。', citations: [citation], raw: '依据教材[S1]。未知[S99]。' }, expect.any(Function));
  });

  it('answers from available adopted sources when retrieval degrades and uses model knowledge when no original is found', async () => {
    mocks.evidence.mockResolvedValueOnce({ citations: [citation], prompt: '本页已有原文', degraded: true });
    const degraded = await events(await POST(request(), route));
    expect(degraded).toContainEqual({ type: 'status', message: '正在组织回答…' });
    expect(degraded.some(event => event.type === 'done')).toBe(true);
    mocks.evidence.mockResolvedValueOnce({ citations: [], prompt: '未找到足够相关教材原文', degraded: false });
    mocks.stream.mockImplementationOnce(() => answerStream(['劣构问题的目标、条件或解法不完全明确，通常需要比较多种合理方案。']));
    const missing = await events(await POST(request({ ...input, requestId: 'missing' }), route));
    expect(missing.find(event => event.type === 'done')).toMatchObject({ thread: { messages: [{ content: '劣构问题的目标、条件或解法不完全明确，通常需要比较多种合理方案。', citations: [] }] } });
    const prompt = mocks.stream.mock.calls.at(-1)![0].system;
    expect(prompt).toContain('仍可运用你掌握的可靠通用知识清楚解答');
    expect(prompt).toContain('无可用教材原文，不添加教材引用标记');
  });

  it('continues generating and saves a complete answer when retrieval has failed without any usable original', async () => {
    mocks.evidence.mockResolvedValue({ citations: [], prompt: '检索状态：本次查询发生故障，未取得的部分无法核实。', degraded: true });
    mocks.stream.mockImplementationOnce(() => answerStream(['可以先从目标、已知条件和评价标准是否明确来理解问题的结构。']));
    const output = await events(await POST(request(), route));
    expect(output.some(event => event.type === 'error')).toBe(false);
    expect(output.find(event => event.type === 'done')).toMatchObject({ thread: { messages: [{
      content: '可以先从目标、已知条件和评价标准是否明确来理解问题的结构。', citations: [],
    }] } });
    expect(mocks.stream.mock.calls[0][0].system).toContain('本次查询发生故障');
    expect(mocks.fail).not.toHaveBeenCalled();
  });

  it('cites only the actual textbook claim while retaining uncited supplementary explanation', async () => {
    mocks.stream.mockImplementationOnce(() => answerStream(['真实教材原文[S1]。', '补充解释可以用学生熟悉的生活例子。']));
    const output = await events(await POST(request(), route));
    expect(output.find(event => event.type === 'done')).toMatchObject({ thread: { messages: [{
      content: '真实教材原文。补充解释可以用学生熟悉的生活例子。', citations: [citation],
    }] } });
    expect(mocks.stream.mock.calls[0][0].system).toContain('通用解释和例子不添加教材引用');
  });

  it('keeps prior refusals as history while applying the current policy to a follow-up', async () => {
    const refusal = '课程教材暂未提供足够信息，所以我不能替劣构问题下定义。';
    mocks.history.mockResolvedValue({ thread: { ...thread, messages: [
      { id: 'old-question', role: 'student', requestId: 'old', content: '什么是劣构问题？', position: context.position, createdAt: '2026-01-01' },
      { id: 'old-answer', role: 'assistant', requestId: 'old', content: refusal, position: context.position, createdAt: '2026-01-01' },
    ] }, requests: [], writable: true });
    mocks.stream.mockImplementationOnce(() => answerStream(['劣构问题往往存在多种合理的解法，需要权衡不同标准。']));
    const followUp = '你可以解释这个概念吗？';
    const output = await events(await POST(request({ ...input, message: followUp }), route));
    const modelInput = mocks.stream.mock.calls[0][0];
    expect(modelInput.messages).toEqual([{ role: 'user', content: '什么是劣构问题？' },
      { role: 'assistant', content: refusal }, { role: 'user', content: followUp }]);
    expect(modelInput.system).toContain('即使之前因缺少教材而拒答，新的追问也按当前策略重新解答');
    expect(output.some(event => event.type === 'done')).toBe(true);
  });

  it('replays completed requests and returns running/final failures without calling the model', async () => {
    mocks.claim.mockResolvedValueOnce({ run: false, status: 'RUNNING' });
    const running = await POST(request(), route);
    expect(running.status).toBe(202);
    expect(await running.json()).toEqual({ status: 'RUNNING' });
    mocks.claim.mockResolvedValueOnce({ run: false, status: 'FAILED', error: 'REQUEST_INTERRUPTED' });
    const failed = await POST(request(), route);
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({ error: 'REQUEST_INTERRUPTED' });
    mocks.claim.mockResolvedValueOnce({ run: false, status: 'COMPLETED', thread });
    expect(await events(await POST(request(), route))).toEqual([{ type: 'done', thread }]);
    expect(mocks.stream).not.toHaveBeenCalled();
  });

  it('guards new questions against unsubmitted quizzes while allowing accepted answers to finish after navigation', async () => {
    mocks.context.mockResolvedValue({ ...context, blockedByQuiz: true, writable: false });
    const blocked = await POST(request(), route);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: 'QUIZ_NOT_SUBMITTED' });
    expect(mocks.stream).not.toHaveBeenCalled();
    mocks.context.mockResolvedValueOnce(context).mockResolvedValueOnce(context)
      .mockResolvedValue({ ...context, blockedByQuiz: true, writable: false });
    const finished = await events(await POST(request({ ...input, requestId: 'accepted' }), route));
    expect(finished.some(event => event.type === 'done')).toBe(true);
  });

  it('distinguishes a denied model credential from a retryable network interruption', async () => {
    mocks.stream.mockReturnValueOnce({ fullStream: (async function* () {
      yield { type: 'error', error: Object.assign(new Error('private vendor detail'), { statusCode: 401 }) };
    })() });
    const output = await events(await POST(request(), route));
    expect(output.find(event => event.type === 'error')).toMatchObject({ error: 'AI_PROVIDER_ACCESS_DENIED',
      message: expect.stringContaining('模型服务授权') });
    expect(JSON.stringify(output)).not.toContain('private vendor detail');
    expect(mocks.finish).not.toHaveBeenCalled();
  });

  it('marks partial provider errors, missing finish signals and non-stop finishes as failures', async () => {
    const partial = { fullStream: (async function* () {
      yield { type: 'text-delta', text: '不完整的解释' };
      yield { type: 'error', error: new Error('upstream failed') };
    })(), finishReason: Promise.resolve('error') };
    mocks.stream.mockReturnValueOnce(partial);
    const failed = await events(await POST(request(), route));
    expect(failed.some(event => event.type === 'delta')).toBe(true);
    expect(failed.some(event => event.type === 'done')).toBe(false);
    expect(mocks.fail).toHaveBeenCalledWith(expect.anything(), 'owner', 'LECTURE_CHAT_GENERATION_FAILED', '不完整的解释', undefined);
    for (const [reason, finished] of [['stop', false], ['length', true], ['other', true]] as const) {
      mocks.stream.mockReturnValueOnce(answerStream(['不完整'], reason, finished));
      const output = await events(await POST(request({ ...input, requestId: reason }), route));
      expect(output.find(event => event.type === 'error')).toMatchObject({ error: 'LECTURE_CHAT_INCOMPLETE_OUTPUT' });
    }
    expect(mocks.finish).not.toHaveBeenCalled();
    expect(mocks.retain).not.toHaveBeenCalled();
  });

  it('checks source/version again before completion and never marks a stale answer complete', async () => {
    mocks.context.mockResolvedValueOnce(context).mockResolvedValueOnce(context)
      .mockResolvedValue({ ...context, sceneFingerprint: 'updated-page' });
    const output = await events(await POST(request(), route));
    expect(output.some(event => event.type === 'done')).toBe(false);
    expect(output.find(event => event.type === 'error')).toMatchObject({ error: 'LECTURE_CHAT_CONTEXT_CHANGED' });
    expect(mocks.finish).not.toHaveBeenCalled();
  });

  it('retains a complete answer on save failure and resumes its checkpoint without another model call', async () => {
    mocks.finish.mockRejectedValueOnce(new Error('database save lost'));
    const failed = await events(await POST(request(), route));
    expect(failed.find(event => event.type === 'error')).toMatchObject({ error: 'LECTURE_CHAT_SAVE_FAILED' });
    expect(mocks.fail.mock.calls[0][4]).toEqual({ answer: '教材解释。', citations: [citation], raw: '教材解释[S1]。' });
    mocks.claim.mockResolvedValueOnce({ run: true, token: 'new-owner', retained: mocks.fail.mock.calls[0][4] });
    const resumed = await events(await POST(request(), route));
    expect(resumed.some(event => event.type === 'done')).toBe(true);
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.evidence).toHaveBeenCalledOnce();
  });

  it('uses only completed page-local history to resolve follow-up questions', async () => {
    const oldPosition = { actionIndex: 0 };
    mocks.history.mockResolvedValue({ thread: { ...thread, messages: [
      { id: '1', role: 'student', requestId: 'old', content: '上一个问题', position: oldPosition, createdAt: '2026-01-01' },
      { id: '2', role: 'assistant', requestId: 'old', content: '上一个教材回答', position: oldPosition, createdAt: '2026-01-01' },
      { id: '3', role: 'student', requestId: 'failed', content: '失败的问题', position: oldPosition, createdAt: '2026-01-01' },
      { id: '4', role: 'student', requestId: 'request', content: input.message, position: context.position, createdAt: '2026-01-01' },
    ] }, requests: [], writable: true });
    await events(await POST(request(), route));
    expect(mocks.stream.mock.calls[0][0].messages).toEqual([
      { role: 'user', content: '上一个问题' }, { role: 'assistant', content: '上一个教材回答' }, { role: 'user', content: input.message },
    ]);
    expect(mocks.evidence).toHaveBeenCalledWith(context, `当前问题：${input.message}\n本页上一问题：上一个问题`, expect.any(AbortSignal));
  });
});

describe('lecture chat stream lifecycle', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(['done', 'error'])('keeps a quiet response alive until %s, then releases the timer', async outcome => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    mocks.evidence.mockImplementationOnce(async () => {
      await waiting;
      if (outcome === 'error') throw new Error('retrieval failed');
      return { citations: [citation], prompt: '真实教材原文', degraded: false };
    });
    const response = await POST(request(), route);
    expect(response.headers.get('Cache-Control')).toContain('no-transform');
    expect(response.headers.get('X-Accel-Buffering')).toBe('no');
    const reader = response.body!.getReader();
    const readEvent = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value)) as LectureChatStreamEvent;
    expect((await readEvent()).type).toBe('status');
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await readEvent()).toEqual({ type: 'heartbeat' });
    }
    expect(mocks.stream).not.toHaveBeenCalled();
    release();
    let terminal = await readEvent();
    while (terminal.type === 'delta') terminal = await readEvent();
    expect(terminal.type).toBe(outcome);
    expect((await reader.read()).done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.stream).toHaveBeenCalledTimes(outcome === 'done' ? 1 : 0);
  });

  it.each(['abort', 'cancel'])('stops heartbeats on browser %s while still generating and saving once', async mode => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let saved!: () => void;
    const completed = new Promise<void>(resolve => { saved = resolve; });
    mocks.stream.mockImplementation(() => ({ fullStream: (async function* () {
      await waiting;
      yield { type: 'text-delta', text: '仍会保存[S1]' };
      yield { type: 'finish', finishReason: 'stop' };
    })(), finishReason: Promise.resolve('stop') }));
    mocks.finish.mockImplementation(async (_stored, _token, _content, _citations, _raw, guard) => {
      await guard(tx); saved(); return thread;
    });
    const browser = new AbortController();
    const response = await POST(request(input, { signal: browser.signal }), route);
    const reader = response.body!.getReader();
    await reader.read();
    expect(vi.getTimerCount()).toBe(1);
    if (mode === 'abort') browser.abort();
    else await reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
    expect((await reader.read()).done).toBe(true);
    release();
    await completed;
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.stream.mock.calls[0][0].abortSignal.aborted).toBe(false);
    expect(mocks.finish).toHaveBeenCalledOnce();
    expect(mocks.fail).not.toHaveBeenCalled();
  });
});

describe('lecture source marker validation', () => {
  it('deduplicates allowed sources and drops forged source ids', () => {
    const parsed = lectureChatAnswer('定义[S1]，再解释[source-1234abcdef]。伪造[source-bad]。', [citation]);
    expect(parsed).toEqual({ content: '定义，再解释。伪造。', citations: [citation], unknownReferences: true });
  });

  it('preserves ordinary math brackets and strips split source ids without flashing them', () => {
    const filter = createLectureChatTextFilter();
    const output = [filter.push('数列[1, 2]，解释['), filter.push('source-1234'), filter.push('abcdef]。'), filter.flush()].join('');
    expect(output).toBe('数列[1, 2]，解释。');
  });
});
