import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/db/client';
import { cleanupExpiredFiles, cleanupOrphanFiles, type CleanupResult } from '../src/lib/uploads/cleanup';
import { cleanupClassroomStorage, type ClassroomCleanupResult } from '../src/lib/openmaic/server/classroom-cleanup';

const classroomDir = process.env.CLASSROOM_DATA_DIR?.trim();
if (!classroomDir) throw new Error('CLASSROOM_DATA_DIR is required');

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

const page = { take: 24, orderBy: { id: 'asc' } } as const;

async function* readReferenceRows<T extends { id: string }>(read: (after: string) => Promise<T[]>) {
  let after = '';
  for (;;) {
    const rows = await read(after);
    yield* rows;
    if (rows.length < page.take) return;
    after = rows[rows.length - 1].id;
  }
}

async function* durableClassroomReferences() {
  yield* readReferenceRows(after => prisma.classroomTemplateVersion.findMany({
    ...page,
    where: { id: { gt: after }, OR: [
      { template: { status: { not: 'DELETED', mode: 'insensitive' } } },
      { instances: { some: {} } },
      { libraryEntries: { some: {} } },
    ] },
    select: { id: true, snapshot: true, mediaRefs: true, libraryAssets: true },
  }));
  yield* readReferenceRows(after => prisma.courseOffering.findMany({
    ...page,
    where: { id: { gt: after }, archivedAt: null, status: { not: 'DELETED' } },
    select: { id: true, coverImageUrl: true },
  }));
  yield* readReferenceRows(after => prisma.generationJob.findMany({
    ...page,
    where: { id: { gt: after }, status: { in: ['PENDING', 'QUEUED', 'RUNNING', 'REVIEW_AVAILABLE', 'PAUSED', 'CANCELLING'] } },
    select: { id: true, request: true, result: true, trace: true, qualityReport: true },
  }));
  // Archiving cancels execution while keeping saved content recoverable.
  // Read media-bearing checkpoints in bounded pages, without loading raw model ledgers.
  yield* readReferenceRows(after => prisma.generationJob.findMany({
    ...page,
    where: { id: { gt: after }, targetType: 'CLASSROOM_TEMPLATE', result: { not: Prisma.AnyNull } },
    select: { id: true, result: true },
  }));
  yield* readReferenceRows(after => prisma.generationCheckpoint.findMany({
    ...page,
    where: { id: { gt: after }, job: { targetType: 'CLASSROOM_TEMPLATE' }, OR: [
      { step: { in: ['course-finalization', 'source-narration-baseline'] } },
      { step: { startsWith: 'classroom-media-origin:' } },
      { step: { startsWith: 'page:' } },
      { step: { startsWith: 'authoring-history:', contains: ':page:' } },
      { step: { startsWith: 'adaptive-resource:v1:' }, OR: [
        { step: { endsWith: ':generated' } }, { step: { endsWith: ':split' } }, { step: { contains: ':page:' } },
      ] },
    ] },
    select: { id: true, state: true },
  }));
}

async function main() {
  await prisma.$connect();
  uploadSummary('upload-orphans', await cleanupOrphanFiles());
  uploadSummary('upload-tombstones-7d', await cleanupExpiredFiles(7));
  classroomSummary(await cleanupClassroomStorage({
    rootDir: classroomDir,
    durableReferences: durableClassroomReferences(),
  }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect().catch(() => undefined));
