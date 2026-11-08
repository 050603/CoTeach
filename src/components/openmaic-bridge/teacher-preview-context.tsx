'use client';

import { createContext, useContext } from 'react';

const studentSceneId = (sceneId: string) => sceneId;

export const TeacherPreviewLearningContext = createContext({
  enabled: false,
  quizStorageSceneId: studentSceneId,
});

/** Teacher practice must never read or replace a learner's answers. */
export function teacherPreviewQuizStorageSceneId(courseId: string | undefined, classroomId: string, sceneId: string, teacherId?: string): string {
  return `teacher-preview:${[teacherId ?? '', courseId ?? '', classroomId, sceneId].map(encodeURIComponent).join(':')}`;
}

export function useTeacherPreviewLearning() {
  return useContext(TeacherPreviewLearningContext);
}
