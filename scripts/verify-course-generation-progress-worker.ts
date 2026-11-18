/** Invoked by verify-course-generation-progress.mjs against a marked disposable
 * database only. Exercises application helpers, never a copied SQL candidate. */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient, type Prisma } from '@prisma/client';

type Trace = { schemaVersion: number; entries: unknown[]; futureEnvelope?: unknown; state: {
  version: number; executionId: string; scenesGenerated: number; tokenUsage: number;
  tokenUsageCalls: number; futureState?: unknown; preparedOutlines?: unknown;
} };
const id = 'progress-regression-job', executionId = 'current-execution';

async function main() {
  const marker = process.env.OPENPBL_VERIFICATION_MARKER ?? '';
  assert.match(marker, /^openpbl-generation-progress-[0-9a-f-]{36}$/);
  const databaseUrl = process.env.DATABASE_URL ?? '';
  const url = new URL(databaseUrl);
  assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.username, 'postgres');
  assert.equal(url.password, ''); assert.equal(url.pathname, '/postgres');
  assert.equal(process.env.PROVIDER_CONFIG_DATABASE_URL, databaseUrl);
  assert.equal(process.env.OPENPBL_COURSE_READ_WORKERS, '0');
  const observer = new PrismaClient({ datasourceUrl: databaseUrl });
  const owner = new PrismaClient({ datasourceUrl: databaseUrl });
  // Validate the runner's marker before application imports can create a pool.
  assert.equal((await observer.$queryRaw<Array<{ marker: string }>>`
    SELECT marker FROM "_OpenpblVerification" WHERE marker = ${marker}`).length, 1);
  const queries: string[] = [];
  const application = new PrismaClient({ datasourceUrl: databaseUrl, log: [{ level: 'query', emit: 'event' }] });
  application.$on('query', event => queries.push(event.query));
  globalThis.__openPblPrisma = application;
  const { prisma } = await import('../src/lib/db/client');
  const { contentGenerationJobs } = await import('../src/lib/course-generation/job-storage');
  const results: Array<Record<string, unknown>> = [];
  const pass = (name: string, detail: Record<string, unknown> = {}) => {
    const result = { result: 'PASS', name, ...detail }; results.push(result); console.log(JSON.stringify(result));
  };
  const progress = (value = 40) => ({
    step: 'generating_scenes', progress: value, message: `Saved progress ${value}`,
    scenesGenerated: value, totalScenes: 100, estimatedRemainingSeconds: 30,
    activePages: [], stageProgress: [], currentStage: 'content', events: [],
    lastHeartbeatAt: new Date(), leaseExpiresAt: new Date(Date.now() + 60_000),
  });
  const writeProgress = (value = 40) => contentGenerationJobs.updateProgress({ id, executionId, data: progress(value) });
  const read = async () => (await observer.$queryRaw<Array<{ status: string; progress: number; trace: Trace }>>`
    SELECT status, progress, trace FROM "GenerationJob" WHERE id = ${id}`)[0];
  const seed = async (large = false) => {
    const request = { sourceText: large ? '课程原始资料'.repeat(300_000) : 'source' };
    const result = { savedClassroom: large ? '已保存页面'.repeat(200_000) : 'classroom' };
    const trace = { schemaVersion: 1, entries: [{ saved: 'history' }], futureEnvelope: { keep: true }, state: {
      version: 10, executionId, scenesGenerated: 2, tokenUsage: 100, tokenUsageCalls: 3,
      preparedOutlines: [{ id: 'retained-outline' }], futureState: { keep: true },
    } };
    await observer.$executeRaw`DELETE FROM "GenerationJob"`;
    await observer.$executeRaw`INSERT INTO "GenerationJob"
      (id, "targetType", "targetId", "jobType", status, progress, request, result, trace, "qualityReport")
      VALUES (${id}, 'CLASSROOM_TEMPLATE', 'template', 'COURSE_CONTENT', 'RUNNING', 5,
        ${JSON.stringify(request)}::jsonb, ${JSON.stringify(result)}::jsonb, ${JSON.stringify(trace)}::jsonb,
        '{"issues":["retained diagnostic"]}'::jsonb)`;
  };
  const durable = () => observer.$queryRaw<Array<{ requestHash: string; resultHash: string; qualityHash: string; bytes: number }>>`
    SELECT md5(request::text) AS "requestHash", md5(result::text) AS "resultHash",
      md5("qualityReport"::text) AS "qualityHash", octet_length(request::text)::integer AS bytes
    FROM "GenerationJob" WHERE id = ${id}`;
  const waitBlocked = async (minimum = 1) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      const [row] = await observer.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::integer AS count FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND state = 'active' AND wait_event_type = 'Lock'
          AND (query LIKE '%UPDATE "GenerationJob" AS job SET%'
            OR query LIKE '%pg_advisory_xact_lock%' AND query LIKE '%hashtextextended%')`;
      if (row.count >= minimum) return row.count;
      await delay(10);
    }
    throw new Error(`Expected ${minimum} actual PostgreSQL lock waiters`);
  };
  const hold = async (kind: 'advisory' | 'row', mutation?: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    const acquired = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const task = owner.$transaction(async tx => {
      if (kind === 'advisory') await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('generation-jobs:COURSE_CONTENT', 0))::text`;
      else await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${id} FOR UPDATE`;
      acquired.resolve(); await release.promise;
      await mutation?.(tx);
    }, { timeout: 30_000 });
    await acquired.promise;
    return { release: release.resolve, task };
  };
  try {
    await seed(true);
    const before = await durable();
    assert.ok(before[0].bytes > 5_000_000, 'Fixture must exercise a multi-megabyte adopted request');
    const saved = await writeProgress();
    assert.deepEqual(await durable(), before);
    for (const field of ['request', 'result', 'qualityReport', 'trace', 'preparedOutlines']) {
      assert.equal(Object.hasOwn(saved, field), false, `${field} must not be returned`);
    }
    assert.ok(JSON.stringify(saved).length < 2000, 'Writer must return a small display projection');
    const first = await read();
    assert.deepEqual(first.trace.futureEnvelope, { keep: true });
    assert.deepEqual(first.trace.state.futureState, { keep: true });
    assert.deepEqual(first.trace.state.preparedOutlines, [{ id: 'retained-outline' }]);
    assert.deepEqual(first.trace.entries, [{ saved: 'history' }]);
    assert.equal(first.trace.state.tokenUsage, 100);
    pass('large durable payload unchanged and excluded from returned display', { adoptedRequestBytes: before[0].bytes });

    queries.length = 0;
    const lease = await contentGenerationJobs.updateMany({
      where: { id, status: 'running', executionId },
      data: { lastHeartbeatAt: new Date(), leaseExpiresAt: new Date(Date.now() + 60_000) },
    });
    assert.deepEqual(lease, { count: 1 });
    assert.deepEqual(await durable(), before);
    assert.ok(queries.some(query => /SELECT .*"GenerationJob"/s.test(query)), 'Exercise the real lease read');
    assert.ok(queries.some(query => /UPDATE .*"GenerationJob"/s.test(query)), 'Exercise the real lease write');
    for (const query of queries) {
      assert.doesNotMatch(query, /"(?:request|result|qualityReport)"/, 'Heartbeat must neither select nor return saved payloads');
    }
    assert.equal((await read()).trace.state.executionId, executionId);
    assert.deepEqual(await contentGenerationJobs.updateMany({
      where: { id, status: 'running', executionId: 'stale-execution' }, data: { status: 'cancelled' },
    }), { count: 0 });
    assert.equal((await read()).status, 'RUNNING');
    pass('lease read and UPDATE RETURNING omit durable payloads while preserving execution guards');

    await seed();
    const values = await Promise.all(Array.from({ length: 24 }, (_, index) => writeProgress(20 + index)));
    const concurrent = await read();
    assert.equal(concurrent.trace.state.version, 34);
    assert.equal(new Set(values.map(value => value.version)).size, 24);
    assert.equal(concurrent.progress, 43); assert.equal(concurrent.trace.state.scenesGenerated, 43);
    assert.deepEqual(concurrent.trace.futureEnvelope, { keep: true });
    assert.deepEqual(concurrent.trace.state.futureState, { keep: true });
    pass('concurrent display versions and monotonic counters preserve unknown trace fields', { writers: values.length });

    for (const kind of ['advisory', 'row'] as const) {
      for (const fence of ['cancelled', 'execution-replaced'] as const) {
        await seed();
        const holder = await hold(kind, tx => fence === 'cancelled'
          ? tx.$executeRaw`UPDATE "GenerationJob" SET status = 'CANCELLED' WHERE id = ${id}`
          : tx.$executeRaw`UPDATE "GenerationJob" SET trace = jsonb_set(trace,
              '{state,executionId}', '"replacement-execution"'::jsonb) WHERE id = ${id}`);
        const pending = writeProgress().then(value => ({ value }), error => ({ error }));
        try {
          await waitBlocked(); holder.release(); await holder.task;
          const result = await pending;
          assert.ok('error' in result && result.error instanceof Error);
          assert.match(result.error.message, /GENERATION_JOB_EXECUTION_LOST/);
          const current = await read();
          assert.equal(current.progress, 5); assert.equal(current.trace.state.version, 10);
          assert.equal(current.status, fence === 'cancelled' ? 'CANCELLED' : 'RUNNING');
          assert.equal(current.trace.state.executionId, fence === 'cancelled' ? executionId : 'replacement-execution');
          pass('waiting display cannot cross cancellation or execution replacement', { lock: kind, fence });
        } finally { holder.release(); await Promise.allSettled([holder.task, pending]); }
      }
    }

    await seed();
    const tokenHolder = await hold('advisory', tx => tx.$executeRaw`UPDATE "GenerationJob"
      SET trace = jsonb_set(trace, '{state}', (trace->'state') || '{"tokenUsage":777,"version":20}'::jsonb)
      WHERE id = ${id}`);
    const tokenPending = writeProgress();
    try {
      await waitBlocked(); tokenHolder.release(); await tokenHolder.task; await tokenPending;
      const current = await read();
      assert.equal(current.trace.state.tokenUsage, 777); assert.equal(current.trace.state.version, 21);
      assert.deepEqual(current.trace.state.futureState, { keep: true });
      pass('display merges token and version committed after its statement snapshot');
    } finally { tokenHolder.release(); await Promise.allSettled([tokenHolder.task, tokenPending]); }

    await seed();
    // The row-only holder makes the actual display UPDATE retain its advisory
    // lock, so the real generic writer must wait behind it before reading trace.
    const rowHolder = await hold('row');
    const displayPending = writeProgress(60);
    let genericPending: ReturnType<typeof contentGenerationJobs.update> | undefined;
    try {
      await waitBlocked();
      genericPending = contentGenerationJobs.update({ where: { id, status: 'running', executionId }, data: {
        tokenUsage: { increment: 25 }, tokenUsageCalls: { increment: 1 }, version: { increment: 1 },
      } });
      await waitBlocked(2); rowHolder.release(); await rowHolder.task;
      await Promise.all([displayPending, genericPending]);
      const current = await read();
      assert.equal(current.progress, 60); assert.equal(current.trace.state.scenesGenerated, 60);
      assert.equal(current.trace.state.version, 12); assert.equal(current.trace.state.tokenUsage, 125);
      assert.equal(current.trace.state.tokenUsageCalls, 4);
      assert.deepEqual(current.trace.state.preparedOutlines, [{ id: 'retained-outline' }]);
      pass('generic read-modify-write waits behind display and retains its counters');
    } finally { rowHolder.release(); await Promise.allSettled([rowHolder.task, displayPending, genericPending]); }

    await seed();
    await Promise.all(Array.from({ length: 20 }, (_, index) => Promise.all([
      writeProgress(30 + index),
      contentGenerationJobs.update({ where: { id, status: 'running', executionId }, data: {
        tokenUsage: { increment: 2 }, tokenUsageCalls: { increment: 1 }, version: { increment: 1 },
      } }),
    ])));
    const mixed = await read();
    assert.equal(mixed.trace.state.version, 50); assert.equal(mixed.trace.state.tokenUsage, 140);
    assert.equal(mixed.trace.state.tokenUsageCalls, 23); assert.equal(mixed.progress, 49);
    pass('mixed real generic and display writers preserve versions and token totals', { writers: 40 });

    await seed();
    const longHolder = await hold('advisory');
    const start = performance.now(), longPending = writeProgress();
    try {
      await waitBlocked();
      await delay(11_000);
      longHolder.release(); await longHolder.task;
      const result = await longPending;
      const elapsedMs = Math.round(performance.now() - start);
      assert.ok(elapsedMs >= 11_000); assert.equal(result.version, 11);
      pass('single-statement display survives a real lock wait beyond the old 10s transaction deadline', { elapsedMs });
    } finally { longHolder.release(); await Promise.allSettled([longHolder.task, longPending]); }
    console.log(JSON.stringify({ result: 'PASS', checks: results.length,
      scope: 'actual application persistence helpers on disposable PostgreSQL; no provider or production access' }));
  } finally { await Promise.allSettled([prisma.$disconnect(), observer.$disconnect(), owner.$disconnect()]); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
