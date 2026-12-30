// @vitest-environment node
import { mkdtemp, mkdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { durableClassroomReferences } from '../../../../scripts/lib/classroom-storage-references';
import { runStorageSweep } from '../../../../scripts/lib/storage-cleanup-monitor';
import { cleanupClassroomStorage } from './classroom-cleanup';

const explanations = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => {
  const empty = { findMany: async () => [] };
  return { prisma: {
    classroomTemplateVersion: empty, courseOffering: empty, generationJob: empty, generationCheckpoint: empty,
    knowledgeExplanation: { findMany: explanations },
  } };
});

const roots: string[] = [];
afterEach(async () => {
  explanations.mockReset();
  const { rm } = await import('node:fs/promises');
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'openpbl-classroom-cleanup-'));
  roots.push(root);
  return root;
}

async function old(filePath: string) {
  const timestamp = new Date(Date.now() - 48 * 60 * 60 * 1000);
  await utimes(filePath, timestamp, timestamp);
}

async function oldExplanationFiles() {
  const root = await fixture();
  const directory = path.join(root, 'lesson', 'audio');
  await mkdir(directory, { recursive: true });
  const files = ['a', 'b', 'c'].map(key => `explanation-${key.repeat(64)}.wav`);
  for (const file of files) {
    await writeFile(path.join(directory, file), file);
    await old(path.join(directory, file));
  }
  return { root, directory, files };
}

it('previews, pauses for new media loss and distinguishes historical gaps from later loss', async () => {
  const { root, files, directory } = await oldExplanationFiles();
  const statusDir = await fixture();
  const uploads = vi.fn(async () => 0);
  let missing = 'a';
  const options = { rootDir: root, statusDir, uploads, references: async function* () {
    yield `/api/openmaic/classroom-media/lesson/audio/${missing}.wav`;
  } };
  const preview = await runStorageSweep({ ...options, preview: true });
  expect(preview.report).toMatchObject({ candidates: 3, newMissing: 1, deleted: 0 });
  await expect(readFile(path.join(statusDir, 'status.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await runStorageSweep(options)).report).toMatchObject({ knownMissing: 0, newMissing: 1, deleted: 0 });
  expect(uploads).not.toHaveBeenCalled();
  for (const file of files) expect(await readFile(path.join(directory, file), 'utf8')).toBe(file);
  missing = 'b';
  expect((await runStorageSweep(options)).report).toMatchObject({ knownMissing: 0, newMissing: 1, deleted: 0 });
  expect((await runStorageSweep(options)).report).toMatchObject({ knownMissing: 1, newMissing: 0, deleted: 3 });
  expect(uploads).toHaveBeenCalledTimes(1);
});

it('cancels the entire plan on changed references or failed second enumeration', async () => {
  const { root, files, directory } = await oldExplanationFiles();
  const statusDir = await fixture();
  const uploads = vi.fn(async () => 0);
  let pass = 0;
  const options = { rootDir: root, statusDir, uploads, references: async function* () {
    if (++pass === 2) yield `/api/openmaic/classroom-media/lesson/audio/${files[0]}`;
    if (pass === 4) throw new Error('lookup failed');
  } };
  expect((await runStorageSweep(options)).report).toMatchObject({ deleted: 0, changedSinceReview: true });
  await expect(runStorageSweep(options)).rejects.toThrow('lookup failed');
  expect(JSON.parse(await readFile(path.join(statusDir, 'status.json'), 'utf8'))).toMatchObject({ enumerationFailed: true, failed: 1 });
  expect(uploads).not.toHaveBeenCalled();
  for (const file of files) expect(await readFile(path.join(directory, file), 'utf8')).toBe(file);
});

it('keeps newly created files inside a reviewed orphan directory and reports upload deletion failures', async () => {
  const { root, directory } = await oldExplanationFiles();
  await writeFile(path.join(root, 'lesson.json'), '{}');
  await old(path.join(root, 'lesson.json'));
  await cleanupClassroomStorage({ rootDir: root, durableReferences: [], review: async () => {
    await writeFile(path.join(directory, 'new.wav'), 'new');
    return true;
  } });
  expect(await readFile(path.join(directory, 'new.wav'), 'utf8')).toBe('new');
  const statusDir = await fixture();
  const { report } = await runStorageSweep({ rootDir: root, statusDir, uploads: async () => 1, references: async function* () { yield []; } });
  expect(report).toMatchObject({ failed: 1, enumerationFailed: false });
});

it('retains question audio from every database page, including a stale URL, and removes real orphans', async () => {
  const { root, directory, files: [legacy, current, orphan] } = await oldExplanationFiles();
  explanations.mockResolvedValueOnce(Array.from({ length: 24 }, (_, i) => ({
    id: String(i).padStart(2, '0'), input: {}, audio: { audioUrl: `/api/openmaic/classroom-media/lesson/audio/${legacy}` },
  }))).mockResolvedValueOnce([{
    id: '24', input: { classroomId: 'lesson' }, audio: { filename: current, audioUrl: 'https://old.example/old.wav' },
  }]);
  const result = await cleanupClassroomStorage({ rootDir: root, durableReferences: durableClassroomReferences() });
  expect(explanations).toHaveBeenCalledTimes(2);
  expect(explanations).toHaveBeenLastCalledWith(expect.objectContaining({
    take: 24, orderBy: { id: 'asc' }, where: expect.objectContaining({ id: { gt: '23' } }),
    select: { id: true, input: true, audio: true },
  }));
  expect(result).toMatchObject({ deleted: [`lesson/audio/${orphan}`], failed: [], missingReferences: [] });
  for (const file of [legacy, current]) expect(await readFile(path.join(directory, file), 'utf8')).toBe(file);
  await expect(readFile(path.join(directory, orphan))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('leaves all classroom bytes untouched if the question audio index cannot be completed', async () => {
  const { root, directory, files } = await oldExplanationFiles();
  explanations.mockResolvedValueOnce(Array.from({ length: 24 }, (_, i) => ({
    id: String(i).padStart(2, '0'), input: { classroomId: 'lesson' }, audio: { filename: files[0] },
  }))).mockRejectedValueOnce(new Error('database unavailable'));
  await expect(cleanupClassroomStorage({ rootDir: root, durableReferences: durableClassroomReferences() }))
    .rejects.toThrow('database unavailable');
  for (const file of files) expect(await readFile(path.join(directory, file), 'utf8')).toBe(file);
});

it('refuses deletion when a non-empty audio record cannot be resolved to a safe media path', async () => {
  const { root, directory, files } = await oldExplanationFiles();
  explanations.mockResolvedValueOnce([{
    id: 'broken', input: { classroomId: 'lesson' }, audio: { filename: '../bad.wav', audioUrl: '/api/openmaic/classroom-media/' },
  }]);
  await expect(cleanupClassroomStorage({ rootDir: root, durableReferences: durableClassroomReferences() }))
    .rejects.toThrow('Cannot resolve stored question audio');
  for (const file of files) expect(await readFile(path.join(directory, file), 'utf8')).toBe(file);
});

it('removes a stale classroom with no durable reference', async () => {
  const root = await fixture();
  await mkdir(path.join(root, 'orphan', 'audio'), { recursive: true });
  await writeFile(path.join(root, 'orphan.json'), JSON.stringify({ id: 'orphan' }));
  await writeFile(path.join(root, 'orphan', 'audio', 'old.wav'), 'old');
  await old(path.join(root, 'orphan.json'));
  await old(path.join(root, 'orphan', 'audio', 'old.wav'));

  const result = await cleanupClassroomStorage({ rootDir: root, durableReferences: [] });
  expect(result.deleted).toEqual(expect.arrayContaining(['orphan.json', 'orphan/']));
  await expect(readFile(path.join(root, 'orphan.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps referenced classroom media and removes its superseded files', async () => {
  const root = await fixture();
  await mkdir(path.join(root, 'active', 'audio'), { recursive: true });
  const currentUrl = '/api/openmaic/classroom-media/active/audio/current.wav';
  await writeFile(path.join(root, 'active.json'), JSON.stringify({ id: 'active', audioUrl: currentUrl }));
  await writeFile(path.join(root, 'active', 'audio', 'current.wav'), 'current');
  await writeFile(path.join(root, 'active', 'audio', 'old.wav'), 'old');
  await old(path.join(root, 'active', 'audio', 'current.wav'));
  await old(path.join(root, 'active', 'audio', 'old.wav'));

  const result = await cleanupClassroomStorage({ rootDir: root, durableReferences: [{ id: 'active', audioUrl: currentUrl }] });
  expect(result.deleted).toContain('active/audio/old.wav');
  expect(await readFile(path.join(root, 'active', 'audio', 'current.wav'), 'utf8')).toBe('current');
  expect(result.missingReferences).toEqual([]);
});

it('indexes retained classroom and checkpoint references before deleting a shared source', async () => {
  const root = await fixture();
  await mkdir(path.join(root, 'a-source', 'audio'), { recursive: true });
  await mkdir(path.join(root, 'b-preview', 'media'), { recursive: true });
  await writeFile(path.join(root, 'a-source.json'), JSON.stringify({ id: 'a-source' }));
  await writeFile(path.join(root, 'z-retained.json'), JSON.stringify({
    id: 'z-retained', audioUrl: '/api/openmaic/classroom-media/a-source/audio/shared.wav',
  }));
  const shared = path.join(root, 'a-source', 'audio', 'shared.wav');
  const preview = path.join(root, 'b-preview', 'media', 'preview.png');
  await writeFile(shared, 'shared');
  await writeFile(preview, 'preview');
  await old(shared);
  await old(preview);
  await old(path.join(root, 'a-source.json'));

  async function* references() {
    yield { snapshot: { aiLearningClassroomId: 'z-retained' } };
    yield { state: { scene: { src: '/api/openmaic/classroom-media/b-preview/media/preview.png' } } };
  }
  const result = await cleanupClassroomStorage({ rootDir: root, durableReferences: references() });
  expect(result.deleted).toEqual([]);
  expect(await readFile(shared, 'utf8')).toBe('shared');
  expect(await readFile(preview, 'utf8')).toBe('preview');
});

it('keeps the media request fence and paid file when generation stopped before saving a checkpoint', async () => {
  const root = await fixture();
  const media = path.join(root, 'worker-preview', 'media');
  await mkdir(media, { recursive: true });
  const prefix = `.resource-${'a'.repeat(64)}`;
  const files = {
    [`${prefix}.started`]: '',
    [`${prefix}.result.json`]: JSON.stringify({ result: { url: 'https://provider.example/paid' } }),
    [`${prefix}.ready.json`]: JSON.stringify({ filename: 'paid.mp4' }),
    'paid.mp4': 'paid',
    'unused.tmp': 'orphaned write',
  };
  for (const [name, content] of Object.entries(files)) {
    const filename = path.join(media, name);
    await writeFile(filename, content);
    await old(filename);
  }

  const result = await cleanupClassroomStorage({ rootDir: root, durableReferences: [] });
  expect(result.deleted).toEqual(['worker-preview/media/unused.tmp']);
  expect(await readFile(path.join(media, `${prefix}.started`), 'utf8')).toBe('');
  expect(await readFile(path.join(media, `${prefix}.result.json`), 'utf8')).toBe(files[`${prefix}.result.json`]);
  expect(await readFile(path.join(media, 'paid.mp4'), 'utf8')).toBe('paid');
});

it('keeps fresh orphans and never follows symbolic links', async () => {
  const root = await fixture();
  const outside = path.join(root, '..', `${path.basename(root)}-outside`);
  await writeFile(path.join(root, 'fresh.json'), JSON.stringify({ id: 'fresh' }));
  await writeFile(outside, 'outside');
  await symlink(outside, path.join(root, 'external-link'));

  const result = await cleanupClassroomStorage({ rootDir: root, durableReferences: [] });
  expect(result.deleted).toEqual([]);
  expect(await readFile(outside, 'utf8')).toBe('outside');
  const { rm } = await import('node:fs/promises');
  await rm(outside, { force: true });
});

it('keeps recently played copies within budget, independently counts originals and never hides absent sources', async () => {
  const root = await fixture();
  const statusDir = await fixture();
  const directory = path.join(root, 'lesson', 'audio');
  const copies = path.join(directory, '.playback-audio');
  await mkdir(copies, { recursive: true });
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const createCopy = async (id: string, accessAge: number, age = 45) => {
    const target = path.join(copies, id.repeat(64) + '.mp3');
    await writeFile(target, 'copy');
    await utimes(target, new Date(now - accessAge * day), new Date(now - age * day));
    return target;
  };
  const hot = await createCopy('a', 1);
  const cold = await createCopy('b', 5);
  const expired = await createCopy('c', 31);
  const newFile = await createCopy('d', 0, 0);
  const original = path.join(directory, 'voice.wav');
  await writeFile(original, 'original');
  await old(original);
  const options = { rootDir: root, statusDir, playbackBudgetBytes: 8, uploads: async () => 0,
    references: async function* () { yield '/api/openmaic/classroom-media/lesson/audio/voice.wav'; } };
  const preview = await runStorageSweep({ ...options, preview: true });
  expect(preview.report.inventory).toMatchObject({
    playback: { files: 4, bytes: 16, candidates: 2, candidateBytes: 8, deleted: 0 },
    originalMedia: { files: 1, bytes: 8, candidates: 0, deleted: 0 },
  });
  const blocked = await runStorageSweep({ ...options, references: async function* () {
    yield '/api/openmaic/classroom-media/lesson/audio/voice.wav';
    yield '/api/openmaic/classroom-media/lesson/audio/gone.wav';
  } });
  expect(blocked.report).toMatchObject({ newMissing: 1, deleted: 0 });
  expect(blocked.result.missingReferences).toEqual(['lesson/audio/gone.wav']);
  const { report } = await runStorageSweep(options);
  expect(report.inventory.playback).toMatchObject({ deleted: 2, deletedBytes: 8 });
  for (const file of [hot, newFile]) expect(await readFile(file, 'utf8')).toBe('copy');
  for (const file of [cold, expired]) await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(original, 'utf8')).toBe('original');
  await expect(cleanupClassroomStorage({ rootDir: root, playbackBudgetBytes: -1, durableReferences: [] }))
    .rejects.toThrow('Invalid playback cache budget');
});

it('expires idle copies under budget and skips eviction if playback resumes after review', async () => {
  const root = await fixture();
  const copies = path.join(root, 'lesson', 'audio', '.playback-audio');
  await mkdir(copies, { recursive: true });
  const names = ['a', 'b'].map(id => id.repeat(64) + '.mp3');
  const stale = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  for (const name of names) {
    await writeFile(path.join(copies, name), 'copy');
    await utimes(path.join(copies, name), stale, stale);
  }
  const result = await cleanupClassroomStorage({ rootDir: root, durableReferences: [],
    review: async plan => {
      expect(plan).toHaveLength(2);
      await utimes(path.join(copies, names[0]), new Date(), stale);
      return true;
    } });
  expect(result.deleted).toEqual(['lesson/audio/.playback-audio/' + names[1]]);
  expect(result.failed).toEqual([]);
  expect(await readFile(path.join(copies, names[0]), 'utf8')).toBe('copy');
});
