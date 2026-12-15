import { createCourseOutputBudget, type CourseOutputBudget } from '@/lib/openmaic/generation/course-output-budget';
import type { SpokenSectionRequest } from './teaching-section-authoring';

type BudgetOptions = Pick<Parameters<typeof createCourseOutputBudget>[0], 'policyVersion' | 'modelOutputWindow' | 'thinking'>;

/** Teaching evidence changes input/context usage, while the matched original section determines output and thinking headroom. */
export function createSpokenSectionOutputBudget(
  request: Pick<SpokenSectionRequest, 'system' | 'prompt' | 'budgetReference' | 'priorTeachingBudgetBaseline'>,
  options: BudgetOptions,
): CourseOutputBudget {
  const allocate = createCourseOutputBudget({ ...options, resource: 'narration', minimumInput: request.budgetReference });
  const baseline = request.priorTeachingBudgetBaseline;
  if (!baseline) return allocate;
  return Object.assign((system: string, prompt: string) => {
    // A separately authorized repair appends its diagnostic envelope to both wires.
    // Preserve its normal allowance, as well as the historical minimum used by the original request.
    if (system.startsWith(request.system) && prompt.startsWith(request.prompt)) {
      return allocate(baseline.system + system.slice(request.system.length), baseline.prompt + prompt.slice(request.prompt.length));
    }
    return allocate(system, prompt);
  }, { policyVersion: allocate.policyVersion });
}
