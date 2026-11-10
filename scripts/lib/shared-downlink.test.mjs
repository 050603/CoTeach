import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createSharedDownlink } from './shared-downlink.mjs';
import { startPrelaunchProxy } from './prelaunch-proxy.mjs';

for (const rate of [10, 100]) test(`calibrates ${rate}Mbps shared throughput against elapsed wall time and a bounded burst`, async t => {
  const link = createSharedDownlink({ megabitsPerSecond: rate });
  t.after(() => link.close());
  const controller = new AbortController();
  const readerCount = 8;
  const bytesPerMs = rate * 1_000_000 / 8 / 1_000;
  const perReader = Math.ceil(bytesPerMs * 2_000 / readerCount);
  const grants = []; const first = [];
  let delivered = 0;
  const began = performance.now();
  const totals = await Promise.all(Array.from({ length: readerCount }, async (_, reader) => {
    let bytes = 0;
    for await (const chunk of link.stream(Readable.from([Buffer.alloc(perReader)]), controller.signal,
      undefined, ({ bytes: granted }) => {
        const at = performance.now(); delivered += granted; grants.push({ at, delivered }); first[reader] ??= at;
      })) bytes += chunk.length;
    return bytes;
  }));
  const elapsed = performance.now() - began;
  const actualMbps = delivered * 8 / elapsed / 1_000;
  const snapshot = link.snapshot();
  t.diagnostic(JSON.stringify({ targetMbps: rate, actualMbps, elapsedMs: elapsed, bytes: delivered,
    burstBytes: snapshot.burstBytes, quantumBytes: snapshot.quantumBytes }));
  assert.deepEqual(totals, Array(readerCount).fill(perReader));
  assert.equal(snapshot.bodyBytes, delivered);
  assert.ok(actualMbps >= rate * .95, `Timer quantization lost sustained bandwidth: ${actualMbps}/${rate}Mbps`);
  assert.ok(delivered <= bytesPerMs * elapsed + snapshot.quantumBytes,
    `Aggregate readers exceeded the configured shared bandwidth: ${actualMbps}/${rate}Mbps`);
  assert.ok(snapshot.burstBytes <= Math.max(2 * snapshot.quantumBytes, bytesPerMs * 10));
  // Every 100ms window must retain the rate ceiling plus the explicitly
  // bounded scheduling allowance; calibration cannot pass by dumping bytes.
  let left = 0;
  for (const grant of grants) {
    while (grants[left].at < grant.at - 100) left++;
    const before = left ? grants[left - 1] : { at: began, delivered: 0 };
    assert.ok(grant.delivered - before.delivered <= bytesPerMs * (grant.at - before.at) + snapshot.burstBytes + snapshot.quantumBytes);
  }
  assert.ok(Math.max(...first) - began < 500, 'One reader monopolized the shared link');
  await delay(100);
  const resumedBytes = Math.max(snapshot.quantumBytes * 8, snapshot.burstBytes * 4);
  const resumedAt = performance.now();
  let resumed = 0;
  for await (const chunk of link.stream(Readable.from([Buffer.alloc(resumedBytes)]), controller.signal)) resumed += chunk.length;
  const resumedElapsed = performance.now() - resumedAt;
  assert.equal(resumed, resumedBytes);
  assert.ok(resumed <= bytesPerMs * resumedElapsed + snapshot.burstBytes + snapshot.quantumBytes,
    'Idle time accumulated an unbounded burst beyond the documented allowance');
});

test('cancelled readers release FIFO reservations and a paused consumer cannot grow an unbounded queue', async t => {
  const link = createSharedDownlink({ megabitsPerSecond: 1 });
  t.after(() => link.close());
  const cancelled = new AbortController();
  const abandoned = link.stream(Readable.from([Buffer.alloc(256 * 1024)]), cancelled.signal);
  const rejected = assert.rejects(async () => { for await (const chunk of abandoned) assert.ok(chunk.length > 0); }, /cancelled/);
  await delay(10);
  cancelled.abort(new Error('reader cancelled'));
  await rejected;
  assert.equal(link.snapshot().queuedPackets, 0);
  const paused = link.stream(Readable.from([Buffer.alloc(256 * 1024)]), new AbortController().signal);
  const iterator = paused[Symbol.asyncIterator]();
  assert.ok((await iterator.next()).value.length <= link.snapshot().quantumBytes);
  // Readable.from prefetches at most one further packet while the consumer
  // remains paused; its original large buffer must not drain into the shaper.
  await delay(400);
  assert.ok(link.snapshot().bodyBytes <= 2 * link.snapshot().quantumBytes);
  assert.ok(link.snapshot().queuedPackets <= 1);
  await iterator.return();
  const survivor = [];
  for await (const chunk of link.stream(Readable.from([Buffer.alloc(1024)]), new AbortController().signal)) survivor.push(chunk);
  assert.equal(Buffer.concat(survivor).length, 1024);
});

test('all readers share one bandwidth budget and each reader receives a turn', async () => {
  const link = createSharedDownlink({ megabitsPerSecond: 1 });
  const began = performance.now();
  const first = [];
  const totals = await Promise.all(Array.from({ length: 3 }, async (_, reader) => {
    let bytes = 0;
    for await (const chunk of link.stream(Readable.from([Buffer.alloc(64 * 1024)]), new AbortController().signal)) {
      first[reader] ??= performance.now() - began; bytes += chunk.length;
    }
    return bytes;
  }));
  const elapsed = performance.now() - began;
  assert.deepEqual(totals, [65536, 65536, 65536]);
  assert.ok(elapsed >= 1300, `The shared budget became independent per reader: ${elapsed}ms`);
  assert.ok(Math.max(...first) < 900, `A reader monopolized the shared queue: ${first}`);
  assert.equal(link.snapshot().bodyBytes, 196608);
  assert.ok(link.snapshot().maximumQueuedPackets >= 3);
  const measured = link.snapshot();
  assert.equal(measured.grantedBytesBySecond.reduce((sum, interval) => sum + interval.bytes, 0), measured.bodyBytes);
  assert.equal(measured.grantedBytesBySecond.reduce((sum, interval) => sum + interval.packets, 0), measured.reservations);
  assert.ok(measured.lastGrantElapsedMs > measured.firstGrantElapsedMs);
  measured.grantedBytesBySecond[0].bytes = 0;
  assert.ok(link.snapshot().grantedBytesBySecond[0].bytes > 0, 'Reading evidence must not mutate the live token budget');
  link.close();
});

test('proxy shapes HTTP bodies globally, adds RTT, and restores after a global outage', async t => {
  const application = createServer((_request, response) => response.end(Buffer.alloc(64 * 1024)));
  const unusedWebsocket = createServer();
  application.listen(0, '127.0.0.1'); unusedWebsocket.listen(0, '127.0.0.1');
  await Promise.all([once(application, 'listening'), once(unusedWebsocket, 'listening')]);
  t.after(() => { application.closeAllConnections(); application.close(); unusedWebsocket.close(); });
  const proxy = await startPrelaunchProxy({ port: 0, appPort: application.address().port,
    websocketPort: unusedWebsocket.address().port, networkProfile: { megabitsPerSecond: 1, rttMs: 100 } });
  t.after(() => proxy.close());
  const origin = `http://127.0.0.1:${proxy.port}`;
  const began = performance.now();
  await Promise.all([0, 1].map(async () => assert.equal((await (await fetch(origin)).arrayBuffer()).byteLength, 65536)));
  assert.ok(performance.now() - began >= 900, 'Responses received independent bandwidth budgets');
  const before = await proxy.networkSnapshot();
  assert.equal(before.profile.bodyBytes, 131072);
  await proxy.setNetworkBlocked(true);
  await assert.rejects(fetch(origin));
  await proxy.setNetworkBlocked(false);
  assert.equal((await (await fetch(origin)).arrayBuffer()).byteLength, 65536);
  const after = await proxy.networkSnapshot();
  assert.deepEqual(after.outages.map(item => item.blocked), [true, false]);
  assert.equal(after.profile.bodyBytes, 196608);
});
