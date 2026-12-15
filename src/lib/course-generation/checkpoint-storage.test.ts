import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  guardedWrite: vi.fn(),
  lockJob: vi.fn(),
  findJob: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  findCheckpoints: vi.fn(),
  queryCheckpoints: vi.fn(),
  findCheckpoint: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  prisma: {
    $transaction: mocks.transaction,
    $executeRaw: mocks.guardedWrite,
    $queryRaw: mocks.queryCheckpoints,
    generationCheckpoint: { upsert: mocks.upsert, deleteMany: mocks.deleteMany, findMany: mocks.findCheckpoints, findUnique: mocks.findCheckpoint },
  },
}));

import { loadGenerationCheckpoints, loadGenerationCheckpoint, resetGenerationCheckpoints, saveGenerationCheckpoint, saveSourceNarrationBaselineCheckpoint } from "./checkpoint-storage";
import { SOURCE_NARRATION_BASELINE_STEP } from './source-content-acceptance';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation((operation) => operation({
    $queryRaw: mocks.lockJob,
    generationJob: { findUnique: mocks.findJob },
    generationCheckpoint: { upsert: mocks.upsert },
  }));
  mocks.findJob.mockResolvedValue({
    status: "RUNNING",
    trace: { state: { executionId: "execution-current" } },
  });
});

describe("generation checkpoint execution ownership", () => {
  it('requests PostgreSQL metadata projection without materializing full model documents in the worker', async () => {
    const response = { schemaVersion: 1, pageKey: 'page', stage: 'content', complete: true,
      deferredResponseStep: 'authoring-response:page:content:hash', deferredPublishedPrompt: true };
    const auxiliary = { key: 'freeform-outlines', attemptsStarted: 1, deferredResponseStep: 'aux-authoring:freeform-outlines' };
    const compiled = { pageKey: 'page', payload: { content: { elements: [] } } };
    mocks.queryCheckpoints.mockResolvedValue([
      { step: response.deferredResponseStep, state: response },
      { step: auxiliary.deferredResponseStep, state: auxiliary },
      { step: 'stage:page:content', state: compiled },
    ]);
    const saved = await loadGenerationCheckpoints('job-metadata', { responseMode: 'metadata' });
    expect(saved.authoringResponses).toEqual([response]);
    expect(saved.auxiliaryAuthoringStates).toEqual([auxiliary]);
    expect(saved.stages).toEqual([compiled]);
    expect(mocks.findCheckpoints).not.toHaveBeenCalled();
    const [sql, jobId] = mocks.queryCheckpoints.mock.calls[0];
    expect(sql.join('')).toContain("state - 'text' - 'system' - 'prompt'");
    expect(sql.join('')).toContain("state - 'rawResponse'");
    expect(jobId).toBe('job-metadata');
  });

  it('reads one original row only when requested and preserves request-only projection', async () => {
    const original = { text: 'complete original document', complete: true, source: 'scene-content' };
    mocks.findCheckpoint.mockResolvedValue({ state: original });
    expect(await loadGenerationCheckpoint('job', 'authoring-response:page:content:hash')).toEqual(original);
    expect(mocks.findCheckpoint).toHaveBeenCalledWith({
      where: { jobId_step: { jobId: 'job', step: 'authoring-response:page:content:hash' } }, select: { state: true },
    });
    mocks.queryCheckpoints.mockResolvedValue([{ state: { system: 'original system', prompt: 'original prompt' } }]);
    expect(await loadGenerationCheckpoint('job', 'original-step', { requestOnly: true }))
      .toEqual({ system: 'original system', prompt: 'original prompt' });
    expect(mocks.queryCheckpoints.mock.calls[0][0].join('')).toContain("state - 'text' - 'rawResponse'");
    expect(mocks.findCheckpoint).toHaveBeenCalledOnce();
  });

  it('does not read any model document for a request cancelled while waiting', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(loadGenerationCheckpoint('job', 'large-response', { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.findCheckpoint).not.toHaveBeenCalled();
    expect(mocks.queryCheckpoints).not.toHaveBeenCalled();
  });

  it('restores the concept map independently from completed pages and course finalization', async () => {
    const map = { schemaVersion: 1, sourceFingerprint: 'concept-source', attempts: 1, complete: true };
    mocks.findCheckpoints.mockResolvedValue([
      { step: 'course-design:mind-map', state: map },
      { step: 'page:page-1', state: { pageKey: 'page-1' } },
    ]);
    const saved = await loadGenerationCheckpoints('job-1');
    expect(saved.courseMindMap).toEqual(map);
    expect(saved.pages).toEqual([{ pageKey: 'page-1' }]);
  });
  it('loads raw authoring acceptance separately from compiled stages for precise failed-stage recovery', async () => {
    const receipt = { schemaVersion: 1, pageKey: 'page', stage: 'content', accepted: true, inputFingerprint: 'raw-input' };
    const compiled = { schemaVersion: 1, pageKey: 'page', stage: 'content', inputFingerprint: 'compiled-input', payload: {} };
    mocks.findCheckpoints.mockResolvedValue([
      { step: 'authoring-acceptance:page:content', state: receipt },
      { step: 'stage:page:content', state: compiled },
      { step: 'authoring-history:v1:authoring-acceptance:old:content', state: { accepted: true } },
    ]);
    const saved = await loadGenerationCheckpoints('job-1');
    expect(saved.authoringAcceptances).toEqual([receipt]);
    expect(saved.stages).toEqual([compiled]);
  });
  it('groups archived stages once, retaining summary order, stage order and exact version identity', async () => {
    mocks.findCheckpoints.mockResolvedValue([
      { step: 'authoring-history:v11:stage:first', state: 1 },
      { step: 'authoring-history:v1:usage-summary', state: { request: 'a' } },
      { step: 'authoring-history:v11:usage-summary', state: { request: 'b' } },
      { step: 'authoring-history:v11:stage:second', state: 2 },
      { step: 'authoring-history:v2:stage:no-summary', state: 3 },
    ]);
    const saved = await loadGenerationCheckpoints('job');
    expect(saved.authoringHistory).toEqual([{ request: 'a', stages: [] }, { request: 'b', stages: [1, 2] }]);
  });

  it('loads spoken raw responses, attempts and compiled receipts for local recovery', async () => {
    const spoken = [
      { step: 'design-authoring:spoken-section:1', state: { rawResponse: 'first draft', complete: true } },
      { step: 'course-design-attempt:spoken-section:1', state: { attemptsStarted: 1 } },
      { step: 'course-design:spoken-section:1', state: { status: 'validated' } },
    ];
    mocks.findCheckpoints.mockResolvedValue([...spoken, { step: 'course-design:local-blueprint-replay:one', state: {} }]);
    expect((await loadGenerationCheckpoints('job-1')).spokenSections).toEqual(spoken);
    expect(mocks.findCheckpoints).toHaveBeenCalledWith({ where: { jobId: 'job-1' }, select: { step: true, state: true } });
  });
  it.each([undefined, 'execution-current'])('saves synthesis and routed media origins atomically with finalization (%s)', async (executionId) => {
    await saveGenerationCheckpoint('job-1', 'course-finalization', {
      generated: { id: 'synthesis-classroom' },
      split: { studentClassroomId: 'student-classroom', teacherClassroomId: 'teacher-classroom' },
    }, { executionId });
    expect(mocks.lockJob).toHaveBeenCalledOnce();
    expect(mocks.upsert.mock.calls.slice(0, 3).map(([args]) => args.create)).toEqual([
      { jobId: 'job-1', step: 'classroom-media-origin:synthesis-classroom', state: { classroomId: 'synthesis-classroom' } },
      { jobId: 'job-1', step: 'classroom-media-origin:student-classroom', state: { classroomId: 'student-classroom' } },
      { jobId: 'job-1', step: 'classroom-media-origin:teacher-classroom', state: { classroomId: 'teacher-classroom' } },
    ]);
    expect(mocks.upsert.mock.calls.at(-1)?.[0].create.step).toBe('course-finalization');
  });

  it('does not grant media ownership from a finalization whose execution lease was lost', async () => {
    await expect(saveGenerationCheckpoint('job-1', 'course-finalization', {
      generated: { id: 'expired-classroom' },
    }, { executionId: 'execution-expired' })).rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('creates the immutable original once and returns it when a later recovery races to save another draft', async () => {
    let stored: unknown;
    mocks.upsert.mockImplementation(async (input) => {
      if (!stored) stored = input.create.state;
      return { state: stored };
    });
    const original = { original: '正确案例和因果解释' };
    expect(await saveSourceNarrationBaselineCheckpoint('job-1', original, { executionId: 'execution-current' }))
      .toEqual(original);
    expect(await saveSourceNarrationBaselineCheckpoint('job-1', { original: '后来缩写的稿子' },
      { executionId: 'execution-current' })).toEqual(original);
    await saveGenerationCheckpoint('job-1', SOURCE_NARRATION_BASELINE_STEP, { original: 'generic writer cannot replace it' });
    expect(stored).toEqual(original);
    for (const [input] of mocks.upsert.mock.calls) {
      expect(input).toMatchObject({ where: { jobId_step: { jobId: 'job-1', step: SOURCE_NARRATION_BASELINE_STEP } }, update: {} });
    }
  });

  it('does not create or change the original baseline after the execution lease is lost', async () => {
    await expect(saveSourceNarrationBaselineCheckpoint('job-1', { original: 'saved' },
      { executionId: 'execution-expired' })).rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("retains paid responses, spent requests, usage and trusted media when projections are reset", async () => {
    await resetGenerationCheckpoints('job-1');
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { jobId: 'job-1', NOT: [
        'classroom-media-origin:', 'model-usage:', 'performance:v1:', 'provider-quota:', 'authoring-history:', 'recovery-call:', 'source-diagram-repair:', 'source-widget-repair:', 'animation-resource-repair:', 'adaptive-resource:', 'authoring-response:',
        'aux-authoring:', 'stage-attempt:', 'native-render-repair:', 'course-design:', 'course-design-attempt:', 'design-authoring:', 'teaching-blueprint',
      ].map((prefix) => ({ step: { startsWith: prefix } })) },
    });
  });

  it("persists a checkpoint while the execution lease is still owned", async () => {
    mocks.guardedWrite.mockResolvedValue(1);
    await saveGenerationCheckpoint("job-1", "page:one", { ready: true }, {
      executionId: "execution-current",
    });

    const [sql, ...params] = mocks.guardedWrite.mock.calls[0]!;
    expect(sql.join('?')).toContain("status = 'RUNNING'");
    expect(sql.join('?')).toContain("trace#>>'{state,executionId}' = ? FOR SHARE");
    expect(params).toEqual(['job-1', 'execution-current', 'page:one', '{"ready":true}']);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects a checkpoint from an expired execution", async () => {
    mocks.guardedWrite.mockResolvedValue(0);
    await expect(saveGenerationCheckpoint("job-1", "page:one", { stale: true }, {
      executionId: "execution-expired",
    })).rejects.toThrow("GENERATION_JOB_EXECUTION_LOST");

    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("rejects a checkpoint after cancellation changed the job status", async () => {
    mocks.guardedWrite.mockResolvedValue(0);
    await expect(saveGenerationCheckpoint("job-1", "page:one", { stale: true }, {
      executionId: "execution-current",
    })).rejects.toThrow("GENERATION_JOB_EXECUTION_LOST");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});
