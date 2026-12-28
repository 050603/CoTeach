// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classroomMediaFileIdentity } from './classroom-media-identity';
import { playbackIndexPath, type PlaybackAlignmentIndex } from './classroom-playback-alignment';
import { SPEECH_ALIGNMENT_VERSION } from './speech-alignment-config';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const text = '一。二。';
const speech = { id: 's', type: 'speech', text, audioUrl: '/api/openmaic/classroom-media/lesson/audio/one.wav' };
const original = { id: 'lesson', revision: 1, scenes: [{ id: 'page', type: 'slide', actions: [speech] }] };
let directory: string, media: string, sidecar: string;
let api: typeof import('./classroom-response-cache');
let index: PlaybackAlignmentIndex;
const read = () => api.readClassroomResponse('lesson').then(result => result!);
const save = async () => {
  await writeFile(sidecar + '.tmp', JSON.stringify(index));
  await rename(sidecar + '.tmp', sidecar);
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'lecture-alignment-'));
  vi.stubEnv('CLASSROOM_DATA_DIR', directory);
  vi.stubEnv('OPENPBL_SPEECH_ALIGNMENT_CACHE_DIR', path.join(directory, 'cache'));
  vi.resetModules();
  api = await import('./classroom-response-cache');
  sidecar = playbackIndexPath('lesson');
  media = path.join(directory, 'lesson/audio/one.wav');
  await mkdir(path.dirname(sidecar), { recursive: true });
  await mkdir(path.dirname(media), { recursive: true });
  await writeFile(media, 'test');
  await writeFile(path.join(directory, 'lesson.json'), JSON.stringify(original));
  index = { version: SPEECH_ALIGNMENT_VERSION, sourceEtag: (await read()).etag, clips: [{
    scene: 0, action: 0, identity: classroomMediaFileIdentity(await stat(media, { bigint: true })),
    textHash: hash(text), audioHash: hash('test'), language: 'Chinese', durationMs: 3000,
    spans: [[0, 1, 0, 500], [2, 3, 1250, 2450]],
  }] };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

describe('read-only lecture alignment overlay', () => {
  it('shares the new response and ETag with preparation, preserving original content and progress weights', async () => {
    const source = await api.readReadonlyClassroom('lesson');
    await save();
    const batch = await Promise.all(Array.from({ length: 30 }, read));
    expect(new Set(batch).size).toBe(1);
    const response = batch[0];
    expect(response.etag).not.toBe(index.sourceEtag);
    expect(await read()).toBe(response);
    const { readClassroomPreparation } = await import('./classroom-preparation');
    const manifest = await readClassroomPreparation({ courseId: 'course', classroomId: 'lesson', studentId: 'student',
      canReadOrigin: async () => false });
    expect(manifest?.classroom).toMatchObject({ etag: response.etag, bytes: response.body.byteLength });
    const rendered = JSON.parse(new TextDecoder().decode(response.body)).classroom.scenes[0].actions[0];
    expect(rendered.speechAlignment.spans[1]).toEqual({ text: '二', startChar: 2, endChar: 3, startMs: 1250, endMs: 2450 });
    expect(rendered).not.toHaveProperty('audioDurationSec');
    expect(await api.readReadonlyClassroom('lesson')).toBe(source);
    expect(source!.scenes[0].actions![0]).toEqual(speech);
    expect(JSON.parse(await readFile(path.join(directory, 'lesson.json'), 'utf8'))).toEqual(original);
    await rm(sidecar);
    expect((await read()).etag).toBe(index.sourceEtag);
  });

  it('drops cached derived timing after the audio is replaced even when the replacement has the same size', async () => {
    await save();
    expect((await read()).etag).not.toBe(index.sourceEtag);
    await writeFile(media + '.new', 'else');
    await rename(media + '.new', media);
    expect((await read()).etag).toBe(index.sourceEtag);
  });

  it('never applies an index from another version or changed script, or one with broken spans', async () => {
    const first = structuredClone(index);
    for (const damage of [
      () => { index.sourceEtag = 'old'; },
      () => { index.clips[0].textHash = hash('旧稿'); },
      () => { index.clips[0].spans[1][2] = 100; },
      () => { index.clips[0].spans[1][1] = 42; },
    ]) {
      index = structuredClone(first);
      damage();
      await save();
      expect((await read()).etag).toBe(first.sourceEtag);
    }
    await writeFile(sidecar, '{');
    expect((await read()).etag).toBe(first.sourceEtag);
    index = first;
    await save();
    expect((await read()).etag).not.toBe(first.sourceEtag);
  });
});
