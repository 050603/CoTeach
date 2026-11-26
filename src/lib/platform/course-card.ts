import { classroomCoverImageUrl } from "./classroom-cover";
import { decodePblTemplate, getTemplateStages } from "./pbl-template";
import { readTemplateContent } from "./template-content";

/** The list and shared-library cards use the same version and stage semantics as detail views. */
export function courseCardContent(snapshot: unknown) {
  const pbl = decodePblTemplate(snapshot);
  const plan = pbl ? null : readTemplateContent(snapshot);
  const run = pbl?.content.classroomGenerationRun;
  return {
    pbl: Boolean(pbl),
    title: pbl?.name || plan?.title || "教学课程",
    summary: pbl?.summary ?? plan?.summary ?? "",
    subject: pbl?.subject ?? plan?.subject ?? "",
    grade: pbl?.grade ?? plan?.grade ?? "",
    minutes: pbl?.content.stagePlan?.totalMinutes ?? (pbl ? Math.round(pbl.hours * 60) : plan?.durationMinutes ?? null),
    stageCount: getTemplateStages(pbl, plan).length,
    coverImageUrl: classroomCoverImageUrl(snapshot) ?? undefined,
    generationRun: run ? { scope: run.scope, status: run.status } : undefined,
  };
}
