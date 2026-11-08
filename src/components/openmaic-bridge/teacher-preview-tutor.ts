import type { KnowledgeLectureTutorThread } from '@/lib/session/types';
import type { LectureChatHistory, LectureChatStreamEvent, LectureChatThread } from '@/lib/courses/lecture-chat-types';
import { browserRandomUUID } from '@/lib/browser/random-uuid';

type PreviewQuestion = {
  courseId: string;
  classroomId: string;
  sceneId: string;
  attemptId: string;
  questionId: string;
  teacherId?: string;
  practiceAnswer?: string;
};

function previewThread(thread: LectureChatThread, question: PreviewQuestion): KnowledgeLectureTutorThread {
  const now = new Date().toISOString();
  return {
    id: thread.id, attemptId: question.attemptId, questionId: question.questionId,
    messages: thread.messages, boardNotes: [],
    createdAt: thread.messages[0]?.createdAt ?? now,
    updatedAt: thread.messages.at(-1)?.createdAt ?? now,
  };
}

function endpoint(question: PreviewQuestion): string {
  return `/api/courses/${encodeURIComponent(question.courseId)}/lecture-chat`;
}

async function history(question: PreviewQuestion, signal: AbortSignal): Promise<LectureChatHistory> {
  const query = new URLSearchParams({ teacherPreview: 'true', teacherPreviewQuestionId: question.questionId, classroomId: question.classroomId, sceneId: question.sceneId });
  const response = await fetch(`${endpoint(question)}?${query}`, {
    headers: { 'X-OpenPBL-Role': 'teacher' }, cache: 'no-store', signal,
  });
  if (!response.ok) throw new Error('暂时无法恢复助教答复，请重试。');
  return await response.json() as LectureChatHistory;
}

export async function readTeacherPreviewTutor(question: PreviewQuestion): Promise<KnowledgeLectureTutorThread> {
  return previewThread((await history(question, AbortSignal.timeout(20_000))).thread, question);
}

/** The server owns the durable claim; a lost reply retains the same request id. */
export async function sendTeacherPreviewTutor(question: PreviewQuestion, prompt: string, message: string): Promise<KnowledgeLectureTutorThread> {
  const prefix = `关于题目“${prompt.slice(0, 120)}”${question.practiceAnswer ? `，我的预览作答是“${question.practiceAnswer.slice(0, 240)}”` : ''}：`;
  const content = `${prefix}${message.slice(0, Math.max(1, 1000 - prefix.length))}`;
  const key = `openpbl:teacher-preview-tutor:${JSON.stringify([question.teacherId ?? '', question.courseId, question.classroomId, question.sceneId, question.questionId, content])}`;
  let requestId = browserRandomUUID();
  try { requestId = sessionStorage.getItem(key) || requestId; sessionStorage.setItem(key, requestId); } catch { /* In-memory request id still protects this send. */ }
  const signal = AbortSignal.timeout(180_000);
  const response = await fetch(endpoint(question), {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OpenPBL-Role': 'teacher' },
    body: JSON.stringify({ teacherPreview: true, teacherPreviewQuestionId: question.questionId, classroomId: question.classroomId, sceneId: question.sceneId,
      actionIndex: 0, message: content, requestId }), signal,
  });
  const complete = (thread: LectureChatThread) => {
    try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
    return previewThread(thread, question);
  };
  if (response.status === 202 || response.status === 409) {
    // Reading the existing claim never launches another generation request.
    while (!signal.aborted) {
      const saved = await history(question, signal);
      const claim = saved.requests.find(item => item.requestId === requestId);
      if (claim?.status === 'COMPLETED') return complete(saved.thread);
      if (claim?.status === 'FAILED' || claim?.status === 'CANCELLED') {
        if (claim.error !== 'LECTURE_CHAT_SAVE_FAILED') {
          try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
        }
        throw new Error('这次答复未完成，请重试。');
      }
      if (!claim) throw new Error('这次提问尚未确认，请重试恢复。');
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 1500);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    }
    throw new Error('答复仍未完成，请重试查看处理结果。');
  }
  if (!response.ok) {
    const failure = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(failure.message || '助教暂时没有回应，请重试恢复。');
  }
  if (!response.body) throw new Error('答复连接未建立，请重试恢复。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: LectureChatThread | undefined;
  const consume = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as LectureChatStreamEvent;
    if (event.type === 'done') result = event.thread;
    if (event.type === 'error') {
      if (event.error !== 'LECTURE_CHAT_SAVE_FAILED') {
        try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
      }
      throw new Error(event.message || '这次答复未完成，请重试。');
    }
  };
  try {
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        consume(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
      }
      if (chunk.done) break;
    }
    consume(buffer);
  } finally { reader.releaseLock(); }
  if (!result) throw new Error('答复连接中断，请重试恢复已经发出的提问。');
  return complete(result);
}
