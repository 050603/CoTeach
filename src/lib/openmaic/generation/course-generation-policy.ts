import type { Action } from '@openmaic/lib/types/action';
import type { GeneratedSlideContent, SceneOutline } from '@openmaic/lib/types/generation';
import type { AdoptedDisplayTextPolicy } from '@/lib/course-design/page-display-groups';
import { auditAndRepairSlideOnce, type SlideLayoutRepairResult } from './slide-layout-audit';
import { narrationStyleIssues } from './narration-style';
import { COURSE_OUTPUT_BUDGET_VERSION, LEGACY_COURSE_OUTPUT_BUDGET_VERSION, type CourseOutputBudgetVersion } from './course-output-budget';

/** Shared by production and experiments: improve the initial authoring
 * contract, then report quality findings without requesting model rewrites. */
export const COURSE_GENERATION_POLICY_VERSION = 'course-first-pass-v51-manuscript-first-visible-projection';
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
  outputBudgetPolicy?: CourseOutputBudgetVersion;
  generationPolicyVersion?: CourseGenerationPolicyVersion;
};

/** Only durable pre-pin jobs interpret absence as the exact previous contract.
 * Direct generation and genuinely new submissions always default to latest.
 * These values must not be written back into a legacy request: doing so would
 * change its finalization/source identity before its saved output is restored. */
export function resolveCourseGenerationPolicyPins(
  input: CourseGenerationPolicyPins = {},
  context: 'new-request' | 'saved-job' = 'new-request',
): Required<CourseGenerationPolicyPins> {
  const outputBudgetPolicy = input.outputBudgetPolicy ?? (context === 'saved-job'
    ? LEGACY_COURSE_OUTPUT_BUDGET_VERSION : COURSE_OUTPUT_BUDGET_VERSION);
  const generationPolicyVersion = input.generationPolicyVersion ?? (context === 'saved-job'
    ? LEGACY_COURSE_GENERATION_POLICY_VERSION : COURSE_GENERATION_POLICY_VERSION);
  if (![COURSE_OUTPUT_BUDGET_VERSION, LEGACY_COURSE_OUTPUT_BUDGET_VERSION].includes(outputBudgetPolicy)
    || ![COURSE_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION, PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION, PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION, PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION, PREVIOUS_LEARNING_BOUNDARY_GENERATION_POLICY_VERSION, PREVIOUS_AUTHORITATIVE_GENERATION_POLICY_VERSION, PREVIOUS_SCOPED_DISPLAY_GENERATION_POLICY_VERSION, PREVIOUS_BOUND_DISPLAY_GENERATION_POLICY_VERSION, PREVIOUS_COURSE_GENERATION_POLICY_VERSION,
      PREVIOUS_PAGE_GENERATION_POLICY_VERSION,
      PREVIOUS_RELATION_GENERATION_POLICY_VERSION,
      LEGACY_COURSE_GENERATION_POLICY_VERSION].includes(generationPolicyVersion)) {
    throw Object.assign(new Error('Unsupported saved course generation policy'), { code: 'GENERATION_POLICY_UNSUPPORTED' });
  }
  return { outputBudgetPolicy, generationPolicyVersion };
}

/** Saved policies retain their exact native authoring vocabulary. The current
 * first-pass policy binds the planner's already adopted display text directly. */
export function adoptedDisplayTextForPolicy(version: CourseGenerationPolicyVersion): AdoptedDisplayTextPolicy {
  return version === COURSE_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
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
  return version === COURSE_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
    || version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION;
}

export function usesActualQuizTiming(version: CourseGenerationPolicyVersion): boolean {
  return version === COURSE_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION
    || version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EDITABLE_EVIDENCE_GENERATION_POLICY_VERSION;
}

/** Pin native authoring bytes independently from deterministic draft handling. */
export function nativePromptVersionForPolicy(version: CourseGenerationPolicyVersion): 'v8' | 'v9' | 'v10' | 'v11' | 'v12' {
  return version === COURSE_GENERATION_POLICY_VERSION ? 'v12'
    : version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION ? 'v11'
    : version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION ? 'v10'
    : version === PREVIOUS_DRAFT_CONTINUATION_GENERATION_POLICY_VERSION ? 'v9' : 'v8';
}

export function usesSemanticInteractivePresentationPolicy(version: CourseGenerationPolicyVersion): boolean {
  return version === COURSE_GENERATION_POLICY_VERSION || version === PREVIOUS_SCOPED_CONTEXT_GENERATION_POLICY_VERSION
    || version === PREVIOUS_EVIDENCE_TASK_PLAN_GENERATION_POLICY_VERSION;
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
