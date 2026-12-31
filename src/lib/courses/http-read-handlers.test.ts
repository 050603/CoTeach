// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), load: vi.fn(), all: vi.fn(), latest: vi.fn(), participants: vi.fn(), eventScope: vi.fn() }));
vi.mock('@/lib/auth/request-guards', () => ({ authenticateRequest: mocks.auth }));
vi.mock('@/lib/platform/access', () => ({ resolveLegacyCourseAccess: mocks.access }));
vi.mock('@/lib/realtime/course-event-scope', () => ({ resolveCourseEventScope: mocks.eventScope }));
vi.mock('@/lib/db/session-read-repository', () => ({ loadCourse: mocks.load, loadSessionState: mocks.all, stateFor: (courses: unknown) => ({ courses, updatedAt: new Date().toISOString() }) }));
vi.mock('@/lib/db/client', () => ({ prisma: { domainEvent: { findFirst: mocks.latest }, $queryRaw: mocks.participants } }));
import { getCourses, getCourseState } from './http-read-handlers';
const context = { params: Promise.resolve({ courseId: 'course' }) };
const state = (etag?: string) => getCourseState(new Request('http://localhost/api/courses/course/state', { headers: etag ? { 'If-None-Match': etag } : {} }), context);
beforeEach(() => {
  vi.clearAllMocks(); mocks.auth.mockResolvedValue({ claims: { role: 'student', sub: 'student', studentName: 'Name' } });
  mocks.access.mockResolvedValue({ accessible: true, instanceScope: { version: 1 } });
  mocks.eventScope.mockResolvedValue({ where: { classroomInstanceId: 'course' } });
  mocks.participants.mockResolvedValue([{ instanceId: 'course' }]);
  mocks.latest.mockResolvedValue(null); mocks.load.mockResolvedValue({ id: 'course', version: 1, stages: [], students: [], content: {}, companionTasks: [] });
  mocks.all.mockResolvedValue({ courses: [] });
});
describe('shared HTTP read cores', () => {
  it('serializes student-safe nested authoring data on state and list reads while retaining the teacher view', async () => {
    const point = { id: 'kp', name: '公开概念', description: '公开描述',
      authoring: { claims: [{ sources: [{ quote: 'private authoring' }] }] },
      sourceSequenceReferences: [{ orderedSteps: [{ excerpt: 'private source sequence' }] }] };
    const page = { id: 'page', title: '公开页面', knowledgePointIds: ['kp'], targetDurationSec: 60,
      teachingBrief: { evidence: [{ quote: 'private evidence' }], reviewItems: [{ content: 'private review' }], requirementIds: ['private requirement'] } };
    const content = { knowledgePoints: [point], _openmaicSceneOutlines: [page], stagePlan: { totalMinutes: 30 } };
    mocks.load.mockResolvedValue({ id: 'course', version: 1, stages: [], students: [], content });
    const courseState = await (await state()).json();
    const courseList = await (await getCourses(new Request('http://localhost/api/courses'))).json();
    for (const course of [courseState.course, courseList.courses[0]]) {
      expect(course.content).toEqual({ knowledgePoints: [{ id: 'kp', name: '公开概念', description: '公开描述' }],
        _openmaicSceneOutlines: [{ id: 'page', title: '公开页面', knowledgePointIds: ['kp'], targetDurationSec: 60 }],
        stagePlan: { totalMinutes: 30 } });
      expect(JSON.stringify(course)).not.toContain('private');
    }
    mocks.auth.mockResolvedValue({ claims: { role: 'teacher', sub: 'teacher' } });
    expect((await (await state()).json()).course.content).toEqual(content);
    expect(content.knowledgePoints[0].authoring).toBeDefined();
    expect(content._openmaicSceneOutlines[0].teachingBrief).toBeDefined();
  });
  it('keeps every failed authentication response and its independent cookies', async () => {
    const denied = () => { const headers = new Headers(); headers.append('Set-Cookie', 'first=; Max-Age=0'); headers.append('Set-Cookie', 'second=; Max-Age=0'); return new Response('expired', { status: 401, headers }); };
    mocks.auth.mockImplementation(async () => ({ response: denied() }));
    for (const response of [await getCourses(new Request('http://localhost/api/courses')), await state()]) {
      expect(response.status).toBe(401); expect(response.headers.getSetCookie()).toHaveLength(2);
    }
    expect(mocks.auth).toHaveBeenCalledTimes(2); expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.participants).not.toHaveBeenCalled();
  });
  it('captures the bootstrap before the authorized student snapshot and keeps original scope', async () => {
    const response = await getCourses(new Request('http://localhost/api/courses?courseId=course'));
    const body = await response.json(); expect(body).toMatchObject({ studentId: 'student', bootstrap: { courseId: 'course', eventCursor: '0' }, courses: [{ id: 'course' }] });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.latest.mock.invocationCallOrder[0]).toBeLessThan(mocks.load.mock.invocationCallOrder[0]);
    expect(mocks.load).toHaveBeenCalledWith('course', expect.anything(), { studentId: 'student', eventCursor: '0' });
    expect(mocks.participants).toHaveBeenCalledWith(expect.objectContaining({ values: ['student', 'course'] }));
  });
  it('does not advertise an inaccessible requested class as joined or read its cursor', async () => {
    mocks.participants.mockResolvedValueOnce([]);
    const body = await (await getCourses(new Request('http://localhost/api/courses?courseId=other'))).json();
    expect(body.courses).toEqual([]);
    expect(body).not.toHaveProperty('joinedCourseId');
    expect(body).not.toHaveProperty('bootstrap');
    expect(mocks.latest).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('keeps teacher all-courses and selected-course permission behavior', async () => {
    mocks.auth.mockResolvedValue({ claims: { role: 'teacher', sub: 'teacher', displayName: 'Teacher' } });
    expect((await getCourses(new Request('http://localhost/api/courses'))).status).toBe(200);
    expect(mocks.all).toHaveBeenCalledWith('teacher'); expect(mocks.participants).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue({ accessible: false }); expect((await getCourses(new Request('http://localhost/api/courses?courseId=course'))).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('reuses only this request’s authorized teacher instance and captures the cursor before the snapshot', async () => {
    mocks.auth.mockResolvedValue({ claims: { role: 'teacher', sub: 'teacher', sv: 7 } });
    const bootstrap = await getCourses(new Request('http://localhost/api/courses?courseId=course'));
    expect((await bootstrap.json()).bootstrap).toEqual({ courseId: 'course', eventCursor: '0' });
    expect((await state()).status).toBe(200);
    expect(mocks.eventScope).not.toHaveBeenCalled();
    expect(mocks.latest).toHaveBeenCalledTimes(2);
    for (const index of [0, 1]) {
      expect(mocks.latest.mock.invocationCallOrder[index]).toBeLessThan(mocks.load.mock.invocationCallOrder[index]!);
    }
    mocks.access.mockResolvedValue({ accessible: false });
    expect((await state()).status).toBe(403);
    expect(mocks.latest).toHaveBeenCalledTimes(2);
    expect(mocks.access).toHaveBeenCalledTimes(3);
  });
  it('keeps template event lookup separate from classroom instances', async () => {
    mocks.auth.mockResolvedValue({ claims: { role: 'teacher', sub: 'teacher', sv: 7 } });
    mocks.access.mockResolvedValue({ accessible: true });
    mocks.eventScope.mockResolvedValue(null);
    expect((await state()).status).toBe(404);
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('returns the full administrator teaching view by default and restricts mine when requested', async () => {
    mocks.auth.mockResolvedValue({ claims: { role: 'admin', sub: 'admin', displayName: '管理员' } });
    const all = await getCourses(new Request('http://localhost/api/courses'));
    expect(await all.json()).toMatchObject({ user: { role: 'teacher', name: '管理员' } });
    expect(mocks.all).toHaveBeenLastCalledWith(undefined);
    await getCourses(new Request('http://localhost/api/courses?scope=mine'));
    expect(mocks.all).toHaveBeenLastCalledWith('admin');
    expect(mocks.participants).not.toHaveBeenCalled();
  });
  it('only considers ETag after fresh authentication, scope, cursor and full representation', async () => {
    const first = await state(); const etag = first.headers.get('etag')!;
    expect((await state(etag)).status).toBe(304); expect(mocks.auth).toHaveBeenCalledTimes(2);
    expect(mocks.latest.mock.invocationCallOrder[0]).toBeLessThan(mocks.load.mock.invocationCallOrder[0]);
    mocks.load.mockResolvedValue({ id: 'course', version: 1, stages: [], students: [], content: {}, companionTasks: [{ id: 'new', studentId: 'student' }] });
    const changed = await state(etag); expect(changed.status).toBe(200); expect(changed.headers.get('etag')).not.toBe(etag);
    mocks.access.mockResolvedValue({ accessible: false }); expect((await state(etag)).status).toBe(403); expect(mocks.load).toHaveBeenCalledTimes(3);
  });
  it('preserves courses 503 and state failure propagation without caching errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.load.mockRejectedValue(new Error('read unavailable'));
    try { expect((await getCourses(new Request('http://localhost/api/courses'))).status).toBe(503); await expect(state()).rejects.toThrow('read unavailable'); }
    finally { log.mockRestore(); }
  });
});
