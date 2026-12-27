// Adapted from THU-MAIC/OpenMAIC c8f2e91a, lib/server/agent-runtime/skills.ts
// (skillOutlineContext and renderConstraints). MIT, see ../LICENSE.
import {
  baselineInteractiveDesignGuidance,
  OPENMAIC_INTERACTIVE_GENERATION_POLICY,
  isAdaptiveOpenMaicPolicy,
  type InteractiveGenerationPolicy,
  OPENMAIC_INTERACTIVE_OUTLINE_CONSTRAINTS,
} from './interactive-generation-policy.js';

/**
 * Both course outlines and joint manuscript drafts consume the same upstream
 * skill. The host owns its assessment and time budget, so no scene-ratio
 * rejection or second agent turn is attached to a paid first draft.
 */
export function openMaicInteractionPlanningPrompt(
  scope: 'course' | 'section' | 'widget' = 'course',
  policy: InteractiveGenerationPolicy = OPENMAIC_INTERACTIVE_GENERATION_POLICY,
): string {
  const c = OPENMAIC_INTERACTIVE_OUTLINE_CONSTRAINTS;
  const types = scope === 'section' ? c.allowedTypes.filter(type => type !== 'quiz') : c.allowedTypes;
  const adaptive = isAdaptiveOpenMaicPolicy(policy);
  const guidance = baselineInteractiveDesignGuidance(adaptive ? policy : OPENMAIC_INTERACTIVE_GENERATION_POLICY).trim();
  const widgetConstraints = [
    `- Only these \`widgetType\`s are permitted: ${c.allowedWidgetTypes.join(', ')}.`,
    `- Every interactive scene's \`widgetOutline\` must populate: ${c.requiredWidgetOutlineFields.join(', ')}.`,
  ];
  if (scope === 'widget') {
    // A teacher adding a single scene has already chosen where it belongs.
    const start = guidance.indexOf('## Choosing a widget type');
    if (start < 0) throw new Error('OpenMAIC deep-interactive skill is missing its widget section');
    return [guidance.slice(start), '', ...widgetConstraints].join('\n');
  }
  if (adaptive) {
    return [
      '## Active Course-Design Skill', '', guidance, '',
      `- Allowed scene \`type\` values: ${types.join(', ')}.`,
      ...widgetConstraints,
    ].join('\n');
  }
  return [
    '## Active Course-Design Skill',
    '',
    'A skill named **深度交互** is active for this course. Its instructions OVERRIDE the',
    'general course-structure defaults above wherever the two disagree — scene count, the mix of',
    'scene types, and how scenes are named and sequenced all come from the skill.',
    '',
    guidance,
    '',
    '### Structural constraints',
    '',
    `- Allowed scene \`type\` values: ${types.join(', ')}.`,
    `- Scene 1 must have type \`${c.firstSceneType}\`.`,
    ...widgetConstraints,
  ].join('\n');
}
