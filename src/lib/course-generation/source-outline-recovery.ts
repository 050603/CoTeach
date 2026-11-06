import type { Prisma } from '@prisma/client';
import { runMutationTransaction } from '@/lib/db/transaction-retry';
import { loadCourse, lockProjectedCourse, mutateProjectedCourse } from '@/lib/db/session-repository';
import { assertCurrentPreparationSource } from '@/lib/course-design/preparation-source';
import type { TeachingBlueprintPage } from '@/lib/session/types';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
import type { GenerateClassroomInput } from '@/lib/openmaic/server/classroom-generation';
import type { CourseGenerationJob } from './job-storage';
import { lockGenerationExecution } from './execution-context';
import { PREPARED_OUTLINES_STEP } from './checkpoint-storage';
import { fingerprintGenerationValue } from './page-checkpoints';
import { generationRecoveryState, recoveryRecord } from './recovery-policy';

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export const sourceRecoveryConflict = () => Object.assign(new Error('SOURCE_CHANGED: 来源或任务版本已变化，不能应用旧修复。'),
  { code: 'SOURCE_CHANGED', isRetryable: false });

/** All copies of one source resource change atomically. Completed sibling
 * content, speech and media remain governed by their own dependency identity. */
export async function adoptSourceOutlinePatch(job: CourseGenerationJob, input: GenerateClassroomInput, patch: {
  targetId: string; patchOutline: (outline: SceneOutline) => SceneOutline;
  patchBlueprintPage: (page: TeachingBlueprintPage) => TeachingBlueprintPage;
}): Promise<void> {
  if (!job.executionId) throw new Error('GENERATION_JOB_EXECUTION_LOST');
  const executionId = job.executionId;
  const patchOutlines = <T extends { id: string }>(outlines: T[]): T[] => outlines.map(outline =>
    outline.id === patch.targetId ? patch.patchOutline(outline as unknown as SceneOutline) as unknown as T : outline);
  const nextRequest = await runMutationTransaction(async tx => {
    await lockGenerationExecution(tx, job.courseId, { jobId: job.id, courseId: job.courseId, executionId });
    const row = await tx.generationJob.findUnique({ where: { id: job.id } });
    if (!row) throw new Error('GENERATION_JOB_EXECUTION_LOST');
    const request = recoveryRecord(row.request);
    if (generationRecoveryState(request).current?.requestId !== generationRecoveryState(job.request).current?.requestId
      || fingerprintGenerationValue({ ...request, sceneOutlines: undefined })
        !== fingerprintGenerationValue({ ...recoveryRecord(job.request), sceneOutlines: undefined })) throw sourceRecoveryConflict();
    const requested = Array.isArray(request.sceneOutlines) ? request.sceneOutlines as unknown as SceneOutline[] : input.sceneOutlines ?? [];
    const sceneOutlines = patchOutlines(requested);
    const prepared = await tx.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step: PREPARED_OUTLINES_STEP } } });
    if (Array.isArray(prepared?.state)) await tx.generationCheckpoint.update({
      where: { jobId_step: { jobId: job.id, step: PREPARED_OUTLINES_STEP } }, data: { state: json(patchOutlines(prepared.state as unknown as SceneOutline[])) },
    });
    await lockProjectedCourse(tx, job.courseId);
    const course = await loadCourse(job.courseId, tx);
    if (!course) throw new Error('课程不存在');
    assertCurrentPreparationSource(course, request.preparationIdentity as Parameters<typeof assertCurrentPreparationSource>[1]);
    const canonical = Array.isArray(course.content._openmaicSceneOutlines) ? course.content._openmaicSceneOutlines : [];
    const blueprint = course.content.teachingBlueprint;
    const content = { ...course.content,
      ...(canonical.some(outline => outline.id === patch.targetId) ? { _openmaicSceneOutlines: patchOutlines(canonical) } : {}),
      ...(blueprint ? { teachingBlueprint: { ...blueprint, sections: blueprint.sections.map(section => ({ ...section,
        pages: section.pages.map(page => (page.outlineId ?? page.id) === patch.targetId ? patch.patchBlueprintPage(page) : page),
      })) } } : {}),
    };
    await mutateProjectedCourse(tx, { type: 'UPDATE_COURSE', payload: { id: course.id, patch: { content } } }, undefined, undefined, course);
    const next = { ...request, sceneOutlines };
    await tx.generationJob.update({ where: { id: job.id }, data: { request: json(next) } });
    return next;
  });
  input.sceneOutlines = patchOutlines(input.sceneOutlines ?? []);
  job.request = JSON.parse(JSON.stringify(nextRequest)) as Prisma.JsonValue;
}
