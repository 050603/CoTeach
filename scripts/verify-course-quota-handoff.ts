import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from 'redis';
import type { CourseGenerationJob } from '../src/lib/course-generation/job-storage';
import type { ProviderQuotaLeaseReceipt } from '../src/lib/course-generation/shared-provider-quota';

async function until(predicate: () => boolean | Promise<boolean>, failure: string, timeoutMs = 8_000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await delay(25);
  }
  assert.fail(failure);
}

async function main() {
  const marker = process.env.OPENPBL_VERIFICATION_MARKER ?? '';
  assert.match(marker, /^openpbl-research-check-[0-9a-f-]{36}$/u);
  const database = new URL(process.env.DATABASE_URL!);
  assert.equal(database.hostname, '127.0.0.1');
  assert.equal(database.username, 'postgres');
  assert.equal(database.password, '');
  assert.equal(database.pathname, '/postgres');
  assert.equal(process.env.PROVIDER_CONFIG_DATABASE_URL, process.env.DATABASE_URL);
  const redisUrl = new URL(process.env.REDIS_URL!);
  assert.match(redisUrl.href, /^redis:\/\/127\.0\.0\.1:\d+\/?$/u);
  const redis = createClient({ url: redisUrl.href, socket: { connectTimeout: 3000, reconnectStrategy: false } });
  redis.on('error', () => undefined);
  await redis.connect();
  const { prisma: db } = await import('../src/lib/db/client');
  const { closeRedisClient } = await import('../src/lib/redis/client');
  const observed = new Map<string, number>();
  const arrivals = new Map<string, number>();
  const disconnected = new Set<string>();
  const provider = createServer((request, response) => {
    const path = request.url ?? '';
    observed.set(path, (observed.get(path) ?? 0) + 1);
    if (!arrivals.has(path)) arrivals.set(path, Date.now());
    request.resume();
    if (path.startsWith('/hang-')) {
      response.once('close', () => { disconnected.add(path); });
    } else response.end('fixture answer');
  });
  const active = new Map<AbortController, Promise<string>>();
  const workerStop = new AbortController();
  let worker: Promise<void> | undefined;
  let workerError: unknown;
  try {
    assert.equal(await redis.get('openpbl:verification:marker'), marker);
    assert.equal((await db.$queryRaw<Array<{ marker: string }>>`SELECT marker FROM "_OpenpblVerification" WHERE marker = ${marker}`).length, 1);
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const address = provider.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const { contentGenerationJobs: jobs } = await import('../src/lib/course-generation/job-storage');
    const { archivePrivateTemplate, deleteArchivedPrivateTemplate, restorePrivateTemplate } = await import('../src/lib/platform/repository');
    const { watchGenerationCancellation } = await import('../src/lib/course-generation/cancellation-watch');
    const { runWithGenerationExecution } = await import('../src/lib/course-generation/execution-context');
    const { withScheduledProviderCall } = await import('../src/lib/course-generation/shared-provider-quota');
    const { generationProviderQuotaLedger } = await import('../src/lib/course-generation/provider-quota-ledger');
    const { ensureProviderQuotaEpoch, PROVIDER_QUOTA_EPOCH_KEY } = await import('../src/lib/course-generation/provider-quota-bootstrap');
    const { isProviderQuotaAdmissionReleased, providerQuotaAdmissionReleaseName, PROVIDER_QUOTA_RETIREMENT_STEP_PREFIX,
      validProviderQuotaReceipt } = await import('../src/lib/course-generation/provider-quota-admission');
    const { RETIRED_COURSE_QUOTA_GRACE_MS, sweepAbandonedCourseProviderQuota } = await import('../src/lib/course-generation/provider-quota-reconciliation');
    const { defaultGenerationSchedulingConfig } = await import('../src/lib/course-generation/scheduling-config');
    const settings = { ...defaultGenerationSchedulingConfig(), mode: 'fixed', llmCoreReserved: 0,
      providerQuotas: [{ id: 'one-slot-account', providerIds: ['fixture-provider'], kinds: ['llm'], concurrency: 1,
        models: { 'fixture-model': { concurrency: 1 } }, verified: true }] };
    await db.providerCredential.create({ data: { provider: 'scheduler', name: 'course-generation-scheduling', status: 'INTERNAL', config: settings, secret: '' } });
    const [firstTeacher, laterTeacher] = await Promise.all(['fixture-quota-archive', 'fixture-quota-next'].map(username => db.user.create({
      data: { username, usernameKey: username, displayName: username, role: 'TEACHER', passwordHash: 'fixture' },
    })));
    const claims = { sub: firstTeacher.id, role: 'teacher' as const, sv: firstTeacher.sessionVersion,
      username: firstTeacher.username, displayName: firstTeacher.displayName };

    async function startJob(title: string, ownerId: string) {
      const template = await db.classroomTemplate.create({ data: { title, ownerId, status: 'ACTIVE' } });
      const queued = await jobs.create({ data: { courseId: template.id, requestedBy: ownerId, request: { title } } });
      const executionId = `fixture-${queued.id}`;
      const { count } = await jobs.updateMany({ where: { id: queued.id, status: 'queued' }, data: {
        status: 'running', executionId, executionOwner: 'fixture-worker', lastHeartbeatAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 300_000), attempt: { increment: 1 },
      } });
      assert.equal(count, 1);
      const job = await jobs.findUnique({ where: { id: queued.id, status: 'running', executionId } });
      assert.ok(job);
      return job;
    }

    function dispatch(job: CourseGenerationJob, path: string) {
      assert.ok(job.executionId);
      const controller = new AbortController();
      const stopWatching = watchGenerationCancellation(job, controller);
      const completion = runWithGenerationExecution({ jobId: job.id, courseId: job.courseId, executionId: job.executionId }, () =>
        withScheduledProviderCall({ kind: 'llm', providerId: 'fixture-provider', modelId: 'fixture-model',
          maxConcurrency: 1, key: job.requestedBy ?? job.courseId, signal: controller.signal,
          ...generationProviderQuotaLedger({ source: 'isolated-fixture' }),
        }, async () => {
          const response = await fetch(base + path, { method: 'POST', signal: controller.signal });
          assert.ok(response.ok);
          return response.text();
        })).finally(() => { stopWatching(); active.delete(controller); });
      active.set(controller, completion);
      void completion.catch(() => undefined);
      return { controller, completion };
    }

    async function readLedger(jobId: string, outcome: string) {
      const checkpoint = await db.generationCheckpoint.findFirstOrThrow({ where: { jobId, step: { startsWith: 'provider-quota:v1:' },
        state: { path: ['outcome'], equals: outcome } } });
      const state = checkpoint.state as { receipt?: ProviderQuotaLeaseReceipt };
      assert.ok(validProviderQuotaReceipt(state.receipt));
      return { state: checkpoint.state, receipt: state.receipt };
    }

    async function assertOccupancy(receipt: ProviderQuotaLeaseReceipt, occupied: boolean) {
      const account = `openpbl:provider-quota:v1:{${receipt.account}}`;
      const keys = [`${account}:active`, `${account}:${receipt.model}:active`, `${account}:kind:llm:active`];
      assert.deepEqual(await Promise.all(keys.map(async key => (await redis.zScore(key, receipt.leaseId)) !== null)),
        [occupied, occupied, occupied]);
    }

    const retiredReceipts: ProviderQuotaLeaseReceipt[] = [];
    for (const action of ['archive-restore', 'completed-archive-restore', 'delete']) {
      const job = await startJob(action, firstTeacher.id);
      const successor = await startJob(`${action}-successor`, laterTeacher.id);
      const hungPath = `/hang-${action}`;
      const nextPath = `/successor-${action}`;
      const first = dispatch(job, hungPath);
      await until(() => observed.get(hungPath) === 1, 'First supplier call must cross the dispatch fence');
      const { receipt } = await readLedger(job.id, 'reserved');
      await assertOccupancy(receipt, true);
      const second = dispatch(successor, nextPath);
      await until(async () => await redis.zCard(`openpbl:provider-quota:v1:{${receipt.account}}:waiters`) === 1,
        'The next teacher must already wait at the same shared supplier');
      const alreadyCompleted = action === 'completed-archive-restore';
      const savedResult = { name: 'Saved course content' };
      if (alreadyCompleted) {
        first.controller.abort(new Error('The optional supplier response was lost before the course completed'));
        await assert.rejects(first.completion);
        assert.equal((await jobs.updateMany({ where: { id: job.id, status: 'running', executionId: job.executionId }, data: {
          status: 'completed', result: savedResult, executionId: null, executionOwner: null, leaseExpiresAt: null, completedAt: new Date(),
        } })).count, 1);
      }
      await archivePrivateTemplate(claims, job.courseId);
      if (action === 'delete') await deleteArchivedPrivateTemplate(claims, job.courseId);
      else await restorePrivateTemplate(claims, job.courseId);
      if (!alreadyCompleted) await assert.rejects(first.completion);
      await until(() => disconnected.has(hungPath), 'The hung HTTP connection must close after local cancellation');
      const finished = await jobs.findUnique({ where: { id: job.id } });
      assert.equal(finished?.status, alreadyCompleted ? 'completed' : 'cancelled');
      if (alreadyCompleted) assert.deepEqual(finished?.result, savedResult);
      const unknown = await readLedger(job.id, 'unknown');
      assert.deepEqual(unknown.receipt, receipt);

      const retired = await db.generationCheckpoint.findUniqueOrThrow({ where: { jobId_step: { jobId: job.id,
        step: PROVIDER_QUOTA_RETIREMENT_STEP_PREFIX + job.executionId } } });
      const retiredAt = Date.parse((retired.state as { retiredAt: string }).retiredAt);
      const deadline = retiredAt + RETIRED_COURSE_QUOTA_GRACE_MS;
      assert.ok(Number.isFinite(deadline));
      assert.equal(observed.get(nextPath) ?? 0, 0);
      await assertOccupancy(receipt, true);
      const actualClock = action === 'delete' && process.argv.includes('--real-time');
      let handoffMs: number;
      if (actualClock) {
        // Both fixture jobs already have fresh leases, so the worker scans
        // their admissions without starting any course work of its own.
        const { runCourseGenerationWorker } = await import('../src/lib/course-generation/worker-runtime');
        worker = runCourseGenerationWorker(workerStop.signal);
        void worker.catch(error => { workerError = error; });
        await until(() => {
          if (workerError) throw workerError;
          return observed.get(nextPath) === 1;
        }, 'The scheduled worker sweep must automatically unblock the existing waiter', deadline - Date.now() + 40_000);
        const arrival = arrivals.get(nextPath)!;
        assert.ok(arrival >= deadline, 'The scheduled worker sweep must respect the original grace period');
        handoffMs = arrival - deadline;
      } else {
        assert.equal(await sweepAbandonedCourseProviderQuota(deadline - 1), 0);
        assert.equal(observed.get(nextPath) ?? 0, 0);
        await assertOccupancy(receipt, true);
        const releaseStartedAt = performance.now();
        assert.equal(await sweepAbandonedCourseProviderQuota(deadline), 1);
        await until(() => observed.get(nextPath) === 1, 'The existing waiter must use the automatically reclaimed slot');
        handoffMs = Math.round(performance.now() - releaseStartedAt);
      }
      assert.equal(await second.completion, 'fixture answer');
      assert.equal(observed.get(hungPath), 1, 'Reclamation must not rerun the unknown request');
      assert.equal(observed.get(nextPath), 1);
      assert.deepEqual((await readLedger(job.id, 'unknown')).state, unknown.state);
      await assertOccupancy(receipt, false);
      const certificate = await db.providerCredential.findFirstOrThrow({ where: { ownerId: null, provider: 'scheduler',
        name: providerQuotaAdmissionReleaseName(receipt) }, select: { config: true } });
      assert.ok(isProviderQuotaAdmissionReleased(certificate.config, receipt));
      retiredReceipts.push(receipt);
      console.log(JSON.stringify({ action, timeoutMs: RETIRED_COURSE_QUOTA_GRACE_MS, actualClock, handoffMs,
        automaticHandoffSinceRemovalMs: actualClock ? arrivals.get(nextPath)! - retiredAt : undefined, beforeDeadlineBlocked: true,
        hungLedgerPreserved: true, successorCompleted: true }));
    }
    if (worker) {
      workerStop.abort();
      await worker;
      worker = undefined;
      await db.$connect();
    }

    const ordinary = await startJob('Unretired execution', firstTeacher.id);
    const ordinaryCall = dispatch(ordinary, '/hang-ordinary');
    await until(() => observed.get('/hang-ordinary') === 1, 'The unrelated request must occupy its own receipt');
    ordinaryCall.controller.abort(new Error('Fixture transport closed without retiring the course'));
    await assert.rejects(ordinaryCall.completion);
    const { receipt: ordinaryReceipt } = await readLedger(ordinary.id, 'unknown');
    assert.equal(await sweepAbandonedCourseProviderQuota(Date.now() + RETIRED_COURSE_QUOTA_GRACE_MS), 0);
    await assertOccupancy(ordinaryReceipt, true);

    // Remove only the quota namespace in the Redis instance bearing this
    // script's marker. Rebuild from PostgreSQL using the production bootstrap.
    const quotaKeys: string[] = [];
    for await (const batch of redis.scanIterator({ MATCH: 'openpbl:provider-quota:v1:*' })) quotaKeys.push(...batch);
    assert.ok(quotaKeys.includes(PROVIDER_QUOTA_EPOCH_KEY));
    assert.equal(await redis.get('openpbl:verification:marker'), marker);
    await redis.del(quotaKeys);
    assert.equal(await ensureProviderQuotaEpoch(true, true), ordinaryReceipt.epoch);
    await assertOccupancy(ordinaryReceipt, true);
    for (const receipt of retiredReceipts) await assertOccupancy(receipt, false);
    console.log('PASS PostgreSQL and Redis shared-slot handoff, unknown ledger retention, and rebuild without resurrecting released receipts. Provider traffic was loopback only.');
  } finally {
    const requests = [...active.entries()];
    for (const [controller] of requests) controller.abort();
    await Promise.allSettled(requests.map(([, completion]) => completion));
    workerStop.abort();
    const [workerExit] = await Promise.allSettled([worker]);
    provider.closeAllConnections();
    if (provider.listening) await new Promise<void>(resolve => provider.close(() => resolve()));
    await Promise.all([redis.quit(), closeRedisClient(), db.$disconnect()]);
    if (workerExit?.status === 'rejected') throw workerExit.reason;
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
