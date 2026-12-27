import { isOpenMaicInteractivePolicy } from '@openmaic/generation';
import type { UserRequirements } from '../types/generation';
import { resolveCourseGenerationMode } from './outline-prompt-plan';

export { openMaicInteractionPlanningPrompt } from '@openmaic/generation';

/** New work opts into OpenMAIC explicitly. Replaying a saved job keeps its own contract. */
export function usesOpenMaicInteractionPlanning(
  requirements: Pick<UserRequirements, 'generationMode' | 'interactiveMode' | 'interactiveGenerationPolicy'>,
): boolean {
  return isOpenMaicInteractivePolicy(requirements.interactiveGenerationPolicy)
    && resolveCourseGenerationMode(requirements) === 'deep-interaction';
}
