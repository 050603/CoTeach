import { durableClassroomReferences } from './lib/classroom-storage-references';
import { prisma } from '../src/lib/db/client';
import { cleanupExpiredFiles, cleanupOrphanFiles, type CleanupResult } from '../src/lib/uploads/cleanup';
import path from 'node:path';
import { runStorageSweep } from './lib/storage-cleanup-monitor';
import type { ClassroomCleanupResult } from '../src/lib/openmaic/server/classroom-cleanup';

function uploadSummary(label: string, result: CleanupResult) {
  console.log(`${label}: deleted=${result.deleted.length} failed=${result.failed.length}`);
  result.deleted.forEach((item) => console.log(`  deleted ${item}`));
  result.failed.forEach((item) => console.error(`  failed ${item}`));
}

function classroomSummary(result: ClassroomCleanupResult) {
  console.log(`classrooms: deleted=${result.deleted.length} bytes=${result.deletedBytes} failed=${result.failed.length} missing=${result.missingReferences.length}`);
  result.deleted.forEach((item) => console.log(`  deleted ${item}`));
  result.failed.forEach((item) => console.error(`  failed ${item}`));
  result.missingReferences.forEach((item) => console.error(`  missing ${item}`));
}

async function main() {
  const classroomDir = process.env.CLASSROOM_DATA_DIR?.trim();
  if (!classroomDir) throw new Error('CLASSROOM_DATA_DIR is required');
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--preview')) throw new Error('Usage: cleanup-storage.ts [--preview]');
  const { result, report } = await runStorageSweep({
    rootDir: classroomDir, references: durableClassroomReferences,
    statusDir: process.env.STORAGE_CLEANUP_STATUS_DIR || path.resolve(classroomDir, '../storage-cleanup'),
    preview: args.includes('--preview'),
    playbackBudgetBytes: process.env.OPENPBL_PLAYBACK_CACHE_BYTES?.trim()
      ? Number(process.env.OPENPBL_PLAYBACK_CACHE_BYTES) : undefined,
    uploads: async () => {
      const orphans = await cleanupOrphanFiles();
      uploadSummary('upload-orphans', orphans);
      if (orphans.failed.length) return orphans.failed.length;
      const expired = await cleanupExpiredFiles(7);
      uploadSummary('upload-tombstones-7d', expired);
      return expired.failed.length;
    },
  });
  classroomSummary(result);
  console.log('storage sweep', report);
  if (report.failed || report.newMissing || report.changedSinceReview) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect().catch(() => undefined));
