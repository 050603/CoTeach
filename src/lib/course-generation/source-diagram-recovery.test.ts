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

import { repairInvalidSourceDiagrams } from './source-diagram-recovery';

const original = { topology: 'graph' as const,
  nodes: [{ id: 'a', label: '输入' }, { id: 'b', label: '处理' }, { id: 'c', label: '输出' }],
  edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'typo' }], annotation: '保留原文关系' };
const repaired = { ...original, edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] };
const outline = { id: 'page-a', type: 'slide' as const, title: '输入和输出', description: '输入经过处理成为输出',
  keyPoints: ['保留全部处理步骤'], order: 0, visualIntent: { representation: 'native-diagram' as const,
    observationGoal: '真实步骤与循环出口', diagram: original } };
const another = { ...outline, id: 'page-b', visualIntent: { ...outline.visualIntent, diagram: repaired } };

function setup() {
  const request = { generationModelString: 'teacher/model', sceneOutlines: [structuredClone(outline), structuredClone(another)],
    generationRecovery: { schemaVersion: 1, cycles: { cycle: { category: 'diagram' } }, current: {
      cycleId: 'cycle', requestId: 'request', strategy: 'targeted-repair', artifactId: outline.id, stage: 'content',
      failureDetail: 'diagram-edge-endpoint', originalJobVersion: 1 } } };
  mocks.request = structuredClone(request);
  mocks.course = { id: 'course', content: { _openmaicSceneOutlines: request.sceneOutlines,
    teachingBlueprint: { sections: [{ id: 'section', pages: [{ id: outline.id, visualRelationship: { diagram: original } }] }] } } };
  mocks.states.set('prepared-outlines', structuredClone(request.sceneOutlines));
  return { job: { id: 'job', courseId: 'course', request, executionId: 'execution' } as unknown as CourseGenerationJob,
    input: { ...request, requirement: '保留所有必要知识', teachingSourceContext: '原文：输入经过处理得到输出。' } as GenerateClassroomInput };
}

beforeEach(() => {
  mocks.states.clear(); mocks.writes.length = 0; mocks.create.mockClear(); mocks.model.mockReset();
  mocks.lock.mockReset(); mocks.mutate.mockReset(); mocks.response = JSON.stringify({ diagram: repaired });
  mocks.providerFailure = undefined;
  mocks.model.mockResolvedValue({ model: {}, providerId: 'teacher', modelString: 'teacher/model',
    modelInfo: { contextWindow: 200000, outputWindow: 64000 }, thinkingConfig: { enabled: true } });
});

describe('source diagram recovery', () => {
  it('repairs the source before page generation, saves paid output first, and adopts only the targeted diagram', async () => {
    const { job, input } = setup();
    await repairInvalidSourceDiagrams(job, input, new AbortController().signal);
    expect(mocks.writes.indexOf('started')).toBeLessThan(mocks.writes.indexOf('provider'));
    expect(mocks.writes.indexOf('response')).toBeLessThan(mocks.writes.indexOf('validated'));
    expect(mocks.writes.indexOf('validated')).toBeLessThan(mocks.writes.indexOf('request'));
    expect(input.sceneOutlines![0]!.visualIntent!.diagram).toEqual(repaired);
    expect(input.sceneOutlines![1]).toEqual(another);
    expect(mocks.request.sceneOutlines).toEqual(input.sceneOutlines);
    expect(mocks.states.get('prepared-outlines')).toEqual(input.sceneOutlines);
    const patch = mocks.mutate.mock.calls[0]![1].payload.patch.content;
    expect(patch._openmaicSceneOutlines[0].visualIntent.diagram).toEqual(repaired);
    expect(patch.teachingBlueprint.sections[0].pages[0].visualRelationship.diagram).toEqual(repaired);
    expect(mocks.lock).toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'scene-content', maxRetries: 0,
      requireResponsePersistence: true, thinking: { enabled: true, budgetTokens: 12000 } }));
    expect(mocks.create.mock.calls[0]![0].outputBudget('system', 'prompt')).toBeGreaterThan(12000);
  });

  it('skips a healthy graph and does not purchase a repair on ordinary retry', async () => {
    const { job, input } = setup();
    input.sceneOutlines = [another]; mocks.states.set('prepared-outlines', [another]);
    await repairInvalidSourceDiagrams(job, input, new AbortController().signal);
    expect(mocks.create).not.toHaveBeenCalled();
    const request = job.request as unknown as { generationRecovery: { current: { strategy: string } } };
    request.generationRecovery.current.strategy = 'recompile';
    mocks.states.set('prepared-outlines', [outline]);
    await repairInvalidSourceDiagrams(job, input, new AbortController().signal);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('replays a complete paid repair response after an adoption failure', async () => {
    const { job, input } = setup();
    mocks.mutate.mockRejectedValueOnce(new Error('database temporarily unavailable'));
    await expect(repairInvalidSourceDiagrams(job, input, new AbortController().signal)).rejects.toThrow('database');
    mocks.states.set('prepared-outlines', structuredClone([outline, another]));
    await repairInvalidSourceDiagrams(job, input, new AbortController().signal);
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(input.sceneOutlines![0]!.visualIntent!.diagram).toEqual(repaired);
  });

  it('keeps an unknown started request and never resends it on repeated recovery', async () => {
    const { job, input } = setup(); mocks.providerFailure = new Error('connection closed');
    await expect(repairInvalidSourceDiagrams(job, input, new AbortController().signal)).rejects.toMatchObject({ message: 'connection closed', artifactId: outline.id, stage: 'diagram' });
    mocks.providerFailure = undefined;
    await expect(repairInvalidSourceDiagrams(job, input, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LLM_RETRY_BUDGET_EXHAUSTED' });
    expect(mocks.create).toHaveBeenCalledOnce(); expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('retains malformed paid output and rejects destructive graph repairs without adopting them', async () => {
    const { job, input } = setup(); mocks.response = JSON.stringify({ diagram: { ...repaired,
      nodes: repaired.nodes.map((node) => node.id === 'a' ? { ...node, label: '改写后的知识' } : node) } });
    await expect(repairInvalidSourceDiagrams(job, input, new AbortController().signal)).rejects.toThrow('preserve');
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect([...mocks.states.values()].some((state) => (state as { rawResponse?: string }).rawResponse === mocks.response)).toBe(true);
    expect(input.sceneOutlines![0]!.visualIntent!.diagram).toEqual(original);
    await expect(repairInvalidSourceDiagrams(job, input, new AbortController().signal)).rejects.toThrow('preserve');
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it('rejects cancellation and changed source before adopting a response', async () => {
    const { job, input } = setup(); const controller = new AbortController(); controller.abort(new Error('cancelled'));
    await expect(repairInvalidSourceDiagrams(job, input, controller.signal)).rejects.toThrow('cancelled');
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.course = { ...mocks.course, content: { _openmaicSceneOutlines: [{ ...outline,
      visualIntent: { ...outline.visualIntent, diagram: { ...repaired, annotation: '教师已修改' } } }] } };
    await expect(repairInvalidSourceDiagrams(job, input, new AbortController().signal)).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});
