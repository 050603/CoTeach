import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@openmaic/lib/hooks/use-i18n';
import { useStageStore } from '@openmaic/lib/store';
import type { Scene } from '@openmaic/lib/types/stage';
import type { KnowledgeLectureAttempt } from '@/lib/session/types';
import { QuizView } from '@/components/openmaic/scene-renderers/quiz-view';
import { ClassroomCompletePageConnected } from '@/components/openmaic/scene-renderers/classroom-complete';
import { TeacherPreviewLearningProvider } from './teacher-preview-learning';
import { teacherPreviewQuizStorageSceneId } from './teacher-preview-context';

vi.mock('@/components/views/student/knowledge-lecture-board', () => ({
  KnowledgeLectureBoard: ({ attempt, teacherPreview, onClose }: { attempt: KnowledgeLectureAttempt; teacherPreview: boolean; onClose: () => void }) =>
    <div role="dialog" aria-label="助教讲解" data-teacher-preview={teacherPreview}>
      <p>{attempt.questions[0].answer}</p><p>{attempt.questions[0].options?.[0].label}</p><button onClick={onClose}>关闭讲解</button>
    </div>,
}));

const question = { id: 'choice', type: 'single' as const, question: '哪项属于观察证据？', points: 2,
  options: [{ value: 'A', label: '原始观察记录' }, { value: 'B', label: '未经证实的猜想' }], answer: ['A'], analysis: '直接观察保留真实证据。' };
const scene = { id: 'shared-preview-scene', type: 'quiz', content: { type: 'quiz', questions: [question] } } as Scene;
const stageBefore = useStageStore.getState();

afterEach(() => {
  localStorage.clear();
  useStageStore.setState({ scenes: stageBefore.scenes, currentSceneId: stageBefore.currentSceneId, stage: stageBefore.stage });
});

describe('teacher preview learning', () => {
  it('submits, reviews, explains and continues with isolated teacher answers', async () => {
    useStageStore.setState({ scenes: [scene], currentSceneId: scene.id });
    localStorage.setItem(`quizAnswers:${scene.id}`, JSON.stringify({ choice: 'B' }));
    localStorage.setItem(`quizResults:${scene.id}`, JSON.stringify([{ questionId: 'choice', status: 'incorrect', correct: false, earned: 0 }]));
    localStorage.setItem(`quizDraft:${scene.id}`, JSON.stringify({ choice: 'B' }));
    const studentBefore = { ...localStorage };
    const playback = vi.fn();
    window.addEventListener('openmaic:playback-activity-complete', playback);
    const view = render(<I18nProvider locale="zh-CN"><TeacherPreviewLearningProvider courseId="course" classroomId="classroom">
      <QuizView questions={[question]} sceneId={scene.id} stagedPlayback />
    </TeacherPreviewLearningProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /开始答题|Start Quiz/ }));
    fireEvent.click(await screen.findByRole('button', { name: /原始观察记录/ }));
    fireEvent.click(screen.getByRole('button', { name: /提交答案|Submit Answers/ }));
    fireEvent.click(await screen.findByRole('button', { name: '助教讲解' }));
    expect(screen.getByRole('dialog', { name: '助教讲解' })).toHaveAttribute('data-teacher-preview', 'true');
    expect(screen.getByRole('dialog', { name: '助教讲解' })).toHaveTextContent('A原始观察记录');
    fireEvent.click(screen.getByRole('button', { name: '关闭讲解' }));
    fireEvent.click(screen.getByRole('button', { name: '我已经理解，可以继续' }));
    expect(playback.mock.calls.map(([event]) => (event as CustomEvent).detail.purpose)).toEqual(['quiz-submit', 'quiz']);
    const storageSceneId = teacherPreviewQuizStorageSceneId('course', 'classroom', scene.id);
    expect(JSON.parse(localStorage.getItem(`quizAnswers:${storageSceneId}`)!)).toEqual({ choice: 'A' });
    expect(JSON.parse(localStorage.getItem(`quizResults:${storageSceneId}`)!)[0].earned).toBe(2);
    for (const [key, value] of Object.entries(studentBefore)) expect(localStorage.getItem(key)).toBe(value);
    view.unmount();
    window.removeEventListener('openmaic:playback-activity-complete', playback);
  });

  it('summarizes only this preview and ignores a student submission for the same scene', async () => {
    useStageStore.setState({ scenes: [scene], currentSceneId: scene.id });
    localStorage.setItem(`quizAnswers:${scene.id}`, JSON.stringify({ choice: 'A' }));
    localStorage.setItem(`quizResults:${scene.id}`, JSON.stringify([{ questionId: 'choice', status: 'correct', correct: true, earned: 2 }]));
    const storageSceneId = teacherPreviewQuizStorageSceneId('course', 'classroom', scene.id);
    render(<I18nProvider locale="zh-CN"><TeacherPreviewLearningProvider courseId="course" classroomId="classroom">
      <ClassroomCompletePageConnected />
    </TeacherPreviewLearningProvider></I18nProvider>);
    expect(screen.getByText('已提交', { selector: 'dt' }).nextElementSibling).toHaveTextContent('0 / 1 题');
    act(() => {
      localStorage.setItem(`quizAnswers:${storageSceneId}`, JSON.stringify({ choice: 'A' }));
      localStorage.setItem(`quizResults:${storageSceneId}`, JSON.stringify([{ questionId: 'choice', status: 'correct', correct: true, earned: 2 }]));
      window.dispatchEvent(new StorageEvent('storage', { key: `quizResults:${storageSceneId}` }));
    });
    await waitFor(() => expect(screen.getByText('已提交', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1 / 1 题'));
    expect(screen.getByText('正确率', { selector: 'dt' }).nextElementSibling).toHaveTextContent('100%');
  });

  it('does not intercept student explain events when disabled', () => {
    useStageStore.setState({ scenes: [scene], currentSceneId: scene.id });
    render(<TeacherPreviewLearningProvider enabled={false} courseId="course" classroomId="classroom"><p>学生课程</p></TeacherPreviewLearningProvider>);
    act(() => window.dispatchEvent(new CustomEvent('openpbl:knowledge-lecture-explain-question', { detail: { sceneId: scene.id, questionId: question.id } })));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('remounts quiz state and closes the old board when the teacher identity changes', async () => {
    useStageStore.setState({ scenes: [scene], currentSceneId: scene.id });
    const firstKey = teacherPreviewQuizStorageSceneId('course', 'classroom', scene.id, 'teacher-a');
    localStorage.setItem(`quizAnswers:${firstKey}`, JSON.stringify({ choice: 'A' }));
    localStorage.setItem(`quizResults:${firstKey}`, JSON.stringify([{ questionId: 'choice', status: 'correct', correct: true, earned: 2 }]));
    const preview = (teacherId: string) => <I18nProvider locale="zh-CN"><TeacherPreviewLearningProvider courseId="course" classroomId="classroom" teacherId={teacherId}>
      <QuizView questions={[question]} sceneId={scene.id} />
    </TeacherPreviewLearningProvider></I18nProvider>;
    const view = render(preview('teacher-a'));
    fireEvent.click(await screen.findByRole('button', { name: '助教讲解' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    view.rerender(preview('teacher-b'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: /开始答题|Start Quiz/ })).toBeVisible());
    expect(localStorage.getItem(`quizAnswers:${teacherPreviewQuizStorageSceneId('course', 'classroom', scene.id, 'teacher-b')}`)).toBeNull();
    expect(JSON.parse(localStorage.getItem(`quizAnswers:${firstKey}`)!)).toEqual({ choice: 'A' });
  });
});
