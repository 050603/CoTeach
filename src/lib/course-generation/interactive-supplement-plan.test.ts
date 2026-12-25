import { expect, it, vi } from 'vitest';
import { baselineInteractiveDesignGuidance, INTERACTIVE_GENERATION_POLICY_V3 } from '@openmaic/generation';
import { interactiveSupplementPlan } from './interactive-supplement-plan';
import { planInteractiveSupplement } from './interactive-supplement';

const calls = vi.hoisted(() => ({
  load: vi.fn(), resolveModel: vi.fn(),
  fingerprint: vi.fn<(input: { system: string; prompt: string }) => string>(() => 'fingerprint'),
}));
vi.mock('./checkpoint-storage', () => ({ loadGenerationCheckpoint: calls.load, saveGenerationCheckpoint: vi.fn() }));
vi.mock('./page-checkpoints', () => ({ fingerprintGenerationValue: calls.fingerprint }));
vi.mock('@/lib/openmaic/server/resolve-model', () => ({ resolveModel: calls.resolveModel }));
vi.mock('@/lib/openmaic/server/course-generation-ai-call', () => ({}));

const plan = { title: '板块错动', description: '跟踪跨边界道路的错位', keyPoints: ['两侧相对位移'],
  widgetOutline: { concept: '错动', designIdea: '同一参照系显示道路两端的位置', keyVariables: ['相对位移'],
    initialState: '道路对齐', controls: [{ id: 'shift', label: '移动', type: 'range' }],
    readouts: [{ id: 'gap', purpose: '显示相对位移' }], reset: '恢复起始位置' },
  interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['road'], estimatedOperationSec: 60,
    stages: [{ id: 'move', operation: '拖动', feedback: '道路错开', completion: '完成探索', targetIds: ['shift'], segmentIds: [] }] } };
it('retains the actual control identities and readouts used by native simulations', () => {
  expect(interactiveSupplementPlan.parse(plan)).toEqual(plan);
  expect(interactiveSupplementPlan.safeParse({ ...plan, widgetOutline: { ...plan.widgetOutline,
    controls: ['shift 移动'], readouts: ['相对距离'] } }).success).toBe(true);
});
it('requires both an observable result and operable teaching targets', () => {
  expect(interactiveSupplementPlan.safeParse({ ...plan, widgetOutline: { ...plan.widgetOutline, readouts: [] } }).success).toBe(false);
  expect(interactiveSupplementPlan.safeParse({ ...plan, interactionPlan: { ...plan.interactionPlan, initialVisibleTargetIds: [] } }).success).toBe(false);
});

it.each([undefined, INTERACTIVE_GENERATION_POLICY_V3] as const)('reads the supplement pin %s from its own saved request and reuses the first design', async pin => {
  calls.load.mockResolvedValueOnce({ attemptsStarted: 1, complete: true, rawResponse: JSON.stringify(plan) });
  const page = await planInteractiveSupplement({
    jobId: 'job', executionId: 'execution', outlineId: 'supplement', signal: new AbortController().signal,
    request: { courseId: 'course', requirement: '教学', generationMode: 'standard',
      interactiveGenerationPolicy: 'baseline-interactive-v1',
      updateTarget: { insertAfterOutlineId: 'anchor', interactiveGenerationPolicy: pin,
        baseDesignRevision: 1, baseClassroomId: 'classroom', affectedSectionIds: ['section'], affectedOutlineIds: ['supplement'] } },
    anchor: { id: 'anchor', order: 0, type: 'slide', title: '板块运动', description: '观察错动', keyPoints: ['参照系'] }, neighbours: [],
  });
  const policy = pin ?? 'baseline-interactive-v2';
  expect(page).toMatchObject({ interactiveGenerationPolicy: policy, widgetOutline: plan.widgetOutline });
  const { system, prompt } = calls.fingerprint.mock.calls.at(-1)![0];
  expect(system.startsWith(baselineInteractiveDesignGuidance(policy))).toBe(true);
  const { widgetOutline, interactionPlan } = JSON.parse(prompt).output;
  if (pin) {
    expect(widgetOutline.controls[0].id).toBe(interactionPlan.stages[0].targetIds[0]);
    expect(widgetOutline.readouts[0].id).toBe(interactionPlan.initialVisibleTargetIds[1]);
  } else {
    expect(widgetOutline.controls).toEqual(['control id and effect']);
    expect(widgetOutline.readouts).toEqual(['observable change']);
  }
  expect(calls.resolveModel).not.toHaveBeenCalled();
});
