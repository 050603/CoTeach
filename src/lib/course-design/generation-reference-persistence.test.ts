// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ scope: vi.fn(), files: vi.fn(), read: vi.fn(), admin: vi.fn() }));
vi.mock('@/lib/platform/access', () => ({ isActiveAdministrator: mocks.admin }));
vi.mock('@/lib/uploads/scope', () => ({ resolveUploadScope: mocks.scope }));
vi.mock('@/lib/db/client', () => ({ prisma: { fileAsset: { findMany: mocks.files } } }));
vi.mock('node:fs/promises', () => ({ readFile: mocks.read }));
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
