import { EXPERIENCE_POLICY_VERSION, FREE_DESIGN_POLICY_VERSION, GROUNDED_DESIGN_POLICY_VERSION, LEARNER_AGENCY_POLICY_VERSION, usesLearnerAgency } from './learner-agency';
import { SPOTLIGHT_SCOPE_VERSION, type SpotlightScopeVersion } from './spotlight-scope';
import type { Action } from '@openmaic/lib/types/action';
import { isInteractiveGenerationPolicy, type InteractiveGenerationPolicy } from '@openmaic/generation';
import type { GeneratedSlideContent, SceneOutline } from '@openmaic/lib/types/generation';
import type { AdoptedDisplayTextPolicy } from '@/lib/course-design/page-display-groups';
import { auditAndRepairSlideOnce, type SlideLayoutRepairResult } from './slide-layout-audit';
import { narrationStyleIssues } from './narration-style';
import { COURSE_OUTPUT_BUDGET_VERSION, LEGACY_COURSE_OUTPUT_BUDGET_VERSION, type CourseOutputBudgetVersion } from './course-output-budget';

/** Shared by production and experiments: improve the initial authoring
 * contract, then report quality findings without requesting model rewrites. */
export const PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION = 'course-first-pass-v54-case-image-state-consistency';
export const PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION = 'course-first-pass-v55-relation-led-visual-teaching';
export const PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION = 'course-first-pass-v56-background-case-provenance-and-inline-labels';
export const PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION = 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring';
export const PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION = 'course-first-pass-v58-teacher-explanation-and-guidance';
export const PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION = 'course-first-pass-v59-ppt-case-context-planning';
export const PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION = 'course-first-pass-v60-concise-knowledge-topic-names';
export const PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION = 'course-first-pass-v61-topic-titles-and-teaching-arc';
export const PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION = 'course-first-pass-v62-coherent-case-thread-and-explanation';
export const PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION = 'course-first-pass-v63-goal-led-instructional-design';
export const PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION = 'course-first-pass-v64-teacher-priority-textbook-progression';
export const PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION = 'course-first-pass-v65-teacher-led-material-library';
export const PREVIOUS_SELECTION_GENERATION_POLICY_VERSION = 'course-first-pass-v66-teacher-led-selection';
export const PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION = 'course-first-pass-v67-selected-materials-and-visible-grounding';
export const PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION = 'course-first-pass-v68-coherent-source-and-presentation-contracts';
export const PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION = 'course-first-pass-v69-observation-led-ppt-composition';
export const PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION = 'course-first-pass-v70-concrete-learning-entry';
export const PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION = 'course-first-pass-v71-exploration-handoff';
export const PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION = 'course-first-pass-v72-synchronized-exploration';
export const PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION = 'course-first-pass-v73-classroom-instruments';
export const PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION = LEARNER_AGENCY_POLICY_VERSION;
export { usesLearnerAgency, usesSubjectExperience } from './learner-agency';
export const PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION = EXPERIENCE_POLICY_VERSION;
export const PREVIOUS_FREE_DESIGN_GENERATION_POLICY_VERSION = FREE_DESIGN_POLICY_VERSION;
export const COURSE_GENERATION_POLICY_VERSION = GROUNDED_DESIGN_POLICY_VERSION;
export const PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION = 'course-first-pass-v53-upfront-capabilities-and-illustrated-cases';
export const PREVIOUS_GUIDED_GENERATION_POLICY_VERSION = 'course-first-pass-v52-guided-thinking-and-case-context';
export const PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION = 'course-first-pass-v51-manuscript-first-visible-projection';
export const PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION = 'course-first-pass-v50-scoped-context-and-prerequisite-continuation';
export const PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION = 'course-first-pass-v49-explicit-evidence-and-visible-task-plan';
export const PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION = 'course-first-pass-v48-consistent-contract-and-draft-continuation';
export const PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION = 'course-first-pass-v47-editable-evidence-and-task-timing';
export const PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION = 'course-first-pass-v46-confirmed-learning-boundaries';
export const PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION = 'course-first-pass-v45-authoritative-visible-plan';
export const PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION = 'course-first-pass-v44-scoped-display-and-input-schema';
export const PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION = 'course-first-pass-v43-bound-display-and-visible-stage';
export const PREVIOUS_COURSE_GENERATION_POLICY_VERSION = 'course-first-pass-v42-page-role-and-task-handoff';
export const PREVIOUS_PAGE_GENERATION_POLICY_VERSION = 'course-first-pass-v41-visible-page-and-narration';
export const PREVIOUS_RELATION_GENERATION_POLICY_VERSION = 'course-first-pass-v40-adopted-evidence-and-complete-relations';
export const LEGACY_COURSE_GENERATION_POLICY_VERSION = 'course-first-pass-v35-measured-section-pagination';
export type CourseGenerationPolicyVersion = typeof COURSE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_FREE_DESIGN_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_SELECTION_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_GUIDED_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_COURSE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_PAGE_GENERATION_POLICY_VERSION
  | typeof PREVIOUS_RELATION_GENERATION_POLICY_VERSION
  | typeof LEGACY_COURSE_GENERATION_POLICY_VERSION;
export type CourseGenerationPolicyPins = {
  /** Independent opt-in; never defaulted when a saved task is resumed. */
  demoInteractionPolicy?: 'single-best-page-v1';
  interactiveGenerationPolicy?: InteractiveGenerationPolicy;
  spotlightScopeVersion?: SpotlightScopeVersion;
  pageGuidancePolicy?: 'bound-page-guidance-v1' | 'bound-page-guidance-v2';
  outputBudgetPolicy?: CourseOutputBudgetVersion;
  generationPolicyVersion?: CourseGenerationPolicyVersion;
  /** Retired experiments: new requests clear these; saved requests are refused. */
  inputEncodingPolicy?: 'lossless-records-v1';
  generationSchedulingVersion?: 'dependency-ready-v1';
};

const PLAYER_MANAGED_HOST_MICROCOURSE_POLICY = 'single-inquiry-v5';
const FIRST_PASS_HOST_MICROCOURSE_POLICY = 'single-inquiry-v6';
const ASSEMBLED_HOST_MICROCOURSE_POLICY = 'single-inquiry-v7';
export const INTERACTIVE_HOST_MICROCOURSE_POLICY = 'single-inquiry-v8';
export type HostMicrocoursePolicy = 'single-inquiry-v1' | 'single-inquiry-v2' | 'single-inquiry-v3' | 'single-inquiry-v4'
  | typeof PLAYER_MANAGED_HOST_MICROCOURSE_POLICY | typeof FIRST_PASS_HOST_MICROCOURSE_POLICY
  | typeof ASSEMBLED_HOST_MICROCOURSE_POLICY | typeof INTERACTIVE_HOST_MICROCOURSE_POLICY;

export function usesMicrocourseManuscriptAssembly(policy?: HostMicrocoursePolicy): boolean {
  return policy === ASSEMBLED_HOST_MICROCOURSE_POLICY || policy === INTERACTIVE_HOST_MICROCOURSE_POLICY;
}

export function usesFirstPassInteractiveMicrocourse(policy?: HostMicrocoursePolicy): boolean {
  return policy === FIRST_PASS_HOST_MICROCOURSE_POLICY || usesMicrocourseManuscriptAssembly(policy);
}

export function usesPlayerManagedInteractiveMicrocourse(policy?: HostMicrocoursePolicy): boolean {
  return policy === PLAYER_MANAGED_HOST_MICROCOURSE_POLICY || usesFirstPassInteractiveMicrocourse(policy);
}

export function usesParallelInteractiveMicrocourse(policy?: HostMicrocoursePolicy): boolean {
  return policy === 'single-inquiry-v4' || usesPlayerManagedInteractiveMicrocourse(policy);
}

export function usesConfirmedMicrocourseBudget(policy?: HostMicrocoursePolicy): boolean {
  return policy === 'single-inquiry-v2' || policy === 'single-inquiry-v3' || usesParallelInteractiveMicrocourse(policy);
}

/** New requests use the established full-input and stage-order contract.
 * Clear copied experimental pins explicitly; omitting keys here would preserve
 * client/previous-job values after object spread. Saved requests are resolved
 * separately so retired experiments cannot silently buy different input. */
export function newCourseGenerationExecutionPins() {
  return { pageGuidancePolicy: 'bound-page-guidance-v2' as const, inputEncodingPolicy: undefined, generationSchedulingVersion: undefined, spotlightScopeVersion: SPOTLIGHT_SCOPE_VERSION as SpotlightScopeVersion };
}

/** Only durable pre-pin jobs interpret absence as the exact previous contract.
 * Direct generation and genuinely new submissions always default to latest.
 * These values must not be written back into a legacy request: doing so would
 * change its finalization/source identity before its saved output is restored. */
export function resolveCourseGenerationPolicyPins(
  input: CourseGenerationPolicyPins = {},
  context: 'new-request' | 'saved-job' = 'new-request',
): Required<Pick<CourseGenerationPolicyPins, 'outputBudgetPolicy' | 'generationPolicyVersion'>>
  & Pick<CourseGenerationPolicyPins, 'interactiveGenerationPolicy' | 'spotlightScopeVersion' | 'pageGuidancePolicy' | 'demoInteractionPolicy'> {
  if (input.pageGuidancePolicy !== undefined && !['bound-page-guidance-v1', 'bound-page-guidance-v2'].includes(input.pageGuidancePolicy)) {
    throw Object.assign(new Error('Unsupported saved page guidance policy'), { code: 'GENERATION_POLICY_UNSUPPORTED' });
  }
  if (input.spotlightScopeVersion !== undefined && input.spotlightScopeVersion !== SPOTLIGHT_SCOPE_VERSION) {
    throw Object.assign(new Error('Unsupported saved spotlight scope policy'), { code: 'GENERATION_POLICY_UNSUPPORTED' });
  }
  if (input.interactiveGenerationPolicy !== undefined && !isInteractiveGenerationPolicy(input.interactiveGenerationPolicy)) {
    throw Object.assign(new Error('Unsupported saved interactive generation policy'), { code: 'GENERATION_POLICY_UNSUPPORTED' });
  }
  if (input.inputEncodingPolicy !== undefined || input.generationSchedulingVersion !== undefined) {
    throw Object.assign(new Error('课程实验策略已撤回；原请求、响应和检查点保持不变，请先核对保存的结果'), { code: 'GENERATION_POLICY_UNSUPPORTED' });
  }
  const outputBudgetPolicy = input.outputBudgetPolicy ?? (context === 'saved-job'
    ? LEGACY_COURSE_OUTPUT_BUDGET_VERSION : COURSE_OUTPUT_BUDGET_VERSION);
  const generationPolicyVersion = input.generationPolicyVersion ?? (context === 'saved-job'
    ? LEGACY_COURSE_GENERATION_POLICY_VERSION : COURSE_GENERATION_POLICY_VERSION);
  if (![COURSE_OUTPUT_BUDGET_VERSION, LEGACY_COURSE_OUTPUT_BUDGET_VERSION].includes(outputBudgetPolicy)
    || ![COURSE_GENERATION_POLICY_VERSION, PREVIOUS_FREE_DESIGN_GENERATION_POLICY_VERSION, PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION, PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION, PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION, PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION, PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION, PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION, PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION, PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION, PREVIOUS_SELECTION_GENERATION_POLICY_VERSION, PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION, PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION, PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION, PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION, PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION, PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION, PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION, PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION, PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION, PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION, PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION, PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION, PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION, PREVIOUS_GUIDED_GENERATION_POLICY_VERSION, PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION, PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION, PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION, PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION, PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION, PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION, PREVIOUS_COURSE_GENERATION_POLICY_VERSION,
      PREVIOUS_PAGE_GENERATION_POLICY_VERSION,
      PREVIOUS_RELATION_GENERATION_POLICY_VERSION,
      LEGACY_COURSE_GENERATION_POLICY_VERSION].includes(generationPolicyVersion)) {
    throw Object.assign(new Error('Unsupported saved course generation policy'), { code: 'GENERATION_POLICY_UNSUPPORTED' });
  }
  return { outputBudgetPolicy, generationPolicyVersion,
    ...(input.demoInteractionPolicy === 'single-best-page-v1' ? { demoInteractionPolicy: input.demoInteractionPolicy } : {}),
    ...(input.pageGuidancePolicy === 'bound-page-guidance-v1' || input.pageGuidancePolicy === 'bound-page-guidance-v2' ? { pageGuidancePolicy: input.pageGuidancePolicy } : {}),
    ...(input.spotlightScopeVersion ? { spotlightScopeVersion: input.spotlightScopeVersion } : {}),
    ...(input.interactiveGenerationPolicy ? { interactiveGenerationPolicy: input.interactiveGenerationPolicy } : {}) };
}

/** Saved policies retain their exact native authoring vocabulary. The current
 * first-pass policy binds the planner's already adopted display text directly. */
export function adoptedDisplayTextForPolicy(version: CourseGenerationPolicyVersion): AdoptedDisplayTextPolicy {
  return usesLearnerAgency(version) || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION || version === PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION || version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION || version === PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION || version === PREVIOUS_SELECTION_GENERATION_POLICY_VERSION || version === PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION || version === PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION || version === PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION || version === PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION || version === PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION || version === PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION || version === PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION || version === PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION || version === PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION || version === PREVIOUS_GUIDED_GENERATION_POLICY_VERSION || version === PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
    || version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION
    || version === PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION
    || version === PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION
    || version === PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION
    || version === PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION
    ? 'references-v1' : 'legacy-prose-v1';
}

/** Newly clarified submission and timing contracts must not change the exact
 * authoring input of an already paid or started historical request. */
export function usesEditableEvidenceSubmissionPolicy(version: CourseGenerationPolicyVersion): boolean {
  return usesLearnerAgency(version) || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION || version === PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION || version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION || version === PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION || version === PREVIOUS_SELECTION_GENERATION_POLICY_VERSION || version === PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION || version === PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION || version === PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION || version === PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION || version === PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION || version === PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION || version === PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION || version === PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION || version === PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION || version === PREVIOUS_GUIDED_GENERATION_POLICY_VERSION || version === PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
    || version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION;
}

export function usesActualQuizTiming(version: CourseGenerationPolicyVersion): boolean {
  return usesLearnerAgency(version) || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION || version === PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION || version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION || version === PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION || version === PREVIOUS_SELECTION_GENERATION_POLICY_VERSION || version === PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION || version === PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION || version === PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION || version === PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION || version === PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION || version === PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION || version === PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION || version === PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION || version === PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION || version === PREVIOUS_GUIDED_GENERATION_POLICY_VERSION || version === PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
    || version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION;
}

/** Match checkpoint identity to rendering. Older pages must retain absent flags. */
export function boundSimulationOptionsForPolicy(version: CourseGenerationPolicyVersion) {
  switch (version) {
    case COURSE_GENERATION_POLICY_VERSION:
      return { simulationPolicy: 'bound-state-v1', classroomInstruments: true, learnerAgency: true, subjectExperience: true, freeDesign: true, groundedDesign: true } as const;
    case PREVIOUS_FREE_DESIGN_GENERATION_POLICY_VERSION:
      return { simulationPolicy: 'bound-state-v1', classroomInstruments: true, learnerAgency: true, subjectExperience: true, freeDesign: true } as const;
    case PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION:
      return { simulationPolicy: 'bound-state-v1', classroomInstruments: true, learnerAgency: true, subjectExperience: true } as const;
    case PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION:
      return { simulationPolicy: 'bound-state-v1', classroomInstruments: true, learnerAgency: true } as const;
    case PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION:
      return { simulationPolicy: 'bound-state-v1', classroomInstruments: true } as const;
    case PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION:
    case PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION:
      return { simulationPolicy: 'bound-state-v1' } as const;
    default: return {};
  }
}

/** Pin native authoring bytes independently from deterministic draft handling. */
export function nativePromptVersionForPolicy(version: CourseGenerationPolicyVersion): 'v8' | 'v9' | 'v10' | 'v11' | 'v12' | 'v13' | 'v14' | 'v15' | 'v16' | 'v17' | 'v18' {
  return usesLearnerAgency(version) || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION ? 'v18'
    : version === PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION ? 'v17'
    : version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION ? 'v16'
    : version === PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION ? 'v15'
    : version === PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION || version === PREVIOUS_SELECTION_GENERATION_POLICY_VERSION || version === PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION || version === PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION || version === PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION || version === PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION || version === PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION ? 'v14'
    : version === PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION || version === PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION ? 'v13'
    : version === PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION || version === PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION || version === PREVIOUS_GUIDED_GENERATION_POLICY_VERSION || version === PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION ? 'v12'
    : version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION ? 'v11'
    : version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION ? 'v10'
    : version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION ? 'v9' : 'v8';
}

export function usesSemanticInteractivePresentationPolicy(version: CourseGenerationPolicyVersion): boolean {
  return usesLearnerAgency(version) || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION || version === PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION || version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION || version === PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION || version === PREVIOUS_SELECTION_GENERATION_POLICY_VERSION || version === PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION || version === PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION || version === PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION || version === PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION || version === PREVIOUS_CONTINUOUS_GENERATION_POLICY_VERSION || version === PREVIOUS_BACKGROUND_GENERATION_POLICY_VERSION || version === PREVIOUS_VISUAL_TEACHING_GENERATION_POLICY_VERSION || version === PREVIOUS_CASE_STATE_GENERATION_POLICY_VERSION || version === PREVIOUS_ILLUSTRATED_GENERATION_POLICY_VERSION || version === PREVIOUS_GUIDED_GENERATION_POLICY_VERSION || version === PREVIOUS_MANUSCRIPT_FIRST_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION;
}
/** New requests opt in; saved continuous-lecture jobs keep their paid prompt. */
export function usesTeacherExplanationGuidancePolicy(version: CourseGenerationPolicyVersion): boolean {
  return usesLearnerAgency(version) || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION || version === PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION || version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION || version === PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION || version === PREVIOUS_SELECTION_GENERATION_POLICY_VERSION || version === PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION || version === PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION || version === PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION || version === PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHER_EXPLANATION_GENERATION_POLICY_VERSION;
}

/** Naming is authored with the knowledge groups; saved requests retain their paid prompt. */
export function usesConciseKnowledgeTopicNamingPolicy(version: CourseGenerationPolicyVersion): boolean {
  return usesLearnerAgency(version) || version === PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION || version === PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION || version === PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION || version === PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION || version === PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION || version === PREVIOUS_SELECTION_GENERATION_POLICY_VERSION || version === PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION || version === PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION || version === PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION || version === PREVIOUS_COHERENT_CASE_GENERATION_POLICY_VERSION || version === PREVIOUS_TEACHING_ARC_GENERATION_POLICY_VERSION || version === PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION;
}

/** Knowledge planning is paid independently; keep its instructions pinned with
 * the durable course request rather than upgrading a saved job implicitly. */
export function knowledgeInstructionalDesignPolicy(version: CourseGenerationPolicyVersion) {
  switch (version) {
    case COURSE_GENERATION_POLICY_VERSION:
    case PREVIOUS_FREE_DESIGN_GENERATION_POLICY_VERSION:
    case PREVIOUS_SUBJECT_EXPERIENCE_GENERATION_POLICY_VERSION:
    case PREVIOUS_LEARNER_AGENCY_GENERATION_POLICY_VERSION:
    case PREVIOUS_CLASSROOM_INSTRUMENTS_GENERATION_POLICY_VERSION:
    case PREVIOUS_SYNCHRONIZED_EXPLORATION_GENERATION_POLICY_VERSION:
    case PREVIOUS_EXPLORATION_HANDOFF_GENERATION_POLICY_VERSION:
    case PREVIOUS_CONCRETE_LEARNING_GENERATION_POLICY_VERSION:
    case PREVIOUS_OBSERVATION_LED_GENERATION_POLICY_VERSION:
    case PREVIOUS_COHERENT_PRESENTATION_GENERATION_POLICY_VERSION: return 'teacher-led-selection-v4' as const;
    case PREVIOUS_VISIBLE_MATERIALS_GENERATION_POLICY_VERSION: return 'teacher-led-selection-v3' as const;
    case PREVIOUS_SELECTION_GENERATION_POLICY_VERSION: return 'teacher-led-selection-v2' as const;
    case PREVIOUS_MATERIAL_LIBRARY_GENERATION_POLICY_VERSION: return 'teacher-led-material-library-v1' as const;
    case PREVIOUS_TEXTBOOK_PROGRESSION_GENERATION_POLICY_VERSION: return 'teacher-priority-textbook-progression-v1' as const;
    case PREVIOUS_GOAL_LED_GENERATION_POLICY_VERSION: return 'goal-led-reference-grounded-v1' as const;
    default: return undefined;
  }
}

export const MAX_COURSE_STAGE_MODEL_REQUESTS = 2;

export function auditGeneratedSlideLocally(
  outline: SceneOutline,
  content: GeneratedSlideContent,
): Promise<SlideLayoutRepairResult> {
  return auditAndRepairSlideOnce({ outline, content, regenerate: async () => null });
}

/** Style observations are review evidence, never a length quota or a reason
 * to replace otherwise playable teacher speech. The original actions stay intact. */
export function collectNarrationAdvisories(actions: readonly Action[]): string[] {
  return narrationStyleIssues(actions.flatMap((action) => action.type === 'speech'
    && action.text.trim()
    ? [{ id: action.id, text: action.text }]
    : []));
}
