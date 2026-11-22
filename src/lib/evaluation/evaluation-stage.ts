import { decodePblTemplate } from "@/lib/platform/pbl-template";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";

export function evaluationStageKeys(templateSnapshot: unknown): string[] {
  const plan = decodePblTemplate(templateSnapshot)?.content.stagePlan;
  return getStagesForCourseStagePlan(Array.isArray(plan?.stages) ? plan : undefined).map(stage => stage.key);
}

export function evaluationStageKey(templateSnapshot: unknown, runtime: Record<string, unknown>): string {
  return evaluationStageKeys(templateSnapshot)[Number(runtime.currentStageIndex ?? 0)] ?? "";
}
