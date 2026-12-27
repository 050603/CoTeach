import { OPENMAIC_COHERENCE_INTERACTIVE_POLICY, isOpenMaicInteractivePolicy, isInteractiveGenerationPolicy, type InteractiveGenerationPolicy } from '@openmaic/generation';
import type { CourseGenerationMode, SceneOutline } from '../types/generation';

export function usesOpenMaicWidget(outline: Pick<SceneOutline, 'type' | 'interactiveGenerationPolicy'>): boolean {
  return outline.type === 'interactive' && isOpenMaicInteractivePolicy(outline.interactiveGenerationPolicy);
}

/** Only submission boundaries opt in. Absence on a saved request stays legacy. */
export function newInteractiveGenerationPins(input: { generationMode?: CourseGenerationMode }): {
  interactiveGenerationPolicy: InteractiveGenerationPolicy | undefined;
} {
  return { interactiveGenerationPolicy: input.generationMode === 'deep-interaction'
    ? OPENMAIC_COHERENCE_INTERACTIVE_POLICY : undefined };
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
