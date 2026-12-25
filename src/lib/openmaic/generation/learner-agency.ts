/** Keep this pin available to planning clients without importing the server's
 * generation policy (layout audit, models and browser dependencies). */
export const LEARNER_AGENCY_POLICY_VERSION = 'course-first-pass-v74-learner-agency';
export const EXPERIENCE_POLICY_VERSION = 'course-first-pass-v75-subject-experience';

export const FREE_DESIGN_POLICY_VERSION = 'course-first-pass-v76-free-design';

export const GROUNDED_DESIGN_POLICY_VERSION = 'course-first-pass-v78-verified-free-design';

export function usesGroundedDesign(version?: string) {
  return version === GROUNDED_DESIGN_POLICY_VERSION;
}

export function usesFreeDesign(version?: string) {
  return version === FREE_DESIGN_POLICY_VERSION || usesGroundedDesign(version);
}

export function usesSubjectExperience(version?: string) {
  return version === EXPERIENCE_POLICY_VERSION || usesFreeDesign(version);
}

export function usesLearnerAgency(version?: string) {
  return version === LEARNER_AGENCY_POLICY_VERSION || usesSubjectExperience(version);
}

export const LEARNER_AGENCY_OUTLINE = [
  'Choose a slide when showing the cases side by side would teach the same thing. There is no interactive page quota.',
  'For interactive work the learner must be able to form and revise a trial, construction, arrangement, explanation backed by evidence, or executable input. A shared rule must show consequences specific to what they made. Let them compare attempts in their own order.',
  'Choosing a canned result, stepping, switching views, revealing labels, playing an animation or dragging a disguised selector is insufficient by itself. Stay inside the source and teacher constraints. Do not invent extra facts, ranges or mechanisms to justify a widget.',
  'Describe widgetOutline.experiment as {input, rule, evidence, contrast}: what the learner creates or changes, how the consequences follow, what will visibly change and how to test a different idea. Specify widgetType, learningTask, widgetOutline.designIdea, controls and readouts with stable ids, and interactionPlan. The learner may reset or finish freely without a quiz or submission.',
].join(' ');

export const LEARNER_AGENCY_RENDERING = [
  'The planned experiment is the core of the page. Realize it on the subject itself. Treat stages as possible trials, never as a locked sequence or a stepper.',
  'Let the learner make and revise their own state within the adopted constraints. Support repeated independent changes, preserve earlier work where the rules allow, and show the consequence of the current attempt alongside a trace or previous attempt when useful.',
  'Compute or derive the visible result and explanation from that state using the same rule for all valid inputs. Expose the change at its cause: update the structure, evidence, path, execution or geometry, not just a caption. For processes show intermediate change, with motion driven by the actual model. Respect reduced motion.',
  'Presets may seed an editable state. Do not replace construction with a menu of answers, a click-through tour, a slider over stored pictures or a fixed animation. Never invent a parameter, causal rule or fact beyond the supplied material, or turn this into a graded task.',
  'Make direct operations usable by touch and keyboard. Keep the subject visible while editing. Capture learner-created state and the comparison in sync snapshots. Restore them silently and clear them on reset.',
].join('\n');
