import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
const mocks = vi.hoisted(() => ({ transaction: vi.fn(), upsert: vi.fn(), find: vi.fn(), provider: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { $transaction: mocks.transaction,
  generationCheckpoint: { findMany: mocks.find, upsert: mocks.upsert } } }));
vi.mock('@openmaic/lib/ai/llm', () => ({ callLLM: mocks.provider, callStreamingLLMText: vi.fn() }));
import { loadGenerationCheckpoints, saveGenerationCheckpoint } from './checkpoint-storage';
import { sceneStageAuthoringCheckpointCallbacks } from './job-runner';
import { fingerprintStageAuthoringInput, indexSceneStageAuthoringCheckpoints } from './authoring-checkpoints';
import { fingerprintSceneOutline, sceneStageRequestCheckpointKey, type SceneStageRequestIdentity } from './page-checkpoints';
import { createCourseGenerationAiCall, withCourseGenerationAiCallContext } from '../openmaic/server/course-generation-ai-call';

const outline: SceneOutline = { id: 'page', type: 'slide', title: '比较', description: '比较证据与表达', order: 0, keyPoints: [] };
const repair: SceneStageRequestIdentity = { kind: 'local-repair', parentInputFingerprint: 'first' };
let rows: Map<string, unknown>, executionId: string;
beforeEach(() => {
  vi.resetAllMocks(); rows = new Map(); executionId = 'worker';
  mocks.find.mockImplementation(async () => [...rows].map(([step, state]) => ({ step, state: structuredClone(state) })));
  mocks.upsert.mockImplementation(async ({ create, update }) => {
    const value = rows.has(create.step) ? update.state ?? rows.get(create.step) : create.state;
    rows.set(create.step, structuredClone(value)); return { step: create.step, state: value };
  });
  mocks.transaction.mockImplementation(async (operation) => operation({ $queryRaw: vi.fn(),
    generationJob: { findUnique: async () => ({ status: 'RUNNING', trace: { state: { executionId } } }) },
    generationCheckpoint: { upsert: mocks.upsert } }));
});
async function callbacks(worker = 'worker') {
  executionId = worker;
  const saved = await loadGenerationCheckpoints('job');
  return sceneStageAuthoringCheckpointCallbacks('job', worker, indexSceneStageAuthoringCheckpoints(saved));
}
type Callbacks = Awaited<ReturnType<typeof callbacks>>;
// Exercise the real provider budget and persistence callbacks. The provider
// transport is mocked; no paid model or course records are involved.
async function request(cb: Callbacks, inputFingerprint: string, identity?: SceneStageRequestIdentity) {
  const rawFingerprint = fingerprintStageAuthoringInput(outline, 'actions', inputFingerprint);
  const stored = await cb.loadStageAuthoringResponse!(outline, 'actions', 'model', rawFingerprint);
  if (stored !== null && stored !== undefined) return stored;
  const attemptsStarted = await cb.loadSceneStageAttemptCount!(outline, 'actions', 'model', inputFingerprint, undefined, identity);
  const call = withCourseGenerationAiCallContext(createCourseGenerationAiCall({ model: {} as LanguageModel,
    vision: false, source: 'scene-actions', requireResponsePersistence: true }), {
    attemptsStarted,
    onAttemptStarting: ({ totalAttempt }) => cb.onSceneStageAttempt!(outline, 'actions', totalAttempt, 'model', inputFingerprint, identity),
    onSettled: ({ totalAttempt, outcome }) => cb.onSceneStageAttemptSettled!(outline, 'actions', totalAttempt, outcome, 'model', inputFingerprint, identity),
    onResponse: (response) => cb.onStageAuthoringResponse!({ ...response, outline, stage: 'actions',
      modelFingerprint: 'model', inputFingerprint: rawFingerprint }),
  });
  return call('system', 'prompt');
}

describe('production stage authoring request persistence', () => {
  it('persists both raw drafts and budgets, then restores each after a restart without a provider call', async () => {
    mocks.provider.mockResolvedValueOnce({ text: 'exact first draft' }).mockResolvedValueOnce({ text: 'exact local patch' });
    const cb = await callbacks();
    expect(await request(cb, 'first')).toBe('exact first draft');
    expect(await cb.loadSceneStageAttemptCount!(outline, 'actions', 'model', 'repair', undefined, repair)).toBe(0);
    expect(await request(cb, 'repair', repair)).toBe('exact local patch');
    for (const fingerprint of ['first', 'repair']) await cb.onStageAuthoringValidated!({ outline, stage: 'actions',
      modelFingerprint: 'model', inputFingerprint: fingerprintStageAuthoringInput(outline, 'actions', fingerprint), accepted: true });
    const saved = await loadGenerationCheckpoints('job');
    expect(saved.authoringResponses).toHaveLength(2); expect(saved.stageAttempts).toHaveLength(2);
    expect(saved.authoringAcceptances).toHaveLength(2);
    mocks.provider.mockClear().mockRejectedValue(new Error('a saved draft must not be purchased again'));
    const resumed = await callbacks('new-worker');
    expect(await request(resumed, 'first')).toBe('exact first draft');
    expect(await request(resumed, 'repair', repair)).toBe('exact local patch');
    expect(mocks.provider).not.toHaveBeenCalled();
    expect(await resumed.loadSceneStageAttemptCount!(outline, 'actions', 'model', 'changed-repair', undefined, repair)).toBe(1);
    expect(await resumed.loadSceneStageAttemptCount!(outline, 'actions', 'model', 'changed-initial')).toBe(1);
  });

  it('retains a written repair reservation across process loss before any response', async () => {
    mocks.provider.mockResolvedValue({ text: 'original first draft' });
    const cb = await callbacks(); await request(cb, 'first');
    await cb.onSceneStageAttempt!(outline, 'actions', 1, 'model', 'repair', repair);
    mocks.provider.mockClear();
    const resumed = await callbacks('replacement-worker');
    expect(await request(resumed, 'first')).toBe('original first draft');
    await expect(request(resumed, 'repair', repair)).rejects.toMatchObject({ code: 'LLM_RETRY_BUDGET_EXHAUSTED' });
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it('preserves the original response when publishing the repair response fails', async () => {
    mocks.provider.mockResolvedValueOnce({ text: 'original bytes' }).mockResolvedValueOnce({ text: 'repair bytes' });
    const cb = await callbacks(); await request(cb, 'first');
    const upsert = mocks.upsert.getMockImplementation()!;
    mocks.upsert.mockImplementation(async (args) => {
      if (args.create.step.startsWith('authoring-response:') && args.create.state.text === 'repair bytes') throw new Error('disk unavailable');
      return upsert(args);
    });
    await expect(request(cb, 'repair', repair)).rejects.toMatchObject({ code: 'LLM_RESPONSE_PERSISTENCE_FAILED' });
    mocks.provider.mockClear();
    const resumed = await callbacks('replacement-worker');
    expect(await request(resumed, 'first')).toBe('original bytes');
    await expect(request(resumed, 'repair', repair)).rejects.toMatchObject({ code: 'LLM_RETRY_BUDGET_EXHAUSTED' });
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it('keeps an interrupted repair response distinct from the complete initial draft', async () => {
    const cb = await callbacks();
    await cb.onStageAuthoringResponse!({ outline, stage: 'actions', modelFingerprint: 'model',
      inputFingerprint: fingerprintStageAuthoringInput(outline, 'actions', 'first'), source: 'scene-actions', system: '', prompt: '', text: 'first', complete: true });
    await cb.onStageAuthoringResponse!({ outline, stage: 'actions', modelFingerprint: 'model',
      inputFingerprint: fingerprintStageAuthoringInput(outline, 'actions', 'repair'), source: 'scene-teaching-animation-repair', system: '', prompt: '', text: '{partial', complete: false });
    const resumed = await callbacks('new-worker');
    expect(await request(resumed, 'first')).toBe('first');
    await expect(request(resumed, 'repair', repair)).rejects.toMatchObject({ code: 'LLM_STREAM_INCOMPLETE' });
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it('reads the old singleton without granting a new initial or hiding its spent attempts', async () => {
    const original = { schemaVersion: 1, pageKey: outline.id, stage: 'actions', outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint: 'model' };
    await saveGenerationCheckpoint('job', 'stage-attempt:page:actions', { ...original, inputFingerprint: 'first', attemptsStarted: 2 }, { executionId });
    await saveGenerationCheckpoint('job', 'authoring-response:page:actions', { ...original,
      inputFingerprint: fingerprintStageAuthoringInput(outline, 'actions', 'first'), source: 'scene-actions', text: 'legacy draft',
      systemCharacters: 0, promptCharacters: 0 }, { executionId });
    const cb = await callbacks();
    expect(await request(cb, 'first')).toBe('legacy draft');
    expect(await cb.loadSceneStageAttemptCount!(outline, 'actions', 'model', 'repair', undefined, repair)).toBe(0);
    expect(await cb.loadSceneStageAttemptCount!(outline, 'actions', 'model', 'changed-input')).toBe(2);
    expect(await cb.loadSceneStageAttemptCount!(outline, 'actions', 'model', 'first-v2', 'first')).toBe(2);
    expect(rows.has(`stage-attempt:${sceneStageRequestCheckpointKey('page', 'actions', 'first-v2')}`)).toBe(true);
    expect(rows.has('stage-attempt:page:actions')).toBe(true);
    expect(mocks.provider).not.toHaveBeenCalled();
  });
});
