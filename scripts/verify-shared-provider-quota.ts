/** Real Redis/Lua cross-process acceptance. No provider I/O, quota bootstrap,
 * production keys or database access. All writes use a random acceptance prefix. */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from 'redis';
import { ACQUIRE_PROVIDER_QUOTA_SCRIPT, RELEASE_PROVIDER_QUOTA_SCRIPT, BACKOFF_PROVIDER_QUOTA_SCRIPT } from '../src/lib/course-generation/shared-provider-quota';

const accounts = ['shared', 'independent', 'mixed', 'legacy', 'polluted'] as const;
const models = ['model-a', 'model-b', 'tts-a', 'tts-b'] as const;
type Account = typeof accounts[number];
type Model = typeof models[number];
type Attempt = { lease: string; model: Model; account: Account; limit?: number;
  kind?: 'llm' | 'tts'; kindLimit?: number; modelLimit?: number; revision?: number };
type Receipt = Attempt & { admitted: boolean; waitMs: number; pid: number };
type Command = { id: string; action: 'acquire'; attempts: Attempt[] } | { id: string; action: 'stop' };
type Reply = { id: string; receipts?: Receipt[]; error?: string; ready?: number };
const childFlag = '--quota-acceptance-child';
const prefixPattern = /^openpbl:acceptance:provider-quota:[a-f0-9-]{36}$/u;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function quotaKeys(prefix: string, account: Account, model: Model): string[] {
  assert.match(prefix, prefixPattern);
  const base = `${prefix}:{${account}}`;
  return [`${base}:active`, `${base}:${model}:active`, `${base}:requests`, `${base}:tokens`,
    `${base}:${model}:requests`, `${base}:${model}:tokens`, `${base}:cooldown`, `${base}:capacity`,
    `${base}:completed`, `${base}:durations`, `${prefix}:epoch`, `${prefix}:accounts`, `${base}:metadata`,
    `${base}:waiters`, `${prefix}:binding-migration`, `${prefix}:binding-version`,
    ...['llm', 'image', 'video', 'tts'].map(kind => `${base}:kind:${kind}:active`)];
}
function redis(url: string) {
  const parsed = new URL(url);
  assert.ok(['redis:', 'rediss:'].includes(parsed.protocol), 'Acceptance requires an explicit Redis URL');
  const client = createClient({ url, socket: { connectTimeout: 3_000, reconnectStrategy: false } });
  client.on('error', () => {}); // Command errors are reported without logging credentials.
  return client;
}
async function child() {
  const url = process.env.OPENPBL_PROVIDER_QUOTA_ACCEPTANCE_REDIS_URL;
  const prefix = process.argv[process.argv.indexOf(childFlag) + 1];
  assert.ok(url, 'Missing explicit acceptance Redis URL'); assert.match(prefix, prefixPattern);
  const client = redis(url); await client.connect();
  process.on('message', (message: Command) => {
    void (async () => {
      if (message.action === 'stop') {
        await client.quit(); process.disconnect(); return;
      }
      const receipts = await Promise.all(message.attempts.map(async attempt => {
        assert.ok(accounts.includes(attempt.account));
        assert.ok(models.includes(attempt.model));
        const result = await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT, {
          keys: quotaKeys(prefix, attempt.account, attempt.model),
          arguments: [attempt.lease, String(attempt.limit ?? 4), String(attempt.modelLimit ?? 2), '0', '0', '0', '0', '0', '0',
            `${prefix}:epoch-value`, attempt.account, `alias-${process.pid}`, 'acceptance-account', attempt.kind ?? 'llm', `${prefix}:binding-value`,
            attempt.kind ?? 'llm', String(attempt.kindLimit ?? attempt.limit ?? 4), String(attempt.revision ?? 1)],
        });
        assert.ok(Array.isArray(result) && result.length === 2, 'Invalid real Lua reply');
        return { ...attempt, admitted: Number(result[0]) === 1, waitMs: Number(result[1]), pid: process.pid };
      }));
      process.send?.({ id: message.id, receipts });
    })().catch(() => { process.send?.({ id: message.id, error: 'Child Redis acceptance command failed' }); });
  });
  process.send?.({ ready: process.pid });
}
function worker(prefix: string, url: string) {
  const processChild = fork(fileURLToPath(import.meta.url), [childFlag, prefix], {
    execArgv: process.execArgv, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    // Importing the actual Lua constants must not need production DB/provider
    // credentials. Child processes receive only their explicit Redis target.
    env: { PATH: process.env.PATH, NODE_ENV: 'test', OPENPBL_PROVIDER_QUOTA_ACCEPTANCE_REDIS_URL: url },
  });
  const pending = new Map<string, { resolve: (value: Receipt[]) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let readyResolve!: (pid: number) => void; let readyReject!: (error: Error) => void;
  const ready = new Promise<number>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const startup = setTimeout(() => readyReject(new Error('Acceptance child startup timed out')), 10_000);
  processChild.on('message', (message: Reply) => {
    if (message.ready) { clearTimeout(startup); readyResolve(message.ready); return; }
    const call = pending.get(message.id); if (!call) return;
    pending.delete(message.id); clearTimeout(call.timer);
    if (message.error) call.reject(new Error(message.error)); else call.resolve(message.receipts ?? []);
  });
  processChild.once('exit', () => {
    clearTimeout(startup); readyReject(new Error('Acceptance child exited before readiness'));
    for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error('Acceptance child exited during a command')); }
    pending.clear();
  });
  processChild.once('error', () => { clearTimeout(startup); readyReject(new Error('Could not spawn acceptance child')); });
  return { processChild, ready, acquire(attempts: Attempt[]): Promise<Receipt[]> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Acceptance child command timed out')); }, 10_000);
      pending.set(id, { resolve, reject, timer });
      processChild.send({ id, action: 'acquire', attempts } satisfies Command, error => {
        if (!error) return; clearTimeout(timer); pending.delete(id); reject(new Error('Acceptance child IPC failed'));
      });
    });
  } };
}
async function stopChild(processChild: ChildProcess) {
  if (processChild.exitCode !== null || processChild.signalCode !== null) return;
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => processChild.kill('SIGTERM'), 3_000);
    processChild.once('exit', () => { clearTimeout(timer); resolve(); });
    if (processChild.connected) processChild.send({ id: randomUUID(), action: 'stop' } satisfies Command);
    else processChild.kill('SIGTERM');
  });
}
async function main() {
  const url = process.env.OPENPBL_PROVIDER_QUOTA_ACCEPTANCE_REDIS_URL;
  assert.ok(url, 'Set OPENPBL_PROVIDER_QUOTA_ACCEPTANCE_REDIS_URL explicitly; REDIS_URL is never used');
  const prefix = `openpbl:acceptance:provider-quota:${randomUUID()}`;
  const ownedKeys = [...new Set(accounts.flatMap(account => models.flatMap(model => quotaKeys(prefix, account, model))))];
  assert.ok(ownedKeys.every(key => key.startsWith(`${prefix}:`)));
  const client = redis(url); const workers: ReturnType<typeof worker>[] = [];
  let report: Record<string, unknown> | undefined;
  await client.connect();
  const release = async (receipt: Attempt) => {
    const keys = quotaKeys(prefix, receipt.account, receipt.model);
    await client.eval(RELEASE_PROVIDER_QUOTA_SCRIPT, { keys: [keys[0]!, keys[1]!, keys[8]!, keys[9]!, ...keys.slice(16)], arguments: [receipt.lease, '1'] });
  };
  const attempt = (model: Model, account: Account = 'shared', limit?: number): Attempt => ({ lease: randomUUID(), model, account, limit });
  try {
    assert.equal(await client.exists(ownedKeys), 0, 'Fresh random acceptance namespace must be empty');
    await client.set(`${prefix}:epoch`, `${prefix}:epoch-value`, { NX: true });
    await client.set(`${prefix}:binding-version`, `${prefix}:binding-value`, { NX: true });
    for (let index = 0; index < 3; index++) workers.push(worker(prefix, url));
    const pids = await Promise.all(workers.map(value => value.ready));
    assert.equal(new Set(pids).size, 3, 'Use separate OS processes and Redis connections');
    const mixedAttempt = (kind: 'llm' | 'tts', model: Model, account: Account = 'mixed'): Attempt => ({
      lease: randomUUID(), account, model, kind, limit: 6, modelLimit: 6, kindLimit: kind === 'tts' ? 2 : 6, revision: 1,
    });
    // Real mixed traffic: all aliases share an account cap of six, while two
    // distinct TTS models share the TTS cap of two. TTS probes cannot rewrite
    // the account target, even if no TTS permit can be admitted.
    const mixed = (await Promise.all(workers.map((value, index) => value.acquire(index === 2
      ? [mixedAttempt('tts', 'tts-a'), mixedAttempt('tts', 'tts-b')]
      : [mixedAttempt('llm', 'model-a'), mixedAttempt('llm', 'model-b')])))).flat();
    assert.ok(mixed.every(value => value.admitted));
    const mixedKeys = quotaKeys(prefix, 'mixed', 'model-a');
    assert.equal(await client.zCard(mixedKeys[0]!), 6);
    assert.equal(await client.hGet(mixedKeys[7]!, 'target'), '6');
    await release(mixed[0]!);
    const ttsOverflow = await workers[0]!.acquire([mixedAttempt('tts', 'tts-a')]);
    assert.equal(ttsOverflow[0]!.admitted, false, 'TTS cap applies across models even with free account capacity');
    assert.equal(await client.hGet(mixedKeys[7]!, 'target'), '6', 'Rejected TTS probes must not clamp account capacity');
    const sixth = (await workers[1]!.acquire([mixedAttempt('llm', 'model-a')]))[0]!;
    assert.equal(sixth.admitted, true);
    assert.equal((await workers[2]!.acquire([mixedAttempt('llm', 'model-b')]))[0]!.admitted, false);
    const mixedBefore = await client.zRangeWithScores(mixedKeys[0]!, 0, -1);
    await client.eval(BACKOFF_PROVIDER_QUOTA_SCRIPT, { keys: mixedKeys.slice(6, 8), arguments: ['1500', '429', '6'] });
    const afterBackoff = await workers[2]!.acquire([{ ...mixedAttempt('tts', 'tts-a'), revision: 2 }]);
    assert.equal(afterBackoff[0]!.admitted, false);
    assert.equal(await client.hGet(mixedKeys[7]!, 'target'), '3', 'Mixed probes/config refresh must preserve provider backoff');
    assert.deepEqual(await client.zRangeWithScores(mixedKeys[0]!, 0, -1), mixedBefore);
    await Promise.all([...mixed.slice(1), sixth].map(release));
    for (const key of [mixedKeys[0]!, ...mixedKeys.slice(16)]) assert.equal(await client.zCard(key), 0);
    // An old kindless unknown result counts once globally and conservatively
    // against each child pool. Its age never releases it.
    const legacy = mixedAttempt('llm', 'model-a', 'legacy');
    const legacyKeys = quotaKeys(prefix, 'legacy', 'model-a');
    await client.zAdd(legacyKeys[0]!, { value: legacy.lease, score: 0 });
    await client.zAdd(legacyKeys[1]!, { value: legacy.lease, score: 0 });
    const legacyTts = (await workers[0]!.acquire([mixedAttempt('tts', 'tts-a', 'legacy')]))[0]!;
    assert.equal(legacyTts.admitted, true);
    assert.equal((await workers[1]!.acquire([mixedAttempt('tts', 'tts-b', 'legacy')]))[0]!.admitted, false);
    const legacyLlm = (await Promise.all(workers.map(value => value.acquire([
      mixedAttempt('llm', 'model-a', 'legacy'), mixedAttempt('llm', 'model-b', 'legacy'),
    ])))).flat().filter(value => value.admitted);
    assert.equal(legacyLlm.length, 4);
    assert.equal(await client.zCard(legacyKeys[0]!), 6);
    await Promise.all([legacyTts, ...legacyLlm].map(release));
    assert.deepEqual(await client.zRangeWithScores(legacyKeys[0]!, 0, -1), [{ value: legacy.lease, score: 0 }]);
    assert.equal(await client.pTTL(legacyKeys[0]!), -1);
    await release(legacy);
    const pollutedKeys = quotaKeys(prefix, 'polluted', 'model-a');
    await client.hSet(pollutedKeys[7]!, { target: '2', reason: 'operator-trial-concurrency-6' });
    const repaired = (await workers[1]!.acquire([mixedAttempt('llm', 'model-a', 'polluted')]))[0]!;
    assert.equal(repaired.admitted, true);
    assert.equal(await client.hGet(pollutedKeys[7]!, 'target'), '6');
    assert.equal(await client.hGet(pollutedKeys[7]!, 'reason'), 'legacy-kind-clamp-repaired');
    await release(repaired);
    // No process offers more than two initial calls: at least two processes
    // must participate in the four admitted permits under the same account.
    const first = (await Promise.all(workers.map(value => value.acquire([attempt('model-a'), attempt('model-b')])))).flat();
    const admitted = first.filter(value => value.admitted);
    assert.equal(admitted.length, 4); assert.ok(new Set(admitted.map(value => value.pid)).size >= 2);
    for (const model of ['model-a', 'model-b'] as const) assert.equal(admitted.filter(value => value.model === model).length, 2);
    const shared = quotaKeys(prefix, 'shared', 'model-a');
    assert.equal(await client.zCard(shared[0]!), 4);
    const overflow = (await Promise.all(workers.map(value => value.acquire(Array.from({ length: 8 }, (_, index) => attempt(index % 2 ? 'model-a' : 'model-b')))))).flat();
    assert.ok(overflow.every(value => !value.admitted)); assert.equal(await client.zCard(shared[0]!), 4);
    const heldBefore = await client.zRangeWithScores(shared[0]!, 0, -1);
    await client.eval(BACKOFF_PROVIDER_QUOTA_SCRIPT, { keys: shared.slice(6, 8), arguments: ['1500', '429', '4'] });
    assert.equal(await client.hGet(shared[7]!, 'target'), '2');
    assert.deepEqual(await client.zRangeWithScores(shared[0]!, 0, -1), heldBefore, 'Lowering target must preserve every active permit and timestamp');
    const throttled = (await Promise.all(workers.map(value => value.acquire([attempt('model-a')])))).flat();
    assert.ok(throttled.every(value => !value.admitted && value.waitMs > 250), 'All process aliases must observe account Retry-After');
    const independent = (await workers[2]!.acquire([attempt('model-a', 'independent'), attempt('model-b', 'independent')])).filter(value => value.admitted);
    assert.equal(independent.length, 2, 'A separate account must remain dispatchable');
    await Promise.all(independent.map(release));
    await Promise.all(admitted.slice(0, 2).map(release));
    const cooldownDeadline = Date.now() + 5_000;
    while (await client.exists(shared[6]!)) {
      assert.ok(Date.now() < cooldownDeadline, 'Retry-After must be bounded'); await pause(50);
    }
    const atReducedLimit = await workers[0]!.acquire([attempt('model-a')]);
    assert.equal(atReducedLimit[0]!.admitted, false); assert.equal(await client.zCard(shared[0]!), 2);
    await release(admitted[2]!);
    const replacement = (await workers[1]!.acquire([attempt('model-a')]))[0]!;
    assert.equal(replacement.admitted, true); assert.equal(await client.zCard(shared[0]!), 2);
    await release(replacement);
    // The last initial call now represents an unknown result from a dead
    // process. Neither its old score nor loss of its connection releases it.
    const unknown = admitted[3]!;
    const unknownKeys = quotaKeys(prefix, unknown.account, unknown.model);
    await client.zAdd(unknownKeys[0]!, { score: 0, value: unknown.lease });
    await client.zAdd(unknownKeys[1]!, { score: 0, value: unknown.lease });
    const owner = workers[pids.indexOf(unknown.pid)]!; await stopChild(owner.processChild);
    const survivor = workers.find(value => value !== owner)!;
    await pause(100);
    const blocked = await survivor.acquire([attempt(unknown.model, 'shared', 1)]);
    assert.equal(blocked[0]!.admitted, false);
    assert.equal(await client.zScore(unknownKeys[0]!, unknown.lease), 0);
    assert.equal(await client.zScore(unknownKeys[1]!, unknown.lease), 0);
    assert.equal(await client.pTTL(unknownKeys[0]!), -1); assert.equal(await client.pTTL(unknownKeys[1]!), -1);
    await release(unknown); assert.equal(await client.zCard(unknownKeys[0]!), 0);
    report = { passed: true, redis: 'real', scripts: 'production Lua', childProcesses: pids.length,
      distinctAdmittedProcesses: new Set(admitted.map(value => value.pid)).size, concurrentInitialAttempts: first.length,
      overflowAttempts: overflow.length, accountLimit: 4, modelSublimit: 2, reducedTarget: 2,
      activePermitsPreservedOnReduction: true, retryAfterSharedAcrossAliases: true, independentAccountProgress: true,
      mixedAccountLimit: 6, mixedTtsSublimitAcrossModels: 2, ttsProbePreservesAccountTarget: true,
      mixed429PreservesInflightAndReducedTarget: true, kindlessUnknownCountsConservatively: true,
      explicitLegacyOperatorClampRepaired: true,
      unknownRetainedAfterProcessExitAndAgedScore: true, unknownActiveKeyTtl: -1, paidRequests: 0,
      limitation: 'Does not verify PostgreSQL recovery, real provider throughput or course quality' };
  } finally {
    // Stop every owned connection before deleting only the exact generated key
    // list. Never SCAN, FLUSHDB, touch a production epoch, or reclaim real work.
    await Promise.all(workers.map(value => stopChild(value.processChild)));
    await client.del(ownedKeys);
    assert.equal(await client.exists(ownedKeys), 0, 'Every acceptance key must be removed');
    await client.quit();
  }
  console.log(JSON.stringify({ ...report, exactKeysCleaned: ownedKeys.length, productionKeysTouched: 0 }, null, 2));
}
void (process.argv.includes(childFlag) ? child() : main()).catch(error => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : 'Redis quota acceptance failed'); process.exitCode = 1;
});
