import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import type { Course, CourseContent, TeachingBlueprintSection } from '@/lib/session/types';
import type { TeachingBlueprintInput } from './teaching-blueprint';
import type { CourseTextbookFigureResource } from '@/lib/textbook/course-evidence-types';

export const TEST_LESSON_PLAN_STEP = 'course-design:test-lesson-plan';

export function testLessonPlanningConflict(reason: string): Error {
  return Object.assign(new Error(`首小节续生成已停止；已验收的课堂与检查点均已保留。具体原因：${reason}`), {
    code: 'TEST_LESSON_PLANNING_CONFLICT', isRetryable: false,
  });
}

export type TestLessonPlanCheckpoint = {
  schemaVersion: 1;
  sourceFingerprint: string;
  inputFingerprint: string;
  modelFingerprint: string;
  input: TeachingBlueprintInput;
  textbookFigureResources: CourseTextbookFigureResource[];
};

/** Output and queue transitions do not change the immutable authoring source. */
export function testLessonPlanningSourceFingerprint(course: Course, content: CourseContent, request: object): string {
  const stableRequest = { ...request } as Record<string, unknown>;
  for (const key of ['generationScope', 'testSectionId', 'testLessonExpansion', 'resumeFromOutlineReview',
    'resumeReviewKind', 'reviewActorId', 'capacityDecisionAccepted', 'generationRecovery',
    'transientRecoveryCount', 'savedFirstDraftReplay']) delete stableRequest[key];
  return fingerprintGenerationValue({ request: stableRequest, name: course.name, subject: course.subject,
    grade: course.grade, hours: course.hours, learningObjectives: course.learningObjectives,
    drivingQuestion: course.drivingQuestion, expectedOutcome: course.expectedOutcome,
    knowledgePoints: content.knowledgePoints, knowledgeGraph: content.knowledgeGraph,
    knowledgeScopePlan: content.knowledgeScopePlan, moduleTimingPlan: content.moduleTimingPlan,
    stagePlan: content.stagePlan, teachingRequirements: content.teachingRequirements });
}

export function assertRetainedTeachingPrefix(input: TeachingBlueprintInput, sections: readonly TeachingBlueprintSection[]): void {
  if (!sections.length || sections.length > (input.sectionPlans?.length ?? 0)
    || sections.some((section, index) => {
      const plan = input.sectionPlans?.[index];
      return section.contentMode !== 'spoken' || section.title !== plan?.title
        || fingerprintGenerationValue(section.knowledgePointIds) !== fingerprintGenerationValue(plan.knowledgePointIds);
    })) throw testLessonPlanningConflict('已验收首小节与原课程规划不一致，保留原稿，不能自动扩展');
}
