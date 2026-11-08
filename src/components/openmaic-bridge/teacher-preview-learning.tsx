'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useStageStore } from '@openmaic/lib/store';
import { calculateQuizScore } from '@openmaic/lib/quiz/grading';
import { readSubmittedState } from '@openmaic/lib/quiz/persistence';
import type { Scene } from '@openmaic/lib/types/stage';
import type { KnowledgeLectureAttempt } from '@/lib/session/types';
import { KnowledgeLectureBoard } from '@/components/views/student/knowledge-lecture-board';
import { useTeachingKnowledgeGraph } from './knowledge-graph-context';
import { TeacherPreviewLearningContext, teacherPreviewQuizStorageSceneId } from './teacher-preview-context';

/** Project the same authored quiz and the teacher's isolated practice answers. */
function previewAttempt(scene: Scene, storageSceneId: string): KnowledgeLectureAttempt | undefined {
  if (scene.content?.type !== 'quiz') return undefined;
  const submitted = readSubmittedState(storageSceneId);
  const results = submitted?.kind === 'reviewing' ? submitted.results : [];
  const grades = new Map(results.map(result => [result.questionId, result]));
  const score = calculateQuizScore(scene.content.questions, results);
  return {
    id: `teacher-preview:${scene.id}`,
    sectionId: scene.lectureSectionId ?? '',
    quizOutlineId: scene.outlineId || scene.id,
    runtimeSceneId: scene.id,
    submittedAt: '',
    score: score.earned,
    maxScore: score.possible,
    knowledgePointIds: scene.knowledgePointIds ?? [],
    questions: scene.content.questions.map(question => {
      const rawAnswer = submitted?.answers[question.id] ?? '';
      const grade = grades.get(question.id);
      const pairs = question.matchingPairs;
      return {
        questionId: question.id, prompt: question.question, options: question.options,
        matchingOptions: pairs ? {
          left: pairs.map(pair => pair.left),
          right: (pairs.length > 1 ? [...pairs.slice(1), pairs[0]!] : pairs).map(pair => pair.right),
        } : undefined,
        rawAnswer, answer: Array.isArray(rawAnswer) ? rawAnswer.join('、') : rawAnswer,
        questionType: question.type, questionFormat: question.format,
        points: question.points ?? 1, earned: grade?.earned ?? 0, correct: grade?.correct ?? null,
        gradingStatus: grade?.status === 'pending' ? 'pending' : grade ? 'graded' : undefined,
        feedback: grade?.aiComment ?? '', authoredAnalysis: question.analysis,
        referenceAnswer: question.referenceAnswer || question.answer?.join('、'),
        knowledgePointIds: question.knowledgePointIds ?? scene.knowledgePointIds ?? [],
      };
    }),
  };
}

export function TeacherPreviewLearningProvider({
  enabled = true, courseId, classroomId, teacherId, children,
}: {
  enabled?: boolean;
  courseId?: string;
  classroomId: string;
  teacherId?: string;
  children: ReactNode;
}) {
  const { points } = useTeachingKnowledgeGraph();
  const knowledgePointNames = useMemo(() => new Map(points.map(point => [point.id, point.name])), [points]);
  const context = useMemo(() => ({
    enabled,
    quizStorageSceneId: (sceneId: string) => enabled
      ? teacherPreviewQuizStorageSceneId(courseId, classroomId, sceneId, teacherId) : sceneId,
  }), [enabled, courseId, classroomId, teacherId]);
  const [review, setReview] = useState<{ attempt: KnowledgeLectureAttempt; questionId: string; courseId: string; classroomId: string; teacherId?: string }>();

  useEffect(() => {
    if (!enabled || !courseId) return;
    const explain = (event: Event) => {
      const detail = (event as CustomEvent<{ sceneId?: string; questionId?: string }>).detail;
      if (!detail?.sceneId || !detail.questionId) return;
      const stage = useStageStore.getState();
      if (stage.currentSceneId !== detail.sceneId) return;
      const scene = stage.scenes.find(item => item.id === detail.sceneId);
      if (!scene) return;
      const attempt = previewAttempt(scene, context.quizStorageSceneId(scene.id));
      if (attempt?.questions.some(question => question.questionId === detail.questionId)) {
        setReview({ attempt, questionId: detail.questionId, courseId, classroomId, teacherId });
      }
    };
    window.addEventListener('openpbl:knowledge-lecture-explain-question', explain);
    return () => window.removeEventListener('openpbl:knowledge-lecture-explain-question', explain);
  }, [enabled, courseId, classroomId, teacherId, context]);

  return <TeacherPreviewLearningContext.Provider key={enabled ? teacherId ?? '' : 'student'} value={context}>
    {children}
    {enabled && courseId && review && review.courseId === courseId && review.classroomId === classroomId && review.teacherId === teacherId ? <KnowledgeLectureBoard
      key={`${teacherId ?? ''}:${classroomId}:${review.attempt.id}:${review.questionId}`}
      attempt={review.attempt} courseId={courseId} classroomId={classroomId} teacherId={teacherId} teacherPreview
      studentId="" initialQuestionId={review.questionId} initialThreads={[]}
      knowledgePointNames={knowledgePointNames} onClose={() => setReview(undefined)}
    /> : null}
  </TeacherPreviewLearningContext.Provider>;
}
