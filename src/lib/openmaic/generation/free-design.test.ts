// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '../types/generation';
import { EXPERIENCE_POLICY_VERSION, FREE_DESIGN_POLICY_VERSION } from './learner-agency';
import { FREE_DESIGN_HTML, FREE_DESIGN_OUTLINE, freeDesignGap } from './free-design';
import { interactionModePrompt, projectSubjectExperience, teachingInteractionCapabilities } from './interaction-mode-policy';
import { generateSceneContent } from './scene-generator';

const input = { generationMode: 'deep-interaction', generationPolicyVersion: FREE_DESIGN_POLICY_VERSION } as const;
const joint = {
  id: 'joint', order: 1, type: 'interactive', widgetType: 'diagram', interactiveGenerationPolicy: 'baseline-interactive-v3',
  title: 'Hinge', description: 'Unfold the two faces', keyPoints: ['Both faces retain the shared edge.'],
  learningTask: 'Follow the edge as the faces unfold',
  widgetOutline: { designIdea: 'Rotate one face around the common edge' },
  interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['face'], estimatedOperationSec: 25,
    stages: [{ id: 'unfold', targetIds: ['face'], segmentIds: ['s1'], operation: 'Unfold',
      feedback: 'The shared edge stays fixed', completion: 'Continue' }] },
};
const sample = `<!doctype html><html><head></head><body>
  <button id="face" type="button">Unfold</button>
  <button type="button" data-activity-reset>Reset</button><button type="button" data-activity-complete>Continue</button>
  <script>const face=document.querySelector('#face');
  window.maic.mount({angle:0},s=>{face.style.transform='rotateY('+s.angle+'deg)'});
  face.onclick=()=>window.maic.set({angle:90});</script></body></html>`;

describe('free design', () => {
  it('selects a scene without counting controls or demanding taxonomies and readouts', () => {
    expect(teachingInteractionCapabilities(input)).toMatchObject({ interactionSelection: 'free-design-v1' });
    expect(interactionModePrompt(input)).toBe(FREE_DESIGN_OUTLINE);
    expect(interactionModePrompt({ ...input, generationMode: 'standard' })).not.toContain(FREE_DESIGN_OUTLINE);
    expect(freeDesignGap(joint)).toBeUndefined();
    expect(projectSubjectExperience(joint, input).page).toBe(joint);
    expect(projectSubjectExperience(joint, { ...input, generationPolicyVersion: EXPERIENCE_POLICY_VERSION }).page.type).toBe('slide');
    for (const type of ['next', 'radio', 'select', 'drag']) {
      expect(freeDesignGap({ ...joint, widgetOutline: { ...joint.widgetOutline, controls: [{ id: 'face', type }] } })).toBeUndefined();
    }
  });
  it('keeps a complete lecture in place of an empty proposal and protects required work', () => {
    for (const page of [{ ...joint, widgetOutline: {} }, { ...joint, interactionPlan: { stages: [] } },
      { ...joint, widgetOutline: { ...joint.widgetOutline, stateModel: 'finite-choices-v1' } }]) {
      expect(projectSubjectExperience(page, input).page).toMatchObject({ type: 'slide', keyPoints: joint.keyPoints });
      expect(projectSubjectExperience(page, { ...input, teacherBrief: '学生必须亲自操作。' }).page).toBe(page);
      expect(projectSubjectExperience(page, input, ['Drag the hinge.']).page).toBe(page);
    }
  });
  it.each(['simulation', 'diagram', 'game'])('gives the %s designer the true subject and delegates the bridge', async widgetType => {
    const call = vi.fn().mockResolvedValue(sample);
    const result = await generateSceneContent({ ...joint, widgetType } as SceneOutline, call,
      { freeDesign: true, subjectExperience: true, learnerAgency: true, classroomInstruments: true,
        simulationPolicy: 'bound-state-v1', nativePromptVersion: 'v18', interactiveExecutionPolicy: 'learner-paced-v1',
        interactiveActivityLifecycle: 'player-managed-v1' });
    expect(call).toHaveBeenCalledTimes(1);
    const [system, user] = call.mock.calls[0];
    expect(system).toBe(FREE_DESIGN_HTML);
    expect(system).not.toMatch(/__maicSync|data-maic-gauge|widgetOutline.experience/);
    expect(user).toContain(joint.widgetOutline.designIdea);
    expect(user).toContain(joint.interactionPlan.stages[0].feedback);
    expect(result).toMatchObject({ activityLifecycle: 'player-managed-v1', html: expect.stringContaining('data-maic-free-design') });
  });
});
