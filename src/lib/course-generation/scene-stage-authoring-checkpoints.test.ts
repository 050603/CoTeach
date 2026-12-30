import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
const mocks = vi.hoisted(() => ({ write: vi.fn(), find: vi.fn(), read: vi.fn(), query: vi.fn(), provider: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { $executeRaw: mocks.write,
  $queryRaw: mocks.query, generationCheckpoint: { findMany: mocks.find, findUnique: mocks.read } } }));
vi.mock('@openmaic/lib/ai/llm', () => ({ callLLM: mocks.provider, callStreamingLLMText: vi.fn() }));
import { loadGenerationCheckpoints, saveGenerationCheckpoint } from './checkpoint-storage';
import { sceneStageAuthoringCheckpointCallbacks } from './job-runner';
import { planFailedStageRegeneration } from './failed-stage-regeneration';
import { planGenerationRecovery } from './recovery-policy';
import type { CourseGenerationJob } from './job-storage';
import { fingerprintStageAuthoringInput, indexSceneStageAuthoringCheckpoints, deferAuthoringResponse,
  type AuthoringResponseCheckpoint } from './authoring-checkpoints';
import { fingerprintSceneOutline, sceneStageRequestCheckpointKey, type SceneStageRequestIdentity } from './page-checkpoints';
import { createCourseGenerationAiCall, withCourseGenerationAiCallContext } from '../openmaic/server/course-generation-ai-call';

const outline: SceneOutline = { id: 'page', type: 'slide', title: '比较', description: '比较证据与表达', order: 0, keyPoints: [] };
const repair: SceneStageRequestIdentity = { kind: 'local-repair', parentInputFingerprint: 'first' };
let rows: Map<string, unknown>, executionId: string;
beforeEach(() => {
  vi.resetAllMocks(); rows = new Map(); executionId = 'worker';
  mocks.find.mockImplementation(async () => [...rows].map(([step, state]) => ({ step, state: structuredClone(state) })));
  mocks.read.mockImplementation(async ({ where }) => {
    const value = rows.get(where.jobId_step.step);
    return value ? { state: structuredClone(value) } : null;
  });
  mocks.query.mockImplementation(async (_sql, _jobId, step) => {
    const value = rows.get(step);
    if (!value) return [];
    const request = { ...value as Record<string, unknown>, text: undefined, rawResponse: undefined };
    return [{ state: structuredClone(request) }];
  });
  mocks.write.mockImplementation(async (_query: TemplateStringsArray, jobId: string, lease: string, step: string, state: string) => {
    if (jobId !== 'job' || lease !== executionId) return 0;
    rows.set(step, JSON.parse(state));
    return 1;
  });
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
  it('keeps only metadata after saving a large response and restores original bytes without another purchase', async () => {
    const saved = indexSceneStageAuthoringCheckpoints({ stageAttempts: [], authoringResponses: [] });
    const cb = sceneStageAuthoringCheckpointCallbacks('job', 'worker', saved, { deferResponses: true });
    const fullText = '完整教学条件和原始图形。'.repeat(30_000);
    mocks.provider.mockResolvedValue({ text: fullText });
    expect(await request(cb, 'initial')).toBe(fullText);
    expect(saved.authoringResponses.size).toBe(1);
    expect([...saved.authoringResponses.values()][0]).toMatchObject({ deferredResponseStep: expect.any(String) });
    expect(JSON.stringify([...saved.authoringResponses.values()]).length).toBeLessThan(2_000);
    mocks.provider.mockClear(); mocks.read.mockClear();
    expect(await request(cb, 'initial')).toBe(fullText);
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(mocks.provider).not.toHaveBeenCalled();
    expect(JSON.stringify([...saved.authoringResponses.values()])).not.toContain(fullText);
  });

  it('does not load deferred model bytes after cancellation, on an incompatible page, or from a missing durable row', async () => {
    mocks.provider.mockResolvedValue({ text: 'complete original draft' });
    const original = await callbacks(); await request(original, 'initial');
    const saved = await loadGenerationCheckpoints('job');
    const metadata = saved.authoringResponses.map(value => {
      const response = value as unknown as AuthoringResponseCheckpoint;
      return deferAuthoringResponse(response,
        `authoring-response:${sceneStageRequestCheckpointKey(response.pageKey, response.stage, response.inputFingerprint)}`);
    });
    const state = indexSceneStageAuthoringCheckpoints({ ...saved, authoringResponses: metadata });
    const controller = new AbortController(); controller.abort();
    const cancelled = sceneStageAuthoringCheckpointCallbacks('job', 'worker', state, { deferResponses: true, signal: controller.signal });
    mocks.read.mockClear(); mocks.provider.mockClear();
    await expect(cancelled.loadStageAuthoringResponse!(outline, 'actions', 'model', metadata[0].inputFingerprint!))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.read).not.toHaveBeenCalled();
    const resumed = sceneStageAuthoringCheckpointCallbacks('job', 'worker', state, { deferResponses: true });
    expect(await resumed.loadStageAuthoringResponse!({ ...outline, title: 'different source plan' }, 'actions', 'model', metadata[0].inputFingerprint!))
      .toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
    rows.delete(metadata[0].deferredResponseStep);
    await expect(request(resumed, 'initial')).rejects.toMatchObject({ code: 'GENERATION_CHECKPOINT_RESPONSE_MISSING' });
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it('loads bounded published request metadata without loading response bodies', async () => {
    const cb = await callbacks();
    const page: SceneOutline = { ...outline, visualIntent: { representation: 'native-diagram', observationGoal: '完整关系',
      diagram: { topology: 'sequence', nodes: [{ id: 'a', label: '原材料' }, { id: 'b', label: '结果' }] } } };
    for (let i = 0; i < 18; i++) await cb.onStageAuthoringResponse!({ outline: page, stage: 'content',
      modelFingerprint: 'model', inputFingerprint: `request-${i}`, source: 'scene-content',
      system: 'original system', prompt: `original published request ${i}`, text: 'large body'.repeat(100_000), complete: true });
    const saved = await loadGenerationCheckpoints('job');
    const metadata = saved.authoringResponses.map(value => {
      const response = value as unknown as AuthoringResponseCheckpoint;
      return deferAuthoringResponse(response,
        `authoring-response:${sceneStageRequestCheckpointKey(response.pageKey, response.stage, response.inputFingerprint)}`);
    });
    const state = indexSceneStageAuthoringCheckpoints({ ...saved, authoringResponses: metadata });
    const resumed = sceneStageAuthoringCheckpointCallbacks('job', 'worker', state, { deferResponses: true });
    const candidates = await resumed.previousStageAuthoringPrompts!(page, 'content', 'model');
    expect(candidates).toHaveLength(16);
    expect(candidates[0]).toMatchObject({ system: 'original system', prompt: 'original published request 0' });
    expect(mocks.query).toHaveBeenCalledTimes(16);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.provider).not.toHaveBeenCalled();
    expect(JSON.stringify([...state.authoringResponses.values()]).length).toBeLessThan(16_000);
  });

  it('retains diagram request metadata across restart and bounds exact-source candidate reads without copying raw responses', async () => {
    const diagramOutline: SceneOutline = { ...outline, visualIntent: { representation: 'native-diagram', observationGoal: '比较',
      diagram: { topology: 'sequence', nodes: [{ id: 'a', label: '原材料' }, { id: 'b', label: '结果' }] } } };
    const cb = await callbacks();
    const write = (fingerprint: string, model = 'model', page = diagramOutline) => cb.onStageAuthoringResponse!({
      outline: page, stage: 'content', modelFingerprint: model, inputFingerprint: fingerprint, source: 'scene-content',
      system: 'full original system', prompt: 'full original published diagram contract', text: 'original response', complete: true });
    await write('different-model', 'other'); await write('different-source', 'model', { ...diagramOutline, keyPoints: ['changed responsibility'] });
    for (let i = 0; i < 18; i++) await write(`request-${i}`);
    const resumed = await callbacks('next-worker');
    const before = structuredClone([...rows]);
    const candidates = await resumed.previousStageAuthoringPrompts!(diagramOutline, 'content', 'model');
    expect(candidates).toHaveLength(16);
    expect(candidates.map(saved => saved.inputFingerprint)).toEqual(Array.from({ length: 16 }, (_, i) => `request-${i}`));
    expect(candidates[0]).toMatchObject({ system: 'full original system', prompt: 'full original published diagram contract' });
    expect(await resumed.previousStageAuthoringPrompts!(diagramOutline, 'actions', 'model')).toEqual([]);
    expect([...rows]).toEqual(before);
    expect(mocks.provider).not.toHaveBeenCalled();
  });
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

  it('replays the paid action draft after a 401 and only sends the explicitly retried local patch', async () => {
    const draft = JSON.stringify({ pageId: outline.id, cues: [] });
    const patch = JSON.stringify({ pageId: outline.id, cues: [{ type: 'laser' }] });
    const denied = Object.assign(new Error('Unauthorized'), { code: 'UNAUTHORIZED', statusCode: 401 });
    mocks.provider.mockResolvedValueOnce({ text: draft }).mockRejectedValueOnce(denied);
    const cb = await callbacks();
    await request(cb, 'first');
    await expect(request(cb, 'repair', repair)).rejects.toThrow('Unauthorized');
    const saved = await loadGenerationCheckpoints('job');
    const teachingInput = { sceneOutlines: [outline] };
    const failed: Partial<CourseGenerationJob> = { id: 'job', status: 'failed', version: 2, error: denied.message,
      request: { sceneOutlines: [{ id: outline.id, type: outline.type }] } };
    expect(planGenerationRecovery('content', failed as CourseGenerationJob, { ...saved, failureMetadata: {
      code: denied.code, artifactId: outline.id, stage: 'actions',
    } })).toMatchObject({ action: 'configure', strategy: 'targeted-repair', artifactId: outline.id, stage: 'actions' });
    const plan = planFailedStageRegeneration({ saved, request: teachingInput, reviewContent: false });
    for (const step of plan.resetSteps) rows.delete(step);
    const resumed = await callbacks('replacement-worker');
    mocks.provider.mockClear().mockResolvedValue({ text: patch });
    const replayed = await request(resumed, 'first');
    expect(await request(resumed, 'repair', repair)).toBe(patch);
    expect(mocks.provider).toHaveBeenCalledTimes(1);
    expect(replayed).toBe(draft);
    expect(plan.resetSteps).toEqual([`stage-attempt:${sceneStageRequestCheckpointKey(outline.id, 'actions', 'repair')}`]);
  });

  it('preserves the original response when publishing the repair response fails', async () => {
    mocks.provider.mockResolvedValueOnce({ text: 'original bytes' }).mockResolvedValueOnce({ text: 'repair bytes' });
    const cb = await callbacks(); await request(cb, 'first');
    const write = mocks.write.getMockImplementation()!;
    mocks.write.mockImplementation(async (query, jobId, lease, step: string, state: string) => {
      if (step.startsWith('authoring-response:') && JSON.parse(state).text === 'repair bytes') throw new Error('disk unavailable');
      return write(query, jobId, lease, step, state);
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
