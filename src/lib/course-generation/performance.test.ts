import { describe, expect, it, vi } from 'vitest';
import { markGenerationMilestone, measureGenerationPhase, recordGenerationTiming, runWithGenerationPerformance,
  type GenerationPerformanceSnapshot } from './performance';

describe('course performance evidence', () => {
  it('separates wall time, queue time and concurrent service totals without claiming completion', async () => {
    const saved: GenerationPerformanceSnapshot[] = [];
    let time = 100;
    await runWithGenerationPerformance(async () => {
      recordGenerationTiming('resource-queue', 30);
      recordGenerationTiming('model', 70); recordGenerationTiming('model', 80);
      time = 120; markGenerationMilestone('first-resource');
      time = 160; markGenerationMilestone('first-resource');
    }, { executionId: 'execution-a', queuedAt: 40, now: () => time, onSnapshot: async value => { saved.push(value); } });
    expect(saved.at(-1)).toMatchObject({ executionId: 'execution-a', courseQueueMs: 60, wallMs: 60, settled: true,
      phases: { model: { count: 2, totalMs: 150, maxMs: 80 }, 'resource-queue': { count: 1, totalMs: 30 } },
      milestones: { 'first-resource': 120 } });
    expect(saved.at(-1)?.milestones).not.toHaveProperty('all-complete');
  });

  it('retains failure timing and the primary error when diagnostic storage fails', async () => {
    const failures: unknown[] = [];
    const error = new Error('actual page failure');
    let final: GenerationPerformanceSnapshot | undefined;
    await expect(runWithGenerationPerformance(() => measureGenerationPhase('compile', () => { throw error; }), {
      executionId: 'execution-b', queuedAt: 0, onSnapshot: async value => { final = value; throw new Error('telemetry unavailable'); },
      onWriteError: failure => { failures.push(failure); },
    })).rejects.toBe(error);
    expect(final).toMatchObject({ settled: true, phases: { compile: { count: 1 } } });
    expect(failures).toHaveLength(2);
  });
  it('does not block generation or its original failure on a hung diagnostic write', async () => {
    vi.useFakeTimers();
    try {
      const error = new Error('real source failure');
      let started = false;
      const result = runWithGenerationPerformance(async () => { started = true; throw error; }, {
        executionId: 'execution-c', queuedAt: 0, onSnapshot: () => new Promise(() => {}),
      });
      const assertion = expect(result).rejects.toBe(error);
      expect(started).toBe(true);
      await vi.advanceTimersByTimeAsync(2_500);
      await assertion;
    } finally { vi.useRealTimers(); }
  });
});
