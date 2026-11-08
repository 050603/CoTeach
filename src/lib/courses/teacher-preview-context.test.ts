// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthClaims } from '@/lib/auth/session';
import type { PlatformDb } from '@/lib/platform/access';
import type { Scene } from '@openmaic/lib/types/stage';

const mocks = vi.hoisted(() => ({ access: vi.fn(), user: vi.fn(), template: vi.fn(), instance: vi.fn(),
  classroom: vi.fn(), previewOwner: vi.fn(), preview: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: {} }));
vi.mock('@/lib/platform/access', () => ({ canAccessLegacyCourse: mocks.access, getPlatformUser: mocks.user }));
vi.mock('@/lib/course-generation/generation-preview', () => ({ findCourseGenerationPreviewCourseId: mocks.previewOwner,
  loadCourseGenerationPreviewClassroom: mocks.preview }));
vi.mock('@openmaic/lib/server/classroom-storage', () => ({ isValidClassroomId: (id: string) => /^[a-zA-Z0-9_-]+$/.test(id), readClassroom: mocks.classroom }));

import { loadTeacherPreviewLectureChatContext, loadTeacherPreviewPage } from './teacher-preview-context';

const claims = { sub: 'teacher', role: 'teacher', sv: 2 } as AuthClaims;
const db = { classroomTemplate: { findUnique: mocks.template }, classroomInstance: { findUnique: mocks.instance } } as unknown as PlatformDb;
const page = { classroomId: 'lecture', sceneId: 'scene' };
const slide = { id: 'scene', type: 'slide', title: '权威定义', actions: [{ id: 'speech', type: 'speech', text: '原始讲解' }],
  knowledgePointIds: ['knowledge'], content: { type: 'slide', canvas: { elements: [{ type: 'text', content: '<p>原始定义</p>' }] } } } as unknown as Scene;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue(true);
  mocks.user.mockResolvedValue({ id: 'teacher', role: 'teacher', sessionVersion: 2 });
  mocks.template.mockResolvedValue({ versions: [{ id: 'version', snapshot: { schemaVersion: 2, kind: 'pbl-course', design: {
    name: '课程', stages: [], aiLearningClassroomId: 'lecture', content: { knowledgePoints: [{ id: 'knowledge', name: '原始概念' }] },
  } } }] });
  mocks.instance.mockResolvedValue(null);
  mocks.classroom.mockResolvedValue({ scenes: [slide] });
  mocks.previewOwner.mockResolvedValue(null);
});

describe('teacher preview authored context', () => {
  it('uses the authenticated teacher without reading or creating any student participation', async () => {
    const context = await loadTeacherPreviewLectureChatContext('course', claims, page, { actionIndex: 1 }, db);
    expect(context).toMatchObject({ studentId: 'teacher', teacherPreview: true, participationId: null, offeringId: null,
      templateVersionId: 'version', writable: true, blockedByQuiz: false, currentSpeech: '原始讲解', knowledgePointNames: ['原始概念'] });
    expect(context.pageText).toContain('原始定义');
    expect(mocks.access).toHaveBeenCalledWith(claims, 'course', 'read', db);
    expect(mocks.instance).not.toHaveBeenCalled();
  });

  it('rejects student identities, expired sessions, foreign courses, classrooms and teacher-only pages', async () => {
    await expect(loadTeacherPreviewPage('course', { ...claims, role: 'student', studentName: '学生' }, page, db)).rejects.toMatchObject({ status: 403 });
    await expect(loadTeacherPreviewPage('course', { ...claims, sv: 1 }, page, db)).rejects.toMatchObject({ status: 401 });
    mocks.access.mockResolvedValueOnce(false);
    await expect(loadTeacherPreviewPage('course', claims, page, db)).rejects.toMatchObject({ status: 403 });
    await expect(loadTeacherPreviewPage('course', claims, { ...page, classroomId: 'foreign' }, db)).rejects.toMatchObject({ code: 'FORBIDDEN_PAGE' });
    mocks.classroom.mockResolvedValueOnce({ scenes: [{ ...slide, audience: 'teacher' }] });
    await expect(loadTeacherPreviewPage('course', claims, page, db)).rejects.toMatchObject({ code: 'SCENE_NOT_FOUND' });
  });

  it('resolves growing generation previews only through the matching task owner', async () => {
    const previewPage = { ...page, classroomId: 'course-generation-preview-job' };
    mocks.previewOwner.mockResolvedValue('foreign-course');
    await expect(loadTeacherPreviewPage('course', claims, previewPage, db)).rejects.toMatchObject({ code: 'FORBIDDEN_PAGE' });
    mocks.previewOwner.mockResolvedValue('course');
    mocks.preview.mockResolvedValue({ scenes: [slide] });
    expect((await loadTeacherPreviewPage('course', claims, previewPage, db)).scene).toEqual(slide);
    expect(mocks.preview).toHaveBeenCalledWith(previewPage.classroomId);
  });

  it('includes authored quiz answers for teacher follow-up and fingerprints page changes', async () => {
    const first = await loadTeacherPreviewLectureChatContext('course', claims, page, { actionIndex: 0 }, db);
    mocks.classroom.mockResolvedValue({ scenes: [{ ...slide, type: 'quiz', actions: [], content: { type: 'quiz', questions: [
      { id: 'question', type: 'single', question: '为什么选择 A？', answer: ['A'], analysis: '原始解析', options: [{ value: 'A', label: '真实选项' }] },
    ] } }] });
    const quiz = await loadTeacherPreviewLectureChatContext('course', claims, page, { actionIndex: 0 }, db);
    expect(quiz.pageText).toContain('原始解析');
    expect(quiz.pageText).toContain('真实选项');
    expect(quiz.sceneFingerprint).not.toBe(first.sceneFingerprint);
    await expect(loadTeacherPreviewLectureChatContext('course', claims, page, { actionIndex: 1 }, db))
      .rejects.toMatchObject({ code: 'INVALID_POSITION' });
  });

  it('isolates question histories within one quiz and rejects foreign question references', async () => {
    mocks.classroom.mockResolvedValue({ scenes: [{ ...slide, type: 'quiz', actions: [], content: { type: 'quiz', questions: [
      { id: 'one', type: 'single', question: '第一题', answer: ['A'], analysis: '第一题解析' },
      { id: 'two', type: 'single', question: '第二题', answer: ['B'], analysis: '第二题解析' },
    ] } }] });
    const one = await loadTeacherPreviewLectureChatContext('course', claims, { ...page, teacherPreviewQuestionId: 'one' }, { actionIndex: 0 }, db);
    const two = await loadTeacherPreviewLectureChatContext('course', claims, { ...page, teacherPreviewQuestionId: 'two' }, { actionIndex: 0 }, db);
    expect(one.sceneFingerprint).not.toBe(two.sceneFingerprint);
    expect(one.pageText).toContain('第一题解析');
    expect(one.pageText).not.toContain('第二题解析');
    expect(two.pageText).toContain('第二题解析');
    await expect(loadTeacherPreviewLectureChatContext('course', claims, { ...page, teacherPreviewQuestionId: 'foreign' }, { actionIndex: 0 }, db))
      .rejects.toMatchObject({ code: 'QUESTION_CONTEXT_NOT_FOUND' });
  });

  it('detects adopted source changes inside the same draft version without invalidating unrelated course edits', async () => {
    const first = await loadTeacherPreviewLectureChatContext('course', claims, page, { actionIndex: 0 }, db);
    const template = await mocks.template.mock.results.at(-1)!.value;
    template.versions[0].snapshot.design.summary = '无关的课程简介修改';
    const sameSource = await loadTeacherPreviewLectureChatContext('course', claims, page, { actionIndex: 0 }, db);
    expect(sameSource.sceneFingerprint).toBe(first.sceneFingerprint);
    template.versions[0].snapshot.design.content.textbookSelections = [{ revisionId: 'new-textbook', sectionIds: [], primary: true }];
    const newSource = await loadTeacherPreviewLectureChatContext('course', claims, page, { actionIndex: 0 }, db);
    expect(newSource.templateVersionId).toBe(first.templateVersionId);
    expect(newSource.sceneFingerprint).not.toBe(first.sceneFingerprint);
  });
});
