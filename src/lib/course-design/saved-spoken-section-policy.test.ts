import { describe, expect, it } from 'vitest';
import { isUnrequestedSpokenSectionContinuation, spokenSectionPolicyForSavedRequest } from './saved-spoken-section-policy';
import { savedSpokenSectionPolicy, SPOKEN_SECTION_POLICY, PREVIOUS_TEXTBOOK_PROGRESSION_SPOKEN_SECTION_POLICY, PREVIOUS_COHERENT_CASE_SPOKEN_SECTION_POLICY, PREVIOUS_TEACHING_ARC_SPOKEN_SECTION_POLICY, PREVIOUS_PPT_CASE_CONTEXT_SPOKEN_SECTION_POLICY, PREVIOUS_TEACHER_EXPLANATION_SPOKEN_SECTION_POLICY, PREVIOUS_CONTINUOUS_SPOKEN_SECTION_POLICY, PREVIOUS_VISUAL_SPOKEN_SECTION_POLICY, PREVIOUS_CASE_STATE_SPOKEN_SECTION_POLICY, PREVIOUS_ILLUSTRATED_SPOKEN_SECTION_POLICY, PREVIOUS_GUIDED_SPOKEN_SECTION_POLICY, PREVIOUS_CONFIRMED_CONTEXT_SPOKEN_SECTION_POLICY, PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY, PREVIOUS_DIAGNOSTIC_PLANNING_METADATA_SPOKEN_SECTION_POLICY, PREVIOUS_EXPLICIT_INITIAL_VISIBILITY_SPOKEN_SECTION_POLICY, PREVIOUS_CONFIRMED_LEARNING_BOUNDARY_SPOKEN_SECTION_POLICY, PREVIOUS_AUTHORITATIVE_VISIBLE_PLAN_SPOKEN_SECTION_POLICY, PREVIOUS_SCOPED_DISPLAY_SPOKEN_SECTION_POLICY, PREVIOUS_PAGE_ROLE_SPOKEN_SECTION_POLICY,
  LEGACY_SPOKEN_SECTION_POLICY } from './teaching-section-authoring';
import { COURSE_GENERATION_POLICY_VERSION, PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION, PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION, PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION, type CourseGenerationPolicyPins } from '@/lib/openmaic/generation/course-generation-policy';

describe('source policy of a durable course request', () => {
  it('retains v70 and source41 for queued requests and checkpoints even after a new default is deployed', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v70-concrete-learning-entry' } as const;
    const historical = 'source-spoken-section-v41-concrete-learning-entry';
    expect(savedSpokenSectionPolicy([], spokenSectionPolicyForSavedRequest(saved))).toBe(historical);
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 0 },
      { authoringPolicy: historical, attemptsStarted: 1 }, { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: 'course-first-pass-v74-learner-agency' })).toBe(SPOKEN_SECTION_POLICY);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: 'course-first-pass-v73-classroom-instruments' })).toBe(SPOKEN_SECTION_POLICY);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: 'course-first-pass-v72-synchronized-exploration' }))
      .toBe('source-spoken-section-v43-shared-observations');
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: 'course-first-pass-v71-exploration-handoff' }))
      .toBe('source-spoken-section-v42-exploration-handoff');
    expect(() => savedSpokenSectionPolicy([{ state: { authoringPolicy: historical } },
      { state: { authoringPolicy: SPOKEN_SECTION_POLICY } }])).toThrow('合同冲突');
  });

  it('keeps v69 unstarted, paid and unknown source40 sections separate from the current policy', () => {
    const request = { generationPolicyVersion: 'course-first-pass-v69-observation-led-ppt-composition' } as const;
    const original = structuredClone(request);
    const historical = 'source-spoken-section-v40-observation-led-ppt-composition';
    expect(spokenSectionPolicyForSavedRequest(request)).toBe(historical);
    expect(savedSpokenSectionPolicy([], spokenSectionPolicyForSavedRequest(request))).toBe(historical);
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 0 },
      { authoringPolicy: historical, attemptsStarted: 1 }, { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe('source-spoken-section-v43-shared-observations');
    expect(() => savedSpokenSectionPolicy([{ state: { authoringPolicy: historical } },
      { state: { authoringPolicy: SPOKEN_SECTION_POLICY } }])).toThrow('合同冲突');
    expect(request).toEqual(original);
  });

  it('keeps v68 unstarted sections and source39 paid or unknown checkpoints on their original contract', () => {
    const request = { generationPolicyVersion: 'course-first-pass-v68-coherent-source-and-presentation-contracts' } as const;
    const historical = 'source-spoken-section-v39-coherent-source-and-presentation-contracts';
    expect(spokenSectionPolicyForSavedRequest(request)).toBe(historical);
    expect(savedSpokenSectionPolicy([], spokenSectionPolicyForSavedRequest(request))).toBe(historical);
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 0 },
      { authoringPolicy: historical, attemptsStarted: 1 }, { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
    expect(SPOKEN_SECTION_POLICY).toBe('source-spoken-section-v43-shared-observations');
    expect(() => savedSpokenSectionPolicy([{ state: { authoringPolicy: historical } },
      { state: { authoringPolicy: SPOKEN_SECTION_POLICY } }])).toThrow('合同冲突');
  });

  it('keeps v67 sections on source38 for unstarted, paid and unknown requests while fresh requests use the current source policy', () => {
    const request = { generationPolicyVersion: 'course-first-pass-v67-selected-materials-and-visible-grounding',
      outputBudgetPolicy: 'course-output-budget-v3' } as const;
    const original = structuredClone(request);
    const historical = 'source-spoken-section-v38-selected-materials-and-visible-grounding';
    expect(spokenSectionPolicyForSavedRequest(request)).toBe(historical);
    expect(savedSpokenSectionPolicy([], spokenSectionPolicyForSavedRequest(request))).toBe(historical);
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 0 },
      { authoringPolicy: historical, attemptsStarted: 1 }, { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(() => savedSpokenSectionPolicy([{ state: { authoringPolicy: historical } },
      { state: { authoringPolicy: SPOKEN_SECTION_POLICY } }])).toThrow('合同冲突');
    expect(request).toEqual(original);
  });

  it('keeps v66 requests and source37 paid or unknown checkpoints on their original contract', () => {
    const request = { generationPolicyVersion: 'course-first-pass-v66-teacher-led-selection',
      outputBudgetPolicy: 'course-output-budget-v3' } as const;
    const historical = 'source-spoken-section-v37-teacher-led-selection';
    const before = structuredClone(request);
    expect(spokenSectionPolicyForSavedRequest(request)).toBe(historical);
    expect(savedSpokenSectionPolicy([], spokenSectionPolicyForSavedRequest(request))).toBe(historical);
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 1 },
      { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(savedSpokenSectionPolicy([{ state: { attemptsStarted: 0 } }], historical)).toBe(historical);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(() => savedSpokenSectionPolicy([{ state: { authoringPolicy: historical } },
      { state: { authoringPolicy: SPOKEN_SECTION_POLICY } }])).toThrow('合同冲突');
    expect(request).toEqual(before);
  });

  it('keeps paid and unstarted v65 jobs on source36 while new requests use the current policy', () => {
    const historical = 'source-spoken-section-v36-teacher-led-material-library';
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: 'course-first-pass-v65-teacher-led-material-library' })).toBe(historical);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, attemptsStarted: 1 } }])).toBe(historical);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, rawResponse: '{}' } }])).toBe(historical);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
  });

  it('preserves saved v64 and source35 checkpoints while new v65 requests use source36', () => {
    const saved = { generationPolicyVersion: PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION,
      outputBudgetPolicy: 'course-output-budget-v3' } as const;
    const before = structuredClone(saved), historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe(PREVIOUS_TEXTBOOK_PROGRESSION_SPOKEN_SECTION_POLICY);
    expect(historical).toBe('source-spoken-section-v35-teacher-priority-textbook-progression');
    expect(savedSpokenSectionPolicy([], historical)).toBe(historical);
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 1 }, { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('preserves v63 request and paid source34 identity while new requests use source36', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v63-goal-led-instructional-design' } as const;
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe('source-spoken-section-v34-goal-led-instructional-design');
    expect(savedSpokenSectionPolicy([], historical)).toBe(historical);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY)).toBe(historical);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
  });
  it('keeps saved62 on source33 for unstarted, paid and unknown-started checkpoints while new63 uses source34', () => {
    const saved = { generationPolicyVersion: PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION } as const;
    const before = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe(PREVIOUS_COHERENT_CASE_SPOKEN_SECTION_POLICY);
    expect(historical).toBe('source-spoken-section-v33-coherent-case-thread-and-explanation');
    expect(savedSpokenSectionPolicy([], historical)).toBe(historical);
    for (const state of [{ attemptsStarted: 0 }, { authoringPolicy: historical, attemptsStarted: 1 },
      { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], historical)).toBe(historical);
    }
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 1 }, { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });
  it('keeps saved61 on source32 for unstarted, paid and unknown-started checkpoints while new63 uses source34', () => {
    const saved = { generationPolicyVersion: PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION } as const, before = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe(PREVIOUS_TEACHING_ARC_SPOKEN_SECTION_POLICY);
    expect(historical).toBe('source-spoken-section-v32-topic-titles-and-teaching-arc');
    expect(savedSpokenSectionPolicy([], historical)).toBe(historical);
    for (const state of [{ attemptsStarted: 0 }, { authoringPolicy: historical, attemptsStarted: 1 },
      { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], historical)).toBe(historical);
    }
    for (const state of [{ authoringPolicy: historical, attemptsStarted: 1 }, { authoringPolicy: historical, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });
  it.each(['course-first-pass-v59-ppt-case-context-planning', 'course-first-pass-v60-concise-knowledge-topic-names'] as const)(
    'keeps source31 for saved %s while new63 adopts source34', generationPolicyVersion => {
      const saved = { generationPolicyVersion }, before = structuredClone(saved);
      expect(spokenSectionPolicyForSavedRequest(saved)).toBe(PREVIOUS_PPT_CASE_CONTEXT_SPOKEN_SECTION_POLICY);
      expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
      for (const state of [{ attemptsStarted: 0 }, { authoringPolicy: PREVIOUS_PPT_CASE_CONTEXT_SPOKEN_SECTION_POLICY, attemptsStarted: 1 },
        { authoringPolicy: PREVIOUS_PPT_CASE_CONTEXT_SPOKEN_SECTION_POLICY, rawResponse: '{}' }]) {
        expect(savedSpokenSectionPolicy([{ state }], spokenSectionPolicyForSavedRequest(saved))).toBe(PREVIOUS_PPT_CASE_CONTEXT_SPOKEN_SECTION_POLICY);
      }
      expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_PPT_CASE_CONTEXT_SPOKEN_SECTION_POLICY,
        attemptsStarted: 1 } }], SPOKEN_SECTION_POLICY)).toBe(PREVIOUS_PPT_CASE_CONTEXT_SPOKEN_SECTION_POLICY);
      expect(saved).toEqual(before);
    });
  it('preserves saved58 source30 identity while current requests use the new source contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v58-teacher-explanation-and-guidance' } as const;
    const before = structuredClone(saved);
    expect(spokenSectionPolicyForSavedRequest(saved)).toBe(PREVIOUS_TEACHER_EXPLANATION_SPOKEN_SECTION_POLICY);
    for (const state of [{ attemptsStarted: 0 }, { authoringPolicy: PREVIOUS_TEACHER_EXPLANATION_SPOKEN_SECTION_POLICY, attemptsStarted: 1 },
      { authoringPolicy: PREVIOUS_TEACHER_EXPLANATION_SPOKEN_SECTION_POLICY, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], spokenSectionPolicyForSavedRequest(saved))).toBe(PREVIOUS_TEACHER_EXPLANATION_SPOKEN_SECTION_POLICY);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('keeps saved57 unstarted, paid and unknown-started sections on source29 while current requests use the new source contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring' } as const;
    const before = structuredClone(saved);
    expect(spokenSectionPolicyForSavedRequest(saved)).toBe(PREVIOUS_CONTINUOUS_SPOKEN_SECTION_POLICY);
    for (const state of [{ attemptsStarted: 0 }, { authoringPolicy: PREVIOUS_CONTINUOUS_SPOKEN_SECTION_POLICY, attemptsStarted: 1 },
      { authoringPolicy: PREVIOUS_CONTINUOUS_SPOKEN_SECTION_POLICY, rawResponse: '{}' }]) {
      expect(savedSpokenSectionPolicy([{ state }], spokenSectionPolicyForSavedRequest(saved))).toBe(PREVIOUS_CONTINUOUS_SPOKEN_SECTION_POLICY);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('keeps saved56 and its paid or unknown-started source28 contract while new57 uses continuous lecture', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v56-background-case-provenance-and-inline-labels' } as const;
    const original = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe('source-spoken-section-v28-background-case-provenance');
    expect(savedSpokenSectionPolicy([], historical)).toBe(historical);
    for (const state of [{ authoringPolicy: historical, rawResponse: '{}' }, { authoringPolicy: historical, attemptsStarted: 1 }]) {
      expect(savedSpokenSectionPolicy([{ state }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(original);
  });

  it('keeps saved55 unstarted, paid and unknown-started sections on source27 while new56 uses source28', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v55-relation-led-visual-teaching' } as const;
    const before = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe(PREVIOUS_VISUAL_SPOKEN_SECTION_POLICY);
    expect(historical).toBe('source-spoken-section-v27-relation-led-visual-teaching');
    expect(savedSpokenSectionPolicy([], historical)).toBe(historical);
    for (const rawResponse of ['{}', undefined]) {
      expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, attemptsStarted: 1,
        ...(rawResponse ? { rawResponse } : {}) } }], SPOKEN_SECTION_POLICY)).toBe(historical);
    }
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }))
      .toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('restores saved54 and a paid source26 response without adopting the new visual contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v54-case-image-state-consistency' } as const;
    const before = structuredClone(saved);
    expect(spokenSectionPolicyForSavedRequest(saved)).toBe(PREVIOUS_CASE_STATE_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: PREVIOUS_CASE_STATE_SPOKEN_SECTION_POLICY,
      attemptsStarted: 1, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY)).toBe(PREVIOUS_CASE_STATE_SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });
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

  it('keeps saved49 on source21 while new requests select the current source contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v49-explicit-evidence-and-visible-task-plan' } as const;
    const before = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe('source-spoken-section-v21-explicit-comparison-and-demonstration');
    expect(savedSpokenSectionPolicy([], historical)).toBe(PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, attemptsStarted: 1, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY))
      .toBe(PREVIOUS_EXPLICIT_COMPARISON_SPOKEN_SECTION_POLICY);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
    expect(SPOKEN_SECTION_POLICY).toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('keeps saved51 and its paid source23 checkpoint on the exact manuscript-first contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v51-manuscript-first-visible-projection' } as const;
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe('source-spoken-section-v23-manuscript-before-page-projection');
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY)).toBe(historical);
  });

  it('keeps saved53 and paid source25 checkpoints on the exact illustrated-case contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v53-upfront-capabilities-and-illustrated-cases' } as const;
    const before = structuredClone(saved), historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe(PREVIOUS_ILLUSTRATED_SPOKEN_SECTION_POLICY);
    expect(historical).toBe('source-spoken-section-v25-upfront-capabilities-and-illustrated-cases');
    expect(savedSpokenSectionPolicy([], historical)).toBe(historical);
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, attemptsStarted: 1, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY)).toBe(historical);
    expect(spokenSectionPolicyForSavedRequest({ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION })).toBe(SPOKEN_SECTION_POLICY);
    expect(saved).toEqual(before);
  });

  it('keeps saved52 and paid guided-case source24 responses on their adopted contract', () => {
    const saved = { generationPolicyVersion: 'course-first-pass-v52-guided-thinking-and-case-context' } as const;
    const before = structuredClone(saved);
    const historical = spokenSectionPolicyForSavedRequest(saved);
    expect(historical).toBe(PREVIOUS_GUIDED_SPOKEN_SECTION_POLICY);
    expect(historical).toBe('source-spoken-section-v24-guided-thinking-and-case-context');
    expect(savedSpokenSectionPolicy([{ state: { authoringPolicy: historical, attemptsStarted: 1, rawResponse: '{}' } }], SPOKEN_SECTION_POLICY))
      .toBe(historical);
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
