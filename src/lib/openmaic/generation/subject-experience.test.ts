// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '../types/generation';
import { EXPERIENCE_POLICY_VERSION, LEARNER_AGENCY_POLICY_VERSION } from './learner-agency';
import { EXPERIENCE_OUTLINE, EXPERIENCE_RENDERING, experienceGap } from './subject-experience';
import { applyInteractionModeToOutlines, interactionModePrompt, projectSubjectExperience, upfrontInteractionPlanningPrompt } from './interaction-mode-policy';
import { generateSceneContent } from './scene-generator';

const request = { generationMode: 'deep-interaction', generationPolicyVersion: EXPERIENCE_POLICY_VERSION } as const;
const stage = { id: 'detail', targetIds: ['detail'], segmentIds: ['s1'], operation: 'Unfold the joint', feedback: 'The two edges coincide', completion: 'continue' };
const exp = { mode: 'guided', effect: 'structure', subject: 'two faces of a box',
  before: 'shared edge seen end on', after: 'the same edge visible on both faces', insight: 'these edges coincide when folded' };
const guided = { type: 'interactive', widgetType: 'diagram', title: 'Shared edges', order: 1, id: 'case',
  keyPoints: ['The faces share this edge.'], description: 'Study the shared edge', learningTask: 'Follow the edge as the box unfolds',
  widgetOutline: { experience: exp, controls: [{ id: 'detail', type: 'next', label: 'Unfold' }], readouts: [{ id: 'edge', label: 'Edge' }] },
  interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['detail'], estimatedOperationSec: 25, stages: [stage] } } as const;
const weak = { ...guided, widgetOutline: { ...guided.widgetOutline, experience: { ...exp, effect: 'caption' } } };

describe('subject experience preflight', () => {
  it('permits guided observation and free manipulation without setting page quotas', () => {
    expect(interactionModePrompt(request)).toBe(EXPERIENCE_OUTLINE);
    expect(upfrontInteractionPlanningPrompt(request)).toContain('默认用 PPT');
    expect(experienceGap(guided)).toBeUndefined();
    const free = { ...guided, widgetOutline: { ...guided.widgetOutline,
      controls: [{ id: 'detail', type: 'range' }], experience: { ...exp, mode: 'explore', effect: 'view' } } };
    expect(experienceGap(free)).toBeUndefined();
    expect(experienceGap({ ...free, widgetOutline: { ...free.widgetOutline,
      controls: [{ id: 'detail', type: 'select' }] } })).toBeTruthy();
    expect(projectSubjectExperience(guided, request).page).toBe(guided);
    expect(projectSubjectExperience(free, request).page).toBe(free);
  });
  it('cannot buy an optional widget just by naming it a visual experience', () => {
    for (const w of [weak.widgetOutline, {}, { ...guided.widgetOutline, experience: { ...exp, before: exp.after } },
      { ...guided.widgetOutline, controls: [] }, { ...guided.widgetOutline, stateModel: 'finite-choices-v1' },
      { ...guided.widgetOutline, keyVariables: [{ allowedValues: ['A', 'B'] }],
        controls: [{ type: 'draggable-token' }, { type: 'draggable-token' }, { type: 'drop-target' }] }]) {
      const page = projectSubjectExperience({ ...guided, widgetOutline: w }, request, ['Two faces meet here.']).page;
      expect(page).toMatchObject({ type: 'slide', keyPoints: guided.keyPoints });
      expect(page).not.toHaveProperty('interactionPlan');
      expect(page).not.toHaveProperty('widgetOutline');
    }
    expect(experienceGap({ ...guided, interactionPlan: { stages: [] } })).toBeTruthy();
  });
  it('only acts on new proposals and preserves required activities and speech', () => {
    const old = { ...request, generationPolicyVersion: LEARNER_AGENCY_POLICY_VERSION } as const;
    const outline = weak as unknown as SceneOutline;
    expect(applyInteractionModeToOutlines([outline], request)[0]).toBe(outline);
    expect(applyInteractionModeToOutlines([outline], old, true)[0]).toBe(outline);
    expect(applyInteractionModeToOutlines([outline], request, true)[0]?.type).toBe('slide');
    expect(projectSubjectExperience(weak, { ...request, teacherBrief: '学生必须亲自操作。' }).page).toBe(weak);
    for (const speech of ['你可以继续调节焦点', '请拖动后再把观察角度改为直角。', 'Adjust the slider.', '把对象移到画面上方再换成另一组。']) {
      expect(projectSubjectExperience(weak, request, [speech]).page).toBe(weak);
    }
    expect(projectSubjectExperience(weak, request, ['点击按钮后拖动手柄']).page).toBe(weak);
    expect(projectSubjectExperience({ ...weak, keyPoints: [] }, request).page.type).toBe('interactive');
  });
  it('passes the visible plan once, without the former dashboard or forced revision contract', async () => {
    const outline = { ...guided, interactiveGenerationPolicy: 'baseline-interactive-v3' } as unknown as SceneOutline;
    const stop = new Error('Captured the request');
    const call = vi.fn().mockRejectedValue(stop);
    await generateSceneContent(outline, call, { subjectExperience: true, learnerAgency: true, classroomInstruments: true,
      simulationPolicy: 'bound-state-v1', nativePromptVersion: 'v18', interactiveExecutionPolicy: 'learner-paced-v1',
      interactiveActivityLifecycle: 'player-managed-v1' }).catch(error => expect(error).toBe(stop));
    expect(call).toHaveBeenCalledOnce();
    const [system, user] = call.mock.calls[0];
    expect(system).toContain(EXPERIENCE_RENDERING);
    expect(system).toContain('__maicSync.register');
    expect(system).not.toMatch(/The host provides a sky blue|Give the primary reading|learner’s revisions/);
    expect(user).toContain(exp.insight);
  });
});
