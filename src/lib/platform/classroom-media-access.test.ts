import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CLASSROOMS_DIR } from '@openmaic/lib/server/classroom-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), user: vi.fn(), versions: vi.fn(), templates: vi.fn(), template: vi.fn(),
  instances: vi.fn(), instance: vi.fn(), offering: vi.fn(), participation: vi.fn(), teacher: vi.fn(),
  stat: vi.fn(), readFile: vi.fn(), stream: vi.fn(), jobs: vi.fn(), sourceTemplates: vi.fn(),
  scope: vi.fn(), sharedVersion: vi.fn(), borrowedRuns: vi.fn(),
}));
vi.mock('@/lib/auth/request-guards', () => ({ authenticateRequest: mocks.authenticate }));
vi.mock('@/lib/uploads/file-stream', async original => ({
  ...await original<typeof import('@/lib/uploads/file-stream')>(), streamFileBytes: mocks.stream,
}));
vi.mock('@/lib/auth/session', async (original) => ({ ...await original<typeof import('@/lib/auth/session')>(), isAuthConfigured: () => true }));
vi.mock('@/lib/db/client', () => ({ prisma: {
  $queryRaw: mocks.scope,
  user: { findUnique: mocks.user },
  classroomTemplateVersion: { findMany: mocks.versions, findFirst: mocks.sharedVersion },
  classroomTemplate: { findMany: (args: { select?: { ownerId?: boolean } }) => args.select?.ownerId ? mocks.sourceTemplates(args) : mocks.templates(args), findUnique: mocks.template },
  generationJob: { findMany: mocks.jobs },
  classroomInstance: {
    findMany: (args: { where: { libraryReuse: boolean } }) => args.where.libraryReuse ? mocks.borrowedRuns(args) : mocks.instances(args),
    findUnique: mocks.instance,
  },
  courseOffering: { findUnique: mocks.offering },
  classroomParticipation: { findFirst: mocks.participation },
  courseTeacher: { findFirst: mocks.teacher },
} }));
import { authorizeClassroomMediaRead, classroomMediaPath } from './classroom-media-access';
import { authorizeLegacyClassroomRead } from './access';
import { GET as mediaGET } from '@/app/api/openmaic/classroom-media/[classroomId]/[...path]/route';

const exact = '/api/openmaic/classroom-media/source-test/audio/speech-1.mp3';
const request = () => new NextRequest('http://localhost' + exact);
const adoptedSnapshot = { design: { aiLearningClassroomId: 'full-course', content: { _openmaicClassroomId: 'full-course' } } };
let revision = 0;
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(fs, 'stat').mockImplementation(mocks.stat);
  vi.spyOn(fs, 'readFile').mockImplementation(mocks.readFile);
  revision++;
  mocks.authenticate.mockResolvedValue({ claims: { sub: 'owner', role: 'teacher' } });
  mocks.scope.mockResolvedValue([]);
  mocks.user.mockResolvedValue({ id: 'owner', role: 'TEACHER', status: 'ACTIVE', username: 'owner', displayName: 'Owner', sessionVersion: 1 });
  mocks.versions.mockResolvedValue([]);
  mocks.jobs.mockResolvedValue([{ targetId: 'original-template' }]);
  mocks.sourceTemplates.mockResolvedValue([{ ownerId: 'owner' }]);
  mocks.templates.mockResolvedValue([{ versions: [{ snapshot: adoptedSnapshot }] }]);
  mocks.instances.mockResolvedValue([]);
  mocks.borrowedRuns.mockResolvedValue([]);
  mocks.sharedVersion.mockResolvedValue(null);
  mocks.template.mockResolvedValue(null);
  mocks.offering.mockResolvedValue(null);
  mocks.stat.mockImplementation(async (file: string) => file.endsWith('.json')
    ? { dev: BigInt(1), ino: BigInt(1), size: BigInt(100), mtimeNs: BigInt(revision), ctimeNs: BigInt(revision) }
    : { size: Buffer.byteLength('persisted-audio') });
  mocks.stream.mockImplementation(async () => new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(Buffer.from('persisted-audio')); controller.close(); },
  }));
  mocks.readFile.mockImplementation(async (file: string) => file.endsWith('.json')
    ? JSON.stringify({ scenes: [{ actions: [{ type: 'speech', audioUrl: exact }] }] })
    : Buffer.from('persisted-audio'));
});

afterEach(() => { vi.restoreAllMocks(); });

describe('precisely adopted classroom media access', () => {
  it('serves reused test audio through the full-course owner without granting the old classroom or other source assets', async () => {
    const response = await mediaGET(request(), { params: Promise.resolve({ classroomId: 'source-test', path: ['audio', 'speech-1.mp3'] }) });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache, must-revalidate');
    expect(response.headers.get('Vary')).toBe('Cookie, Authorization');
    expect(await response.text()).toBe('persisted-audio');
    expect(response.headers.get('Content-Length')).toBe(String(Buffer.byteLength('persisted-audio')));
    expect(mocks.stream).toHaveBeenCalledExactlyOnceWith(path.resolve(CLASSROOMS_DIR, 'source-test', 'audio', 'speech-1.mp3'),
      { signal: expect.any(AbortSignal) });
    expect((await authorizeLegacyClassroomRead(request(), 'source-test'))?.status).toBe(403);
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'private.mp3']))?.status).toBe(403);
    expect(mocks.templates).toHaveBeenCalledWith(expect.objectContaining({
      where: { ownerId: 'owner', status: { in: ['ACTIVE', 'active'] } },
    }));
    const conditional = new NextRequest('http://localhost' + exact, { headers: { 'If-None-Match': response.headers.get('ETag')! } });
    const context = { params: Promise.resolve({ classroomId: 'source-test', path: ['audio', 'speech-1.mp3'] }) };
    expect((await mediaGET(conditional, context)).status).toBe(304);
    mocks.templates.mockResolvedValue([]);
    expect((await mediaGET(conditional, context)).status).toBe(403);
    expect(mocks.stream).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])('does not open the media stream when actual authorization rejects the request (%s)', async status => {
    if (status === 401) mocks.authenticate.mockResolvedValue({ response: new Response('Unauthorized', { status: 401 }) });
    else mocks.templates.mockResolvedValue([]);
    const response = await mediaGET(request(), { params: Promise.resolve({ classroomId: 'source-test', path: ['audio', 'speech-1.mp3'] }) });
    expect(response.status).toBe(status);
    expect(mocks.stream).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('allows a participating student only through the adopted published instance and rechecks revoked enrollment', async () => {
    mocks.authenticate.mockResolvedValue({ claims: { sub: 'student', role: 'student', sv: 1 } });
    mocks.user.mockResolvedValue({ id: 'student', role: 'STUDENT', status: 'ACTIVE', username: 'student', displayName: 'Student', sessionVersion: 1 });
    mocks.instances.mockResolvedValue([{ id: 'published-run', templateVersion: { snapshot: adoptedSnapshot, template: { ownerId: 'owner' } } }]);
    mocks.instance.mockResolvedValue({ id: 'published-run', status: 'TEACHING', activity: { chapter: { offeringId: 'offering', offering: { status: 'OPEN' } } } });
    mocks.scope.mockResolvedValue([{ accessible: true }]);
    expect(await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3'])).toBeNull();
    expect(mocks.templates).not.toHaveBeenCalled();
    expect(mocks.scope).toHaveBeenCalledTimes(2);
    expect(mocks.scope.mock.calls[1].slice(1)).toEqual(['student', false, 1, true, 'published-run', 'published-run', 'published-run']);
    expect(mocks.instance).not.toHaveBeenCalled();
    expect(mocks.participation).not.toHaveBeenCalled();
    mocks.scope.mockResolvedValue([{ accessible: false }]);
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    expect((await authorizeLegacyClassroomRead(request(), 'source-test'))?.status).toBe(403);
    expect(mocks.scope).toHaveBeenCalledTimes(5);
  });

  it('serves a completed adaptive resource through the current student path without opening unrelated template media', async () => {
    mocks.authenticate.mockResolvedValue({ claims: { sub: 'student', role: 'student', sv: 1 } });
    mocks.scope.mockResolvedValueOnce([{ courseId: 'finished-run', classroomId: 'full-course', mainClassroomId: 'full-course',
      adaptiveLearning: { branchRuns: [{ id: 'completed-run', status: 'completed', classroomId: 'source-test' }], microLessons: [] } }])
      .mockResolvedValueOnce([{ accessible: true }]);
    expect(await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3'])).toBeNull();
    expect(mocks.templates).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.scope).toHaveBeenCalledTimes(2);
  });

  it('denies unaffiliated users and never treats a quoted URL in narration as media adoption', async () => {
    mocks.templates.mockResolvedValue([]);
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    expect(mocks.readFile).not.toHaveBeenCalled();
    mocks.templates.mockResolvedValue([{ versions: [{ snapshot: adoptedSnapshot }] }]);
    mocks.readFile.mockResolvedValue(JSON.stringify({ scenes: [{ actions: [{ type: 'speech', text: exact }] }] }));
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
  });

  it('serves only assets bound to an open or saved version and rechecks availability', async () => {
    mocks.jobs.mockResolvedValue([]);
    mocks.sharedVersion.mockImplementation(async ({ where }) =>
      where.libraryAssets.path[0] === 'media' && where.libraryAssets.array_contains[0] === exact ? { id: 'shared-version' } : null);
    expect(await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3'])).toBeNull();
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'private.mp3']))?.status).toBe(403);
    expect(mocks.sharedVersion).toHaveBeenCalledWith(expect.objectContaining({ where: {
      libraryAssets: { path: ['media'], array_contains: [exact] },
      OR: [
        { status: { in: ['PUBLISHED', 'published'] }, librarySharedAt: { not: null }, template: { status: { in: ['ACTIVE', 'active'] } } },
        { status: { in: ['PUBLISHED', 'published'] }, libraryEntries: { some: { teacherId: 'owner' } } },
      ],
    } }));
    mocks.sharedVersion.mockResolvedValue(null);
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
  });

  it('invalidates exact references when the persisted full classroom changes, while caching unchanged parsing only', async () => {
    expect(await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3'])).toBeNull();
    expect(await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3'])).toBeNull();
    expect(mocks.readFile).toHaveBeenCalledTimes(1);
    expect(mocks.templates).toHaveBeenCalledTimes(2);
    revision++;
    mocks.readFile.mockResolvedValue(JSON.stringify({ scenes: [] }));
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    expect(mocks.readFile).toHaveBeenCalledTimes(2);
  });

  it('matches exact canonical paths for old deployment origins and encoded filenames, not path prefixes', async () => {
    mocks.readFile.mockResolvedValue(JSON.stringify({ scenes: [{ actions: [{ audioUrl: 'https://old.example/api/openmaic/classroom-media/source-test/audio/part%3A1.mp3?v=4' }] }] }));
    expect(await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'part:1.mp3'])).toBeNull();
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'part:1.mp3-other']))?.status).toBe(403);
    expect(classroomMediaPath('source-test', ['audio', '..', 'private.mp3'])).toBeNull();
    expect(classroomMediaPath('source-test', ['audio/private.mp3'])).toBeNull();
    expect(classroomMediaPath('../source', ['audio', 'part.mp3'])).toBeNull();
  });


  it('rejects a teacher adopting private media generated for someone else, even with an exact persisted reference', async () => {
    mocks.sourceTemplates.mockResolvedValue([{ ownerId: 'other-teacher' }]);
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it("rejects a student borrowing another template owner's media through their own readable instance", async () => {
    mocks.authenticate.mockResolvedValue({ claims: { sub: 'student', role: 'student' } });
    mocks.user.mockResolvedValue({ id: 'student', role: 'STUDENT', status: 'ACTIVE' });
    mocks.instances.mockResolvedValue([{ id: 'my-instance', templateVersion: { snapshot: adoptedSnapshot, template: { ownerId: 'other-teacher' } } }]);
    mocks.instance.mockResolvedValue({ id: 'my-instance', status: 'TEACHING', activity: { chapter: { offeringId: 'offering', offering: { status: 'OPEN' } } } });
    mocks.participation.mockResolvedValue({ id: 'member' });
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('fails closed without server-written origin, ignoring client-editable generation requests and snapshot URLs', async () => {
    mocks.jobs.mockResolvedValue([]);
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.jobs).toHaveBeenCalledWith({
      where: {
        targetType: 'CLASSROOM_TEMPLATE', jobType: 'COURSE_CONTENT',
        OR: [
          { result: { path: ['id'], equals: 'source-test' } },
          { result: { path: ['teacherClassroomId'], equals: 'source-test' } },
          { checkpoints: { some: { step: 'classroom-media-origin:source-test', state: { path: ['classroomId'], equals: 'source-test' } } } },
          { checkpoints: { some: { step: { startsWith: 'page:' }, state: { path: ['scene', 'stageId'], equals: 'source-test' } } } },
          { checkpoints: { some: { step: 'course-finalization', OR: [
            { state: { path: ['generated', 'id'], equals: 'source-test' } },
            { state: { path: ['split', 'studentClassroomId'], equals: 'source-test' } },
            { state: { path: ['split', 'teacherClassroomId'], equals: 'source-test' } },
          ] } } },
          { checkpoints: { some: {
            step: { startsWith: 'adaptive-resource:v1:', endsWith: ':split' },
            state: { path: ['value', 'studentClassroomId'], equals: 'source-test' },
          } } },
        ],
      },
      select: { targetId: true },
    });
    mocks.jobs.mockResolvedValue([{ targetId: 'deleted-template' }]);
    mocks.sourceTemplates.mockResolvedValue([]);
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
  });

  it('preserves direct source ownership and authentication failures without consulting adoption candidates', async () => {
    mocks.versions.mockResolvedValue([{ template: { ownerId: 'owner' }, instances: [] }]);
    expect(await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'private.mp3'])).toBeNull();
    expect(mocks.templates).not.toHaveBeenCalled();
    mocks.authenticate.mockResolvedValue({ response: new Response('Unauthorized', { status: 401 }) });
    expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(401);
  });

  describe('generation preview exact media capability', () => {
    let checkpoints: Array<{ state: unknown }>;
    beforeEach(() => {
      mocks.templates.mockResolvedValue([{ id: 'original-template', versions: [] }]);
      checkpoints = [{ state: { pageKey: 'page-one', scene: {
        id: 'scene-one', stageId: 'source-test', title: '生成预览页', type: 'slide',
        stageKey: 'ai-learning', audience: 'student', generationPurpose: 'knowledge-teaching',
        content: { type: 'slide', canvas: { elements: [{ id: 'image', type: 'image', src: '/api/openmaic/classroom-media/source-test/media/figure.png' }] } },
        actions: [{ id: 'speech', type: 'speech', audioUrl: exact }],
      } } }];
      mocks.jobs.mockImplementation(async (args: { select: { checkpoints?: unknown } }) => args.select.checkpoints
        ? [{ checkpoints }] : [{ targetId: 'original-template' }]);
    });

    it('serves new checkpoint audio and images only for the active job template owner, without exposing the source classroom or sibling files', async () => {
      const response = await mediaGET(request(), { params: Promise.resolve({ classroomId: 'source-test', path: ['audio', 'speech-1.mp3'] }) });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('persisted-audio');
      expect(await authorizeClassroomMediaRead(request(), 'source-test', ['media', 'figure.png'])).toBeNull();
      expect((await authorizeLegacyClassroomRead(request(), 'source-test'))?.status).toBe(403);
      expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'private.mp3']))?.status).toBe(403);
      expect(mocks.readFile).not.toHaveBeenCalled();
      expect(mocks.jobs).toHaveBeenCalledWith({ where: {
        targetType: 'CLASSROOM_TEMPLATE', jobType: 'COURSE_CONTENT', targetId: { in: ['original-template'] },
        checkpoints: { some: { step: { startsWith: 'page:' }, state: { path: ['scene', 'stageId'], equals: 'source-test' } } },
      }, select: { checkpoints: { where: { step: { startsWith: 'page:' }, state: { path: ['scene', 'stageId'], equals: 'source-test' } }, select: { state: true } } } });
      mocks.templates.mockResolvedValue([]);
      expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    });

    it.each(['teacher-only', 'narration-only', 'malformed-page'])('does not treat %s checkpoint data as a visible media reference', async condition => {
      const saved = checkpoints[0].state as { pageKey?: string; scene: { audience: string; content: unknown; actions: unknown[] } };
      if (condition === 'teacher-only') saved.scene.audience = 'teacher';
      if (condition === 'narration-only') { saved.scene.actions = [{ type: 'speech', text: exact }]; saved.scene.content = { type: 'slide', canvas: { elements: [] } }; }
      if (condition === 'malformed-page') delete saved.pageKey;
      expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
    });

    it.each(['student', 'foreign-teacher'])('denies %s access to draft checkpoint references', async identity => {
      if (identity === 'student') {
        mocks.authenticate.mockResolvedValue({ claims: { sub: 'student', role: 'student', sv: 1 } });
        mocks.user.mockResolvedValue({ id: 'student', role: 'STUDENT', status: 'ACTIVE', sessionVersion: 1 });
      } else mocks.sourceTemplates.mockResolvedValue([{ ownerId: 'other-owner' }]);
      expect((await authorizeClassroomMediaRead(request(), 'source-test', ['audio', 'speech-1.mp3']))?.status).toBe(403);
      expect(mocks.jobs.mock.calls.every(([args]) => !args.select.checkpoints)).toBe(true);
    });
  });
});
