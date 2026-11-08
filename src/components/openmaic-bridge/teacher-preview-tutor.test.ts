import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendTeacherPreviewTutor } from './teacher-preview-tutor';

const question = { courseId: 'course', classroomId: 'classroom', sceneId: 'quiz', attemptId: 'preview-attempt', questionId: 'question' };
const savedThread = { id: 'teacher-thread', page: { classroomId: 'classroom', sceneId: 'quiz' }, pageTitle: '小测', messages: [
  { id: 'answer', role: 'assistant', content: '从原始观察记录中查找依据。', createdAt: '2026-11-08T00:00:00Z', requestId: 'request', position: { actionIndex: 0 } },
] };
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

describe('teacher preview tutor recovery', () => {
  it('keeps the same claim after a lost response and reads a completed reply without another generation', async () => {
    const posted: Array<Record<string, unknown>> = [];
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)));
        if (posted.length === 1) throw new TypeError('network lost');
        return new Response(null, { status: 202 });
      }
      return Response.json({ thread: savedThread, requests: [{ requestId: posted[1].requestId, status: 'COMPLETED' }], writable: true });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(sendTeacherPreviewTutor(question, '如何找到证据？', '请解释')).rejects.toThrow('network lost');
    expect(fetch).toHaveBeenCalledOnce();
    const reply = await sendTeacherPreviewTutor(question, '如何找到证据？', '请解释');
    expect(posted[0].requestId).toBe(posted[1].requestId);
    expect(posted[0]).not.toHaveProperty('studentId');
    expect(posted[0]).toMatchObject({ teacherPreview: true, teacherPreviewQuestionId: question.questionId });
    expect(reply.messages[0].content).toBe(savedThread.messages[0].content);
    expect(reply.attemptId).toBe(question.attemptId);
    expect(fetch).toHaveBeenCalledTimes(3);
    const historyUrl = fetch.mock.calls.find(([, init]) => init?.method !== 'POST')![0];
    expect(new URL(historyUrl, 'http://localhost').searchParams.get('teacherPreviewQuestionId')).toBe(question.questionId);
    expect(sessionStorage.length).toBe(0);
  });

  it('does not retry an unconfirmed request and bounds the question context', async () => {
    let posted: Record<string, unknown> = {};
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted = JSON.parse(String(init.body));
        return new Response(null, { status: 202 });
      }
      return Response.json({ thread: savedThread, requests: [], writable: true });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(sendTeacherPreviewTutor(question, '原题'.repeat(500), '问题'.repeat(500))).rejects.toThrow('尚未确认');
    expect(String(posted.message).length).toBeLessThanOrEqual(1000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sessionStorage.length).toBe(1);
  });

  it('grounds a teacher follow-up in the isolated practice answer', async () => {
    let posted: Record<string, unknown> = {};
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      posted = JSON.parse(String(init?.body));
      throw new TypeError('network lost');
    }));
    await expect(sendTeacherPreviewTutor({ ...question, practiceAnswer: 'B' }, '观察时长应如何保持？', '我错在哪里？')).rejects.toThrow('network lost');
    expect(posted.message).toContain('我的预览作答是“B”');
    expect(posted).not.toHaveProperty('studentId');
  });

  it('does not reuse another teacher pending request identity', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      posted.push(JSON.parse(String(init?.body)));
      throw new TypeError('network lost');
    }));
    await expect(sendTeacherPreviewTutor({ ...question, teacherId: 'teacher-a' }, '原题', '同一个问题')).rejects.toThrow('network lost');
    await expect(sendTeacherPreviewTutor({ ...question, teacherId: 'teacher-b' }, '原题', '同一个问题')).rejects.toThrow('network lost');
    expect(posted[0].requestId).not.toBe(posted[1].requestId);
    expect(sessionStorage.length).toBe(2);
  });
});
