'use client';

import { createContext, useContext } from 'react';
import type { Scene } from '@openmaic/lib/types/stage';

/** Course review permits playback and navigation without recording new learning. */
export const StudentCourseReviewContext = createContext(false);

export type StudentLearningCompletion = {
  mainScenes: readonly Scene[];
  completedSceneIds: ReadonlySet<string>;
  playbackPercentByScene?: ReadonlyMap<string, number>;
  savedSceneIds: ReadonlySet<string>;
};

export const StudentLearningCompletionContext = createContext<StudentLearningCompletion | undefined>(undefined);

export function useStudentCourseReview(): boolean {
  return useContext(StudentCourseReviewContext);
}
