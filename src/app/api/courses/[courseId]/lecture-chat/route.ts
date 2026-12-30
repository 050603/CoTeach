import type { Prisma } from '@prisma/client';
import type { UserModelMessage } from 'ai';
import { authenticateRequest, requireSameOrigin } from '@/lib/auth/request-guards';
import { PlatformError } from '@/lib/platform/repository';
import { withHttpMetrics } from '@/lib/observability/http';
import { logger } from '@/lib/observability/logger';
import { firstAnswerTimer, withClassroomAiUsage } from '@/lib/observability/classroom-ai';
import { withClassroomAiCapacity } from '@/lib/llm/classroom-capacity';
import { streamLLM } from '@openmaic/lib/ai/llm';
import { resolveKnowledgeTutorModel } from '@/lib/courses/knowledge-explanations';
import { withTeacherOrganizationAi } from '@/lib/organizations/ai-context';
import { TUTOR_EXECUTION_MS } from '@/lib/courses/knowledge-tutor-payload';
import { loadLectureChatContext, resolveLectureChatEvidence, resolveLectureChatReferences } from '@/lib/courses/lecture-chat-context';
import type { LectureChatContext } from '@/lib/courses/lecture-chat-context';
import { claimLectureChatRequest, failLectureChatRequest, finishLectureChatRequest, readLectureChatHistory, retainLectureChatAnswer } from '@/lib/courses/lecture-chat-store';
import type { LectureChatRequest, RetainedLectureChatAnswer } from '@/lib/courses/lecture-chat-store';
import { createLectureChatTextFilter, lectureChatAnswer, lectureChatModelHistory, lectureChatQuestionText, lectureChatSystemPrompt } from '@/lib/courses/lecture-chat-answer';
import type { LectureChatInput, LectureChatStreamEvent } from '@/lib/courses/lecture-chat-types';
import { MAX_LECTURE_REFERENCES } from '@/lib/courses/lecture-chat-references';
import { resolveLectureChatReferenceImages } from '@/lib/courses/lecture-chat-reference-images';
import { authorizeClassroomMediaRead } from '@/lib/platform/classroom-media-access';
import { isTeacherRole } from '@/lib/auth/roles';
import { loadTeacherPreviewLectureChatContext } from '@/lib/courses/teacher-preview-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 180;
type RouteContext = { params: Promise<{ courseId: string }> };
const privateHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

function errorResponse(error: unknown): Response {
  if (error instanceof PlatformError) return Response.json({ error: error.code, code: error.code, message: error.message },
    { status: error.status, headers: privateHeaders });
  logger.error({ event: 'lecture-chat-request-failed', errorName: error instanceof Error ? error.name : 'Unknown' }, 'Lecture chat request failed');
  return Response.json({ error: 'LECTURE_CHAT_UNAVAILABLE', message: '随课答疑暂时不可用，请稍后重试。' },
    { status: 503, headers: privateHeaders });
}
function requiredId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f]/.test(value)) {
    throw new PlatformError('INVALID_LECTURE_CHAT_INPUT', '页面或请求标识无效。', 400);
  }
  return value;
}
function parseInput(value: unknown): LectureChatInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PlatformError('INVALID_LECTURE_CHAT_INPUT', '提问格式无效。', 400);
  const body = value as Record<string, unknown>;
  if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 1_000
    || !Number.isSafeInteger(body.actionIndex) || Number(body.actionIndex) < 0
    || (body.mediaTimeMs !== undefined && (!Number.isSafeInteger(body.mediaTimeMs) || Number(body.mediaTimeMs) < 0))) {
    throw new PlatformError('INVALID_LECTURE_CHAT_INPUT', '请输入问题，并提供有效的讲解位置（问题最多 1000 字）。', 400);
  }
  // Explicitly pick the contract: no client-supplied identity, source, answers or system prompt.
  if (body.referenceElementIds !== undefined && (!Array.isArray(body.referenceElementIds)
    || body.referenceElementIds.length > MAX_LECTURE_REFERENCES
    || new Set(body.referenceElementIds).size !== body.referenceElementIds.length)) {
    throw new PlatformError('INVALID_LECTURE_CHAT_REFERENCE', '最多引用 8 个不同的页面元素。', 400);
  }
  const ids = (body.referenceElementIds as unknown[] | undefined)?.map(requiredId);
  return { classroomId: requiredId(body.classroomId), sceneId: requiredId(body.sceneId), requestId: requiredId(body.requestId),
    message: body.message.trim(), actionIndex: Number(body.actionIndex),
    ...(body.teacherPreview === true && body.teacherPreviewQuestionId !== undefined
      ? { teacherPreviewQuestionId: requiredId(body.teacherPreviewQuestionId) } : {}),
    ...(ids ? { referenceElementIds: ids, ...(ids.length ? { referencePageFingerprint: requiredId(body.referencePageFingerprint) } : {}) } : {}),
    ...(body.mediaTimeMs === undefined ? {} : { mediaTimeMs: Number(body.mediaTimeMs) }) };
}
function assertWritable(context: LectureChatContext): void {
  if (context.blockedByQuiz) throw new PlatformError('QUIZ_NOT_SUBMITTED', '请先完成并提交当前小测，再继续提问。', 409);
  if (!context.writable) throw new PlatformError('CLASSROOM_READ_ONLY', '课堂当前无法发起新问题，已有问答仍可回看。', 409);
}
function assertCurrent(context: LectureChatContext, expected: LectureChatContext): void {
  if (context.sessionVersion !== expected.sessionVersion) throw new PlatformError('UNAUTHORIZED', '登录状态已变化，请重新登录。', 401);
  if (context.templateVersionId !== expected.templateVersionId || context.sceneFingerprint !== expected.sceneFingerprint
    || context.participationId !== expected.participationId) {
    throw new PlatformError('LECTURE_CHAT_CONTEXT_CHANGED', '课程内容已更新，请回到当前页面重新提问。', 409);
  }
}

async function getHistory(request: Request, route: RouteContext): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const teacherPreview = query.get('teacherPreview') === 'true';
  const auth = await authenticateRequest(request, teacherPreview ? 'teacher' : 'student');
  if ('response' in auth) return auth.response;
  if (!auth.claims.sub || (teacherPreview ? !isTeacherRole(auth.claims.role) : auth.claims.role !== 'student')) return new Response(null, { status: 403 });
  try {
    const { courseId } = await route.params;
    const page = { classroomId: requiredId(query.get('classroomId')), sceneId: requiredId(query.get('sceneId')),
      ...(teacherPreview && query.has('teacherPreviewQuestionId')
        ? { teacherPreviewQuestionId: requiredId(query.get('teacherPreviewQuestionId')) } : {}) };
    const context = teacherPreview ? await loadTeacherPreviewLectureChatContext(courseId, auth.claims, page, { actionIndex: 0 })
      : await loadLectureChatContext(courseId, auth.claims.sub, page, { actionIndex: 0 });
    if (context.sessionVersion !== auth.claims.sv) throw new PlatformError('UNAUTHORIZED', '登录状态已变化，请重新登录。', 401);
    return Response.json({ ...await readLectureChatHistory(context, context.writable), pageFingerprint: context.sceneFingerprint }, { headers: privateHeaders });
  } catch (error) { return errorResponse(error); }
}

async function postQuestion(request: Request, route: RouteContext): Promise<Response> {
  const started = performance.now();
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  let rawInput: unknown;
  try { rawInput = await request.json(); }
  catch { return errorResponse(new PlatformError('INVALID_LECTURE_CHAT_INPUT', '提问格式无效。', 400)); }
  const teacherPreview = !!rawInput && typeof rawInput === 'object' && 'teacherPreview' in rawInput && rawInput.teacherPreview === true;
  const auth = await authenticateRequest(request, teacherPreview ? 'teacher' : 'student');
  if ('response' in auth) return auth.response;
  if (!auth.claims.sub || (teacherPreview ? !isTeacherRole(auth.claims.role) : auth.claims.role !== 'student')) return new Response(null, { status: 403 });
  try {
    const { courseId } = await route.params;
    const input = parseInput(rawInput);
    const position = { actionIndex: input.actionIndex, ...(input.mediaTimeMs === undefined ? {} : { mediaTimeMs: input.mediaTimeMs }) };
    const context = teacherPreview ? await loadTeacherPreviewLectureChatContext(courseId, auth.claims, input, position)
      : await loadLectureChatContext(courseId, auth.claims.sub, input, position);
    if (context.sessionVersion !== auth.claims.sv) throw new PlatformError('UNAUTHORIZED', '登录状态已变化，请重新登录。', 401);
    let references = input.referenceElementIds
      ? input.referenceElementIds.length ? resolveLectureChatReferences(context, input.referenceElementIds, input.referencePageFingerprint!) : [] : undefined;
    if (!references) {
      const history = await readLectureChatHistory(context, context.writable);
      const existing = history.thread.messages.find(message => message.role === 'student' && message.requestId === input.requestId);
      const inherited = existing ? existing.references
        : [...history.thread.messages].reverse().find(message => message.role === 'student')?.references;
      references = inherited?.filter(reference => reference.pageFingerprint === context.sceneFingerprint);
    }
    const stored: LectureChatRequest = { courseId, studentId: context.studentId, participationId: context.participationId,
      offeringId: context.offeringId, templateVersionId: context.templateVersionId, classroomId: context.classroomId,
      sceneId: context.sceneId, sceneFingerprint: context.sceneFingerprint, pageTitle: context.pageTitle,
      sessionVersion: context.sessionVersion, position: context.position, message: input.message, requestId: input.requestId,
      ...(teacherPreview ? { teacherPreview: true } : {}),
      ...(references?.length ? { references } : {}) };
    const guard = (newQuestion: boolean) => async (tx: Prisma.TransactionClient) => {
      const page = { classroomId: input.classroomId, sceneId: input.sceneId, teacherPreviewQuestionId: input.teacherPreviewQuestionId };
      const fresh = teacherPreview ? await loadTeacherPreviewLectureChatContext(courseId, auth.claims, page, stored.position, tx)
        : await loadLectureChatContext(courseId, stored.studentId, page, stored.position, tx);
      assertCurrent(fresh, context);
      if (newQuestion) assertWritable(fresh);
    };
    // Replay accepted requests even after page navigation or classroom closure.
    const claim = await claimLectureChatRequest(stored, guard(true), guard(false));
    if (!claim.run && claim.status !== 'COMPLETED') {
      if (claim.status === 'RUNNING') return Response.json({ status: 'RUNNING' }, { status: 202, headers: privateHeaders });
      return Response.json({ error: claim.error ?? 'LECTURE_CHAT_REQUEST_FAILED',
        message: '上次答复未完成，请重新发送问题。' }, { status: 409, headers: privateHeaders });
    }
    const observe = firstAnswerTimer(teacherPreview ? 'teacher-preview-lecture-chat' : 'lecture-chat', started);
    const encoder = new TextEncoder();
    let cancelDelivery: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let disconnected = false;
        cancelDelivery = () => {
          disconnected = true;
          clearInterval(heartbeat);
          request.signal.removeEventListener('abort', close);
        };
        function close() {
          if (disconnected) return;
          cancelDelivery();
          try { controller.close(); } catch { /* Browser already closed. */ }
        }
        const emit = (event: LectureChatStreamEvent) => {
          if (disconnected) return;
          try {
            controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
            if (event.type === 'delta') observe(event.text);
          }
          catch { cancelDelivery(); }
        };
        // Keep quiet retrieval/model periods below proxy idle timeouts. Heartbeats
        // carry no answer or status so both live and preview clients ignore them.
        const heartbeat = claim.run ? setInterval(() => emit({ type: 'heartbeat' }), 15_000) : undefined;
        if (!claim.run) { emit({ type: 'done', thread: claim.thread! }); close(); return; }
        heartbeat?.unref?.();
        request.signal.addEventListener('abort', close, { once: true });
        if (request.signal.aborted) close();
        // A browser disconnect stops delivery, while a server-owned deadline controls execution.
        void (async () => {
          const signal = AbortSignal.timeout(TUTOR_EXECUTION_MS);
          let raw = claim.retained?.raw ?? '';
          let retained: RetainedLectureChatAnswer | undefined = claim.retained;
          let saving = Boolean(retained);
          try {
            if (retained) {
              emit({ type: 'status', message: '正在恢复已经生成的答复…' });
              const thread = await finishLectureChatRequest(stored, claim.token, retained.answer, retained.citations, retained.raw, guard(false));
              emit({ type: 'done', thread });
              return;
            }
            emit({ type: 'status', message: '正在组织回答…' });
            const history = await readLectureChatHistory(context, context.writable);
            const completeRequests = new Set(history.thread.messages.filter(message => message.role === 'assistant').map(message => message.requestId));
            const priorQuestion = history.thread.messages.filter(message => message.role === 'student'
              && completeRequests.has(message.requestId) && message.requestId !== input.requestId).at(-1);
            const activeReferences = stored.references ?? [];
            const currentQuestion = lectureChatQuestionText(input.message, activeReferences);
            const evidenceQuery = priorQuestion ? `当前问题：${currentQuestion}\n本页上一问题：${lectureChatQuestionText(priorQuestion.content, priorQuestion.references)}` : currentQuestion;
            const [evidence, model] = await Promise.all([
              resolveLectureChatEvidence(context, evidenceQuery, signal),
              withTeacherOrganizationAi(auth.claims.role === 'teacher' ? auth.claims.sub : undefined, () => resolveKnowledgeTutorModel(teacherPreview ? undefined : 'lecture-chat')),
            ]);
            signal.throwIfAborted();
            const messages = lectureChatModelHistory(history.thread.messages, input.requestId);
            const visualReferences = activeReferences.some(reference => reference.type === 'image' || reference.type === 'chart');
            const currentContent: UserModelMessage['content'] = [{ type: 'text', text: currentQuestion }];
            if (visualReferences) {
              if (!model.modelInfo?.capabilities?.vision) {
                throw new PlatformError('LECTURE_CHAT_VISION_UNAVAILABLE', '当前答疑模型暂不支持读取图片，请保留引用并稍后重试。', 503);
              }
              if (!context.slideScene) throw new PlatformError('LECTURE_CHAT_REFERENCE_CHANGED', '页面内容已更新，请重新选择引用。', 409);
              let images: Awaited<ReturnType<typeof resolveLectureChatReferenceImages>>;
              try {
                const mediaHeaders = new Headers({ 'x-openpbl-role': teacherPreview ? 'teacher' : 'student' });
                const cookie = request.headers.get('cookie');
                if (cookie) mediaHeaders.set('cookie', cookie);
                images = await resolveLectureChatReferenceImages(context.slideScene, context.sceneFingerprint,
                  activeReferences.map(reference => reference.elementId), signal, {
                    authorizeMediaPath: async mediaPath => {
                      const prefix = '/api/openmaic/classroom-media/';
                      if (!mediaPath.startsWith(prefix)) return false;
                      const [classroomId, ...parts] = mediaPath.slice(prefix.length).split('/').map(decodeURIComponent);
                      return !(await authorizeClassroomMediaRead(new Request(request.url, { headers: mediaHeaders, signal }), classroomId, parts));
                    },
                    readUploadAsset: async (pathname, assetSignal) => {
                      const match = /^\/api\/uploads\/([a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.exec(pathname);
                      if (!match) return new Response(null, { status: 404 });
                      // Reuse the exact download authorization and streaming path,
                      // without HTTP, admin identity, range or accel-redirect headers.
                      const { GET: readUpload } = await import('@/app/api/uploads/[id]/route');
                      return readUpload(new Request(new URL(pathname, request.url), { headers: mediaHeaders, signal: assetSignal }),
                        { params: Promise.resolve({ id: match[1] }) });
                    },
                  });
              } catch (error) {
                if (signal.aborted) throw error;
                throw new PlatformError('LECTURE_CHAT_REFERENCE_CAPTURE_FAILED', '引用图片暂时无法读取，问题和引用已保留，请稍后重试。', 503);
              }
              for (const picture of images) currentContent.push({ type: 'text', text: picture.label },
                { type: 'file', data: picture.image, mediaType: 'image/png' });
            }
            const filter = createLectureChatTextFilter();
            await withClassroomAiUsage({ feature: teacherPreview ? 'teacher-preview-lecture-chat' : 'lecture-chat', courseId,
              ...(!teacherPreview ? { studentId: stored.studentId } : {}), requestId: input.requestId },
              () => withClassroomAiCapacity(async () => {
                const result = streamLLM({ model: model.model,
                  system: lectureChatSystemPrompt(context, evidence, activeReferences, input.message),
                  messages: [...messages, { role: 'user', content: visualReferences ? currentContent : currentQuestion }], abortSignal: signal, maxRetries: 0 }, 'lecture-chat', model.thinkingConfig);
                let finished = false;
                for await (const part of result.fullStream) {
                  signal.throwIfAborted();
                  if (part.type === 'error') throw part.error;
                  if (part.type === 'finish') finished = true;
                  if (part.type === 'text-delta') {
                    raw += part.text;
                    const text = filter.push(part.text);
                    if (text) emit({ type: 'delta', text });
                  }
                }
                if (!finished) throw new PlatformError('LECTURE_CHAT_INCOMPLETE_OUTPUT', '答复未完整生成，请重新提问。', 502);
                const reason = await result.finishReason;
                signal.throwIfAborted();
                if (reason !== 'stop') {
                  throw new PlatformError('LECTURE_CHAT_INCOMPLETE_OUTPUT', '答复未完整生成，请重新提问。', 502);
                }
                const tail = filter.flush();
                if (tail) emit({ type: 'delta', text: tail });
                const answer = lectureChatAnswer(raw, evidence.citations);
                if (!answer.content) throw new PlatformError('LECTURE_CHAT_EMPTY_OUTPUT', '没有生成完整答复，请重新提问。', 502);
                if (answer.unknownReferences) logger.warn({ event: 'lecture-chat-reference-removed', courseId, requestId: input.requestId }, 'Unknown source marker removed');
                retained = { answer: answer.content, citations: answer.citations, raw };
                saving = true;
                await retainLectureChatAnswer(stored, claim.token, retained, guard(false));
                const thread = await finishLectureChatRequest(stored, claim.token, answer.content, answer.citations, raw, guard(false));
                emit({ type: 'done', thread });
              }, signal));
          } catch (error) {
            const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;
            const code = error instanceof PlatformError ? error.code : saving ? 'LECTURE_CHAT_SAVE_FAILED'
              : status === 401 || status === 403 ? 'AI_PROVIDER_ACCESS_DENIED'
              : signal.aborted ? 'LECTURE_CHAT_TIMEOUT' : 'LECTURE_CHAT_GENERATION_FAILED';
            let persisted = true;
            try { await failLectureChatRequest(stored, claim.token, code, raw, retained); }
            catch { persisted = false; logger.error({ event: 'lecture-chat-failure-save-failed', courseId, requestId: input.requestId }, 'Lecture chat failure could not be saved'); }
            emit({ type: 'error', error: persisted ? code : 'LECTURE_CHAT_SAVE_FAILED',
              message: !persisted ? '答复状态保存失败，请稍后回看本页问答确认结果。'
                : code === 'AI_PROVIDER_ACCESS_DENIED' ? 'AI 答疑暂时不可用，请联系教师检查模型服务授权。问题已保留。'
                : code === 'LECTURE_CHAT_SAVE_FAILED' ? '答复保存失败，请重试以恢复已经生成的回答。'
                : signal.aborted ? '答复超时，请重新发送问题。'
                : error instanceof PlatformError ? error.message : '答复未完成，请重新发送问题。' });
          } finally { close(); }
        })();
      },
      cancel() { cancelDelivery(); },
    });
    return new Response(stream, { headers: { ...privateHeaders, 'Cache-Control': 'private, no-store, no-transform',
      'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' } });
  } catch (error) { return errorResponse(error); }
}

export const GET = withHttpMetrics('GET', '/api/courses/:courseId/lecture-chat', getHistory);
export const POST = withHttpMetrics('POST', '/api/courses/:courseId/lecture-chat', postQuestion);
