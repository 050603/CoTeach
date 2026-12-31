import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from "vitest";
import { runWithGenerationExecution } from './execution-context';
import {
  createFifoConcurrencyLimiter,
  estimateCourseGenerationTokens,
  isCourseGenerationLlmContext,
  reportCourseGenerationTokenUsage,
  runWithCourseGenerationLlmContext,
  runWithCourseGenerationLlmCallContext,
} from "./llm-concurrency";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("course-generation LLM concurrency", () => {
  it("isolates parallel page attribution and preserves request identity across attempts", async () => {
    const onCallUsage = vi.fn();
    const gate = deferred();
    await runWithCourseGenerationLlmContext(async () => {
      const first = runWithCourseGenerationLlmCallContext(async () => {
        await gate.promise;
        await reportCourseGenerationTokenUsage(10);
        await runWithCourseGenerationLlmCallContext(() => reportCourseGenerationTokenUsage(20), {
          callId: "a-retry", attempt: 2, transportRetry: true,
        });
      }, { requestFingerprint: "request-a", pageId: "page-a", sectionId: "section-a", purpose: "first-authoring",
        callId: "a", attempt: 1 });
      const second = runWithCourseGenerationLlmCallContext(async () => {
        await reportCourseGenerationTokenUsage(30);
        gate.resolve();
      }, { requestFingerprint: "request-b", pageId: "page-b", purpose: "planning", callId: "b" });
      await Promise.all([first, second]);
      await reportCourseGenerationTokenUsage(1);
    }, { onCallUsage });
    const usages = onCallUsage.mock.calls.map(([usage]) => usage);
    expect(usages.find((usage) => usage.callId === "a-retry")).toMatchObject({ requestFingerprint: "request-a",
      pageId: "page-a", sectionId: "section-a", purpose: "first-authoring", attempt: 2, transportRetry: true });
    expect(usages.find((usage) => usage.callId === "b")).toMatchObject({ requestFingerprint: "request-b", pageId: "page-b", purpose: "planning" });
    expect(usages.find((usage) => usage.callId === "b")).not.toHaveProperty("sectionId");
    expect(usages.at(-1)).not.toHaveProperty("requestFingerprint");
  });
  it("never runs more callbacks than the configured limit and releases slots after errors", async () => {
    const limiter = createFifoConcurrencyLimiter(3);
    const gates = Array.from({ length: 6 }, () => deferred());
    let active = 0;
    let maxActive = 0;

    const tasks = gates.map((gate, index) => limiter.run(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await gate.promise;
      active -= 1;
      if (index === 1) throw new Error("expected failure");
      return index;
    }));

    await Promise.resolve();
    expect(maxActive).toBe(3);
    gates[0]!.resolve();
    gates[1]!.resolve();
    gates[2]!.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(maxActive).toBe(3);
    gates.slice(3).forEach((gate) => gate.resolve());

    const results = await Promise.allSettled(tasks);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(5);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(limiter.snapshot()).toEqual({ active: 0, queued: 0, limit: 3 });
  });

  it("marks only nested background work as course generation", async () => {
    expect(isCourseGenerationLlmContext()).toBe(false);
    await runWithCourseGenerationLlmContext(async () => {
      expect(isCourseGenerationLlmContext()).toBe(true);
      await Promise.resolve();
      expect(isCourseGenerationLlmContext()).toBe(true);
    });
    expect(isCourseGenerationLlmContext()).toBe(false);
  });

  it("reports provider usage and falls back to a lightweight character estimate", async () => {
    const totals: number[] = [];
    const sources: string[] = [];
    await runWithCourseGenerationLlmContext(async () => {
      await reportCourseGenerationTokenUsage(1_240, 10_000);
      await reportCourseGenerationTokenUsage(undefined, 250);
    }, { onTokenUsage: (total, source) => {
      totals.push(total);
      sources.push(source);
    } });

    expect(totals).toEqual([1_240, 100]);
    expect(sources).toEqual(["provider", "estimated"]);
    expect(estimateCourseGenerationTokens(0)).toBe(0);
  });

  it("records input/output and cache/reasoning subsets without counting them twice", async () => {
    const onCallUsage = vi.fn();
    const onTokenUsage = vi.fn();
    await runWithCourseGenerationLlmContext(() => runWithCourseGenerationLlmCallContext(async () => {
      await reportCourseGenerationTokenUsage(700, 100_000, {
        inputTokens: 500, outputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 20, reasoningTokens: 70,
      });
      await reportCourseGenerationTokenUsage(undefined, 100_000, {
        inputTokens: 500, outputTokens: 200, reasoningTokens: 70, outcome: "failed",
      });
    }, { callId: "page-call", source: "slide-content", attempt: 2, transportRetry: true,
      requestFingerprint: "same-authoring", pageId: "page-1", sectionId: "section-1", purpose: "geometry-repair" }), {
      onCallUsage, onTokenUsage,
    });
    expect(onTokenUsage.mock.calls.map(([tokens]) => tokens)).toEqual([700, 700]);
    expect(onCallUsage).toHaveBeenCalledWith(expect.objectContaining({
      callId: "page-call", source: "slide-content", attempt: 2, transportRetry: true,
      requestFingerprint: "same-authoring", pageId: "page-1", sectionId: "section-1", purpose: "geometry-repair",
      totalTokens: 700, inputTokens: 500, outputTokens: 200, cacheReadTokens: 300,
      cacheWriteTokens: 20, reasoningTokens: 70, usageSource: "provider", outcome: "response",
    }));
    expect(onCallUsage.mock.calls[1]![0].outcome).toBe("failed");
  });

  it("preserves zero-token refusals in the call ledger and marks estimates honestly", async () => {
    const onCallUsage = vi.fn();
    const onTokenUsage = vi.fn();
    await runWithCourseGenerationLlmContext(async () => {
      await reportCourseGenerationTokenUsage(0, 500, {
        source: "knowledge-structure", outcome: "failed", inputTokens: 0, outputTokens: 0, usageSource: "estimated",
      });
      await reportCourseGenerationTokenUsage(undefined, 500, {
        inputCharacters: 250, outputCharacters: 125, reasoningCharacters: 125,
      });
    }, { onCallUsage, onTokenUsage });
    expect(onCallUsage.mock.calls[0]![0]).toMatchObject({ totalTokens: 0, usageSource: "estimated", outcome: "failed" });
    expect(onCallUsage.mock.calls[1]![0]).toMatchObject({
      totalTokens: 200, inputTokens: 100, outputTokens: 100, reasoningTokens: 50, usageSource: "estimated",
    });
    expect(onTokenUsage).toHaveBeenCalledExactlyOnceWith(200, "estimated");
  });

  it("keeps aggregate accounting on ledger failure and makes storage failures terminal", async () => {
    const onTokenUsage = vi.fn();
    const cause = Object.assign(new Error("database unavailable"), { statusCode: 503 });
    await expect(runWithCourseGenerationLlmContext(() => reportCourseGenerationTokenUsage(100), {
      onCallUsage: () => { throw cause; }, onTokenUsage,
    })).rejects.toMatchObject({
      code: "COURSE_TOKEN_USAGE_PERSISTENCE_FAILED", isRetryable: false, cause,
    });
    expect(onTokenUsage).toHaveBeenCalledExactlyOnceWith(100, "provider");
  });
});

it('gives queued courses a fair share while allowing an idle course to borrow every slot', async () => {
  const limiter = createFifoConcurrencyLimiter(2, true);
  const gates = Array.from({ length: 5 }, () => deferred());
  const order: string[] = [];
  const submit = (index: number, key: string) => limiter.run(async () => {
    order.push(`${key}-${index}`); await gates[index]!.promise;
  }, { key });
  const tasks = [submit(0, 'a'), submit(1, 'a'), submit(2, 'a'), submit(3, 'b'), submit(4, 'c')];
  await Promise.resolve(); expect(order).toEqual(['a-0', 'a-1']);
  gates[0]!.resolve(); await vi.waitFor(() => expect(order).toContain('b-3'));
  gates[1]!.resolve(); await vi.waitFor(() => expect(order).toContain('c-4'));
  expect(order).not.toContain('a-2');
  gates[3]!.resolve(); gates[4]!.resolve(); await vi.waitFor(() => expect(order).toContain('a-2'));
  gates[2]!.resolve(); await Promise.all(tasks);
  expect(limiter.snapshot()).toEqual({ active: 0, queued: 0, limit: 2 });
});

it.each([1, 2])('rotates ticketed teachers across multiple courses with %i available slots', async limit => {
  const limiter = createFifoConcurrencyLimiter(0, true);
  const started: string[] = [];
  const enqueue = (teacher: string, ticket: number, index: number, pagePriority = 2) => runWithGenerationExecution({
    jobId: `job-${ticket}`, executionId: `execution-${ticket}`, courseId: `course-${ticket}`, queueTicketId: ticket, pagePriority,
  }, () => limiter.run(async () => {
    expect(limiter.activeForTicket(ticket)).toBeGreaterThan(0);
    started.push(`${teacher}-${ticket}-${index}`);
  }, { key: teacher }));
  const tasks = [
    ...Array.from({ length: 5 }, (_, index) => enqueue('a', 2, index)),
    ...Array.from({ length: 5 }, (_, index) => enqueue('a', 1, index, index === 4 ? 0 : 2)),
    enqueue('c', 4, 0), enqueue('b', 3, 0),
  ];
  limiter.setLimit(limit);
  await Promise.all(tasks);
  expect(started.slice(0, 3)).toEqual(['a-1-4', 'b-3-0', 'c-4-0']);
  expect(started.slice(3)).toEqual(['a-1-0', 'a-1-1', 'a-1-2', 'a-1-3', 'a-2-0', 'a-2-1', 'a-2-2', 'a-2-3', 'a-2-4']);
  expect(limiter.snapshot()).toMatchObject({ active: 0, queued: 0 });
  expect([1, 2, 3, 4].map(limiter.activeForTicket)).toEqual([0, 0, 0, 0]);
});

it('remembers a teacher’s previous turn while they prepare the next page and another teacher is waiting', async () => {
  const limiter = createFifoConcurrencyLimiter(1, true);
  const started: string[] = [];
  const generate = async (teacher: string, ticket: number, pages: number) => {
    for (let page = 1; page <= pages; page++) {
      await runWithGenerationExecution({ jobId: teacher, executionId: teacher, courseId: teacher, queueTicketId: ticket },
        () => limiter.run(async () => { started.push(teacher + page); await setImmediate(); }, { key: teacher }));
      // The next page only becomes runnable after the previous slot was returned.
      await Promise.resolve();
    }
  };
  await Promise.all([generate('a', 1, 6), generate('b', 2, 6), generate('c', 3, 1)]);
  expect(started.slice(0, 5)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2']);
  expect(started).toHaveLength(13);
  limiter.setLimit(0);
  const next = [generate('c', 5, 1), generate('b', 4, 1)];
  limiter.setLimit(1);
  await Promise.all(next);
  expect(started.slice(-2)).toEqual(['b1', 'c1']);
});

it('removes an aborted queued request without spending a provider slot', async () => {
  const limiter = createFifoConcurrencyLimiter(1, true); const hold = deferred();
  const controller = new AbortController(); const provider = vi.fn(async () => {});
  const active = limiter.run(() => hold.promise, { key: 'a' });
  const waiting = limiter.run(provider, { key: 'b', signal: controller.signal });
  controller.abort(new Error('cancel queued course'));
  await expect(waiting).rejects.toThrow('cancel queued course');
  hold.resolve(); await active; expect(provider).not.toHaveBeenCalled();
});

it('retains each queued teacher execution context when another course releases the slot', async () => {
  const limiter = createFifoConcurrencyLimiter(1, true);
  const identity = new AsyncLocalStorage<string>(); const hold = deferred();
  const calls: string[] = [];
  const first = identity.run('course-a', () => limiter.run(async () => { calls.push(identity.getStore()!); await hold.promise; }, { key: 'a' }));
  const second = identity.run('course-b', () => limiter.run(async () => { calls.push(identity.getStore()!); }, { key: 'b' }));
  hold.resolve(); await Promise.all([first, second]); expect(calls).toEqual(['course-a', 'course-b']);
});

it('changes limits without cancelling in-flight work and can pause new dispatch', async () => {
  const limiter=createFifoConcurrencyLimiter(2,true); const gates=Array.from({length:4},()=>deferred()); const started:number[]=[];
  const work=gates.map((gate,i)=>limiter.run(async()=>{started.push(i);await gate.promise;}));
  await Promise.resolve();limiter.setLimit(0);gates[0]!.resolve();gates[1]!.resolve();
  for(let i=0;i<8;i++)await Promise.resolve();expect(started).toEqual([0,1]);
  limiter.setLimit(1);await Promise.resolve();expect(started).toEqual([0,1,2]);
  limiter.setLimit(2);await Promise.resolve();expect(started).toEqual([0,1,2,3]);
  gates.forEach(gate=>gate.resolve());await Promise.all(work);
});

it('records queue and service timings independently of usage tokens',async()=>{
  const {markCourseGenerationLlmStarted}=await import('./llm-concurrency');const onCallUsage=vi.fn();
  await runWithCourseGenerationLlmContext(()=>runWithCourseGenerationLlmCallContext(async()=>{
    markCourseGenerationLlmStarted(1000,800);await reportCourseGenerationTokenUsage(50,0,{durationMs:125.5,firstOutputMs:20});
  },{callId:'timing',queuedAt:200}),{onCallUsage});
  expect(onCallUsage).toHaveBeenCalledWith(expect.objectContaining({queuedAt:200,startedAt:1000,queueMs:800,durationMs:125.5,firstOutputMs:20,totalTokens:50}));
});

it('keeps a core lane available when long animations are queued ahead of narration or assessment', async () => {
  const limiter = createFifoConcurrencyLimiter(4, true, 1), held = deferred();
  const started: string[] = [];
  const animations = Array.from({ length: 5 }, (_, index) => limiter.run(async () => {
    started.push(`animation-${index}`); await held.promise;
  }, { key: 'teacher-animation', llmClass: 'animation' }));
  await Promise.resolve(); expect(started).toHaveLength(3);
  const core = limiter.run(async () => { started.push('assessment'); await held.promise; }, { key: 'teacher-core', llmClass: 'core' });
  await Promise.resolve();
  expect(started).toEqual(['animation-0', 'animation-1', 'animation-2', 'assessment']);
  expect(limiter.prioritySnapshot()).toEqual({ coreReserved: 1, effectiveCoreReserved: 1,
    activeCore: 1, activeAnimation: 3, queuedCore: 0, queuedAnimation: 2 });
  held.resolve(); await Promise.all([...animations, core]);
  expect(limiter.snapshot()).toEqual({ active: 0, queued: 0, limit: 4 });
});

it('changes core protection and total capacity atomically while allowing in-flight animations to drain', async () => {
  const limiter = createFifoConcurrencyLimiter(4, true), gates = Array.from({ length: 5 }, deferred);
  const started: number[] = [];
  const animations = gates.map((gate, index) => limiter.run(async () => { started.push(index); await gate.promise; }, { llmClass: 'animation' }));
  await Promise.resolve(); expect(started).toHaveLength(4);
  limiter.setLimit(2, 1);
  const core = limiter.run(async () => { started.push(9); }, { llmClass: 'core' });
  expect(limiter.prioritySnapshot()).toMatchObject({ activeAnimation: 4, effectiveCoreReserved: 1 });
  gates[0]!.resolve(); gates[1]!.resolve();
  await vi.waitFor(() => expect(limiter.snapshot().active).toBe(2)); expect(started).toEqual([0, 1, 2, 3]);
  gates[2]!.resolve(); await vi.waitFor(() => expect(started).toContain(9));
  expect(started).not.toContain(4);
  gates[3]!.resolve(); await vi.waitFor(() => expect(started).toContain(4));
  gates[4]!.resolve(); await Promise.all([...animations, core]);
});

it('can disable protection and safely run an animation at single-slot capacity', async () => {
  const limiter = createFifoConcurrencyLimiter(2, true, 1), held = deferred(), started: number[] = [];
  const tasks = [0, 1].map(index => limiter.run(async () => { started.push(index); await held.promise; }, { llmClass: 'animation' }));
  await Promise.resolve(); expect(started).toEqual([0]);
  limiter.setCoreReserved(0); await Promise.resolve(); expect(started).toEqual([0, 1]);
  held.resolve(); await Promise.all(tasks);
  limiter.setLimit(1, 1); expect(limiter.prioritySnapshot().effectiveCoreReserved).toBe(0);
  await expect(limiter.run(async () => 'animation finished', { llmClass: 'animation' })).resolves.toBe('animation finished');
});
