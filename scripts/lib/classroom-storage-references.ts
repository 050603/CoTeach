import { Prisma } from '@prisma/client';
import { prisma } from '../../src/lib/db/client';

function jsonObject(value: Prisma.JsonValue) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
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

export async function* durableClassroomReferences() {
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
  // Prepared question audio lives outside the scene actions. Playback resolves
  // input.classroomId + audio.filename even when the original URL is stale.
  for await (const row of readReferenceRows(after => prisma.knowledgeExplanation.findMany({
    ...page,
    where: { id: { gt: after }, audio: { not: Prisma.AnyNull } },
    select: { id: true, input: true, audio: true },
  }))) {
    const classroomId = jsonObject(row.input)?.classroomId;
    const audio = jsonObject(row.audio);
    const filename = audio?.filename;
    const audioUrl = audio?.audioUrl;
    const hasStoredUrl = typeof audioUrl === 'string'
      && /\/api\/openmaic\/classroom-media\/[a-zA-Z0-9_-]+\/audio\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+(?:[?#]|$)/u.test(audioUrl);
    if (hasStoredUrl) yield audioUrl;
    if (typeof classroomId === 'string' && /^[a-zA-Z0-9_-]+$/u.test(classroomId)
      && typeof filename === 'string' && /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/u.test(filename)) {
      yield `/api/openmaic/classroom-media/${classroomId}/audio/${filename}`;
    } else if (!hasStoredUrl) {
      throw new Error(`Cannot resolve stored question audio for ${row.id}`);
    }
  }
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
