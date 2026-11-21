import { loadGenerationCheckpoint, PREPARED_OUTLINES_STEP } from "./checkpoint-storage";
import { contentGenerationJobs } from "@/lib/course-generation/job-storage";
import type { OpenMaicSceneOutlineSnapshot } from "@/lib/session/types";

function hasMediaPlan(outline: OpenMaicSceneOutlineSnapshot): boolean {
  return Array.isArray(outline.mediaGenerations) && outline.mediaGenerations.length > 0;
}

/**
 * Restore media plans from the durable generation checkpoint when an older
 * course link saved only the pre-generation outline snapshot.
 *
 * These are the exact model-produced plans used for the generated pages. No
 * prompts or replacement assets are synthesized here.
 */
export async function resolveDurableCourseSceneOutlines(
  courseId: string,
  current: OpenMaicSceneOutlineSnapshot[],
): Promise<OpenMaicSceneOutlineSnapshot[]> {
  if (current.length && current.every(hasMediaPlan)) return current;
  const jobId = await contentGenerationJobs.findIdByCourseId(courseId);
  const saved = jobId ? await loadGenerationCheckpoint(jobId, PREPARED_OUTLINES_STEP) : null;
  const prepared = Array.isArray(saved) ? saved as unknown as OpenMaicSceneOutlineSnapshot[] : [];
  if (prepared.length === 0) return current;
  if (current.length === 0) return prepared;

  const preparedById = new Map(prepared.map((outline) => [outline.id, outline]));
  return current.map((outline) => {
    if (hasMediaPlan(outline)) return outline;
    const durable = preparedById.get(outline.id);
    return durable && hasMediaPlan(durable)
      ? { ...outline, mediaGenerations: durable.mediaGenerations }
      : outline;
  });
}
