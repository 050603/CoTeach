import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '@openmaic/lib/types/action';
import type { GeneratedSlideContent, SceneOutline } from '@openmaic/lib/types/generation';
import type { SlideLayoutAudit, SlideLayoutRepairResult } from './slide-layout-audit';

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock('./slide-layout-audit', () => ({ auditAndRepairSlideOnce: audit }));

import { auditGeneratedSlideLocally, collectNarrationAdvisories, knowledgeInstructionalDesignPolicy, newCourseGenerationExecutionPins, resolveCourseGenerationPolicyPins, adoptedDisplayTextForPolicy,
  boundSimulationOptionsForPolicy, usesActualQuizTiming, usesEditableEvidenceSubmissionPolicy, usesSemanticInteractivePresentationPolicy, nativePromptVersionForPolicy,
  usesTeacherExplanationGuidancePolicy, usesConciseKnowledgeTopicNamingPolicy, PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION, PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION, PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION, PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION, PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION, PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION,
  PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION,
  PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION,
  PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION,
  PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION,
  usesLearnerAgency, usesSubjectExperience, COURSE_GENERATION_POLICY_VERSION, PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION,
  PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION, PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION, PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION, PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION, PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION, PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION, PREVIOUS_COURSE_GENERATION_POLICY_VERSION,
  PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION,
  PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION,
  PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION,
  PREVIOUS_RELATION_GENERATION_POLICY_VERSION,
  PREVIOUS_PAGE_GENERATION_POLICY_VERSION,
  LEGACY_COURSE_GENERATION_POLICY_VERSION } from './course-generation-policy';

const outline: SceneOutline = { id: 'page', type: 'slide', title: '理解独立测试', description: '解释测试的作用', keyPoints: ['独立检验'], order: 0 };
const content: GeneratedSlideContent = { elements: [] };

describe('shared first-pass course policy', () => {
  beforeEach(() => audit.mockReset());

  it('opts in to subject experiences only for new pages and preserves prior simulation fingerprints', () => {
    const { generationPolicyVersion } = resolveCourseGenerationPolicyPins();
    expect(usesSubjectExperience(generationPolicyVersion)).toBe(true);
    expect(usesSubjectExperience(PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION)).toBe(false);
    expect(usesSubjectExperience(undefined)).toBe(false);
    expect(usesLearnerAgency(PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesLearnerAgency(generationPolicyVersion)).toBe(true);
    expect(boundSimulationOptionsForPolicy(generationPolicyVersion)).toStrictEqual({
      simulationPolicy: 'bound-state-v1', classroomInstruments: true, learnerAgency: true, subjectExperience: true, freeDesign: true, groundedDesign: true,
    });
    const saved = { generationPolicyVersion: PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION } as const;
    expect(resolveCourseGenerationPolicyPins(saved, 'saved-job').generationPolicyVersion).toBe(saved.generationPolicyVersion);
    expect(boundSimulationOptionsForPolicy(saved.generationPolicyVersion)).toStrictEqual({
      simulationPolicy: 'bound-state-v1', classroomInstruments: true, learnerAgency: true, subjectExperience: true,
    });
    expect(boundSimulationOptionsForPolicy(PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION)).toStrictEqual({
      simulationPolicy: 'bound-state-v1', classroomInstruments: true, learnerAgency: true,
    });
    expect(boundSimulationOptionsForPolicy(PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION)).toStrictEqual({
      simulationPolicy: 'bound-state-v1', classroomInstruments: true,
    });
    for (const version of [PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION,
      PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION] as const) {
      expect(boundSimulationOptionsForPolicy(version)).toStrictEqual({ simulationPolicy: 'bound-state-v1' });
    }
    expect(boundSimulationOptionsForPolicy(PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION)).toStrictEqual({});
  });

  it('carries the submitted spotlight scope through handoff without adding it to historical requests', () => {
    const fresh = newCourseGenerationExecutionPins();
    expect(resolveCourseGenerationPolicyPins(fresh, 'saved-job').pageGuidancePolicy).toBe('bound-page-guidance-v2');
    expect(resolveCourseGenerationPolicyPins({ pageGuidancePolicy: 'bound-page-guidance-v1' }, 'saved-job').pageGuidancePolicy)
      .toBe('bound-page-guidance-v1');
    expect(resolveCourseGenerationPolicyPins({}, 'saved-job')).not.toHaveProperty('pageGuidancePolicy');
    expect(fresh.spotlightScopeVersion).toBe('spotlight-scope-v1');
    expect(resolveCourseGenerationPolicyPins(fresh, 'saved-job').spotlightScopeVersion).toBe(fresh.spotlightScopeVersion);
    expect(resolveCourseGenerationPolicyPins({}, 'saved-job')).not.toHaveProperty('spotlightScopeVersion');
  });

  it.each([
    { inputEncodingPolicy: 'lossless-records-v1' },
    { generationSchedulingVersion: 'dependency-ready-v1' },
  ] as const)('refuses a retired saved request before it can purchase different input: %j', saved => {
    const before = JSON.stringify(saved);
    expect(() => resolveCourseGenerationPolicyPins(saved, 'saved-job')).toThrow('课程实验策略已撤回');
    expect(JSON.stringify(saved)).toBe(before);
  });

  it.each([COURSE_GENERATION_POLICY_VERSION, PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION, PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION, PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION, PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION, PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION, PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION] as const)(
    'preserves observation-led execution gates for %s while native authoring stays versioned', version => {
      const saved = { generationPolicyVersion: version };
      expect(resolveCourseGenerationPolicyPins(saved, 'saved-job').generationPolicyVersion).toBe(version);
      expect(adoptedDisplayTextForPolicy(version)).toBe('references-v1');
      expect(usesEditableEvidenceSubmissionPolicy(version)).toBe(true);
      expect(usesActualQuizTiming(version)).toBe(true);
      expect(usesSemanticInteractivePresentationPolicy(version)).toBe(true);
      expect(usesTeacherExplanationGuidancePolicy(version)).toBe(true);
      expect(usesConciseKnowledgeTopicNamingPolicy(version)).toBe(true);
      expect(nativePromptVersionForPolicy(version)).toBe(version === COURSE_GENERATION_POLICY_VERSION || version === PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION || version === PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION ? 'v18' : version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION ? 'v16' : 'v17');
      expect(saved).toEqual({ generationPolicyVersion: version });
    });

  it.each([
    [COURSE_GENERATION_POLICY_VERSION, 'teacher-led-selection-v4'],
    [PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION, 'teacher-led-selection-v4'],
    [PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION, 'teacher-led-selection-v4'],
    [PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION, 'teacher-led-selection-v4'],
    [PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION, 'teacher-led-selection-v4'],
    [PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION, 'teacher-led-selection-v4'],
    [PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION, 'teacher-led-selection-v4'],
    ['course-first-pass-v68-coherent-source-and-presentation-contracts', 'teacher-led-selection-v4'],
    ['course-first-pass-v67-selected-materials-and-visible-grounding', 'teacher-led-selection-v3'],
    ['course-first-pass-v66-teacher-led-selection', 'teacher-led-selection-v2'],
    ['course-first-pass-v65-teacher-led-material-library', 'teacher-led-material-library-v1'],
    ['course-first-pass-v64-teacher-priority-textbook-progression', 'teacher-priority-textbook-progression-v1'],
    ['course-first-pass-v63-goal-led-instructional-design', 'goal-led-reference-grounded-v1'],
    ['course-first-pass-v62-coherent-case-thread-and-explanation', undefined],
    [LEGACY_COURSE_GENERATION_POLICY_VERSION, undefined],
  ] as const)('pins independent knowledge planning for %s', (generationPolicyVersion, expected) => {
    const request = { generationPolicyVersion };
    expect(knowledgeInstructionalDesignPolicy(resolveCourseGenerationPolicyPins(request, 'saved-job').generationPolicyVersion)).toBe(expected);
    expect(request).toEqual({ generationPolicyVersion });
  });


  it.each([
    [COURSE_GENERATION_POLICY_VERSION, 'v18', true],
    [PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION, 'v18', true],
    [PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION, 'v18', true],
    [PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION, 'v18', true],
    [PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION, 'v17', true],
    [PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION, 'v17', true],
    [PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION, 'v16', true],
    ['course-first-pass-v68-coherent-source-and-presentation-contracts', 'v15', true],
    ['course-first-pass-v67-selected-materials-and-visible-grounding', 'v14', true],
    ['course-first-pass-v66-teacher-led-selection', 'v14', true],
    ['course-first-pass-v65-teacher-led-material-library', 'v14', true],
    ['course-first-pass-v64-teacher-priority-textbook-progression', 'v14', true],
    ['course-first-pass-v63-goal-led-instructional-design', 'v14', true],
    ['course-first-pass-v62-coherent-case-thread-and-explanation', 'v14', true],
    ['course-first-pass-v61-topic-titles-and-teaching-arc', 'v14', true],
    ['course-first-pass-v60-concise-knowledge-topic-names', 'v14', true],
    ['course-first-pass-v59-ppt-case-context-planning', 'v14', true],
    ['course-first-pass-v58-teacher-explanation-and-guidance', 'v14', true],
    ['course-first-pass-v57-continuous-lecture-and-whole-page-authoring', 'v14', true],
    ['course-first-pass-v56-background-case-provenance-and-inline-labels', 'v13', true],
    ['course-first-pass-v55-relation-led-visual-teaching', 'v13', true],
    ['course-first-pass-v54-case-image-state-consistency', 'v12', true],
    ['course-first-pass-v53-upfront-capabilities-and-illustrated-cases', 'v12', true],
    ['course-first-pass-v52-guided-thinking-and-case-context', 'v12', true],
    ['course-first-pass-v51-manuscript-first-visible-projection', 'v12', true],
    ['course-first-pass-v50-scoped-context-and-prerequisite-continuation', 'v11', true],
    ['course-first-pass-v49-explicit-evidence-and-visible-task-plan', 'v10', true],
    ['course-first-pass-v48-consistent-contract-and-draft-continuation', 'v9', false],
    ['course-first-pass-v47-editable-evidence-and-task-timing', 'v8', false],
  ] as const)('preserves the exact native and semantic contract of %s', (generationPolicyVersion, nativeVersion, semantic) => {
    const saved = { outputBudgetPolicy: 'course-output-budget-v3', generationPolicyVersion } as const;
    expect(resolveCourseGenerationPolicyPins(saved, 'saved-job')).toEqual(saved);
    expect(nativePromptVersionForPolicy(generationPolicyVersion)).toBe(nativeVersion);
    expect(usesSemanticInteractivePresentationPolicy(generationPolicyVersion)).toBe(semantic);
    expect(adoptedDisplayTextForPolicy(generationPolicyVersion)).toBe('references-v1');
    expect(usesActualQuizTiming(generationPolicyVersion)).toBe(true);
    expect(usesEditableEvidenceSubmissionPolicy(generationPolicyVersion)).toBe(true);
    if (generationPolicyVersion === 'course-first-pass-v67-selected-materials-and-visible-grounding'
      || generationPolicyVersion === COURSE_GENERATION_POLICY_VERSION) {
      expect(usesTeacherExplanationGuidancePolicy(generationPolicyVersion)).toBe(true);
      expect(usesConciseKnowledgeTopicNamingPolicy(generationPolicyVersion)).toBe(true);
    }
  });

  it.each([COURSE_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION, PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION, PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION, PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION, PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION, PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION, PREVIOUS_COURSE_GENERATION_POLICY_VERSION,
    PREVIOUS_PAGE_GENERATION_POLICY_VERSION, PREVIOUS_RELATION_GENERATION_POLICY_VERSION,
    LEGACY_COURSE_GENERATION_POLICY_VERSION] as const)('selects native references only for the adopted policy: %s', version => {
    expect(resolveCourseGenerationPolicyPins({ generationPolicyVersion: version }, 'saved-job').generationPolicyVersion).toBe(version);
    expect(adoptedDisplayTextForPolicy(version)).toBe(version === COURSE_GENERATION_POLICY_VERSION
      || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
      || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
      || version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
      || version === PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION
      || version === PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION
      || version === PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION
      || version === PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION
      || version === PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION ? 'references-v1' : 'legacy-prose-v1');
  });

  it.each([COURSE_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION, PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION, PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION, PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION,
    PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION,
    PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION, PREVIOUS_COURSE_GENERATION_POLICY_VERSION,
    PREVIOUS_PAGE_GENERATION_POLICY_VERSION, PREVIOUS_RELATION_GENERATION_POLICY_VERSION,
    LEGACY_COURSE_GENERATION_POLICY_VERSION] as const)('keeps %s submission and timing identity pinned', version => {
    const saved = { generationPolicyVersion: version };
    const before = structuredClone(saved);
    const usesSubmission = version === COURSE_GENERATION_POLICY_VERSION
      || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
      || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
      || version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
      || version === PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION;
    expect(usesEditableEvidenceSubmissionPolicy(version)).toBe(usesSubmission);
    expect(usesActualQuizTiming(version)).toBe(usesSubmission);
    expect(nativePromptVersionForPolicy(version)).toBe(version === COURSE_GENERATION_POLICY_VERSION ? 'v18'
      : version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION ? 'v11'
      : version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION ? 'v10'
      : version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION ? 'v9' : 'v8');
    expect(usesSemanticInteractivePresentationPolicy(version)).toBe(version === COURSE_GENERATION_POLICY_VERSION
      || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
      || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION);
    expect(resolveCourseGenerationPolicyPins(saved, 'saved-job').generationPolicyVersion).toBe(version);
    expect(saved).toEqual(before);
  });

  it('opts in to teacher explanation only for new requests while preserving saved57 behavior', () => {
    expect(usesTeacherExplanationGuidancePolicy(COURSE_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesTeacherExplanationGuidancePolicy(PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesTeacherExplanationGuidancePolicy(PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesTeacherExplanationGuidancePolicy(PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesTeacherExplanationGuidancePolicy(PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION)).toBe(false);
    const saved = { generationPolicyVersion: PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION } as const;
    expect(resolveCourseGenerationPolicyPins(saved, 'saved-job').generationPolicyVersion).toBe(saved.generationPolicyVersion);
    expect(nativePromptVersionForPolicy(saved.generationPolicyVersion)).toBe('v14');
    expect(adoptedDisplayTextForPolicy(saved.generationPolicyVersion)).toBe('references-v1');
  });

  it('retains concise topic naming in new63 and saved62/61/60 while saved59 keeps its original naming policy', () => {
    expect(COURSE_GENERATION_POLICY_VERSION).toBe('course-first-pass-v78-verified-free-design');
    expect(PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION).toBe('course-first-pass-v75-subject-experience');
    expect(PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION).toBe('course-first-pass-v74-learner-agency');
    expect(PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION).toBe('course-first-pass-v73-classroom-instruments');
    expect(PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION).toBe('course-first-pass-v72-synchronized-exploration');
    expect(PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION).toBe('course-first-pass-v71-exploration-handoff');
    expect(PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION).toBe('course-first-pass-v70-concrete-learning-entry');
    expect(usesConciseKnowledgeTopicNamingPolicy(PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesTeacherExplanationGuidancePolicy(PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesConciseKnowledgeTopicNamingPolicy(PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesTeacherExplanationGuidancePolicy(PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION)).toBe(true);
    expect(resolveCourseGenerationPolicyPins({ generationPolicyVersion: PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION }, 'saved-job'))
      .toMatchObject({ generationPolicyVersion: 'course-first-pass-v62-coherent-case-thread-and-explanation' });
    expect(usesConciseKnowledgeTopicNamingPolicy(PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION)).toBe(true);
    expect(resolveCourseGenerationPolicyPins({ generationPolicyVersion: PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION }, 'saved-job'))
      .toMatchObject({ generationPolicyVersion: 'course-first-pass-v61-topic-titles-and-teaching-arc' });
    expect(usesConciseKnowledgeTopicNamingPolicy(PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION)).toBe(true);
    expect(resolveCourseGenerationPolicyPins({ generationPolicyVersion: PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION }, 'saved-job'))
      .toMatchObject({ generationPolicyVersion: 'course-first-pass-v60-concise-knowledge-topic-names' });
    expect(usesConciseKnowledgeTopicNamingPolicy(COURSE_GENERATION_POLICY_VERSION)).toBe(true);
    expect(usesConciseKnowledgeTopicNamingPolicy(PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION)).toBe(false);
    expect(resolveCourseGenerationPolicyPins({ generationPolicyVersion: PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION }, 'saved-job'))
      .toMatchObject({ generationPolicyVersion: PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION });
  });

  it('interprets missing pins as legacy only at the saved-job boundary without rewriting the request', () => {
    const saved = {};
    const legacy = { outputBudgetPolicy: 'course-output-budget-v2',
      generationPolicyVersion: LEGACY_COURSE_GENERATION_POLICY_VERSION };
    const latest = { outputBudgetPolicy: 'course-output-budget-v3',
      generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION };
    expect(resolveCourseGenerationPolicyPins(saved, 'saved-job')).toEqual(legacy);
    expect(resolveCourseGenerationPolicyPins(saved)).toEqual(latest);
    expect(resolveCourseGenerationPolicyPins(resolveCourseGenerationPolicyPins(saved), 'saved-job')).toEqual(latest);
    expect(resolveCourseGenerationPolicyPins(resolveCourseGenerationPolicyPins(saved, 'saved-job'))).toEqual(legacy);
    const deployed = { outputBudgetPolicy: 'course-output-budget-v3',
      generationPolicyVersion: PREVIOUS_COURSE_GENERATION_POLICY_VERSION } as const;
    expect(resolveCourseGenerationPolicyPins(deployed, 'saved-job')).toEqual(deployed);
    const previousRelations = { outputBudgetPolicy: 'course-output-budget-v3',
      generationPolicyVersion: PREVIOUS_RELATION_GENERATION_POLICY_VERSION } as const;
    expect(resolveCourseGenerationPolicyPins(previousRelations, 'saved-job')).toEqual(previousRelations);
    expect(saved).toEqual({});
    expect(() => resolveCourseGenerationPolicyPins({ outputBudgetPolicy: 'unknown' as never }))
      .toThrow(expect.objectContaining({ code: 'GENERATION_POLICY_UNSUPPORTED' }));
  });

  it.each([
    { status: 'checked', issues: [] },
    { status: 'checked', issues: ['文本与箭头重叠'] },
    { status: 'unavailable', issues: [], reason: '浏览器不可用' },
  ] satisfies Array<Pick<SlideLayoutAudit, 'status' | 'issues' | 'reason'>>)(
    'preserves $status audit evidence while making model repair unavailable', async (finding) => {
      const result = { content, initialAudit: finding, finalAudit: finding, repairAttempted: false, adopted: 'first-draft' } as SlideLayoutRepairResult;
      audit.mockImplementationOnce(async (input) => {
        expect(input.outline).toBe(outline);
        expect(input.content).toBe(content);
        // Even when the local auditor requests a repair, the only supplied
        // callback produces no candidate and has no model call dependency.
        await expect(input.regenerate('修复测量到的缺陷', content)).resolves.toBeNull();
        return result;
      });
      await expect(auditGeneratedSlideLocally(outline, content)).resolves.toBe(result);
      expect(audit).toHaveBeenCalledOnce();
    },
  );

  it('reports long or document-like speech without mutating or rejecting it', () => {
    const actions: Action[] = [
      { id: 'long', type: 'speech', text: `这一页${'需要根据实际证据解释原因'.repeat(15)}。` },
      { id: 'short', type: 'speech', text: '先看这组照片。' },
      { id: 'gate', type: 'speech', text: '' },
    ];
    const before = structuredClone(actions);
    const findings = collectNarrationAdvisories(actions);
    expect(findings).toEqual(expect.arrayContaining([expect.stringContaining('页面制作视角'), expect.stringContaining('长句')]));
    expect(findings.every((finding) => !finding.startsWith('short') && !finding.startsWith('gate'))).toBe(true);
    expect(actions).toEqual(before);
    expect(audit).not.toHaveBeenCalled();
  });

  it('accepts a brief, directly understandable explanation without filling a word quota', () => {
    expect(collectNarrationAdvisories([{ id: 'short', type: 'speech', text: '先看这组照片。' }])).toEqual([]);
  });
});
