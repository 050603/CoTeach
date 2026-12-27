import { expect, it } from 'vitest';
import type { Scene } from '@/lib/openmaic/types/stage';
import { interactiveSupplementPlan, isCompleteSupplementScene, openMaicSupplementPlan } from './interactive-supplement-plan';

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

it('accepts native non-simulation supplements only when their narration is ready', () => {
  const page = { title: '跟踪传播', description: '观察传播过程', keyPoints: ['传播'], widgetType: 'diagram',
    widgetOutline: { concept: '波的传播', designIdea: '沿介质传播的扰动' } };
  expect(openMaicSupplementPlan.parse(page)).toEqual(page);
  const scene = { outlineId: 'probe', content: { type: 'interactive', activityLifecycle: 'openmaic-native-v1',
    widgetType: page.widgetType, html: '<html>…</html>' }, actions: [{ type: 'speech', text: '观察变化', audioUrl: '/audio' }] } as Scene;
  expect(isCompleteSupplementScene(scene, 'probe')).toBe(true);
  expect(isCompleteSupplementScene({ ...scene, actions: [{ id: 'a', type: 'speech', text: '观察变化' }] }, 'probe')).toBe(false);
});
