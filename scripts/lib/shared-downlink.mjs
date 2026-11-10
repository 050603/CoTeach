import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

/** Propagation delays packets concurrently; serial sleeps would silently reduce
 * throughput. Bound queued bytes and honor downstream socket backpressure. */
export function pipeWithPropagation(source, destination, milliseconds, signal) {
  const queue = []; let bytes = 0; let ended = false; let blocked = false; let timer;
  const pump = () => {
    clearTimeout(timer); timer = undefined;
    if (signal.aborted || blocked) return;
    while (queue.length && queue[0].at <= performance.now()) {
      const item = queue.shift(); bytes -= item.chunk.length;
      if (!destination.write(item.chunk)) { blocked = true; break; }
    }
    if (!blocked && queue.length) timer = setTimeout(pump, Math.max(1, Math.ceil(queue[0].at - performance.now())));
    if (!blocked && bytes < 256 * 1024 && !ended) source.resume();
    if (!queue.length && ended && !blocked) destination.end();
  };
  source.on('data', chunk => {
    queue.push({ chunk, at: performance.now() + milliseconds }); bytes += chunk.length;
    if (bytes >= 256 * 1024) source.pause(); pump();
  });
  source.once('end', () => { ended = true; pump(); });
  source.on('error', () => destination.destroy());
  destination.on('drain', () => { blocked = false; pump(); });
  signal.addEventListener('abort', () => { clearTimeout(timer); queue.length = 0; source.destroy(); }, { once: true });
}

/** One link, shared by every response. FIFO packet reservations give each
 * active response a turn; browser contexts never receive independent quotas.
 * Bodies retain stream backpressure and at most one queued packet per reader.
 */
export function createSharedDownlink({ megabitsPerSecond, rttMs = 0 }) {
  assert.ok(Number.isFinite(megabitsPerSecond) && megabitsPerSecond > 0 && megabitsPerSecond <= 1000);
  assert.ok(Number.isFinite(rttMs) && rttMs >= 0 && rttMs <= 10_000);
  const bytesPerMs = megabitsPerSecond * 1_000_000 / 8 / 1000;
  const quantum = 16 * 1024;
  // Node timers round packet deadlines up to whole milliseconds. Retaining
  // only one packet discards that extra elapsed credit on every wake (a
  // 1.31ms packet at 100Mbps then effectively takes 2ms). Keep a bounded 10ms
  // scheduling allowance, or two packets at slower rates, without changing
  // the shared sustained rate or the per-reader FIFO packet quantum.
  const burstBytes = Math.max(2 * quantum, Math.ceil(bytesPerMs * 10));
  let tokens = 0; let updated = performance.now(); let timer; let closed = false;
  const startedMonotonic = updated;
  const queue = [];
  const statistics = { megabitsPerSecond, rttMs, quantumBytes: quantum, burstBytes,
    bodyBytes: 0, reservations: 0, maximumQueuedPackets: 0, startedAtEpochMs: Date.now(),
    firstGrantElapsedMs: null, lastGrantElapsedMs: null, grantedBytesBySecond: [] };
  const pump = () => {
    clearTimeout(timer); timer = undefined;
    const now = performance.now();
    tokens = Math.min(burstBytes, tokens + (now - updated) * bytesPerMs); updated = now;
    while (queue.length && tokens >= queue[0].bytes) {
      const next = queue.shift(); tokens -= next.bytes;
      next.signal.removeEventListener('abort', next.abort);
      statistics.bodyBytes += next.bytes; statistics.reservations++;
      const elapsed = performance.now() - startedMonotonic;
      statistics.firstGrantElapsedMs ??= elapsed; statistics.lastGrantElapsedMs = elapsed;
      const second = Math.floor(elapsed / 1000);
      let interval = statistics.grantedBytesBySecond.at(-1);
      if (!interval || interval.second !== second) statistics.grantedBytesBySecond.push(interval = { second, bytes: 0, packets: 0 });
      interval.bytes += next.bytes; interval.packets++;
      next.resolve();
    }
    if (queue.length) timer = setTimeout(pump, Math.max(1, Math.ceil((queue[0].bytes - tokens) / bytesPerMs)));
  };
  const reserve = (bytes, signal) => new Promise((resolve, reject) => {
    if (closed || signal.aborted) { reject(signal.reason ?? new Error('Shared link closed')); return; }
    const job = { bytes, signal, resolve, reject, abort: undefined };
    job.abort = () => {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      reject(signal.reason ?? new Error('Shared response aborted')); pump();
    };
    signal.addEventListener('abort', job.abort, { once: true });
    queue.push(job); statistics.maximumQueuedPackets = Math.max(statistics.maximumQueuedPackets, queue.length); pump();
  });
  return {
    rttMs,
    stream(source, signal, onChunk, onPacket) {
      return Readable.from((async function* () {
        for await (const chunk of source) {
          onChunk?.(chunk);
          for (let offset = 0; offset < chunk.length; offset += quantum) {
            const packet = chunk.subarray(offset, offset + quantum);
            const began = performance.now();
            await reserve(packet.length, signal);
            onPacket?.({ bytes: packet.length, queueWaitMs: performance.now() - began });
            yield packet;
          }
        }
      })());
    },
    snapshot: () => ({ ...statistics, grantedBytesBySecond: statistics.grantedBytesBySecond.map(interval => ({ ...interval })),
      queuedPackets: queue.length, capturedAtEpochMs: Date.now() }),
    close() {
      closed = true; clearTimeout(timer);
      for (const job of queue.splice(0)) {
        job.signal.removeEventListener('abort', job.abort); job.reject(new Error('Shared link closed'));
      }
    },
  };
}
