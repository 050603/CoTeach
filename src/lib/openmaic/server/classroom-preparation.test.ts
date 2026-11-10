// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BigIntStats } from 'node:fs';
import { classroomMediaFileIdentity, classroomMediaVersion, compactAudioCacheLocation } from './classroom-media-identity';
import { preparationMediaCandidates, readClassroomPreparation } from './classroom-preparation';

const mocks = vi.hoisted(() => ({ read: vi.fn(), stat: vi.fn() }));
vi.mock('node:fs/promises', () => ({ stat: mocks.stat }));
vi.mock('./classroom-storage', () => ({ CLASSROOMS_DIR: '/virtual/classrooms' }));
vi.mock('./classroom-response-cache', () => ({ readClassroomResponse: mocks.read }));

function fileInfo(revision = BigInt(1), size = BigInt(100)) {
  return { dev: BigInt(1), ino: BigInt(2), size, mtimeNs: revision, ctimeNs: revision, isFile: () => true } as BigIntStats;
}
function representation(scenes: unknown[], etag = '"lesson-v1"') {
  return { etag, body: new TextEncoder().encode(JSON.stringify({ success: true, classroom: { scenes } })) };
}
const input = () => ({ studentId: 'student-1', courseId: 'course-1', classroomId: 'lesson', canReadOrigin: vi.fn().mockResolvedValue(false) });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockResolvedValue(representation([{ actions: [{ audioUrl: '/api/openmaic/classroom-media/lesson/audio/voice.wav' }] }]));
  mocks.stat.mockImplementation(async (file: string) => {
    if (file.includes('/.playback-audio/')) throw Object.assign(new Error('not encoded'), { code: 'ENOENT' });
    return fileInfo();
  });
});

describe('student classroom preparation manifest', () => {
  it('shares only in-flight source and compact metadata across a simultaneous classroom', async () => {
    let resolveSource!: (value: BigIntStats) => void;
    let resolveCompact!: (value: BigIntStats) => void;
    const source = new Promise<BigIntStats>(resolve => { resolveSource = resolve; });
    const compact = new Promise<BigIntStats>(resolve => { resolveCompact = resolve; });
    mocks.stat.mockImplementation((file: string) => file.includes('/.playback-audio/') ? compact : source);
    const requests = Array.from({ length: 40 }, (_, index) => readClassroomPreparation({ ...input(), studentId: `student-${index}` }));
    await vi.waitFor(() => expect(mocks.stat).toHaveBeenCalledTimes(1));
    resolveSource(fileInfo());
    await vi.waitFor(() => expect(mocks.stat).toHaveBeenCalledTimes(2));
    resolveCompact(fileInfo(BigInt(1), BigInt(20)));
    const manifests = await Promise.all(requests);
    expect(new Set(manifests.map(manifest => manifest!.studentId)).size).toBe(40);
    expect(new Set(manifests.map(manifest => manifest!.version)).size).toBe(1);
    expect(manifests.every(manifest => manifest!.assets[0].bytes === 20)).toBe(true);
    mocks.stat.mockResolvedValue(fileInfo(BigInt(2), BigInt(30)));
    const replaced = await readClassroomPreparation(input());
    expect(replaced!.version).not.toBe(manifests[0]!.version);
    expect(mocks.stat).toHaveBeenCalledTimes(4);
  });

  it('checks foreign permission per reader before joining another readers metadata request', async () => {
    mocks.read.mockResolvedValue(representation([{ elements: [{ src: '/api/openmaic/classroom-media/source/media/a.png' }] }]));
    let finish!: (value: BigIntStats) => void;
    mocks.stat.mockReturnValue(new Promise<BigIntStats>(resolve => { finish = resolve; }));
    const allowed = input(); allowed.canReadOrigin.mockResolvedValue(true);
    const active = readClassroomPreparation(allowed);
    await vi.waitFor(() => expect(mocks.stat).toHaveBeenCalledTimes(1));
    const denied = input();
    expect((await readClassroomPreparation(denied))!.assets).toEqual([]);
    expect(denied.canReadOrigin).toHaveBeenCalledTimes(1);
    expect(mocks.stat).toHaveBeenCalledTimes(1);
    finish(fileInfo());
    expect((await active)!.assets).toHaveLength(1);
    allowed.canReadOrigin.mockResolvedValue(false);
    expect((await readClassroomPreparation(allowed))!.assets).toEqual([]);
    expect(mocks.stat).toHaveBeenCalledTimes(1);
  });

  it('does not retain failed metadata scans and discovers a restored file on the next read', async () => {
    mocks.stat.mockRejectedValueOnce(Object.assign(new Error('disk unavailable'), { code: 'EIO' }));
    await expect(readClassroomPreparation(input())).rejects.toThrow('disk unavailable');
    expect((await readClassroomPreparation(input()))!.assets[0].version).not.toBe('missing');
    expect(mocks.stat).toHaveBeenCalledTimes(3);
  });

  it('collects only explicit safe media fields and deduplicates compact playback URLs', () => {
    const candidates = preparationMediaCandidates({
      actions: [
        { audioUrl: '/api/openmaic/classroom-media/lesson/audio/voice.wav' },
        { audioUrl: '/api/openmaic/classroom-media/lesson/audio/voice.wav?audio=compact#cue' },
      ],
      elements: [
        { src: '/api/openmaic/classroom-media/lesson/media/figure.png' },
        { poster: '/api/openmaic/classroom-media/lesson/media/poster.webp' },
        { src: '/api/openmaic/classroom-media/lesson/audio/.receipt.json' },
        { src: '/api/openmaic/classroom-media/lesson/%2eprivate/secret.mp3' },
        { src: '/api/openmaic/classroom-media/lesson/audio%2fsecret.mp3' },
        { src: '/api/openmaic/classroom-media/lesson/audio/%00secret.mp3' },
        { src: 'https://foreign.example/api/openmaic/classroom-media/lesson/secret.mp3' },
        { src: '/api/session/progress' },
        { src: '/api/openmaic/classroom-media/lesson/media/unmanaged-video.mp4' },
      ],
      text: '/api/openmaic/classroom-media/lesson/audio/secret.mp3',
      href: '/api/openmaic/classroom-media/lesson/audio/secret.mp3',
    });
    expect(candidates.map(candidate => candidate.url)).toEqual([
      '/api/openmaic/classroom-media/lesson/audio/voice.wav?audio=compact',
      '/api/openmaic/classroom-media/lesson/media/figure.png',
      '/api/openmaic/classroom-media/lesson/media/poster.webp',
    ]);
  });

  it('binds the exact student/course/version and sizes an already encoded clip without invoking an encoder', async () => {
    const source = fileInfo();
    const target = compactAudioCacheLocation('/virtual/classrooms/lesson/audio/voice.wav', classroomMediaFileIdentity(source)).target;
    mocks.stat.mockImplementation(async (file: string) => file === target ? { size: 20 } : source);
    const manifest = await readClassroomPreparation(input());
    expect(manifest).toMatchObject({ protocol: 1, studentId: 'student-1', courseId: 'course-1', classroomId: 'lesson',
      classroom: { url: '/api/openmaic/classroom?id=lesson', etag: '"lesson-v1"' },
      assets: [{ url: '/api/openmaic/classroom-media/lesson/audio/voice.wav?audio=compact', bytes: 20, kind: 'audio',
        version: classroomMediaVersion(classroomMediaFileIdentity(source), true) }] });
  });

  it('changes the resource scope after a same-sized media replacement even when classroom JSON is unchanged', async () => {
    const first = await readClassroomPreparation(input());
    mocks.stat.mockImplementation(async (file: string) => {
      if (file.includes('/.playback-audio/')) throw Object.assign(new Error('not encoded'), { code: 'ENOENT' });
      return fileInfo(BigInt(2));
    });
    const replaced = await readClassroomPreparation(input());
    expect(first!.classroom.etag).toBe(replaced!.classroom.etag);
    expect(first!.assets[0].version).not.toBe(replaced!.assets[0].version);
    expect(first!.version).not.toBe(replaced!.version);
    expect(replaced!.assets[0].bytes).toBeNull();
  });

  it('checks foreign origin permission before touching its files and rechecks it on every request', async () => {
    mocks.read.mockResolvedValue(representation([{ elements: [
      { src: '/api/openmaic/classroom-media/source/media/a.png' },
      { src: '/api/openmaic/classroom-media/source/media/b.png' },
    ] }]));
    const denied = input();
    expect((await readClassroomPreparation(denied))!.assets).toEqual([]);
    expect(denied.canReadOrigin).toHaveBeenCalledTimes(1);
    expect(mocks.stat).not.toHaveBeenCalled();
    const allowed = input(); allowed.canReadOrigin.mockResolvedValue(true);
    expect((await readClassroomPreparation(allowed))!.assets).toHaveLength(2);
    expect(allowed.canReadOrigin).toHaveBeenCalledTimes(1);
    expect((await readClassroomPreparation(denied))!.assets).toEqual([]);
    expect(denied.canReadOrigin).toHaveBeenCalledTimes(2);
  });

  it('prepares only student knowledge-teaching scenes in a routed classroom', async () => {
    const scene = (id: string, audience: string, stageKey: string, generationPurpose: string) => ({
      id, audience, stageKey, generationPurpose, elements: [{ src: `/api/openmaic/classroom-media/lesson/media/${id}.png` }],
    });
    mocks.read.mockResolvedValue(representation([
      scene('student', 'student', 'ai-learning', 'knowledge-teaching'),
      scene('teacher', 'teacher', 'introduction', 'teaching'),
      scene('quiz', 'student', 'posttest', 'assessment'),
    ]));
    expect((await readClassroomPreparation(input()))!.assets.map(asset => asset.url)).toEqual([
      '/api/openmaic/classroom-media/lesson/media/student.png',
    ]);
  });

  it('keeps page order and shared assets for rolling preparation without granting foreign resources', async () => {
    const shared = '/api/openmaic/classroom-media/lesson/media/shared.png';
    const foreign = '/api/openmaic/classroom-media/source/media/private.png';
    mocks.read.mockResolvedValue(representation([
      { id: 'first', actions: [{ audioUrl: '/api/openmaic/classroom-media/lesson/audio/one.wav' }], elements: [{ src: shared }] },
      { id: 'second', actions: [{ audioUrl: '/api/openmaic/classroom-media/lesson/audio/two.wav' }], elements: [{ src: shared }, { src: foreign }] },
      { id: 'later', elements: [{ src: '/api/openmaic/classroom-media/lesson/media/later.png' }] },
    ]));
    const manifest = await readClassroomPreparation(input());
    expect(manifest!.sceneResources).toEqual([
      { sceneId: 'first', urls: ['/api/openmaic/classroom-media/lesson/audio/one.wav?audio=compact', shared] },
      { sceneId: 'second', urls: ['/api/openmaic/classroom-media/lesson/audio/two.wav?audio=compact', shared] },
      { sceneId: 'later', urls: ['/api/openmaic/classroom-media/lesson/media/later.png'] },
    ]);
    expect(manifest!.assets.map(asset => asset.url)).not.toContain(foreign);
    expect(manifest!.sceneResources!.flatMap(scene => scene.urls).every(url => manifest!.assets.some(asset => asset.url === url))).toBe(true);
  });

  it('retains missing assets as incomplete and returns null for a missing classroom', async () => {
    mocks.stat.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    expect((await readClassroomPreparation(input()))!.assets[0]).toMatchObject({ version: 'missing', bytes: null });
    mocks.read.mockResolvedValue(null);
    expect(await readClassroomPreparation(input())).toBeNull();
  });
});
