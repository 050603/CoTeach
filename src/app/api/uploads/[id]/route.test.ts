// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const uploadDir = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'coteach-uploads-'));
  vi.stubEnv('UPLOAD_DIR', directory);
  return directory;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(uploadDir, { recursive: true, force: true });
});

const mocks = vi.hoisted(() => ({ file: vi.fn(), resource: vi.fn(), update: vi.fn(), remove: vi.fn(), count: vi.fn(),
  access: vi.fn(), projectionAccess: vi.fn(), peerAccess: vi.fn(), downloadScope: vi.fn(), templateAccess: vi.fn(), libraryAccess: vi.fn(), query: vi.fn(), claims: { sub: 'teacher-1', role: 'teacher' }, event: vi.fn(), resourceUpdate: vi.fn() }));
vi.mock('@/lib/evaluation/pbl-artifact-access', () => ({ canReadPblPeerAsset: mocks.peerAccess }));
vi.mock('@/lib/showcase/artifact-access', () => ({ canReadActiveShowcaseAsset: mocks.projectionAccess }));
vi.mock('@/lib/auth/request-guards', () => ({ authenticateRequest: async () => ({ claims: mocks.claims }), requireSameOrigin: () => null }));
vi.mock('@/lib/platform/access', () => ({ canAccessLegacyCourse: mocks.access, preferredMediaAuthRole: () => undefined }));
vi.mock('@/lib/platform/course-library-access', () => ({ canReadCourseLibraryAsset: mocks.libraryAccess }));
vi.mock('@/lib/db/client', () => {
  const tx = { $queryRaw: mocks.query, fileAsset: { findFirst: mocks.file, update: mocks.update }, resource: { findFirst: mocks.resource, findUniqueOrThrow: mocks.resource, update: mocks.resourceUpdate, delete: mocks.remove },
    artifactVersion: { count: mocks.count }, courseOffering: { update: async () => ({ version: 2 }) }, domainEvent: { create: mocks.event } };
  return { prisma: { ...tx, $transaction: async (fn: (db: typeof tx) => unknown) => fn(tx) } };
});
vi.mock("@/lib/uploads/scope", () => ({ canReadTemplateAsset: mocks.templateAccess }));
vi.mock('@/lib/uploads/download-scope', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/uploads/download-scope')>(), readStudentOfferingDownload: mocks.downloadScope,
}));
import { DELETE, GET, PATCH } from './route';
const id = '11111111-1111-4111-8111-111111111111';
const context = { params: Promise.resolve({ id }) };
const resource = { id, offeringId: 'offering-1', type: 'PDF', metadata: { stageKey: 'practice' }, fileAsset: { deletedAt: null } };
const file = { id, offeringId: 'offering-1', uploadedById: 'teacher-1', originalName: 'lesson.pdf', storageKey: `${id}.pdf`, mimeType: 'application/pdf', resource, artifactVersions: [] };
const target = path.join(uploadDir, file.storageKey);
beforeEach(() => { vi.clearAllMocks(); mocks.claims = { sub: 'teacher-1', role: 'teacher' }; mocks.downloadScope.mockResolvedValue({ kind: 'legacy' }); mocks.access.mockResolvedValue(true); mocks.templateAccess.mockResolvedValue(false); mocks.libraryAccess.mockResolvedValue(false); mocks.peerAccess.mockResolvedValue(false); mocks.file.mockResolvedValue(file); mocks.resource.mockResolvedValue(resource); mocks.count.mockResolvedValue(0); mocks.event.mockResolvedValue({ id: 'event' }); mocks.query.mockResolvedValue([{ referenced: false }]); });
afterEach(async () => { await rm(target, { force: true }); });
describe('V2 FileAsset routes', () => {
  it.each(['ASSIGNMENT', 'ASSIGNMENT_PREVIEW', 'SHOWCASE_PREVIEW'])('keeps %s out of generic downloads, previews and deletion', async assetRole => {
    mocks.claims = { sub: 'admin', role: 'admin' };
    mocks.file.mockResolvedValue({ ...file, assetRole });
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF private');
    const url = `http://localhost/api/uploads/${id}`;
    expect((await GET(new Request(url), context)).status).toBe(404);
    expect((await DELETE(new Request(url, { method: 'DELETE' }), context)).status).toBe(404);
    expect(mocks.update).not.toHaveBeenCalled();
    mocks.file.mockResolvedValueOnce({ ...file, resource: { ...resource, metadata: { previewAssetId: 'other' } } });
    expect((await GET(new Request(`${url}?variant=classroom`), context)).status).toBe(404);
  });
  it('serves empty uploads and rejects ranges against an empty representation', async () => {
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '');
    const full = await GET(new Request(`http://localhost/api/uploads/${id}`), context);
    expect(full.status).toBe(200); expect(full.headers.get('content-length')).toBe('0'); expect(await full.text()).toBe('');
    for (const range of ['bytes=-1', 'bytes=0-']) {
      const response = await GET(new Request(`http://localhost/api/uploads/${id}`, { headers: { range } }), context);
      expect(response.status).toBe(416); expect(response.headers.get('content-range')).toBe('bytes */0');
    }
  });
  it('uses the verified student offering scope without another authorization graph and retains ranges and ETags', async () => {
    mocks.claims = { sub: 'student-1', role: 'student' };
    mocks.downloadScope.mockResolvedValue({ kind: 'allowed', file });
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF-1.7 content');
    const full = await GET(new Request(`http://localhost/api/uploads/${id}`), context);
    expect(full.status).toBe(200); expect(await full.text()).toBe('%PDF-1.7 content');
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`, { headers: { 'if-none-match': full.headers.get('etag')! } }), context)).status).toBe(304);
    const range = await GET(new Request(`http://localhost/api/uploads/${id}`, { headers: { Range: 'bytes=0-3' } }), context);
    expect(range.status).toBe(206); expect(await range.text()).toBe('%PDF');
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`, { headers: { Range: 'bytes=100-200' } }), context)).status).toBe(416);
    expect(mocks.downloadScope).toHaveBeenCalledWith('student-1', id);
    expect(mocks.file).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled();
  });
  it('only checks the active projection exception after an explicit offering denial', async () => {
    mocks.claims = { sub: 'student-1', role: 'student' };
    mocks.downloadScope.mockResolvedValue({ kind: 'denied' });
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`), context)).status).toBe(404);
    expect((await GET(new Request(`http://localhost/api/uploads/${id}?download=1`), context)).status).toBe(404);
    expect(mocks.projectionAccess).toHaveBeenCalledTimes(2); expect(mocks.access).not.toHaveBeenCalled(); expect(mocks.templateAccess).not.toHaveBeenCalled();
  });
  it('downloads the original PDF with its Chinese filename for an authorized student', async () => {
    mocks.claims = { sub: 'student-1', role: 'student' };
    const originalName = '观察方法.pdf';
    mocks.downloadScope.mockResolvedValue({ kind: 'allowed', file: { ...file, originalName } });
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF-1.7 original');
    const response = await GET(new Request(`http://localhost/api/uploads/${id}?download=1`), context);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(originalName)}`);
    expect(await response.text()).toBe('%PDF-1.7 original');
    expect(mocks.downloadScope).toHaveBeenCalledWith('student-1', id);
  });
  it('serves offering resources with byte ranges to enrolled students without legacy course claims', async () => {
    mocks.claims = { sub: 'student-1', role: 'student' };
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF-1.7 content');
    const response = await GET(new Request(`http://localhost/api/uploads/${id}`, { headers: { Range: 'bytes=0-3' } }), context);
    expect(response.status).toBe(206); expect(await response.text()).toBe('%PDF'); expect(mocks.access).toHaveBeenCalledWith(mocks.claims, 'offering-1', 'read');
  });
  it('delegates an authenticated file response to the internal Nginx media location', async () => {
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF-1.7 content');
    const response = await GET(new Request(`http://localhost/api/uploads/${id}`, { headers: { 'X-OpenPBL-Accel-Redirect': '1' } }), context);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-accel-redirect')).toBe(`/_openpbl_uploads/${file.storageKey}`);
    expect(response.headers.get('content-disposition')).toContain('lesson.pdf');
    expect(await response.text()).toBe('');
  });
  it('falls back to the application stream when the gateway cannot read a private file', async () => {
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF-1.7 content'); await chmod(target, 0o600);
    const response = await GET(new Request(`http://localhost/api/uploads/${id}`, { headers: { 'X-OpenPBL-Accel-Redirect': '1' } }), context);
    expect(response.headers.get('x-accel-redirect')).toBeNull();
    expect(await response.text()).toBe('%PDF-1.7 content');
  });
  it('denies teachers outside the offering and unowned private assets', async () => {
    mocks.access.mockResolvedValue(false);
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`), context)).status).toBe(404);
    mocks.file.mockResolvedValue({ ...file, offeringId: null, uploadedById: 'other', resource: null });
    expect((await DELETE(new Request(`http://localhost/api/uploads/${id}`, { method: 'DELETE' }), context)).status).toBe(404);
  });
  it('allows an administrator to read and delete a foreign private asset while honoring snapshot references', async () => {
    mocks.claims = { sub: 'admin', role: 'admin' };
    mocks.file.mockResolvedValue({ ...file, offeringId: null, uploadedById: 'other', resource: null });
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF foreign');
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`), context)).status).toBe(200);
    mocks.query.mockResolvedValue([{ referenced: true }]);
    expect((await DELETE(new Request(`http://localhost/api/uploads/${id}`, { method: 'DELETE' }), context)).status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
    mocks.query.mockResolvedValue([{ referenced: false }]);
    expect((await DELETE(new Request(`http://localhost/api/uploads/${id}`, { method: 'DELETE' }), context)).status).toBe(204);
  });
  it('resolves a classroom preview through the V2 Resource metadata and FileAsset', async () => {
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF preview');
    mocks.file.mockResolvedValueOnce({ ...file, originalName: 'lesson.pptx', resource: { ...resource, metadata: { previewAssetId: 'preview-asset' } } });
    mocks.file.mockResolvedValueOnce({ storageKey: file.storageKey, mimeType: 'application/pdf' });
    const response = await GET(new Request(`http://localhost/api/uploads/${id}?variant=classroom`), context);
    expect(response.status).toBe(200); expect(await response.text()).toBe('%PDF preview');
    expect(mocks.file).toHaveBeenLastCalledWith({ where: { id: 'preview-asset', offeringId: 'offering-1', deletedAt: null } });
  });
  it('denies students access to another student private upload', async () => {
    mocks.claims = { sub: 'student-1', role: 'student' }; mocks.file.mockResolvedValue({ ...file, resource: null, uploadedById: 'student-2' });
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`), context)).status).toBe(404);
  });
  it('serves a protected inline image only while the active document authorizes it', async () => {
    mocks.claims = { sub: 'student-1', role: 'student' };
    mocks.downloadScope.mockResolvedValue({ kind: 'denied' });
    mocks.file.mockResolvedValue({ ...file, resource: null, uploadedById: 'student-2' });
    mocks.projectionAccess.mockResolvedValueOnce(true);
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, 'shared image bytes');
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`), context)).status).toBe(200);
    expect((await GET(new Request(`http://localhost/api/uploads/${id}`), context)).status).toBe(404);
  });
  it.each(['package.zip', 'knowledge.docx', 'lesson.docx'])('denies students direct and preview URLs for teacher-only %s', async (name) => {
    mocks.claims = { sub: 'student-1', role: 'student' };
    mocks.file.mockResolvedValue({ ...file, originalName: name, offeringId: null, resource: null });
    for (const suffix of ['', '?variant=classroom']) {
      expect((await GET(new Request(`http://localhost/api/uploads/${id}${suffix}`), context)).status).toBe(404);
    }
    expect(mocks.templateAccess).toHaveBeenCalledWith('student-1', expect.objectContaining({ id }));
    expect(mocks.access).not.toHaveBeenCalled();
  });
  it('serves the package launch PDF through its explicitly published template resource', async () => {
    mocks.claims = { sub: 'student-1', role: 'student' };
    mocks.templateAccess.mockResolvedValue(true);
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, '%PDF launch');
    mocks.file.mockResolvedValueOnce({ ...file, originalName: 'launch.pptx', offeringId: null, resource: null });
    mocks.file.mockResolvedValueOnce({ storageKey: file.storageKey, mimeType: 'application/pdf' });
    const response = await GET(new Request(`http://localhost/api/uploads/${id}?variant=classroom`), context);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('%PDF launch');
    expect(mocks.file).toHaveBeenLastCalledWith({ where: { storageKey: `${id}.classroom.pdf`, uploadedById: 'teacher-1', offeringId: null, deletedAt: null } });
  });
  it('preserves artifact files and their references', async () => {
    mocks.count.mockResolvedValue(1);
    const response = await DELETE(new Request(`http://localhost/api/uploads/${id}`, { method: 'DELETE' }), context);
    expect(response.status).toBe(409); expect(mocks.update).not.toHaveBeenCalled(); expect(mocks.remove).not.toHaveBeenCalled();
  });
  it('preserves files embedded in immutable JSON or HTML research snapshots', async () => {
    mocks.query.mockResolvedValue([{ referenced: true }]);
    expect((await DELETE(new Request(`http://localhost/api/uploads/${id}`, { method: 'DELETE' }), context)).status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it('soft-deletes unreferenced files and records a durable V2 resource event', async () => {
    const response = await DELETE(new Request(`http://localhost/api/uploads/${id}`, { method: 'DELETE' }), context);
    expect(response.status).toBe(204); expect(mocks.update).toHaveBeenCalledWith({ where: { id }, data: { deletedAt: expect.any(Date) } });
    expect(mocks.event).toHaveBeenCalledWith({ data: expect.objectContaining({ offeringId: 'offering-1', eventType: 'resource_updated' }) });
  });
  it('updates PDF metadata while preserving stage information', async () => {
    const response = await PATCH(new Request(`http://localhost/api/uploads/${id}`, { method: 'PATCH', body: JSON.stringify({ displayMode: 'slides' }) }), context);
    expect(response.status).toBe(200); expect(mocks.resourceUpdate).toHaveBeenCalledWith({ where: { id }, data: { metadata: { stageKey: 'practice', displayMode: 'slides' } } });
  });
});
