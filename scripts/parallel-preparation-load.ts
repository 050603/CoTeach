/** Companion to the isolated HTTP/WS classroom load. The parent owns the
 * disposable database, Redis and result directory. Exercises the scheduler
 * and quotas with synthetic work, without authoring or purchasing a course. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCourseWorkerScheduler } from '../src/lib/course-generation/worker-scheduler';
import { runWithGenerationExecution } from '../src/lib/course-generation/execution-context';
import { runWithCourseGenerationLlmContext } from '../src/lib/course-generation/llm-concurrency';
import { generationProviderQuotaLedger } from '../src/lib/course-generation/provider-quota-ledger';
import { withScheduledProviderCall, readSharedProviderQuotaSnapshots } from '../src/lib/course-generation/shared-provider-quota';
import { generationCapacitySnapshot, refreshGenerationScheduling, stopGenerationScheduling,
  withGenerationResource } from '../src/lib/course-generation/scheduling-controller';
import { closeRedisClient } from '../src/lib/redis/client';

async function main() {
  const env = process.env;
  const output = env.PARALLEL_RESULT_DIR, marker = env.OPENPBL_VERIFICATION_MARKER;
  assert.ok(output && isAbsolute(output) && existsSync(output));
  const stop = join(output, 'preparation-stop'), ready = join(output, 'preparation-ready');
  assert.ok(!existsSync(stop) && !existsSync(ready));
  assert.ok(marker && /^openpbl-parallel-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(marker));
  assert.equal(env.OPENPBL_DEPLOYMENT_ID, 'isolated');
  assert.ok(env.DATABASE_URL && env.DATABASE_URL === env.CAPACITY_DATABASE_URL && !env.PROVIDER_CONFIG_DATABASE_URL);
  const db = new URL(env.DATABASE_URL), redis = new URL(env.REDIS_URL ?? '');
  assert.ok(/^postgres(?:ql)?:$/.test(db.protocol) && redis.protocol === 'redis:');
  for (const url of [db, redis]) {
    assert.ok(['127.0.0.1', '[::1]'].includes(url.hostname) && Number(url.port) >= 1024 && !url.searchParams.has('host'));
  }
  db.searchParams.set('connection_limit', '6');
  env.DATABASE_URL = db.href;
  env.OPENPBL_COURSE_READ_WORKERS = '0';
  // The second model must keep working when the first model has no spare stream.
  env.COURSE_GENERATION_PROVIDER_SHORT_WINDOWS = JSON.stringify([
    { kind: 'llm', modelId: 'fixture-draft', windowMs: 500, maxInFlight: 1 },
  ]);
  const { prisma } = await import('../src/lib/db/client');
  const { nextCourseQueueCandidate } = await import('../src/lib/course-generation/course-queue');
  const { designGenerationJobs, contentGenerationJobs } = await import('../src/lib/course-generation/job-storage');
  let failure: unknown;
  const scheduler = createCourseWorkerScheduler({ nextCandidate: nextCourseQueueCandidate, onError: error => { failure ??= error; } });
  globalThis.__openPblCourseWorkerScheduler = scheduler;
  const sources = { design: designGenerationJobs, content: contentGenerationJobs };
  const teachers = [1, 2].map(() => ({ id: randomUUID(), courseId: randomUUID(), completed: 0,
    calls: 0, firstCallAt: '', lastCallAt: '', maxWaitMs: 0, maxGapMs: 0 }));
  const lastStart = new Map<string, number>();
  const courses = teachers.map(t => t.courseId);
  const active = new Set<string>(), tickets = new Set<number>();
  let activeCalls = 0, peakCalls = 0, peakCourses = 0, drafts = 0, peakDrafts = 0;
  let signalled = false;
  const startedAt = new Date().toISOString();
  try {
    const matches = await prisma.$queryRaw`SELECT marker FROM "_OpenpblVerification" WHERE marker = ${marker}`;
    assert.deepEqual(matches, [{ marker }], 'Expected the disposable parallel classroom database');
    await refreshGenerationScheduling();
    const limit = generationCapacitySnapshot().pools.llm.limit;
    for (const { id, courseId } of teachers) {
      await prisma.user.create({ data: { id, username: id, usernameKey: id, displayName: id, role: 'TEACHER',
        passwordHash: 'disabled', templateOwners: { create: { id: courseId, title: 'Parallel preparation fixture' } } } });
      // Two different queued jobs per template exercise course serialization.
      for (const jobs of Object.values(sources)) {
        await jobs.create({ data: { courseId, requestedBy: id, request: { simulated: true } } });
      }
    }
    for (const [name, jobs] of Object.entries(sources)) scheduler.register(name, {
      async claim(exclusions) {
        const row = await jobs.findWorkerCandidate({ where: { status: 'queued', courseId: { in: courses }, AND: exclusions } });
        if (!row) return null;
        const claimed = await jobs.updateMany({ where: { id: row.id, status: 'queued', version: row.version }, data: {
          status: 'running', startedAt: new Date(), attempt: { increment: 1 }, version: { increment: 1 },
          executionId: randomUUID(), leaseExpiresAt: new Date(Date.now() + 60_000),
        } });
        return claimed.count === 1 ? row : null;
      },
      async run({ id, courseId, requestedBy }) {
        const teacher = teachers.find(t => t.courseId === courseId && t.id === requestedBy);
        assert.ok(teacher && !active.has(courseId), 'Wrong teacher or duplicate course execution');
        active.add(courseId);
        peakCourses = Math.max(peakCourses, active.size);
        try {
          const row = await jobs.findUnique({ where: { id, status: 'running' } });
          assert.ok(row?.executionId && row.queueTicketId && !tickets.has(row.queueTicketId));
          const { executionId, queueTicketId } = row;
          tickets.add(queueTicketId);
          await runWithGenerationExecution({ jobId: id, courseId, executionId, queueTicketId },
            () => runWithCourseGenerationLlmContext(async () => {
              await withGenerationResource('preparation', () => delay(20));
              const calls = await Promise.allSettled(['fixture-draft', 'fixture-pages', 'fixture-pages'].map(async (modelId, i) => {
                const queued = performance.now();
                await withScheduledProviderCall({ kind: 'llm', providerId: marker, modelId,
                  ...generationProviderQuotaLedger({ source: name }),
                  // Persist just the synthetic reservation. The normal ledger
                  // settles it without loading the full course authoring engine.
                  async onLease(receipt) {
                    await prisma.generationCheckpoint.create({ data: { jobId: id, step: `provider-quota:v1:${receipt.leaseId}`,
                      state: { schemaVersion: 1, source: name, executionId, receipt, outcome: 'reserved' } } });
                  },
                }, async () => {
                  peakCalls = Math.max(peakCalls, ++activeCalls);
                  if (!i) peakDrafts = Math.max(peakDrafts, ++drafts);
                  try {
                    assert.ok(activeCalls <= limit && drafts <= 1, 'Account or model capacity exceeded');
                    const now = performance.now(), previous = lastStart.get(teacher.id);
                    teacher.maxWaitMs = Math.max(teacher.maxWaitMs, Math.round(now - queued));
                    if (previous !== undefined && !existsSync(stop)) {
                      teacher.maxGapMs = Math.max(teacher.maxGapMs, Math.round(now - previous));
                    }
                    lastStart.set(teacher.id, now);
                    teacher.lastCallAt = new Date().toISOString();
                    teacher.firstCallAt ||= teacher.lastCallAt;
                    if (!signalled && teachers.every(t => t.firstCallAt)) {
                      signalled = true;
                      await writeFile(ready, teacher.lastCallAt, { flag: 'wx' });
                    }
                    await delay(240 + 70 * i);
                    teacher.calls++;
                  } finally { activeCalls--; if (!i) drafts--; }
                });
              }));
              for (const call of calls) if (call.status === 'rejected') throw call.reason;
            }, { teacherId: teacher.id, courseId }));
          const finished = await jobs.updateMany({ where: { id, executionId, status: 'running' }, data: {
            status: 'completed', completedAt: new Date(), executionId: null, leaseExpiresAt: null, version: { increment: 1 },
          } });
          assert.equal(finished.count, 1);
          teacher.completed++;
          if (!failure && !existsSync(stop)) {
            const submitted = await jobs.updateMany({ where: { id, status: 'completed' }, newSubmission: true,
              data: { status: 'queued', startedAt: null, completedAt: null, version: { increment: 1 } } });
            assert.equal(submitted.count, 1);
          }
        } finally { active.delete(courseId); }
      },
    });
    while (!failure && !existsSync(stop)) await delay(100);
    const stopObservedAt = new Date().toISOString();
    const beforeDrain = teachers.map(({ id, completed, calls }) => ({ id, completed, calls }));
    while (!failure && (scheduler.snapshot().active || await prisma.generationJob.count({
      where: { targetId: { in: courses }, status: { not: 'COMPLETED' } },
    }))) await delay(50);
    if (failure) throw failure;
    const completed = teachers.reduce((sum, t) => sum + t.completed, 0);
    assert.ok(signalled && peakCourses === 2 && teachers.every(t => t.completed > 0 && t.calls === 3 * t.completed));
    assert.equal(tickets.size, completed);
    const receipts = await prisma.generationCheckpoint.count({ where: { job: { targetId: { in: courses } },
      step: { startsWith: 'provider-quota:v1:' }, state: { path: ['outcome'], equals: 'response' } } });
    assert.equal(receipts, completed * 3);
    const account = (await readSharedProviderQuotaSnapshots()).find(row => row.providerId === marker);
    assert.ok(account && account.active === 0 && account.queued === 0);
    const { llm, preparation } = generationCapacitySnapshot().pools;
    assert.equal(llm.active + llm.queued + preparation.active + preparation.queued + activeCalls + active.size, 0);
    await writeFile(join(output, 'preparation.json'), JSON.stringify({ startedAt, stopObservedAt, finishedAt: new Date().toISOString(),
      teachers, beforeDrain, completed, receipts, peakCourses, peakCalls, limit, peakDrafts, draftLimit: 1, drained: true,
      providers: 'simulated', database: 'PostgreSQL', quotas: 'Redis' }, null, 2), { flag: 'wx' });
  } finally {
    await Promise.all(Object.keys(sources).map(name => scheduler.unregister(name)));
    await Promise.all(Object.keys(sources).map(name => scheduler.drain(name)));
    await stopGenerationScheduling();
    await closeRedisClient();
    await prisma.$disconnect();
  }
}

setTimeout(() => { console.error('Parallel preparation exceeded eight minutes'); process.exit(1); }, 480_000).unref();
void main().catch(error => { console.error(error); process.exitCode = 1; });
