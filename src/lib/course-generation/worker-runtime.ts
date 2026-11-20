import { startCourseResourceRepairWorker, stopCourseResourceRepairWorker } from './resource-repair-queue';
import { prisma, providerPrisma } from '@/lib/db/client';
import { COURSE_WORKER_LEADER_LOCK } from './worker-scheduler';
import { initializeEventBus, closeEventBus } from '@/lib/realtime/event-bus';
import { closeRedisClient } from '@/lib/redis/client';
import { closeSlideLayoutAuditBrowser } from '@/lib/openmaic/generation/slide-layout-audit';
import { closeTeachingAnimationAuditBrowser } from '@/lib/openmaic/teaching-animation/browser-audit';
import { installEnvironmentHttpProxy } from '@/lib/network/environment-http-proxy';
import { initializeServerProviderConfig } from '@/lib/openmaic/server/provider-config';
import { startCourseGenerationWorker, stopCourseGenerationWorker } from './job-runner';
import { startCourseDesignWorker, stopCourseDesignWorker } from '@/lib/course-design/job-runner';
import { startCourseQualityReviewWorker, stopCourseQualityReviewWorker } from '@/lib/course-quality-review/job-runner';
import { initializeGenerationScheduling, stopGenerationScheduling } from './scheduling-controller';
import { sweepAbandonedCourseProviderQuota } from './provider-quota-reconciliation';

/** PostgreSQL owns leader lifetime, not a filesystem PID or process-local
 * flag. The transaction connection is dedicated to the leader lock; ordinary
 * task/checkpoint queries continue through the pool. Losing it stops all work. */
export async function runCourseGenerationWorker(signal: AbortSignal): Promise<void> {
  if (!process.env.DATABASE_URL?.startsWith('postgres')) throw new Error('Course generation worker requires PostgreSQL');
  process.env.OPENPBL_PROCESS_ROLE = 'course-generation-worker';
  process.env.COURSE_GENERATION_BACKGROUND_ENABLED = 'true';
  installEnvironmentHttpProxy();
  await initializeServerProviderConfig();
  let schedulingStarted = false;
  try {
    await prisma.$transaction(async leader => {
      const [lock] = await leader.$queryRaw<Array<{ acquired: boolean }>>`
        SELECT pg_try_advisory_xact_lock(${COURSE_WORKER_LEADER_LOCK.namespace}::integer, ${COURSE_WORKER_LEADER_LOCK.key}::integer) AS acquired`;
      if (!lock?.acquired) throw Object.assign(new Error('Another course generation worker owns this database'), { code: 'COURSE_WORKER_ALREADY_RUNNING' });
      let sweep: Promise<void> | undefined;
      let nextSweep = 0;
      try {
        await initializeEventBus();
        schedulingStarted = true;
        await initializeGenerationScheduling();
        await startCourseGenerationWorker();
        await startCourseDesignWorker();
        await startCourseQualityReviewWorker();
        await startCourseResourceRepairWorker();
        console.info('Course generation worker ready; durable design/content queues are active');
        while (!signal.aborted) {
          if (!sweep && Date.now() >= nextSweep) {
            nextSweep = Date.now() + 30_000;
            sweep = sweepAbandonedCourseProviderQuota().then(released => {
              if (released) console.info(`[generation-quota] Reconciled ${released} unowned course admissions`);
            }).catch(error => console.warn('[generation-quota] Could not reconcile unowned course admissions', error))
              .finally(() => { sweep = undefined; });
          }
          await new Promise<void>(resolve => {
            const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
            const timer = setTimeout(finish, 1_000);
            signal.addEventListener('abort', finish, { once: true });
            if (signal.aborted) finish();
          });
          if (!signal.aborted) await leader.$queryRaw`SELECT 1 AS worker_heartbeat`;
        }
      } finally {
        // Both unregister synchronously before waiting, so one source cannot
        // claim new work while the other's cancellation checkpoints flush.
        await Promise.all([stopCourseGenerationWorker(), stopCourseDesignWorker(), stopCourseQualityReviewWorker(), stopCourseResourceRepairWorker(), sweep]);
      }
    }, { maxWait: 10_000, timeout: 24 * 60 * 60_000 });
  } finally {
    if (schedulingStarted) await stopGenerationScheduling();
    await Promise.allSettled([closeSlideLayoutAuditBrowser(), closeTeachingAnimationAuditBrowser(), closeEventBus(), closeRedisClient()]);
    await Promise.allSettled([prisma.$disconnect(), ...(providerPrisma !== prisma ? [providerPrisma.$disconnect()] : [])]);
  }
}
