// @vitest-environment node
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classroomFileIdentity, createClassroomResponseCache, serializeClassroomResponse } from './classroom-response-cache';
import type { PersistedClassroomData } from './classroom-storage';

const fixture = (name = '课件'): PersistedClassroomData => ({
  id: 'lesson', revision: 1, createdAt: '2026-01-01T00:00:00Z',
  stage: { id: 'lesson', name, createdAt: 1, updatedAt: 1 }, scenes: [],
});
const decode = (response: Awaited<ReturnType<ReturnType<typeof createClassroomResponseCache>['read']>>) =>
  JSON.parse(new TextDecoder().decode(response!.body));
let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'classroom-response-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe('authorized classroom content response cache', () => {
  it('shares one frozen parsed classroom across concurrent and warm readers without freezing loader-owned data', async () => {
    const source = fixture();
    const load = vi.fn(async () => source);
    const identify = vi.fn(async () => 'unchanged');
    const cache = createClassroomResponseCache({ identify, load });
    const classrooms = await Promise.all(Array.from({ length: 40 }, () => cache.readReadonly('lesson')));
    const classroom = classrooms[0]!;
    expect(new Set(classrooms).size).toBe(1);
    expect(await cache.readReadonly('lesson')).toBe(classroom);
    expect(load).toHaveBeenCalledTimes(1);
    expect(identify.mock.calls.length).toBeGreaterThanOrEqual(41);
    expect(Object.isFrozen(classroom)).toBe(true);
    expect(Object.isFrozen(classroom.stage)).toBe(true);
    expect(Object.isFrozen(classroom.scenes)).toBe(true);
    expect(() => { classroom.stage.name = '污染其他学生'; }).toThrow(TypeError);
    source.stage.name = 'loader-owned mutation';
    expect((await cache.readReadonly('lesson'))!.stage.name).toBe('课件');
  });

  it('isolates frozen snapshots on replacement and refuses deletion even after a parsed cache hit', async () => {
    const file = path.join(directory, 'lesson.json');
    await writeFile(file, JSON.stringify(fixture('原课件')));
    const load = vi.fn(async () => JSON.parse(await readFile(file, 'utf8')) as PersistedClassroomData);
    const cache = createClassroomResponseCache({ identify: () => classroomFileIdentity(file), load });
    const original = await cache.readReadonly('lesson');
    await writeFile(`${file}.replacement`, JSON.stringify(fixture('新课件')));
    await rename(`${file}.replacement`, file);
    const changed = await cache.readReadonly('lesson');
    expect(changed).not.toBe(original);
    expect(changed!.stage.name).toBe('新课件');
    expect(original!.stage.name).toBe('原课件');
    expect(Object.isFrozen(changed!.stage)).toBe(true);
    await rm(file);
    expect(await cache.readReadonly('lesson')).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares thirty cold file reads and retains serialized bytes while checking fresh identity for each reader', async () => {
    const file = path.join(directory, 'lesson.json');
    await writeFile(file, JSON.stringify(fixture()));
    const identify = vi.fn(() => classroomFileIdentity(file));
    const load = vi.fn(async () => JSON.parse(await readFile(file, 'utf8')) as PersistedClassroomData);
    const cache = createClassroomResponseCache({ identify, load });
    const responses = await Promise.all(Array.from({ length: 30 }, () => cache.read('lesson')));
    expect(load).toHaveBeenCalledTimes(1);
    expect(identify.mock.calls.length).toBeGreaterThanOrEqual(30);
    expect(new Set(responses.map(response => response!.etag)).size).toBe(1);
    expect(decode(responses[0])).toMatchObject({ success: true, classroom: fixture() });
    await Promise.all(Array.from({ length: 30 }, () => cache.read('lesson')));
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.snapshot()).toMatchObject({ entries: 1, pending: 0, bytes: responses[0]!.body.byteLength });
  });

  it('invalidates same-sized atomic replacements without revision changes and refuses a deleted file', async () => {
    const file = path.join(directory, 'lesson.json');
    await writeFile(file, JSON.stringify(fixture('原课件')));
    const load = vi.fn(async () => JSON.parse(await readFile(file, 'utf8')) as PersistedClassroomData);
    const cache = createClassroomResponseCache({ identify: () => classroomFileIdentity(file), load });
    const original = await cache.read('lesson');
    await writeFile(`${file}.replacement`, JSON.stringify(fixture('新课件')));
    await rename(`${file}.replacement`, file);
    const changed = await cache.read('lesson');
    expect(changed!.body.byteLength).toBe(original!.body.byteLength);
    expect(changed!.etag).not.toBe(original!.etag);
    expect(decode(changed).classroom.stage.name).toBe('新课件');
    await rm(file);
    expect(await cache.read('lesson')).toBeNull();
    expect(cache.snapshot()).toMatchObject({ entries: 0, bytes: 0, pending: 0 });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('evicts failed reads so the next authorized request can recover', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('temporary filesystem failure')).mockResolvedValue(fixture());
    const cache = createClassroomResponseCache({ identify: async () => 'file-1', load });
    await expect(cache.read('lesson')).rejects.toThrow('temporary filesystem');
    expect(cache.snapshot()).toMatchObject({ entries: 0, pending: 0 });
    expect(decode(await cache.read('lesson')).classroom.stage.name).toBe('课件');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('bounds retained bytes and entries and shares oversized files only while loading', async () => {
    const load = vi.fn(async () => fixture());
    const size = serializeClassroomResponse(fixture()).body.byteLength;
    const cache = createClassroomResponseCache({ identify: async () => 'unchanged', load }, { maxEntries: 2, maxBytes: size * 2 });
    await cache.read('a'); await cache.read('b'); await cache.read('a'); await cache.read('c');
    expect(cache.snapshot()).toMatchObject({ entries: 2, bytes: size * 2, pending: 0 });
    await cache.read('b');
    expect(load).toHaveBeenCalledTimes(4);
    const oversized = createClassroomResponseCache({ identify: async () => 'unchanged', load }, { maxEntries: 2, maxBytes: 1 });
    load.mockClear();
    await Promise.all(Array.from({ length: 30 }, () => oversized.read('lesson')));
    expect(load).toHaveBeenCalledTimes(1);
    expect(oversized.snapshot()).toMatchObject({ entries: 0, bytes: 0, pending: 0 });
    await oversized.read('lesson');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not let an older read completing last replace newer file content', async () => {
    let identity = 'old';
    let release!: (value: PersistedClassroomData) => void;
    const load = vi.fn().mockImplementationOnce(() => new Promise<PersistedClassroomData>(resolve => { release = resolve; }))
      .mockResolvedValue(fixture('新课件'));
    const cache = createClassroomResponseCache({ identify: async () => identity, load });
    const older = cache.read('lesson');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    identity = 'new';
    const newer = await cache.read('lesson');
    release(fixture('原课件'));
    expect(decode(await older).classroom.stage.name).toBe('原课件');
    expect(decode(await cache.read('lesson')).classroom.stage.name).toBe('新课件');
    expect((await cache.read('lesson'))!.etag).toBe(newer!.etag);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
