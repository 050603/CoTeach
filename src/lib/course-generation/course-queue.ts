import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';

const sourceKinds: Record<string, string> = {
  design: 'COURSE_DESIGN', content: 'COURSE_CONTENT',
  'resource:missing-resources': 'COURSE_RESOURCE_REPAIR', 'resource:speech-sync': 'COURSE_SPEECH_SYNC',
};

const entryResource = Prisma.sql`CASE
  WHEN step = 'waiting_for_admission' THEN COALESCE(trace#>>'{state,currentStage}', 'llm')
  WHEN "jobType" = 'COURSE_DESIGN' THEN 'llm'
  WHEN "jobType" = 'COURSE_SPEECH_SYNC' THEN 'tts'
  ELSE 'preparation' END`;

let nextCancellationSweep = 0;

export async function nextCourseQueueCandidate(sources: string[], activeCourses: string[]) {
  const kinds = sources.map(source => sourceKinds[source]).filter(Boolean);
  if (!kinds.length) return null;
  if (Date.now() >= nextCancellationSweep) {
    nextCancellationSweep = Date.now() + 30_000;
    const { settleExpiredCancellations } = await import('./claim-cancellation');
    await settleExpiredCancellations(activeCourses).catch(error => console.warn('Could not settle expired generation cancellations', error));
  }
  const now = new Date().toISOString();
  const { generationCapacitySnapshot, noteReadyGenerationWork, reportSuccessfulQueueRead } = await import('./scheduling-controller');
  const pools = generationCapacitySnapshot().pools;
  // Keep one candidate per entry resource so a saturated pool cannot hide
  // a runnable course on another pool, or hide backlog from pressure recovery.
  const started = performance.now();
  const candidates = await prisma.$queryRaw<Array<{ id: string; kind: string; resource: import('./scheduling-config').GenerationResourceKind }>>(Prisma.sql`
    SELECT id, kind, resource FROM (
      SELECT DISTINCT ON (resource) id, "jobType" AS kind, ${entryResource} AS resource, "queueTicketId", "createdAt", status
      FROM "GenerationJob" WHERE "targetType" = 'CLASSROOM_TEMPLATE' AND "jobType" IN (${Prisma.join(kinds)})
        ${activeCourses.length ? Prisma.sql`AND "targetId" NOT IN (${Prisma.join(activeCourses)})` : Prisma.empty}
        AND ((status = 'QUEUED' AND ("retryAt" IS NULL OR "retryAt" <= ${now}::timestamp))
          OR ((status = 'RUNNING' OR (status = 'REVIEW_AVAILABLE' AND "jobType" = 'COURSE_DESIGN'
            AND step IS DISTINCT FROM 'capacityReview'))
            AND COALESCE(trace#>>'{state,leaseExpiresAt}', '') <= ${now}))
      ORDER BY resource, "queueTicketId", "createdAt", id
    ) ready ORDER BY "queueTicketId", "createdAt", id`);
  reportSuccessfulQueueRead(performance.now() - started);
  const job = candidates.filter(candidate => {
    const pool = pools[candidate.resource];
    if (!pool || pool.active < pool.limit) return true;
    noteReadyGenerationWork(candidate.resource);
    return false;
  })[0];
  const source = job && sources.find(name => sourceKinds[name] === job.kind);
  return source && job ? { source, id: job.id, resource: job.resource } : null;
}

export type CourseQueueStatus = Awaited<ReturnType<typeof readCourseQueueStatus>>;

const resourceNames = { llm: '模型生成', preparation: '资料准备', image: '图片生成', tts: '配音',
  video: '视频生成', browser: '页面检查', download: '素材下载' } as const;

export function courseQueueMessage(queue: CourseQueueStatus) {
  if (!queue) return undefined;
  if (queue.reason === 'admission') return `当前排第 ${queue.position} 位，前面有 ${queue.ahead} 门待开始，另有 ${queue.running} 门正在生成。`;
  if (queue.reason === 'resource') return `有步骤正在等待${queue.resource}名额，已有进度会保留。`;
  if (queue.reason === 'retry') return '正在等待资源恢复，将按原提交顺序自动继续。';
  return '已保存生成进度，正在按原提交顺序等待下一步。';
}

export async function readCourseQueueStatus(job: { id: string; queueTicketId?: number | null; status: string; retryAt: Date | null; executionId?: string | null }) {
  if (job.status === 'running' && job.queueTicketId && job.executionId) {
    const [state] = await prisma.$queryRaw<Array<{ waiting: Record<string, number>; sampled: number }>>`
      SELECT state->'waiting' AS waiting, (state->>'updatedAt')::double precision AS sampled
      FROM "GenerationCheckpoint" WHERE "jobId" = ${job.id} AND step = ${'performance:v1:' + job.executionId}
        AND state->>'settled' = 'false' AND state->'waiting' <> '{}'::jsonb`;
    if (state && state.sampled >= Date.now() - 30_000) {
      const kind = (Object.keys(resourceNames) as Array<keyof typeof resourceNames>).find(key => state.waiting[key] > 0);
      if (kind) return { reason: 'resource' as const, resource: resourceNames[kind], updatedAt: new Date(state.sampled).toISOString() };
    }
  }
  if (job.status !== 'queued' || !job.queueTicketId) return null;
  const now = new Date();
  if (job.retryAt && job.retryAt > now) return { reason: 'retry' as const, updatedAt: now.toISOString() };
  const [counts] = await prisma.$queryRaw<Array<{ ahead: number; running: number; started: boolean }>>`
    SELECT ticket."startedAt" IS NOT NULL AS started,
      (SELECT count(DISTINCT q."targetId")::int FROM "GenerationJob" q
       JOIN "GenerationQueueTicket" t ON t.id = q."queueTicketId"
       WHERE q.status = 'QUEUED' AND q."targetId" <> own."targetId" AND q."queueTicketId" < ticket.id AND t."startedAt" IS NULL
         AND NOT EXISTS (SELECT 1 FROM "GenerationJob" active WHERE active."targetType" = q."targetType"
           AND active."targetId" = q."targetId" AND active.status = 'RUNNING' AND active."queueTicketId" IS NOT NULL)
         AND (q."retryAt" IS NULL OR q."retryAt" <= ${now.toISOString()}::timestamp)) AS ahead,
      (SELECT count(DISTINCT "targetId")::int FROM "GenerationJob"
       WHERE status = 'RUNNING' AND "queueTicketId" IS NOT NULL) AS running
    FROM "GenerationQueueTicket" ticket JOIN "GenerationJob" own ON own."queueTicketId" = ticket.id
    WHERE ticket.id = ${job.queueTicketId} AND own.id = ${job.id} AND own.status = 'QUEUED'`;
  if (!counts) return null;
  return counts.started ? { reason: 'continuation' as const, updatedAt: now.toISOString() }
    : { reason: 'admission' as const, position: counts.ahead + 1, ahead: counts.ahead, running: counts.running, updatedAt: now.toISOString() };
}
