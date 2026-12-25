import { COURSE_GENERATION_POLICY_VERSION } from '@/lib/openmaic/generation/course-generation-policy';
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Course, AdaptiveBranchOutline } from '@/lib/session/types';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
import type { GenerateClassroomResult } from '@/lib/openmaic/server/classroom-generation';
import type { ServerClassroomSplitResult } from '@/lib/openmaic-bridge/server-classroom-split';
import { runWithGenerationExecution } from './execution-context';
const mocks = vi.hoisted(() => ({ checkpoints: new Map<string, unknown>(), executionId: 'execution-1',
  findJob: vi.fn(), getCourse: vi.fn(), content: vi.fn(), classroom: vi.fn(), save: vi.fn(), transaction: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: {
  generationCheckpoint: { findMany: async ({ where }: { where: { step: { startsWith: string } } }) => [...mocks.checkpoints].filter(([step]) => step.startsWith(where.step.startsWith)).map(([step, state]) => ({ step, state })) },
  generationJob: { findUnique: mocks.findJob },
} }));
vi.mock('@/lib/session/server-store', () => ({ getCourse: mocks.getCourse }));
vi.mock('@/lib/db/transaction-retry', () => ({ runMutationTransaction: mocks.transaction }));
vi.mock('./job-storage', () => ({ contentGenerationJobs: { findUnique: mocks.content } }));
vi.mock('@/lib/openmaic/server/classroom-storage', () => ({ readClassroom: mocks.classroom }));
vi.mock('./adaptive-teaching-context', () => ({ buildAdaptiveBranchTeachingContext: (course: Course) => ({ source: course.content.knowledgePoints }) }));
import { durableAdaptiveResource } from './adaptive-resource-checkpoints';
const branch = { id: 'branch', kind: 'remediation', title: '分支', objective: '目标', keyPoints: ['必要条件'], anchorKnowledgePointIds: ['k'],
  prerequisiteKnowledgePointIds: [], noveltyStatement: '来源', targetDurationSec: 60, enabled: true, status: 'teacher-confirmed' } as unknown as AdaptiveBranchOutline;
const course = { id: 'course', name: '原课', content: { knowledgePoints: [{ id: 'k', name: '原始概念' }], adaptiveLearningPlan: { branches: [branch] } } } as unknown as Course;
const outline = { id: 'adaptive-branch', type: 'slide', title: '分支', keyPoints: ['必要条件'] } as SceneOutline;
const context = (executionId: string, fn: () => ReturnType<typeof durableAdaptiveResource>) => runWithGenerationExecution({ jobId: 'job', courseId: 'course', executionId }, fn);
const create = () => context(mocks.executionId, () => durableAdaptiveResource(course, branch));
beforeEach(() => {
  vi.clearAllMocks(); mocks.checkpoints.clear(); mocks.executionId = 'execution-1';
  mocks.findJob.mockImplementation(async () => ({ targetType: 'CLASSROOM_TEMPLATE', targetId: 'course', status: 'RUNNING', trace: { state: { executionId: mocks.executionId } }, request: { generationModelString: 'locked/model' } }));
  mocks.getCourse.mockResolvedValue(course); mocks.content.mockResolvedValue({ id: 'canonical-content-job', request: { generationModelString: 'course/model' } });
  mocks.classroom.mockResolvedValue({ scenes: [{ id: 'healthy-page', actions: [{ audioUrl: '/healthy.wav' }] }] });
  mocks.save.mockImplementation(async ({ where, create }: { where: { jobId_step: { jobId: string; step: string } }; create: { state: unknown } }) => {
    expect(where.jobId_step.jobId).toBe('canonical-content-job');
    mocks.checkpoints.set(where.jobId_step.step, structuredClone(create.state));
  });
  mocks.transaction.mockImplementation(async fn => fn({
    $queryRaw: async (_query: TemplateStringsArray, jobId: string, courseId: string, executionId: string) =>
      jobId === 'job' && courseId === course.id && executionId === mocks.executionId ? [{ id: jobId }] : [],
    generationCheckpoint: { upsert: mocks.save },
  }));
});
describe('adaptive resources share durable stage identities in all production callers', () => {
  it('carries the parent V3 opt-in only into fresh interactive branch configurations', async () => {
    const request = { generationMode: 'deep-interaction', interactiveGenerationPolicy: 'baseline-interactive-v3' };
    mocks.content.mockResolvedValue({ id: 'canonical-content-job', request });
    expect((await create())!.policyPins.interactiveGenerationPolicy).toBe('baseline-interactive-v3');
    const [key, saved] = [...mocks.checkpoints].find(([step]) => step.endsWith(':configuration'))!;
    const old = { ...saved as Record<string, unknown> };
    delete old.interactiveGenerationPolicy;
    mocks.checkpoints.set(key, old);
    expect((await create())!.policyPins.interactiveGenerationPolicy).toBeUndefined();
    mocks.checkpoints.clear();
    mocks.content.mockResolvedValue({ id: 'canonical-content-job', request: { ...request, generationMode: 'standard' } });
    expect((await create())!.policyPins.interactiveGenerationPolicy).toBeUndefined();
  });
  it.each(['standard', 'deep-interaction'] as const)('pins original course mode %s rather than repair defaults and retains it on restart', async generationMode => {
    mocks.content.mockResolvedValue({ id: 'canonical-content-job', request: { generationMode } });
    const first = (await create())!;
    expect(first.generationMode).toBe(generationMode);
    const [configurationKey, configuration] = [...mocks.checkpoints].find(([key]) => key.endsWith(':configuration'))!;
    expect(configuration).toMatchObject({ generationMode });
    await first.options.onStageAuthoringResponse!({ outline, stage: 'content', modelFingerprint: 'model-hash', inputFingerprint: 'input-hash',
      source: 'slide-visual-content', system: 'paid contract', prompt: 'original source', text: '{"paid":true}', complete: true });
    mocks.content.mockResolvedValue({ id: 'canonical-content-job', request: { generationMode: generationMode === 'standard' ? 'deep-interaction' : 'standard' } });
    const resumed = (await create())!;
    expect(resumed.generationMode).toBe(generationMode);
    expect(await resumed.options.loadStageAuthoringResponse!(outline, 'content', 'model-hash', 'input-hash'))
      .toEqual({ text: '{"paid":true}', complete: true });
    expect(mocks.checkpoints.get(configurationKey)).toEqual(configuration);
  });
  it.each([
    [{ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }, 'standard'],
    [{ generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION, interactiveMode: true }, 'deep-interaction'],
    [{ interactiveMode: true }, 'deep-interaction'],
    [{ generationMode: 'standard', interactiveMode: true }, 'standard'],
  ])('inherits the effective parent selection for a new configuration %#', async (request, expected) => {
    mocks.content.mockResolvedValue({ id: 'canonical-content-job', request });
    const result = (await create())!;
    expect(result.generationMode).toBe(expected);
    const configuration = [...mocks.checkpoints].find(([key]) => key.endsWith(':configuration'))![1];
    expect(configuration).toMatchObject({ generationMode: expected });
  });

  it('does not retrofit a mode into an already-paid configuration without one', async () => {
    await create();
    const [key, configuration] = [...mocks.checkpoints].find(([key]) => key.endsWith(':configuration'))!;
    const saved = { ...configuration as Record<string, unknown> };
    delete saved.generationMode;
    mocks.checkpoints.set(key, saved);
    mocks.content.mockResolvedValue({ id: 'canonical-content-job', request: { generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION, interactiveMode: true } });
    mocks.save.mockClear();
    expect((await create())!.generationMode).toBeUndefined();
    expect(mocks.checkpoints.get(key)).toEqual(saved);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('defaults only a new configuration without a reliable original selection to standard', async () => {
    expect((await create())!.generationMode).toBe('standard');
  });

  it('preserves offline compatibility without an owning execution', async () => { expect(await durableAdaptiveResource(course, branch)).toBeNull(); });
  it('pins the original model and replays an exact complete paid response after restart', async () => {
    const first = (await create())!; expect(first.generationModelString).toBe('locked/model');
    expect(first.policyPins).toEqual({ outputBudgetPolicy: 'course-output-budget-v3',
      generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION });
    await first.options.onStageAuthoringResponse!({ outline, stage: 'content', modelFingerprint: 'model-hash', inputFingerprint: 'input-hash',
      source: 'slide-visual-content', system: 'contract', prompt: 'actual source', text: '{"preserved":true}', complete: true });
    mocks.executionId = 'execution-2'; mocks.findJob.mockImplementation(async () => ({ targetType: 'CLASSROOM_TEMPLATE', targetId: 'course', status: 'RUNNING', trace: { state: { executionId: mocks.executionId } }, request: { generationModelString: 'new/default' } }));
    const resumed = (await create())!; expect(resumed.generationModelString).toBe('locked/model');
    expect(resumed.policyPins).toEqual(first.policyPins);
    expect(await resumed.options.loadStageAuthoringResponse!(outline, 'content', 'model-hash', 'input-hash')).toEqual({ text: '{"preserved":true}', complete: true });
    expect(() => resumed.options.loadStageAuthoringResponse!(outline, 'content', 'different-model', 'input-hash')).toThrow('模型执行配置');
  });
  it.each([
    'course-first-pass-v50-scoped-context-and-prerequisite-continuation',
    'course-first-pass-v49-explicit-evidence-and-visible-task-plan',
    'course-first-pass-v48-consistent-contract-and-draft-continuation',
    'course-first-pass-v47-editable-evidence-and-task-timing',
  ] as const)('replays a paid adaptive response under its exact saved policy %s', async generationPolicyVersion => {
    await create();
    const configuration = [...mocks.checkpoints].find(([key]) => key.endsWith(':configuration'))!;
    const [configurationKey, initialConfiguration] = configuration;
    const savedConfiguration = { ...initialConfiguration as Record<string, unknown>, generationPolicyVersion };
    mocks.checkpoints.set(configurationKey, structuredClone(savedConfiguration));
    const first = (await create())!;
    expect(first.policyPins).toEqual({ outputBudgetPolicy: 'course-output-budget-v3', generationPolicyVersion });
    await first.options.onStageAuthoringResponse!({ outline, stage: 'content', modelFingerprint: 'model-hash', inputFingerprint: 'input-hash',
      source: 'slide-visual-content', system: 'saved contract', prompt: 'saved source', text: '{"historical":true}', complete: true });

    mocks.executionId = 'execution-2';
    mocks.findJob.mockImplementation(async () => ({ targetType: 'CLASSROOM_TEMPLATE', targetId: 'course', status: 'RUNNING',
      trace: { state: { executionId: mocks.executionId } }, request: { generationModelString: 'new/default' } }));
    const resumed = (await create())!;
    expect(resumed.generationModelString).toBe('locked/model');
    expect(resumed.policyPins).toEqual(first.policyPins);
    expect(await resumed.options.loadStageAuthoringResponse!(outline, 'content', 'model-hash', 'input-hash'))
      .toEqual({ text: '{"historical":true}', complete: true });
    expect(mocks.checkpoints.get(configurationKey)).toEqual(savedConfiguration);
  });
  it('retains the exact pre-pin policy when a saved adaptive configuration has no policy fields', async () => {
    await create();
    for (const [key, value] of mocks.checkpoints) if (key.endsWith(':configuration')) {
      const original = value as Record<string, unknown>;
      mocks.checkpoints.set(key, { generationModelString: original.generationModelString, sourceFingerprint: original.sourceFingerprint });
    }
    const resumed = (await create())!;
    expect(resumed.policyPins).toEqual({ outputBudgetPolicy: 'course-output-budget-v2',
      generationPolicyVersion: 'course-first-pass-v35-measured-section-pagination' });
  });
  it('blocks unknown started stages across executions and request identity changes', async () => {
    const first = (await create())!;
    await first.options.onSceneStageAttempt!(outline, 'content', 1, 'model-hash', 'input-1');
    mocks.executionId = 'execution-2'; const next = (await create())!;
    await expect(next.options.onSceneStageAttempt!(outline, 'content', 1, 'model-hash', 'input-1')).rejects.toMatchObject({ code: 'ADAPTIVE_RESOURCE_RESULT_UNKNOWN' });
    await expect(next.options.onSceneStageAttempt!(outline, 'content', 1, 'model-hash', 'input-2')).rejects.toMatchObject({ code: 'ADAPTIVE_RESOURCE_RESULT_UNKNOWN' });
    await expect(next.options.onSceneStageAttempt!(outline, 'content', 1, 'model-hash', 'input-3')).rejects.toMatchObject({ code: 'ADAPTIVE_RESOURCE_RESULT_UNKNOWN' });
  });
  it('keeps the two-attempt provider allowance durable and fences a changed model', async () => {
    const first = (await create())!;
    await first.options.onSceneStageAttempt!(outline, 'actions', 1, 'model-hash', 'input');
    await first.options.onSceneStageAttempt!(outline, 'actions', 2, 'model-hash', 'input');
    await expect(first.options.onSceneStageAttempt!(outline, 'actions', 3, 'model-hash', 'input')).rejects.toMatchObject({ code: 'ADAPTIVE_RESOURCE_RESULT_UNKNOWN' });
    mocks.executionId = 'execution-2'; const resumed = (await create())!;
    expect(await resumed.options.loadSceneStageAttemptCount!(outline, 'actions', 'model-hash', 'input')).toBe(2);
    await expect(resumed.options.onSceneStageAttempt!(outline, 'actions', 1, 'new-model-hash', 'changed-input')).rejects.toMatchObject({ code: 'ADAPTIVE_RESOURCE_CONFIGURATION_REQUIRED' });
  });
  it('keeps source and execution failures strict before saving a candidate', async () => {
    const first = (await create())!; mocks.getCourse.mockResolvedValue({ ...course, content: { ...course.content, knowledgePoints: [{ id: 'k', name: 'changed' }] } });
    await expect(first.saveGenerated({} as GenerateClassroomResult)).rejects.toMatchObject({ code: 'ADAPTIVE_RESOURCE_SOURCE_CHANGED' });
    mocks.getCourse.mockResolvedValue(course); mocks.executionId = 'new-owner';
    await expect(first.assertCurrent()).rejects.toMatchObject({ code: 'GENERATION_JOB_EXECUTION_LOST' });
  });
  it('restores split identities and healthy saved media instead of generating a new classroom', async () => {
    const first = (await create())!;
    const split = { studentClassroomId: 'student', teacherClassroomId: 'teacher', studentScenes: [], teacherScenes: [] } as unknown as ServerClassroomSplitResult;
    await first.saveSplit(split); const second = (await create())!;
    expect(await second.loadSplit()).toMatchObject({ studentClassroomId: 'student', studentScenes: [{ id: 'healthy-page', actions: [{ audioUrl: '/healthy.wav' }] }] });
    mocks.classroom.mockResolvedValue(null);
    await expect(second.loadSplit()).rejects.toMatchObject({ code: 'ADAPTIVE_RESOURCE_PERSISTENCE_FAILED' });
  });
});
