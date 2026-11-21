import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AICallFn } from '@/lib/openmaic/generation/pipeline-types';
import type { CourseGenerationAiCallContext } from '@/lib/openmaic/server/course-generation-ai-call';
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';
import type { Scene } from '@/lib/openmaic/types/stage';

const mocks = vi.hoisted(() => ({ states: new Map<string, unknown>(), job: {} as Record<string, unknown>,
  events: [] as string[], failWrite: '' }));
vi.mock('@/lib/db/transaction-retry', () => ({ runMutationTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
  $queryRaw: async () => [], generationJob: { findUnique: async () => mocks.job },
  generationCheckpoint: {
    findUnique: async ({ where }: { where: { jobId_step: { step: string } } }) => {
      const state = mocks.states.get(where.jobId_step.step); return state ? { state } : null;
    },
    upsert: async ({ where, create }: { where: { jobId_step: { step: string } }; create: { state: { status: string } } }) => {
      mocks.events.push(create.state.status);
      if (mocks.failWrite === create.state.status) throw new Error('database save failed');
      mocks.states.set(where.jobId_step.step, structuredClone(create.state));
    },
  },
}) }));
vi.mock('@/lib/openmaic/server/course-generation-ai-call', () => ({ withCourseGenerationAiCallContext:
  (call: AICallFn & { withExecutionContext: (context: unknown) => AICallFn }, context: unknown) => call.withExecutionContext(context) }));

import { durableReviewSectionCall, REVIEW_AUTHORING_LEDGER_VERSION, type ReviewAuthoringIdentity } from './authoring-ledger';
import { reviewCourseSection } from './semantic-review';

const identity: ReviewAuthoringIdentity = { jobId: 'review-job', courseId: 'course', version: 7,
  runId: 'run-one', signature: 'source-signature', sourceContext: '教师确认的完整原文。', reviewModelString: 'saved:model',
  reviewPolicyVersion: 'semantic-review-current', classroomId: 'classroom' };
function restoreOwner(next = identity) {
  mocks.job = { id: next.jobId, targetType: 'CLASSROOM_TEMPLATE', targetId: next.courseId, jobType: 'COURSE_QUALITY_REVIEW',
    status: 'RUNNING', trace: { state: { version: next.version } }, request: { ...next, authoringLedgerVersion: REVIEW_AUTHORING_LEDGER_VERSION } };
}
function adapter(options: { response?: string; complete?: boolean; failProvider?: boolean; beforeSlot?: () => Promise<void>; afterStarted?: () => void } = {}) {
  const provider = vi.fn();
  const call = Object.assign(vi.fn(), { withExecutionContext: (context: CourseGenerationAiCallContext) => async () => {
    await options.beforeSlot?.();
    await context.onAttemptStarting!({ attempt: 1, totalAttempt: 1, queuedAt: 0, slotAcquiredAt: 0, queueMs: 0 });
    mocks.events.push('provider'); provider(); options.afterStarted?.();
    if (options.failProvider) throw new Error('network timeout');
    await context.onResponse!({ source: 'course-quality-review', system: '', prompt: '', text: options.response ?? '{"issues":[]}', complete: options.complete ?? true });
    return options.response ?? '{"issues":[]}';
  } });
  return { provider, call: call as AICallFn & { withExecutionContext: unknown } };
}
function actualReview(call: AICallFn) {
  const course = createPblTemplateCourse('course');
  const scenes = [{ id: 'page', title: '比较条件', type: 'slide', content: { type: 'slide', canvas: { elements: [] } }, actions: [] }] as unknown as Scene[];
  return reviewCourseSection({ course, scenes, outlines: [], sourceContext: identity.sourceContext, includeKnowledgeGraph: true }, call);
}
function wrapped(call: AICallFn, next = identity, assertCurrentSource = async () => {}) {
  return durableReviewSectionCall({ identity: next, sectionId: 'section-one', aiCall: call, assertCurrentSource });
}
beforeEach(() => { mocks.states.clear(); mocks.events.length = 0; mocks.failWrite = ''; restoreOwner(); });

describe('semantic review durable authoring ledger with the real parser', () => {
  it('saves the raw response before the real report parser accepts its result', async () => {
    const { call, provider } = adapter();
    expect(await actualReview(wrapped(call))).toEqual([]);
    expect(mocks.events).toEqual(['started', 'provider', 'response']);
    expect([...mocks.states.values()][0]).toMatchObject({ runId: identity.runId, sectionId: 'section-one', complete: true, text: '{"issues":[]}' });
    expect(provider).toHaveBeenCalledOnce();
  });

  it('saves a response arriving during shutdown and replays it under the next owner without another charge', async () => {
    const controller = new AbortController();
    const first = adapter({ afterStarted: () => controller.abort() });
    await actualReview(durableReviewSectionCall({ identity, sectionId: 'section-one', aiCall: first.call,
      assertCurrentSource: async () => {}, signal: controller.signal }));
    expect(mocks.events).toEqual(['started', 'provider', 'response']);
    const next = { ...identity, version: identity.version + 1 }; restoreOwner(next);
    const replay = adapter();
    expect(await actualReview(wrapped(replay.call, next))).toEqual([]);
    expect(replay.provider).not.toHaveBeenCalled();
  });

  it('reuses a complete response after restart under a new current owner version', async () => {
    const first = adapter(); await actualReview(wrapped(first.call));
    const next = { ...identity, version: 8 }; restoreOwner(next);
    const second = adapter(); expect(await actualReview(wrapped(second.call, next))).toEqual([]);
    expect(second.provider).not.toHaveBeenCalled(); expect(mocks.states.size).toBe(1);
  });

  it('retains malformed complete output before parsing and does not repurchase it on replay', async () => {
    const first = adapter({ response: '{"issues":"invalid report schema"}' });
    await expect(actualReview(wrapped(first.call))).rejects.toThrow('有效问题报告');
    expect([...mocks.states.values()][0]).toMatchObject({ complete: true, text: '{"issues":"invalid report schema"}' });
    const replay = adapter(); await expect(actualReview(wrapped(replay.call))).rejects.toThrow('有效问题报告');
    expect(replay.provider).not.toHaveBeenCalled();
  });

  it('refuses an unknown started request until explicit retry creates a new run', async () => {
    const first = adapter({ failProvider: true }); await expect(actualReview(wrapped(first.call))).rejects.toThrow('network timeout');
    const replay = adapter(); await expect(actualReview(wrapped(replay.call))).rejects.toMatchObject({ code: 'REVIEW_AUTHORING_RESULT_UNKNOWN' });
    expect(replay.provider).not.toHaveBeenCalled();
    const next = { ...identity, version: 8, runId: 'explicit-new-run' }; restoreOwner(next);
    expect(await actualReview(wrapped(replay.call, next))).toEqual([]);
    expect(replay.provider).toHaveBeenCalledOnce(); expect(mocks.states.size).toBe(2);
  });

  it.each(['started', 'response'])('does not parse or resend after %s persistence fails', async (status) => {
    mocks.failWrite = status; const first = adapter();
    await expect(actualReview(wrapped(first.call))).rejects.toThrow('database save failed');
    expect(first.provider).toHaveBeenCalledTimes(status === 'started' ? 0 : 1);
    if (status === 'response') {
      mocks.failWrite = ''; const replay = adapter();
      await expect(actualReview(wrapped(replay.call))).rejects.toMatchObject({ code: 'REVIEW_AUTHORING_RESULT_UNKNOWN' });
      expect(replay.provider).not.toHaveBeenCalled();
    }
  });

  it('never parses an incomplete raw response even when its text happens to be valid JSON', async () => {
    const first = adapter({ complete: false });
    await expect(actualReview(wrapped(first.call))).rejects.toMatchObject({ code: 'REVIEW_RESPONSE_PERSISTENCE_FAILED' });
    expect([...mocks.states.values()][0]).toMatchObject({ complete: false, text: '{"issues":[]}' });
    const replay = adapter(); await expect(actualReview(wrapped(replay.call))).rejects.toMatchObject({ code: 'REVIEW_AUTHORING_RESULT_UNKNOWN' });
    expect(replay.provider).not.toHaveBeenCalled();
  });

  it('cannot save a late result after the current run or owner changes', async () => {
    const first = adapter({ afterStarted: () => restoreOwner({ ...identity, version: 8, runId: 'new-owner' }) });
    await expect(actualReview(wrapped(first.call))).rejects.toMatchObject({ code: 'REVIEW_AUTHORING_OWNER_CHANGED' });
    expect([...mocks.states.values()][0]).toMatchObject({ status: 'started' });
    expect(mocks.job.request).toMatchObject({ runId: 'new-owner' });
  });

  it.each(['sourceContext', 'reviewModelString', 'signature', 'classroomId'])('rejects changed %s under an old owner before provider I/O', async field => {
    mocks.job.request = { ...(mocks.job.request as object), [field]: 'changed' };
    const first = adapter(); await expect(actualReview(wrapped(first.call))).rejects.toMatchObject({ code: 'REVIEW_AUTHORING_OWNER_CHANGED' });
    expect(first.provider).not.toHaveBeenCalled(); expect(mocks.states.size).toBe(0);
  });

  it('marks started at the actual provider slot, and rechecks sources after queueing', async () => {
    let release!: () => void; let changed = false;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const first = adapter({ beforeSlot: () => wait });
    const checkSource = async () => { if (changed) throw new Error('source changed in queue'); };
    const pending = actualReview(wrapped(first.call, identity, checkSource));
    await vi.waitFor(() => expect(first.call.withExecutionContext).toBeDefined());
    expect(mocks.states.size).toBe(0); changed = true; release();
    await expect(pending).rejects.toThrow('source changed in queue');
    expect(first.provider).not.toHaveBeenCalled(); expect(mocks.states.size).toBe(0);
  });
});
