import { teachingAnimationPolicyForNewRequest } from '@/lib/openmaic/teaching-animation/policy';

/** Deployment latch is set only after paired first-draft quality acceptance.
 * Call only while creating a request; a resumed job keeps its saved policy. */
export function newCourseTeachingAnimationPolicy(env: Partial<NodeJS.ProcessEnv> = process.env) {
  return teachingAnimationPolicyForNewRequest(env.COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED === 'true');
}
