// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), binding: vi.fn(), authorize: vi.fn(), read: vi.fn(), owners: vi.fn() }));
vi.mock('@/lib/auth/request-guards', () => ({ authenticateRequest: mocks.auth }));
vi.mock('@/lib/platform/access', () => ({ canAccessLegacyCourse: mocks.access, authorizeLegacyClassroomRead: mocks.authorize }));
vi.mock('@/lib/platform/classroom-media-access', () => ({ generatedMediaOwners: mocks.owners }));
vi.mock('@/lib/db/client', () => ({ prisma: { $queryRaw: mocks.binding } }));
vi.mock('@openmaic/lib/server/classroom-storage', () => ({ isValidClassroomId: (id: string) => /^[a-zA-Z0-9_-]+$/.test(id) }));
vi.mock('@openmaic/lib/server/classroom-preparation', () => ({ readClassroomPreparation: mocks.read }));
vi.mock('@/lib/auth/read-api-boundary', () => ({
  withReadApiBoundary: (handler: unknown) => handler, readApiOptionsFor: vi.fn(), readApiMethodNotAllowed: vi.fn(),
}));
vi.mock('@/lib/observability/http', () => ({ withHttpMetrics: (_method: string, _route: string, handler: unknown) => handler }));
import { GET } from './route';

const request = (search = 'courseId=course-1&id=lesson') => new Request(`http://localhost/api/openmaic/classroom-preparation?${search}`);
const manifest = { protocol: 1, studentId: 'student-1', courseId: 'course-1', classroomId: 'lesson', version: 'version-1',
  classroom: { url: '/api/openmaic/classroom?id=lesson', etag: '"lesson-1"', bytes: 100 }, assets: [] };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ claims: { sub: 'student-1', role: 'student', sv: 1 } });
  mocks.access.mockResolvedValue(true);
  mocks.binding.mockResolvedValue([{ classroomId: 'lesson', ownerId: 'teacher-1', status: 'TEACHING' }]);
  mocks.authorize.mockResolvedValue(null);
  mocks.owners.mockResolvedValue(new Set(['teacher-1']));
  mocks.read.mockResolvedValue(manifest);
});

describe('authenticated student resource preparation', () => {
  it('returns an uncacheable fresh manifest bound to the authenticated actor and resolved course', async () => {
    const response = await GET(request('courseId=course-1'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, manifest });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), 'student');
    expect(mocks.access).toHaveBeenCalledWith(expect.objectContaining({ sub: 'student-1' }), 'course-1', 'read');
    expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), 'lesson');
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ studentId: 'student-1', courseId: 'course-1', classroomId: 'lesson' }));
  });

  it('rejects unauthenticated or non-student callers before resolving content', async () => {
    mocks.auth.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
    expect((await GET(request())).status).toBe(401);
    mocks.auth.mockResolvedValueOnce({ claims: { sub: 'teacher-1', role: 'teacher' } });
    expect((await GET(request())).status).toBe(403);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.binding).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('never creates participation or reads course files for an enrolled student without entry access', async () => {
    mocks.access.mockResolvedValue(false);
    expect((await GET(request())).status).toBe(403);
    expect(mocks.binding).not.toHaveBeenCalled();
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('returns the optional-manifest absence response for a classroom without a generated resource binding', async () => {
    mocks.binding.mockResolvedValueOnce([{ classroomId: null, ownerId: 'teacher-1', status: 'TEACHING' }]);
    const response = await GET(request('courseId=course-1'));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ success: false });
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it.each(['courseId=../private', 'courseId=course-1&id=../private', 'id=lesson'])('rejects malformed scope %s', async search => {
    expect((await GET(request(search))).status).toBe(400);
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it('refuses another classroom id, a finished course, and a revoked classroom permission', async () => {
    expect((await GET(request('courseId=course-1&id=another'))).status).toBe(403);
    mocks.binding.mockResolvedValueOnce([{ classroomId: 'lesson', ownerId: 'teacher-1', status: 'FINISHED' }]);
    expect((await GET(request())).status).toBe(409);
    mocks.authorize.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await GET(request())).status).toBe(403);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('checks foreign generated-media ownership against the adopted course owner', async () => {
    mocks.read.mockImplementation(async ({ canReadOrigin }: { canReadOrigin: (id: string) => Promise<boolean> }) => {
      expect(await canReadOrigin('source')).toBe(true);
      mocks.owners.mockResolvedValueOnce(new Set(['other-teacher']));
      expect(await canReadOrigin('private-source')).toBe(false);
      return manifest;
    });
    expect((await GET(request())).status).toBe(200);
    expect(mocks.owners.mock.calls.map(call => call[0])).toEqual(['source', 'private-source']);
  });

  it('keeps optional preparation failures separate from the normal classroom loading path', async () => {
    mocks.read.mockRejectedValueOnce(new Error('filesystem unavailable'));
    const failed = await GET(request());
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ success: false, message: '学习资料将按需加载' });
    mocks.read.mockResolvedValueOnce(null);
    expect((await GET(request())).status).toBe(404);
  });
});
