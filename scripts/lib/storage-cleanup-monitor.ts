import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { cleanupClassroomStorage, type CleanupCandidate, type ClassroomCleanupResult } from '../../src/lib/openmaic/server/classroom-cleanup';

const digest = (name: string) => createHash('sha256').update(name).digest('hex');

async function publish(file: string, value: unknown) {
  const staging = file + '.' + randomUUID() + '.tmp';
  await writeFile(staging, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
  await rename(staging, file);
}

export async function runStorageSweep(input: {
  rootDir: string;
  statusDir: string;
  references: () => AsyncIterable<unknown>;
  uploads: () => Promise<number>;
  preview?: boolean;
  playbackBudgetBytes?: number;
}) {
  const { rootDir, statusDir } = input;
  await mkdir(statusDir, { recursive: true, mode: 0o700 });
  const status = path.join(statusDir, 'status.json');
  const baseline = path.join(statusDir, 'missing.json');
  const inventory: Partial<Pick<ClassroomCleanupResult, 'playback' | 'originalMedia'>> = {};
  const report = { inventory, checkedEpoch: 0, enumerationFailed: false, failed: 0, missing: 0, newMissing: 0, knownMissing: 0,
    candidates: 0, deleted: 0, changedSinceReview: false };
  let enumerated = false;
  try {
    const previous: unknown = await readFile(baseline, 'utf8').then(source => JSON.parse(source)).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    if (!Array.isArray(previous) || previous.some(item => typeof item !== 'string' || !/^[a-f0-9]{64}$/.test(item))) {
      throw new Error('Invalid missing-media inventory');
    }
    const known = new Set(previous);
    let accepted: CleanupCandidate[] = [];
    let missing: string[] = [];
    const observe = (files: CleanupCandidate[], paths: string[]) => {
      report.candidates = files.length;
      missing = paths.map(digest);
      report.missing = missing.length;
      report.newMissing = missing.filter(id => !known.has(id)).length;
      report.knownMissing = report.missing - report.newMissing;
    };
    const now = Date.now();
    const preview = await cleanupClassroomStorage({ rootDir, now, playbackBudgetBytes: input.playbackBudgetBytes, durableReferences: input.references(),
      review: async (files, paths) => {
        observe(files, paths);
        accepted = files;
        await publish(path.join(statusDir, 'candidates.json'), { reviewedAt: now, files });
        return false;
      } });
    if (preview.failed.length) throw new Error('Classroom references could not be enumerated');
    let result = preview;
    if (!input.preview && !report.newMissing && accepted.length) {
      const approved = new Map(accepted.map(item => [item.relative, item]));
      result = await cleanupClassroomStorage({ rootDir, now, playbackBudgetBytes: input.playbackBudgetBytes, durableReferences: input.references(),
        review: async (files, paths) => {
          observe(files, paths);
          report.changedSinceReview = files.length !== approved.size ||
            files.some(file => JSON.stringify(approved.get(file.relative)) !== JSON.stringify(file));
          enumerated = true;
          return !report.newMissing && !report.changedSinceReview;
        } });
      if (!enumerated) throw new Error('Classroom references could not be rechecked');
    }
    enumerated = true;
    inventory.playback = result.playback;
    inventory.originalMedia = result.originalMedia;
    report.failed = result.failed.length;
    report.deleted = result.deleted.length;
    if (!input.preview) {
      await publish(baseline, missing);
      if (!report.failed && !report.newMissing && !report.changedSinceReview) report.failed += await input.uploads();
    }
    return { report, result };
  } catch (error) {
    report.enumerationFailed = !enumerated;
    report.failed++;
    throw error;
  } finally {
    report.checkedEpoch = Math.floor(Date.now() / 1000);
    if (!input.preview) await publish(status, report);
  }
}
