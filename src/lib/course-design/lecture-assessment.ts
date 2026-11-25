import type { TeachingBlueprint } from '@/lib/session/types';

/** New design jobs pin the rule so an interrupted course keeps its accepted assessment layout. */
export const SHORT_LECTURE_ASSESSMENT_POLICY = 'lecture-end-through-20-v2';
export type LectureAssessmentPolicy = typeof SHORT_LECTURE_ASSESSMENT_POLICY | 'lecture-end-under-20-v1';
export const LECTURE_ASSESSMENT_ID = 'ai-learning-final-check';

export function usesLectureEndAssessment(policy: unknown, stageMinutes: number) {
  if (!(stageMinutes > 0)) return false;
  return policy === SHORT_LECTURE_ASSESSMENT_POLICY ? stageMinutes <= 20
    : policy === 'lecture-end-under-20-v1' && stageMinutes < 20;
}

export function assessmentTeachingUnitIds(blueprint: TeachingBlueprint | undefined, sectionId?: string): string[] {
  if (!blueprint || !sectionId) return [];
  const sections = blueprint.lectureEndAssessmentSectionId && sectionId === LECTURE_ASSESSMENT_ID
    ? blueprint.sections : blueprint.sections.filter(section => section.id === sectionId);
  return sections.flatMap(section => section.units.map(unit => unit.id));
}
