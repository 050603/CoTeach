import { describe, expect, it } from 'vitest';
import { isUnrequestedSpokenSectionContinuation, spokenSectionPolicyForSavedRequest } from './saved-spoken-section-policy';
import { savedSpokenSectionPolicy, SPOKEN_SECTION_POLICY, PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY, PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY, PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY, PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY, PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY, PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY, PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY, PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY,
  LEGACY_SPOKEN_SECTION_POLICY } from './teaching-section-authoring';
import { COURSE_GENERATION_POLICY_VERSION, type CourseGenerationPolicyPins } from '@/lib/openmaic/generation/course-generation-policy';

describe('source policy of a durable course request', () => {
  it('keeps an unstarted saved43 section on source15 while a new request adopts source23', () => {
    const oldRequest = { generationPolicyVersion: 'course-first-pass-v43-bound-display-and-visible-stage' } as const;
    const emptyRows = [{ state: { attemptsStarted: 0 } }];
    expect(savedSpokenSectionPolicy(emptyRows, spokenSectionPolicyForSavedRequest(oldRequest)))
      .toBe(PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy(emptyRows, spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })))
      .toBe(SPOKEN_SECTION_POLICY);
  });

  it('keeps an unstarted saved44 section on source16', () => {
    const oldRequest = { generationPolicyVersion: 'course-first-pass-v44-scoped-display-and-input-schema' } as const;
    expect(savedSpokenSectionPolicy([], spokenSectionPolicyForSavedRequest(oldRequest)))
      .toBe(PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY);
  });

  it('keeps an unstarted saved45 section on source17', () => {
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: 'course-first-pass-v45-authoritative-visible-plan' }))
      .toBe(PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY);
  });

  it('keeps saved46 on source18 while current requests use source23', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v46-confirmed-learning-boundaries' } as const;
    const before = structuredClone(saved);
    expect(spokenSectionPolicyForSavedRequest(saved)).toBe(PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('keeps saved47 on source19 without changing a paid request or its fallback', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v47-editable-evidence-and-task-timing' } as const;
    const before = structuredClone(saved);
    expect(spokenSectionPolicyForSavedRequest(saved)).toBe(PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([], spokenSectionPolicyForSavedRequest(saved)))
      .toBe(PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('keeps saved48 and its paid checkpoints on source20 while a new51 request uses source23', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v48-consistent-contract-and-draft-continuation' } as const;
    const before = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    const current = spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION });
    expect(historical).toBe(PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([], historical)).toBe(PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    expect(current).toBe(SPOKEN_SECTION_POLICY);
    expect(current).not.toBe(PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical,
      attemptsStarted: 1, rawResponse: '{}' } }], current)).toBe(PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('keeps saved49 on source21 while only a new51 request selects source23', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v49-explicit-evidence-and-visible-task-plan' } as const;
    const before = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe('source-spoken-section-v21-explicit-comparison-and-demonstration');
    expect(savedSpokenSectionPolicy([], historical)).toBe(PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, attemptsStarted: 1, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY))
      .toBe(PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
    expect(SPOKEN_SECTION_POLICY).toBe('source-spoken-section-v23-manuscript-before-page-projection');
    expect(saved).toEqual(before);
  });

  it('keeps saved50 and paid source22 checkpoints on the confirmed-context source contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v50-scoped-context-and-prerequisite-continuation' } as const;
    const before = structuredClone(saved), historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe('source-spoken-section-v22-confirmed-context-and-prior-references');
    expect(savedSpokenSectionPolicy([], historical)).toBe(PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, attemptsStarted: 1, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY))
      .toBe(PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('honors a paid checkpoint before the fallback policy without inferring a new contract', () => {
    const fallback = spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION });
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY,
      attemptsStarted: 1, rawResponse: '{}' } }], fallback)).toBe(PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { attemptsStarted: 1 } }], fallback)).toBe(LEGACY_SPOKEN_SECTION_POLICY);
  });

  it('retains the original source11 policy for an unpinned durable request', () => {
    expect(spokenSectionPolicyForSavedRequest({})).toBe('source-spoken-section-v11-generation-mode');
  });

  it('rejects an unsupported durable policy before selecting any new source contract', () => {
    expect(() => spokenSectionPolicyForSavedRequest({ generationPolicyVersion: 'unknown' } as unknown as CourseGenerationPolicyPins))
      .toThrow('Unsupported saved course generation policy');
  });
});

describe('partial spoken draft continuation', () => {
  it('permits only untouched later sections', () => {
    expect(isUnrequestedSpokenSectionContinuation({ spokenSectionCount: 4 }, 'spoken-section:5', undefined)).toBe(true);
    expect(isUnrequestedSpokenSectionContinuation({ spokenSectionCount: 4 }, 'spoken-section:6', { attemptsStarted: 0 })).toBe(true);
    expect(isUnrequestedSpokenSectionContinuation({ spokenSectionCount: 4 }, 'spoken-section:4', undefined)).toBe(false);
    expect(isUnrequestedSpokenSectionContinuation({ spokenSectionCount: 4 }, 'spoken-section:5', { attemptsStarted: 1 })).toBe(false);
    expect(isUnrequestedSpokenSectionContinuation({ spokenSectionCount: 4 }, 'spoken-section:5', {})).toBe(false);
  });

  it.each(['teaching-blueprint', 'knowledge-structure', 'ai-duration', 'course-seed'])('never reauthors %s during a partial replay', (stage) => {
    expect(isUnrequestedSpokenSectionContinuation({ spokenSectionCount: 4 }, stage, undefined)).toBe(false);
  });

  it.each([undefined, 0, -1, 1.5, NaN])('does not expand an invalid or ordinary replay permission (%s)', (spokenSectionCount) => {
    expect(isUnrequestedSpokenSectionContinuation({ spokenSectionCount }, 'spoken-section:5', undefined)).toBe(false);
  });
});
