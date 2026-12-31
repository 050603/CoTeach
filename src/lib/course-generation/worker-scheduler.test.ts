// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { JobWhere } from './job-storage';
import { createCourseWorkerScheduler, type WorkerCandidate } from './worker-scheduler';

function eligible(job: WorkerCandidate, filters: JobWhere[]): boolean {
  const matches = (where: JobWhere): boolean => Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return (value as JobWhere[]).some(matches);
    if (value && typeof value === 'object' && 'not' in value) return job[key as keyof WorkerCandidate] !== value.not;
    return job[key as keyof WorkerCandidate] === value;
  });
  return filters.every(matches);
}
function gate() { let resolve!: () => void; return { promise: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() }; }
const job = (id: number, teacher = `teacher-${id}`): WorkerCandidate => ({ id: `job-${id}`, courseId: `course-${id}`, requestedBy: teacher });
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

describe('durable course worker scheduling', () => {
  it('runs 20 queued tasks with four shared slots and interleaves design/content queues', async () => {
    const scheduler = createCourseWorkerScheduler({ limit: 4 });
    const waiting = Array.from({ length: 20 }, (_, i) => job(i));
    const gates = new Map(waiting.map(value => [value.id, gate()]));
    const started: string[] = [];
    let peak = 0;
    const source = (kind: number) => ({
      claim: async (exclusions: JobWhere[]) => {
        const index = waiting.findIndex(value => Number(value.id.slice(4)) % 2 === kind && eligible(value, exclusions));
        return index >= 0 ? waiting.splice(index, 1)[0]! : null;
      },
      run: async (value: WorkerCandidate) => { started.push(value.id); peak = Math.max(peak, scheduler.snapshot().active); await gates.get(value.id)!.promise; },
    });
    scheduler.register('design', source(0)); scheduler.register('content', source(1));
    await scheduler.pump(); await flush();
    expect(started).toEqual(['job-0', 'job-1', 'job-2', 'job-3']);
    for (let iteration = 0; iteration < 6; iteration += 1) {
      started.forEach(id => gates.get(id)!.resolve());
      await flush(); await scheduler.pump(); await flush();
    }
    expect(started).toHaveLength(20); expect(peak).toBe(4); expect(scheduler.snapshot().active).toBe(0);
    await Promise.all([scheduler.unregister('design'), scheduler.unregister('content')]);
  });

  it('admits separate courses for one teacher and serializes jobs on the same course', async () => {
    const scheduler = createCourseWorkerScheduler({ limit: 4 });
    const waiting = [job(0, 'same-teacher'), job(1, 'same-teacher'), { ...job(2), courseId: 'course-0' }, job(3)];
    const gates = new Map(waiting.map(value => [value.id, gate()]));
    const started: string[] = [];
    scheduler.register('design', {
      claim: async exclusions => { const i = waiting.findIndex(value => eligible(value, exclusions)); return i >= 0 ? waiting.splice(i, 1)[0]! : null; },
      run: async value => { started.push(value.id); await gates.get(value.id)!.promise; },
    });
    await scheduler.pump(); expect(started).toEqual(['job-0', 'job-1', 'job-3']);
    gates.get('job-0')!.resolve(); await flush(); await scheduler.pump();
    expect(started).toEqual(['job-0', 'job-1', 'job-3', 'job-2']);
    gates.forEach(value => value.resolve()); await flush(); await scheduler.unregister('design');
  });

  it('releases failed slots, retains queued work across scheduler restart, and retries claim outages', async () => {
    const waiting = [job(0), job(1), job(2)];
    const gate0 = gate(); const onError = vi.fn();
    let claimed = false;
    const scheduler = createCourseWorkerScheduler({ limit: 1, onError });
    scheduler.register('design', {
      claim: async () => { if (!claimed) { claimed = true; throw new Error('database temporarily unavailable'); } return waiting.shift() ?? null; },
      run: async () => { await gate0.promise; throw new Error('provider failure'); },
    });
    await scheduler.pump(); expect(waiting).toHaveLength(3); expect(onError).toHaveBeenCalledOnce();
    await scheduler.pump(); await scheduler.unregister('design');
    gate0.resolve(); await flush(); expect(scheduler.snapshot().active).toBe(0);
    const restarted = createCourseWorkerScheduler({ limit: 4 }); const finished: string[] = [];
    restarted.register('design', { claim: async () => waiting.shift() ?? null, run: async value => { finished.push(value.id); } });
    await restarted.pump(); await flush(); await restarted.unregister('design');
    expect(finished).toEqual(['job-1', 'job-2']); expect(onError).toHaveBeenCalledTimes(2);
  });
});

it('drains an execution whose durable claim was still in flight when shutdown began', async () => {
  const scheduler = createCourseWorkerScheduler({ limit: 1 }); const claimGate = gate(); const executionGate = gate();
  let drainingDone = false;
  scheduler.register('design', { claim: async () => { await claimGate.promise; return job(9); }, run: () => executionGate.promise });
  const polling = scheduler.pump(); const stopping = scheduler.unregister('design');
  claimGate.resolve(); await stopping; await polling;
  const draining = scheduler.drain('design').then(() => { drainingDone = true; });
  await flush(); expect(drainingDone).toBe(false); expect(scheduler.snapshot().active).toBe(1);
  executionGate.resolve(); await draining; expect(scheduler.snapshot().active).toBe(0);
});

it('supports twenty participating courses and changing ownership target without stopping active leases', async () => {
  const scheduler=createCourseWorkerScheduler({limit:4});const waiting=Array.from({length:20},(_,i)=>job(i));const held=gate();let started=0;
  scheduler.register('content',{claim:async()=>waiting.shift()??null,run:async()=>{started++;await held.promise;}});
  await scheduler.pump();expect(started).toBe(4);scheduler.setLimit(20);await scheduler.pump();expect(started).toBe(20);
  scheduler.setLimit(1);expect(scheduler.snapshot()).toMatchObject({active:20,limit:1});
  held.resolve();await flush();await scheduler.unregister('content');expect(scheduler.snapshot().active).toBe(0);
});

it('skips lost claims for one pass and lets the next ready ticket start immediately', async () => {
  const held = gate();
  const started: string[] = [];
  const claims: string[] = [];
  const scheduler = createCourseWorkerScheduler({
    limit: 1,
    nextCandidate: async (_sources, _busy, skipped) => {
      const candidate = [job(1), job(2), job(3)].find(value => !skipped.includes(value.id));
      return candidate ? { source: 'design', id: candidate.id } : null;
    },
  });
  scheduler.register('design', {
    claim: async filters => {
      const candidate = [job(1), job(2), job(3)].find(value => eligible(value, filters))!;
      claims.push(candidate.id);
      return candidate.id === 'job-3' ? candidate : null;
    },
    run: async value => { started.push(value.id); await held.promise; },
  });
  await scheduler.pump();
  expect(claims).toEqual(['job-1', 'job-2', 'job-3']);
  expect(started).toEqual(['job-3']);
  await scheduler.unregister('design');
  held.resolve();
  await scheduler.drain('design');
});

it('coalesces matching pool releases without polling every quota probe or waiting for the next periodic scan', async () => {
  vi.useFakeTimers();
  const held = gate();
  let available = false;
  let scans = 0;
  const scheduler = createCourseWorkerScheduler({
    limit: 1, pollMs: 1_500,
    nextCandidate: async (_names, _busy, _skipped, onBlocked) => {
      scans++;
      if (available) return { source: 'design', id: 'job-1', resource: 'llm' };
      onBlocked('llm');
      return null;
    },
  });
  try {
    scheduler.register('design', { claim: async () => job(1), run: () => held.promise });
    await scheduler.pump();
    scheduler.resourceAvailable('tts');
    await vi.advanceTimersByTimeAsync(100);
    expect(scans).toBe(1);
    available = true;
    for (let i = 0; i < 50; i++) scheduler.resourceAvailable('llm');
    await vi.advanceTimersByTimeAsync(100);
    expect(scans).toBe(2);
    expect(scheduler.snapshot().courses).toEqual(['course-1']);
    scheduler.resourceAvailable('llm');
    await vi.advanceTimersByTimeAsync(100);
    expect(scans).toBe(2);
  } finally {
    await scheduler.unregister('design');
    held.resolve();
    await scheduler.drain('design');
    vi.useRealTimers();
  }
});
