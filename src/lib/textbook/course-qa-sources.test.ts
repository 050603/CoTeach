import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ revisions: vi.fn(), instance: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ isDatabaseConfigured: () => true,
  prisma: { textbookRevision: { findMany: mocks.revisions }, classroomInstance: { findUnique: mocks.instance } } }));
import { resolveCourseQaSources } from './course-qa-sources';

const selections = [{ revisionId: 'old', primary: true, sectionIds: [] as string[] }];
const replacement = (courseIds = ['course'], baseRevisionId = 'old') => ({ id: 'new',
  metadata: { courseQaReplacement: { baseRevisionId, courseIds } }, sections: [{ id: 'new-section' }] });
beforeEach(() => { vi.resetAllMocks(); mocks.instance.mockResolvedValue(null); mocks.revisions.mockResolvedValue([{ id: 'old', textbook: { revisions: [replacement()] } }]); });

describe('course-specific textbook updates', () => {
  it('uses an explicit replacement while retaining the authoring selection', async () => {
    expect(await resolveCourseQaSources('course', selections)).toEqual({ updated: true,
      selections: [{ revisionId: 'new', primary: true, sectionIds: [] }] });
    expect(selections[0].revisionId).toBe('old');
    expect(mocks.revisions).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ textbook: { select: { revisions: expect.objectContaining({
        where: { status: { in: ['READY', 'WAITING_EMBEDDING'] },
          OR: [{ metadata: { path: ['courseQaReplacement', 'courseIds'], array_contains: ['course'] } }] },
      }) } } }),
    }));
  });
  it('applies the opted-in template policy to student classroom runs', async () => {
    mocks.instance.mockResolvedValue({ templateVersion: { templateId: 'course' } });
    expect((await resolveCourseQaSources('student-run', selections)).selections[0].revisionId).toBe('new');
  });
  it.each([replacement(['other']), replacement(['course'], 'different-source'), { ...replacement(), metadata: {} }])(
    'leaves unrelated courses and unconfigured revisions pinned', async candidate => {
      mocks.revisions.mockResolvedValue([{ id: 'old', textbook: { revisions: [candidate] } }]);
      expect(await resolveCourseQaSources('course', selections)).toEqual({ selections, updated: false });
    });
  it('never broadens a chapter restriction when the replacement lacks a mapping', async () => {
    await expect(resolveCourseQaSources('course', [{ ...selections[0], sectionIds: ['old-section'] }])).rejects.toThrow('章节映射不完整');
    const candidate = replacement();
    candidate.metadata.courseQaReplacement = { ...candidate.metadata.courseQaReplacement,
      sectionMap: { 'old-section': 'new-section' } } as typeof candidate.metadata.courseQaReplacement;
    mocks.revisions.mockResolvedValue([{ id: 'old', textbook: { revisions: [candidate] } }]);
    expect((await resolveCourseQaSources('course', [{ ...selections[0], sectionIds: ['old-section'] }])).selections[0].sectionIds).toEqual(['new-section']);
  });
});
