import { describe, expect, it, vi } from 'vitest';
import { INTERACTIVE_GENERATION_POLICY_V3 } from '@openmaic/generation';
import { activeInteractiveGenerationPolicy, newInteractiveGenerationPins, withInteractiveGenerationPolicy } from './interactive-generation-policy';
import { generateSceneContent, type SceneContentOptions } from './scene-generator';
import type { SceneOutline } from '../types/generation';
import { createCourseOutputBudget } from './course-output-budget';

const exploration = INTERACTIVE_GENERATION_POLICY_V3;
const base: SceneOutline = { id: 's2', title: '显微镜', order: 1, type: 'interactive', keyPoints: ['视野变化'],
  description: '调节镜头', widgetType: 'simulation', widgetOutline: {
    designIdea: '调节镜头', controls: [{ id: 'lens', label: '镜型唯一标记' }], readouts: ['视野唯一标记'],
    keyVariables: [{ name: '焦距', range: [1, 3], unit: 'cm', initial: 1 }] },
  interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['lens'], estimatedOperationSec: 60,
    stages: [{ id: 'change', targetIds: ['lens'], segmentIds: ['talk'], operation: '操作唯一标记',
      feedback: '读出结果', completion: '自主完成' }] },
};
const managed = '<html><body><input id="lens" type="range"><button type="button" data-activity-reset>重置</button>'
  + '<button type="button" data-activity-complete>完成探索</button></body></html>';
const explicit = managed.replace('</body>', '<script>document.addEventListener("DOMContentLoaded", () => {'
  + 'document.querySelector("[data-activity-complete]").addEventListener("click", () => window.__maicActivity.complete());'
  + 'document.querySelector("[data-activity-reset]").addEventListener("click", () => window.__maicActivity.reset());'
  + 'window.__maicActivity.ready(); });</script></body>');

describe('interactive policy through the production content adapter', () => {
  it('pins only new deep-interaction requests and leaves saved or unpinned requests alone', () => {
    expect(newInteractiveGenerationPins({ generationMode: 'deep-interaction' })).toEqual({ interactiveGenerationPolicy: exploration });
    expect(newInteractiveGenerationPins({ generationMode: 'standard' }).interactiveGenerationPolicy).toBeUndefined();
    expect(newInteractiveGenerationPins({}).interactiveGenerationPolicy).toBeUndefined();
    for (const policy of [undefined, 'baseline-interactive-v1', 'baseline-interactive-v2', exploration] as const) {
      const active = activeInteractiveGenerationPolicy({ generationMode: 'deep-interaction', interactiveGenerationPolicy: policy });
      expect(active).toBe(policy);
      expect(activeInteractiveGenerationPolicy({ generationMode: 'standard', interactiveGenerationPolicy: policy })).toBeUndefined();
      const original: SceneOutline = { ...base, interactiveGenerationPolicy: exploration };
      expect(withInteractiveGenerationPolicy(original, active).interactiveGenerationPolicy).toBe(policy);
      expect(original.interactiveGenerationPolicy).toBe(exploration);
    }
  });

  it.each(['simulation', 'diagram', 'game', 'visualization3d', 'code'] as const)(
    'keeps %s authoring to one model call with one complete task and an isolated budget reference', async widgetType => {
      const asyncRuntime = widgetType === 'code' || widgetType === 'visualization3d';
      const outline: SceneOutline = { ...base, widgetType, interactiveGenerationPolicy: exploration };
      const call = vi.fn().mockResolvedValue(asyncRuntime ? explicit : managed);
      const budget = vi.fn();
      const options: SceneContentOptions = { interactiveActivityLifecycle: 'player-managed-v1', interactiveExecutionPolicy: 'learner-paced-v1',
        interactivePresentationPolicy: 'semantic-fields-v1', stableCanvasLayout: true, usePlannedInteractiveOperations: true,
        onInteractiveBudgetReference: budget,
        canonicalNarration: { pageId: 's2', segments: [{ pageId: 's2', id: 'talk', semanticIds: [], text: '实际口播唯一标记' }] },
        referenceMaterials: [{ id: 'source', fileName: '教学资料', mimeType: 'text/plain', content: '显微镜视野变化，采用资料唯一标记。' }],
      };
      const result = await generateSceneContent(outline, call, options);
      expect(result).toMatchObject({ widgetType, executionPolicy: 'learner-paced-v1', initialVisibleTargetIds: ['lens'] });
      if (asyncRuntime) expect(result).not.toHaveProperty('activityLifecycle');
      else expect(result).toMatchObject({ activityLifecycle: 'player-managed-v1' });
      expect(call).toHaveBeenCalledOnce();
      expect(budget).toHaveBeenCalledOnce();
      expect(budget.mock.invocationCallOrder[0]).toBeLessThan(call.mock.invocationCallOrder[0]!);
      const [system, prompt] = call.mock.calls[0] as [string, string];
      expect(system).toContain('semantic rows');
      expect(system).not.toContain('CoTeach teaching enhancement adapter');
      expect(prompt).not.toContain('Display that feedback');
      for (const mark of ['镜型唯一标记', '视野唯一标记', '操作唯一标记', '实际口播唯一标记', '采用资料唯一标记']) {
        expect(prompt.split(mark), mark).toHaveLength(2);
      }
      expect(prompt).not.toContain('window.__maicActivity');
      const reference = budget.mock.calls[0][0];
      expect(reference.prompt.split('镜型唯一标记').length).toBeGreaterThan(2);
      const legacy = vi.fn().mockResolvedValue(explicit);
      await generateSceneContent({ ...outline, interactiveGenerationPolicy: 'baseline-interactive-v2' }, legacy, options);
      expect(legacy).toHaveBeenCalledOnce();
      expect(legacy.mock.calls[0]?.slice(0, 2)).toEqual([reference.system, reference.prompt]);
      expect(budget).toHaveBeenCalledOnce();
      const [oldSystem, oldPrompt] = legacy.mock.calls[0] as [string, string];
      const oldBytes = Buffer.byteLength(oldSystem) + Buffer.byteLength(oldPrompt);
      const newBytes = Buffer.byteLength(system) + Buffer.byteLength(prompt);
      expect(newBytes).toBeLessThan(oldBytes);
      for (const policyVersion of ['course-output-budget-v2', 'course-output-budget-v3'] as const) {
        const previous = createCourseOutputBudget({ resource: 'interactive', policyVersion })(oldSystem, oldPrompt);
        const current = createCourseOutputBudget({ resource: 'interactive', policyVersion, minimumInput: reference })(system, prompt);
        expect(current).toBeGreaterThanOrEqual(previous);
      }
    });
  it('does not infer that async code or WebGL libraries are ready from buttons alone', async () => {
    const call = vi.fn().mockResolvedValue(managed);
    for (const widgetType of ['code', 'visualization3d'] as const) {
      expect(await generateSceneContent({ ...base, widgetType, interactiveGenerationPolicy: exploration }, call,
        { interactiveExecutionPolicy: 'learner-paced-v1', interactiveActivityLifecycle: 'player-managed-v1' })).toBeNull();
    }
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('resolves an explicit nested executor before choosing the lifecycle', async () => {
    const call = vi.fn().mockResolvedValue(managed);
    const result = await generateSceneContent({ ...base, widgetType: undefined, interactiveGenerationPolicy: exploration,
      widgetOutline: { ...base.widgetOutline, widgetType: 'diagram' } }, call,
    { interactiveExecutionPolicy: 'learner-paced-v1', interactiveActivityLifecycle: 'player-managed-v1' });
    expect(result).toMatchObject({ widgetType: 'diagram', activityLifecycle: 'player-managed-v1' });
    expect(call.mock.calls[0][0]).toContain('Interactive diagram');
  });
});
