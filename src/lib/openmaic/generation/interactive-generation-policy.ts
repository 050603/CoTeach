import { INTERACTIVE_GENERATION_POLICY_V3, isInteractiveGenerationPolicy, type InteractiveGenerationPolicy } from '@openmaic/generation';
import type { CourseGenerationMode, SceneOutline } from '../types/generation';

/** Only submission boundaries opt in. Absence on a saved request stays legacy. */
export function newInteractiveGenerationPins(input: { generationMode?: CourseGenerationMode }): {
  interactiveGenerationPolicy: InteractiveGenerationPolicy | undefined;
} {
  return { interactiveGenerationPolicy: input.generationMode === 'deep-interaction'
    ? INTERACTIVE_GENERATION_POLICY_V3 : undefined };
}

export function activeInteractiveGenerationPolicy(input: {
  generationMode?: CourseGenerationMode;
  interactiveMode?: boolean;
  interactiveGenerationPolicy?: InteractiveGenerationPolicy;
}): InteractiveGenerationPolicy | undefined {
  const enabled = input.generationMode ? input.generationMode === 'deep-interaction' : input.interactiveMode === true;
  return enabled
    && isInteractiveGenerationPolicy(input.interactiveGenerationPolicy)
    ? input.interactiveGenerationPolicy : undefined;
}

/** A copied outline never activates a new policy without its saved request pin. */
export function withInteractiveGenerationPolicy(outline: SceneOutline, policy?: InteractiveGenerationPolicy): SceneOutline {
  if (outline.type === 'interactive' && policy) return { ...outline, interactiveGenerationPolicy: policy };
  if (outline.interactiveGenerationPolicy === undefined) return outline;
  const result = { ...outline };
  delete result.interactiveGenerationPolicy;
  return result;
}
