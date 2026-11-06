import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourseGenerationJob } from './job-storage';
import type { GenerateClassroomInput } from '@/lib/openmaic/server/classroom-generation';

const mocks = vi.hoisted(() => ({ states: new Map<string, unknown>(), writes: [] as string[],
  request: {} as Record<string, unknown>, course: {} as Record<string, unknown>,
  response: '', providerFailure: undefined as Error | undefined,
  create: vi.fn(), model: vi.fn(), lock: vi.fn(), mutate: vi.fn() }));
vi.mock('@/lib/db/client', () => {
  const checkpoint = {
    findUnique: async ({ where }: { where: { jobId_step: { step: string } } }) => {
      const state = mocks.states.get(where.jobId_step.step); return state === undefined ? null : { state };
    },
    findMany: async () => [],
    update: async ({ where, data }: { where: { jobId_step: { step: string } }; data: { state: unknown } }) => {
      mocks.states.set(where.jobId_step.step, data.state); mocks.writes.push('prepared');
    },
  };
  return { prisma: { generationCheckpoint: checkpoint, generationJob: {
    findUnique: async () => ({ request: mocks.request }),
    update: async ({ data }: { data: { request: Record<string, unknown> } }) => { mocks.request = data.request; mocks.writes.push('request'); },
  } } };
});
vi.mock('@/lib/db/transaction-retry', async () => {
  const { prisma } = await import('@/lib/db/client');
  return { runMutationTransaction: async (operation: (tx: unknown) => Promise<unknown>) => operation(prisma) };
});
vi.mock('@/lib/db/session-repository', () => ({
  loadCourse: async () => mocks.course, lockProjectedCourse: async () => {},
  mutateProjectedCourse: (...args: unknown[]) => mocks.mutate(...args),
}));
vi.mock('@/lib/session/server-store', () => ({ getCourse: async () => mocks.course }));
vi.mock('./execution-context', () => ({ lockGenerationExecution: (...args: unknown[]) => mocks.lock(...args) }));
vi.mock('./checkpoint-storage', () => ({ PREPARED_OUTLINES_STEP: 'prepared-outlines',
  saveGenerationCheckpoint: async (_jobId: string, step: string, state: unknown) => {
    mocks.states.set(step, structuredClone(state)); mocks.writes.push(String((state as { status: string }).status));
  } }));
vi.mock('@/lib/openmaic/server/resolve-model', () => ({ resolveModel: (...args: unknown[]) => mocks.model(...args) }));
vi.mock('@/lib/openmaic/server/provider-config', () => ({ resolveServerThinkingConfig: () => ({ enabled: true, budgetTokens: 12000 }) }));
vi.mock('@/lib/openmaic/server/course-generation-ai-call', () => ({
  createCourseGenerationAiCall: (options: unknown) => { mocks.create(options); return async () => mocks.response; },
  withCourseGenerationAiCallContext: (_call: unknown, context: { onAttemptStarting: () => Promise<void>;
    onResponse: (response: { text: string; complete: boolean }) => Promise<void> }) => async () => {
    await context.onAttemptStarting(); mocks.writes.push('provider');
    if (mocks.providerFailure) throw mocks.providerFailure;
    await context.onResponse({ text: mocks.response, complete: true }); return mocks.response;
  },
}));

import { repairInvalidSourceWidgets, validateSourceWidgetRepair } from './source-widget-recovery';

const original = { widgetType: 'two-scenario-classification', widgetOutline: [
  { type: 'scenario-choice', scenarioId: 'A', options: ['分类', '回归'], explanationRequired: true },
  { type: 'scenario-choice', scenarioId: 'B', options: ['分类', '回归'], explanationRequired: true },
] };
const outline = { id: 'page-a', type: 'interactive' as const, title: '按输出目标分类', description: '保留两个情境的任务与反馈',
  keyPoints: ['类别与数值'], order: 0, ...original } as unknown as import('@/lib/openmaic/types/generation').SceneOutline;
const another = { ...outline, id: 'page-b', widgetType: 'game' as const, widgetOutline: { gameType: 'quiz' } };
const repaired = { widgetType: 'game', widgetOutline: { gameType: 'quiz', scenarios: original.widgetOutline } };
function setup() {
  const request = { generationModelString: 'teacher/model', sceneOutlines: [structuredClone(outline), structuredClone(another)],
    generationRecovery: { schemaVersion: 1, cycles: { cycle: { category: 'interactive' } }, current: {
      cycleId: 'cycle', requestId: 'request', strategy: 'targeted-repair', artifactId: outline.id, stage: 'content',
      failureDetail: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID', originalJobVersion: 1 } } };
  mocks.request = structuredClone(request);
  mocks.course = { id: 'course', content: { _openmaicSceneOutlines: request.sceneOutlines,
    teachingBlueprint: { sections: [{ id: 'section', pages: [{ id: outline.id, ...original }] }] } } };
  mocks.states.set('prepared-outlines', structuredClone(request.sceneOutlines));
  return { job: { id: 'job', courseId: 'course', request, executionId: 'execution' } as unknown as CourseGenerationJob,
    input: { ...request, requirement: '保留所有必要知识', teachingSourceContext: '原文：预测类别属于分类，预测连续数值属于回归。' } as GenerateClassroomInput };
}
beforeEach(() => {
  mocks.states.clear(); mocks.writes.length = 0; mocks.create.mockClear(); mocks.model.mockReset();
  mocks.lock.mockReset(); mocks.mutate.mockReset(); mocks.response = JSON.stringify(repaired);
  mocks.providerFailure = undefined;
  mocks.model.mockResolvedValue({ model: {}, providerId: 'teacher', modelString: 'teacher/model',
    modelInfo: { contextWindow: 200000, outputWindow: 64000 }, thinkingConfig: { enabled: true } });
});
describe('source widget recovery', () => {
  it('repairs the source before content, saves paid output first and updates all authoritative copies', async () => {
    const { job, input } = setup();
    await repairInvalidSourceWidgets(job, input, new AbortController().signal);
    expect(mocks.writes.indexOf('started')).toBeLessThan(mocks.writes.indexOf('provider'));
    expect(mocks.writes.indexOf('response')).toBeLessThan(mocks.writes.indexOf('validated'));
    expect(mocks.writes.indexOf('validated')).toBeLessThan(mocks.writes.indexOf('request'));
    const expected = validateSourceWidgetRepair(outline, repaired);
    expect(input.sceneOutlines![0]).toMatchObject(expected);
    expect(expected.widgetOutline).toMatchObject({ adoptedSourceWidget: original });
    expect(input.sceneOutlines![1]).toEqual(another);
    expect(mocks.request.sceneOutlines).toEqual(input.sceneOutlines);
    expect(mocks.states.get('prepared-outlines')).toEqual(input.sceneOutlines);
    const patch = mocks.mutate.mock.calls[0]![1].payload.patch.content;
    expect(patch._openmaicSceneOutlines[0]).toMatchObject(expected);
    expect(patch.teachingBlueprint.sections[0].pages[0]).toMatchObject(expected);
    expect(mocks.lock).toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'scene-content', maxRetries: 0,
      requireResponsePersistence: true, thinking: { enabled: true, budgetTokens: 12000 } }));
  });
  it('skips healthy configurations and ordinary recompile without buying a request', async () => {
    const { job, input } = setup(); mocks.states.set('prepared-outlines', [{ ...another, id: outline.id }]);
    await repairInvalidSourceWidgets(job, input, new AbortController().signal);
    const recovery = (job.request as unknown as { generationRecovery: { current: { strategy: string } } }).generationRecovery;
    recovery.current.strategy = 'recompile'; mocks.states.set('prepared-outlines', [outline]);
    await repairInvalidSourceWidgets(job, input, new AbortController().signal);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('replays a complete repair after a failed adoption, retaining all original source fields', async () => {
    const { job, input } = setup(); mocks.mutate.mockRejectedValueOnce(new Error('database temporarily unavailable'));
    await expect(repairInvalidSourceWidgets(job, input, new AbortController().signal)).rejects.toThrow('database');
    mocks.states.set('prepared-outlines', structuredClone([outline, another]));
    await repairInvalidSourceWidgets(job, input, new AbortController().signal);
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(input.sceneOutlines![0]!.widgetOutline).toMatchObject({ adoptedSourceWidget: original });
  });
  it('retains unknown requests and never sends them again', async () => {
    const { job, input } = setup(); mocks.providerFailure = new Error('connection lost');
    await expect(repairInvalidSourceWidgets(job, input, new AbortController().signal)).rejects.toMatchObject({ artifactId: outline.id, stage: 'content' });
    mocks.providerFailure = undefined;
    await expect(repairInvalidSourceWidgets(job, input, new AbortController().signal)).rejects.toMatchObject({ code: 'LLM_RETRY_BUDGET_EXHAUSTED' });
    expect(mocks.create).toHaveBeenCalledOnce(); expect(mocks.mutate).not.toHaveBeenCalled();
  });
  it('retains malformed or scope-changing responses and never adopts them', async () => {
    const { job, input } = setup(); mocks.response = JSON.stringify({ ...repaired, title: '重写课程' });
    await expect(repairInvalidSourceWidgets(job, input, new AbortController().signal)).rejects.toMatchObject({ code: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID' });
    expect(mocks.mutate).not.toHaveBeenCalled();
    await expect(repairInvalidSourceWidgets(job, input, new AbortController().signal)).rejects.toThrow('执行器配置');
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(input.sceneOutlines![0]).toEqual(outline);
  });
  it('rejects source changes and cancellation before authoring', async () => {
    const { job, input } = setup(), controller = new AbortController(); controller.abort(new Error('cancelled'));
    await expect(repairInvalidSourceWidgets(job, input, controller.signal)).rejects.toThrow('cancelled');
    mocks.course = { ...mocks.course, content: { _openmaicSceneOutlines: [{ ...another, id: outline.id }] } };
    await expect(repairInvalidSourceWidgets(job, input, new AbortController().signal)).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
    expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.mutate).not.toHaveBeenCalled();
  });
  it('does not accept an altered copy of adopted original task data', () => {
    expect(() => validateSourceWidgetRepair(outline, { ...repaired,
      widgetOutline: { ...repaired.widgetOutline, adoptedSourceWidget: { widgetType: original.widgetType, widgetOutline: [] } } }))
      .toThrow(expect.objectContaining({ code: 'SOURCE_CHANGED' }));
  });
  it('rejects lost scenarios, changed options or a removed explanation requirement', () => {
    for (const scenarios of [original.widgetOutline.slice(0, 1),
      original.widgetOutline.map((scenario, i) => i ? scenario : { ...scenario, options: ['分类'] }),
      original.widgetOutline.map((scenario, i) => i ? scenario : { ...scenario, explanationRequired: false })]) {
      expect(() => validateSourceWidgetRepair(outline, { widgetType: 'game', widgetOutline: { gameType: 'quiz', scenarios } }))
        .toThrow(expect.objectContaining({ code: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID' }));
    }
  });
  it('rejects answer flips and contradictory additional answer mappings', () => {
    const target = { ...outline, widgetOutline: { options: ['结束', '补货'], correctAnswer: '结束', feedback: '5<5不成立' } } as unknown as typeof outline;
    for (const widgetOutline of [{ ...target.widgetOutline, correctAnswer: '补货', gameType: 'quiz' },
      { ...target.widgetOutline, correctOptionId: '补货', gameType: 'quiz' },
      { ...target.widgetOutline, options: ['结束'], gameType: 'quiz' }]) {
      expect(() => validateSourceWidgetRepair(target, { widgetType: 'game', widgetOutline }))
        .toThrow(expect.objectContaining({ code: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID' }));
    }
    expect(validateSourceWidgetRepair(target, { widgetType: 'game', widgetOutline: { ...target.widgetOutline, gameType: 'quiz' } }))
      .toMatchObject({ widgetOutline: { options: ['结束', '补货'], correctAnswer: '结束', feedback: '5<5不成立' } });
  });
});
