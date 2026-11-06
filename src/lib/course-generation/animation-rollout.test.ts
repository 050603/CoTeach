import { describe, expect, it } from 'vitest';
import { newCourseTeachingAnimationPolicy } from './animation-rollout';

describe('new animation policy quality gate', () => {
  it('keeps the accepted policy until paired quality acceptance is explicitly recorded', () => {
    expect(newCourseTeachingAnimationPolicy({})).toBe('teaching-animation-v5');
    expect(newCourseTeachingAnimationPolicy({ COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED: 'false' })).toBe('teaching-animation-v5');
    expect(newCourseTeachingAnimationPolicy({ COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED: 'true' })).toBe('teaching-animation-v6');
  });
});
