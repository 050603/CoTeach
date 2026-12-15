/** Persistent queue capacity/fault acceptance with fake providers. Requires a
 * separate migrated PostgreSQL database; never defaults to the live database. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient, type GenerationJob } from '@prisma/client';
import { createCourseWorkerScheduler, COURSE_WORKER_LEADER_LOCK, heartbeatCourseWorkerLeader, type WorkerCandidate } from '../src/lib/course-generation/worker-scheduler';
import { createFifoConcurrencyLimiter } from '../src/lib/course-generation/llm-concurrency';
import type { JobWhere } from '../src/lib/course-generation/job-storage';

async function main() {
const url = process.env.OPENPBL_WORKER_ACCEPTANCE_DATABASE_URL;
assert.ok(url, 'Set OPENPBL_WORKER_ACCEPTANCE_DATABASE_URL to a separate migrated PostgreSQL test database');
const parsed = new URL(url);
assert.ok(/^postgres(?:ql)?:$/.test(parsed.protocol) && /(?:test|acceptance)/i.test(parsed.pathname), 'Acceptance database name must contain test or acceptance');
assert.notEqual(url, process.env.DATABASE_URL, 'Acceptance refuses the configured production database URL');
const db = new PrismaClient({ datasourceUrl: url });
const prefix = `worker-acceptance-${randomUUID()}`;
const limiter = createFifoConcurrencyLimiter(4, true);
let releaseInitialCourses!: () => void;
const initialCoursesReady = new Promise<void>(resolve => { releaseInitialCourses = resolve; });
const teacherFirstCall = new Map<string, number>();
const queuedAt = new Map<string, number>();
const activeTeachers = new Set<string>();
let activeCourses = 0; let peakCourses = 0; let activeCalls = 0; let peakCalls = 0; let completed = 0;
let faults = 0; let resumed = false;
const failures: unknown[] = [];
let scheduler = createCourseWorkerScheduler({ limit: 20, pollMs: 10, onError: error => failures.push(error) });
const candidate = (row: GenerationJob): WorkerCandidate => ({ id: row.id, courseId: row.targetId,
  requestedBy: (row.trace as { requestedBy: string }).requestedBy });
const matches = (job: WorkerCandidate, where: JobWhere): boolean => Object.entries(where).every(([key, value]) => {
  if (key === 'OR') return (value as JobWhere[]).some(part => matches(job, part));
  if (value && typeof value === 'object' && 'not' in value) return job[key as keyof WorkerCandidate] !== value.not;
  return job[key as keyof WorkerCandidate] === value;
});
function register() {
  for (const kind of ['COURSE_DESIGN', 'COURSE_CONTENT']) scheduler.register(kind, {
    claim: async exclusions => {
      const rows = await db.generationJob.findMany({ where: { targetType: prefix, jobType: kind, status: 'QUEUED' }, orderBy: { createdAt: 'asc' } });
      const row = rows.find(value => exclusions.every(filter => matches(candidate(value), filter)));
      if (!row) return null;
      const claimed = await db.generationJob.updateMany({ where: { id: row.id, status: 'QUEUED' },
        data: { status: 'RUNNING', attempt: { increment: 1 }, heartbeatAt: new Date() } });
      return claimed.count === 1 ? candidate(row) : null;
    },
    run: async job => {
      assert.ok(!activeTeachers.has(job.requestedBy!)); activeTeachers.add(job.requestedBy!);
      activeCourses += 1; peakCourses = Math.max(peakCourses, activeCourses);
      if (activeCourses === 20) releaseInitialCourses();
      try {
        await initialCoursesReady;
        const row = await db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
        if (!queuedAt.has(job.requestedBy!)) queuedAt.set(job.requestedBy!, Date.now());
        await Promise.all(Array.from({ length: 3 }, () => limiter.run(async () => {
          if (!teacherFirstCall.has(job.requestedBy!)) teacherFirstCall.set(job.requestedBy!, Date.now());
          activeCalls += 1; peakCalls = Math.max(peakCalls, activeCalls);
          try { await new Promise(resolve => setTimeout(resolve, 10)); }
          finally { activeCalls -= 1; }
        }, { key: job.courseId })));
        // Persist an alternate-strategy checkpoint before releasing the failed
        // slot. A restarted coordinator must read the durable attempt count.
        if (row.step === 'inject-provider-failure' && row.attempt === 1) {
          faults += 1;
          await db.generationCheckpoint.create({ data: { jobId: job.id, step: 'fault-recovery', state: { originalResponse: 'retained', nextMethod: 'alternate' } } });
          await db.generationJob.update({ where: { id: job.id }, data: { status: 'QUEUED', error: 'injected provider interruption', step: 'alternate-method' } });
          throw new Error('injected provider interruption');
        }
        await db.generationJob.update({ where: { id: job.id }, data: { status: 'COMPLETED', error: null, completedAt: new Date() } });
        completed += 1;
      } finally { activeCourses -= 1; activeTeachers.delete(job.requestedBy!); }
    },
  });
}
async function stop() { await Promise.all(['COURSE_DESIGN', 'COURSE_CONTENT'].map(kind => scheduler.unregister(kind))); }
try {
  const contender = new PrismaClient({ datasourceUrl: url });
  try {
    await db.$transaction(async leader => {
      const [first] = await leader.$queryRaw<Array<{ acquired: boolean; pid: number }>>`SELECT
        pg_try_advisory_xact_lock(${COURSE_WORKER_LEADER_LOCK.namespace}::integer, ${COURSE_WORKER_LEADER_LOCK.key}::integer) AS acquired, pg_backend_pid() AS pid`;
      assert.equal(first?.acquired, true);
      await heartbeatCourseWorkerLeader(leader);
      const [idle] = await contender.$queryRaw<Array<{ xmin: string | null; application_name: string }>>`
        SELECT backend_xmin::text AS xmin, application_name FROM pg_stat_activity WHERE pid = ${first.pid}`;
      assert.deepEqual(idle, { xmin: null, application_name: 'openpbl-course-worker-leader' });
      await contender.$transaction(async other => {
        const [second] = await other.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(${COURSE_WORKER_LEADER_LOCK.namespace}::integer, ${COURSE_WORKER_LEADER_LOCK.key}::integer) AS acquired`;
        assert.equal(second?.acquired, false, 'A second worker must not multiply course/model slots');
      });
    }, { isolationLevel: 'ReadCommitted' });
    await contender.$transaction(async other => {
      const [next] = await other.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(${COURSE_WORKER_LEADER_LOCK.namespace}::integer, ${COURSE_WORKER_LEADER_LOCK.key}::integer) AS acquired`;
      assert.equal(next?.acquired, true, 'Leader lock must release after worker termination');
    });
  } finally { await contender.$disconnect(); }
  await db.generationJob.createMany({ data: Array.from({ length: 20 }, (_, index) => ({ id: `${prefix}-${index}`, targetType: prefix,
    targetId: `${prefix}-course-${index}`, jobType: index % 2 ? 'COURSE_CONTENT' : 'COURSE_DESIGN', status: 'QUEUED',
    trace: { requestedBy: `${prefix}-teacher-${index}` }, step: index < 2 ? 'inject-provider-failure' : 'normal',
    createdAt: new Date(Date.now() + index), request: { fakeProvider: true } })) });
  register();
  const deadline = Date.now() + 60_000;
  while (completed < 20) {
    if (Date.now() >= deadline) throw new Error(`Timed out with ${completed}/20 completed`);
    await new Promise(resolve => setTimeout(resolve, 20));
    // Restart only the dispatcher; its remaining queue is wholly PostgreSQL.
    if (!resumed && completed >= 5) {
      await stop();
      while (activeCourses > 0) await new Promise(resolve => setTimeout(resolve, 10));
      resumed = true;
      scheduler = createCourseWorkerScheduler({ limit: 20, pollMs: 10, onError: error => failures.push(error) });
      register();
    }
  }
  await stop();
  const rows = await db.generationJob.findMany({ where: { targetType: prefix } });
  assert.ok(rows.every(row => row.status === 'COMPLETED')); assert.equal(rows.length, 20);
  assert.equal(rows.reduce((sum, row) => sum + row.attempt, 0), 22);
  assert.equal(faults, 2); assert.equal(peakCourses, 20); assert.equal(peakCalls, 4); assert.equal(resumed, true);
  assert.equal(teacherFirstCall.size, 20, 'Every participating teacher must receive model service');
  assert.equal(failures.length, 2);
  assert.equal(await db.generationCheckpoint.count({ where: { jobId: { in: rows.map(row => row.id) } } }), 2);
  console.log(JSON.stringify({ tasks: 20, completed, faultsRecovered: faults, dispatcherRestarted: resumed,
    peakCourses, peakLlmCalls: peakCalls, teachersServed: teacherFirstCall.size,
    firstCallWaitMs: [...teacherFirstCall].map(([teacher, at]) => Math.max(0, at - (queuedAt.get(teacher) ?? at))),
    leaderExclusionAndRelease: true, providers: 'simulated', database: 'PostgreSQL',
    limitation: 'Does not verify real course content, actual provider throughput, hard process crash or browser playback' }, null, 2));
} finally {
  await stop();
  while (activeCourses > 0) await new Promise(resolve => setTimeout(resolve, 10));
  await db.generationJob.deleteMany({ where: { targetType: prefix } });
  await db.$disconnect();
}

}
void main().catch(error => { console.error(error); process.exitCode = 1; });
