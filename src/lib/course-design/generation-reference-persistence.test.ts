// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { indexGenerationReferenceDocument } from './reference-source-context';
const mocks = vi.hoisted(() => ({ scope: vi.fn(), files: vi.fn(), read: vi.fn(), admin: vi.fn() }));
vi.mock('@/lib/platform/access', () => ({ isActiveAdministrator: mocks.admin }));
vi.mock('@/lib/uploads/scope', () => ({ resolveUploadScope: mocks.scope }));
vi.mock('@/lib/db/client', () => ({ prisma: { fileAsset: { findMany: mocks.files } } }));
vi.mock('node:fs/promises', () => ({ readFile: mocks.read }));
vi.mock('./reference-source-context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./reference-source-context')>();
  return { ...actual, indexGenerationReferenceDocument: vi.fn(actual.indexGenerationReferenceDocument) };
});
import { resolveGenerationReferenceMaterials } from './generation-references';
beforeEach(() => { vi.clearAllMocks(); mocks.admin.mockResolvedValue(false); mocks.scope.mockResolvedValue({ offeringId: null, templateOwnerId: 'teacher' }); mocks.files.mockResolvedValue([{ id: 'asset', originalName: 'reference.md', storageKey: 'reference.md', mimeType: 'text/markdown' }]); mocks.read.mockResolvedValue(Buffer.from('Evidence for the lesson')); });
it('reads owned private FileAssets for template preparation without legacy course markers', async () => {
  const materials = await resolveGenerationReferenceMaterials({ courseId: 'template', uploadedById: 'teacher', uploadIds: ['asset'] });
  expect(materials[0].content).toContain('Evidence');
  expect(mocks.files).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['asset'] }, offeringId: null, OR: [{ uploadedById: 'teacher' }, { AND: [
    { regenerationRecipe: { path: ['operation'], equals: 'course-generation-reference' } },
    { regenerationRecipe: { path: ['courseId'], equals: 'template' } },
  ] }], deletedAt: null } }));
});
it('denies other teachers and refuses unscoped background reads', async () => {
  await expect(resolveGenerationReferenceMaterials({ courseId: 'template', uploadedById: 'other', uploadIds: ['asset'] })).rejects.toMatchObject({ code: 'GENERATION_REFERENCE_NOT_FOUND' });
  await expect(resolveGenerationReferenceMaterials({ courseId: 'template', uploadIds: ['asset'] })).rejects.toMatchObject({ code: 'GENERATION_REFERENCE_NOT_FOUND' });
  expect(mocks.files).not.toHaveBeenCalled();
});

it('allows fresh administrators to read another teacher source without changing its ownership', async () => {
  mocks.admin.mockResolvedValue(true);
  const materials = await resolveGenerationReferenceMaterials({ courseId: 'template', uploadedById: 'admin', uploadIds: ['asset'] });
  expect(materials[0].content).toContain('Evidence');
  expect(mocks.files).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['asset'] }, offeringId: null, deletedAt: null } }));
  expect(mocks.admin).toHaveBeenCalledWith('admin');
});

it('retains complete long uploads and stable source offsets across request JSON persistence', async () => {
  const original = Array.from({ length: 120 }, (_, index) => `第${index}段：${'必要条件和真实案例。'.repeat(80)}`).join('\n\n');
  mocks.read.mockResolvedValue(Buffer.from(original));
  const materials = await resolveGenerationReferenceMaterials({ courseId: 'template', uploadedById: 'teacher', uploadIds: ['asset'] });
  expect(materials[0].content).toBe(original);
  expect(materials[0].content.length).toBeGreaterThan(60_000);
  const restored = JSON.parse(JSON.stringify(materials));
  expect(restored).toEqual(materials);
  expect(restored[0].sourceDocument.blocks).toHaveLength(120);
  const late = restored[0].sourceDocument.blocks[77];
  expect(restored[0].content.slice(late.start, late.end)).toContain('第77段');
  expect(restored[0].content).not.toContain('【节选');
});

it('shares parsing for identical authorized bytes and invalidates when the file changes or is removed', async () => {
  const request = { courseId: 'template', uploadedById: 'teacher', uploadIds: ['asset'] };
  mocks.read.mockResolvedValue(Buffer.from('正式参考资料的第一版'));
  const [first, second] = await Promise.all([resolveGenerationReferenceMaterials(request), resolveGenerationReferenceMaterials(request)]);
  expect(first).toEqual(second);
  expect(indexGenerationReferenceDocument).toHaveBeenCalledTimes(1);
  first[0].sourceDocument!.blocks[0].end = 0;
  expect(await resolveGenerationReferenceMaterials(request)).toEqual(second);
  expect(indexGenerationReferenceDocument).toHaveBeenCalledTimes(1);
  mocks.read.mockResolvedValue(Buffer.from('正式参考资料的第二版'));
  expect((await resolveGenerationReferenceMaterials(request))[0].content).toBe('正式参考资料的第二版');
  expect(indexGenerationReferenceDocument).toHaveBeenCalledTimes(2);
  mocks.files.mockResolvedValue([]);
  await expect(resolveGenerationReferenceMaterials(request)).rejects.toMatchObject({ code: 'GENERATION_REFERENCE_NOT_FOUND' });
  expect(mocks.read).toHaveBeenCalledTimes(4);
});
