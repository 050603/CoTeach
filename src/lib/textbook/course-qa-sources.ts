import { z } from 'zod';
import { isDatabaseConfigured, prisma } from '@/lib/db/client';
import type { CourseTextbookSelection } from './course-evidence-types';

const replacementSchema = z.object({
  baseRevisionId: z.string().min(1),
  courseIds: z.array(z.string().min(1)),
  sectionMap: z.record(z.string(), z.string()).optional(),
});

/** Explicit course opt-in, independent of immutable authoring evidence and library defaults. */
export async function resolveCourseQaSources(courseId: string, selections: CourseTextbookSelection[]) {
  if (!selections.length || !isDatabaseConfigured()) return { selections, updated: false };
  // Student course IDs identify runs; teacher previews can identify the template itself.
  const instance = await prisma.classroomInstance.findUnique({ where: { id: courseId },
    select: { templateVersion: { select: { templateId: true } } } });
  const courseIds = [...new Set([courseId, instance?.templateVersion.templateId].filter((id): id is string => Boolean(id)))];
  const sources = await prisma.textbookRevision.findMany({
    where: { id: { in: selections.map(item => item.revisionId) } },
    select: { id: true, textbook: { select: { revisions: {
      where: { status: { in: ['READY', 'WAITING_EMBEDDING'] },
        OR: courseIds.map(id => ({ metadata: { path: ['courseQaReplacement', 'courseIds'], array_contains: [id] } })) },
      orderBy: { revision: 'desc' },
      select: { id: true, metadata: true, sections: { select: { id: true } } },
    } } } },
  });
  let updated = false;
  const resolved = selections.map(selection => {
    const source = sources.find(item => item.id === selection.revisionId);
    const candidate = source?.textbook.revisions.find(revision => {
      const metadata = revision.metadata as Record<string, unknown> | null;
      const parsed = replacementSchema.safeParse(metadata?.courseQaReplacement);
      return parsed.success && parsed.data.baseRevisionId === selection.revisionId
        && parsed.data.courseIds.some(id => courseIds.includes(id)) && revision.id !== selection.revisionId;
    });
    if (!candidate) return selection;
    const replacement = replacementSchema.parse((candidate.metadata as Record<string, unknown>).courseQaReplacement);
    const sectionIds = selection.sectionIds.map(id => replacement.sectionMap?.[id]);
    if (sectionIds.some(id => !id || !candidate.sections.some(section => section.id === id))) {
      throw new Error('问答教材的章节映射不完整，不能扩大原课程的检索范围。');
    }
    updated = true;
    return { ...selection, revisionId: candidate.id, sectionIds: sectionIds as string[] };
  });
  return { selections: resolved, updated };
}
