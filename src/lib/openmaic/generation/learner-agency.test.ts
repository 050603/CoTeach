// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '../types/generation';
import { LEARNER_AGENCY_POLICY_VERSION, LEARNER_AGENCY_RENDERING } from './learner-agency';
import { interactionModePrompt, projectLearnerExploration, teachingInteractionCapabilities, upfrontInteractionPlanningPrompt } from './interaction-mode-policy';
import { generateSceneContent } from './scene-generator';

const enabled = { generationMode: 'deep-interaction', generationPolicyVersion: LEARNER_AGENCY_POLICY_VERSION } as const;
const archived = { ...enabled, generationPolicyVersion: 'course-first-pass-v73-classroom-instruments' } as const;
const select = { id: 'sample', type: 'select', label: 'Sample', initialValue: 'a', options: [
  { value: 'a', label: 'A' }, { value: 'b', label: 'B' },
] };
const groups = [{ kind: 'comparison' as const, subjects: ['A', 'B'], rows: [{ dimension: 'Length', values: ['5 cm', '6 cm'] }] }];
const plan = { version: 'guided-operation-v1' as const, estimatedOperationSec: 20,
  initialVisibleTargetIds: ['sample', 'result'],
  stages: [{ id: 'a', targetIds: ['sample'], segmentIds: ['s'], operation: 'Change sample',
    feedback: 'Inspect size', completion: 'Continue' }] };
const comparison = { type: 'interactive', title: 'Sample sizes', widgetType: 'simulation', displayGroups: groups,
  widgetOutline: { stateModel: 'finite-choices-v1', controls: [select] }, interactionPlan: plan } as const;

describe('learner-directed planning', () => {
  it('distinguishes building a trial from cycling through outcomes without changing lecture or saved policy', () => {
    expect(interactionModePrompt(enabled)).toContain('widgetOutline.experiment');
    expect(upfrontInteractionPlanningPrompt(enabled)).toContain('并排放在一张 PPT');
    expect(teachingInteractionCapabilities(enabled).interactionSelection).toBe('learner-agency-v1');
    expect(teachingInteractionCapabilities(archived)).not.toHaveProperty('interactionSelection');
    expect(interactionModePrompt(archived)).toBe('');
    for (const version of [enabled, archived]) {
      const standard = { ...version, generationMode: 'standard' as const };
      expect(teachingInteractionCapabilities(standard)).not.toHaveProperty('interactionSelection');
      expect(interactionModePrompt(standard)).not.toContain('widgetOutline.experiment');
    }
  });

  it('uses only a complete adopted comparison as slide content and never removes a required task', () => {
    const speech = ['B is longer than A.'];
    const result = projectLearnerExploration(comparison, enabled, speech);
    expect(result.page).toEqual({ type: 'slide', title: comparison.title, displayGroups: groups });
    expect(comparison).toHaveProperty('interactionPlan');
    for (const input of [archived, { ...enabled, teacherBrief: '让学生亲自切换样本。' },
      { ...enabled, teachingRequirements: { items: [{ responsibility: 'learner-activity', text: 'Compare samples' }] } }]) {
      expect(projectLearnerExploration(comparison, input, speech).page).toBe(comparison);
    }
    for (const uncertain of [[], ['Click either sample.'], ['拖动后比较。']]) {
      expect(projectLearnerExploration(comparison, enabled, uncertain).page).toBe(comparison);
    }
    for (const page of [{ ...comparison, displayGroups: [] },
      { ...comparison, displayGroups: [{ ...groups[0], subjects: ['A', 'C'] }] },
      { ...comparison, widgetOutline: { controls: [select, { type: 'number' }] } },
      { ...comparison, widgetOutline: { controls: [{ ...select, multiple: true }] } }]) {
      expect(projectLearnerExploration(page, enabled, speech).page).toBe(page);
    }
  });

  it.each(['simulation', 'diagram'] as const)('requests a full editable %s even with presets, without a second model call', async widgetType => {
    const outline: SceneOutline = { ...comparison, widgetType, order: 1, id: 'test', description: 'Compare sizes',
      keyPoints: ['Sizes'], interactiveGenerationPolicy: 'baseline-interactive-v3' };
    const stop = new Error('Stop after collecting the first request');
    const call = vi.fn().mockRejectedValue(stop);
    await generateSceneContent(outline, call, { learnerAgency: true, classroomInstruments: true,
      simulationPolicy: 'bound-state-v1', nativePromptVersion: 'v18', interactiveExecutionPolicy: 'learner-paced-v1',
      interactiveActivityLifecycle: 'player-managed-v1' }).catch(error => { expect(error).toBe(stop); });
    expect(call).toHaveBeenCalledOnce();
    const [system, user] = call.mock.calls[0];
    expect(system).toContain(LEARNER_AGENCY_RENDERING);
    expect(system).toContain('HTML5');
    expect(system).not.toContain('Give one row per option');
    expect(system).not.toContain('Keep revealOrder, revealedCount');
    expect(user).toContain('"id":"sample"');
  });
});
