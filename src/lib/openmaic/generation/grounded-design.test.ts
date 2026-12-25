// @vitest-environment node
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { installFreeDesignRuntime } from './free-design-runtime';
import { expandEntryFocus, GROUNDED_SELECTION } from './grounded-design';
import { interactionModePrompt, projectSubjectExperience, teachingInteractionCapabilities, upfrontInteractionPlanningPrompt } from './interaction-mode-policy';
import { FREE_DESIGN_POLICY_VERSION, GROUNDED_DESIGN_POLICY_VERSION } from './learner-agency';
import { boundSimulationOptionsForPolicy, resolveCourseGenerationPolicyPins } from './course-generation-policy';

const input = { generationMode: 'deep-interaction', generationPolicyVersion: GROUNDED_DESIGN_POLICY_VERSION } as const;
const step = { operation: '点击条目', feedback: '显示对应的解释', targetIds: ['index'] };
const page = { type: 'interactive', title: '对照表', widgetType: 'diagram', widgetOutline: { designIdea: '翻开解释' },
  keyPoints: ['甲和乙各有原文依据'], interactionPlan: { stages: [step] } };

describe('grounded design', () => {
  it('leaves saved designs and their render inputs pinned', () => {
    const old = resolveCourseGenerationPolicyPins({ generationPolicyVersion: FREE_DESIGN_POLICY_VERSION }, 'saved-job');
    expect(old.generationPolicyVersion).toBe(FREE_DESIGN_POLICY_VERSION);
    expect(boundSimulationOptionsForPolicy(old.generationPolicyVersion)).not.toHaveProperty('groundedDesign');
    expect(teachingInteractionCapabilities(input).interactionSelection).toBe(GROUNDED_SELECTION);
    expect(boundSimulationOptionsForPolicy(input.generationPolicyVersion)).toMatchObject({ groundedDesign: true, freeDesign: true });
    const previous = { ...input, generationPolicyVersion: FREE_DESIGN_POLICY_VERSION } as const;
    expect(upfrontInteractionPlanningPrompt(input)).toBe(upfrontInteractionPlanningPrompt(previous));
    expect(interactionModePrompt(input)).toBe(interactionModePrompt(previous));
  });

  it('projects pure disclosures only when the existing lecture is self-contained', () => {
    const projected = projectSubjectExperience(page, input, ['看两条材料的相同点。']);
    expect(projected.page).toEqual({ type: 'slide', title: page.title, keyPoints: page.keyPoints });
    expect(projectSubjectExperience(page, { ...input, generationPolicyVersion: FREE_DESIGN_POLICY_VERSION }).page).toBe(page);
    expect(projectSubjectExperience(page, { ...input, teacherBrief: '请保留互动页' }).page).toBe(page);
    expect(projectSubjectExperience(page, input, ['请点击两处位置。']).page).toBe(page);
    expect(projectSubjectExperience({ ...page, keyPoints: [] }, input).page.type).toBe('interactive');
    for (const feedback of ['显示对应的解释和剖面变化', '露出遮挡的内部构件', 'The parts separate']) {
      const inspect = { ...page, interactionPlan: { stages: [step, { ...step, feedback }] } };
      expect(projectSubjectExperience(inspect, input).page).toBe(inspect);
    }
  });

  it('shares a real entry focus without rewriting explicit controls or response bindings', () => {
    const plan = { focusId: 'hinge', initialVisibleTargetIds: ['pin'],
      stages: [{ id: 'fold', feedback: 'turn' }, { ...step, responseEvidenceIds: ['p'] }] };
    expect(expandEntryFocus({ interactionPlan: plan }).interactionPlan).toEqual({
      initialVisibleTargetIds: ['hinge', 'pin'],
      stages: [{ id: 'fold', feedback: 'turn', targetIds: ['hinge'] }, plan.stages[1]],
    });
    expect(plan.stages[0]).not.toHaveProperty('targetIds');
    expect(expandEntryFocus(page)).toBe(page);
  });

  it('uses the same geometry in reversed scales, quadrants and arrowheads without changing legacy pages', () => {
    const original = '<html><head></head><body></body></html>';
    const api = (grounded: boolean) => {
      const html = installFreeDesignRuntime(original, grounded);
      const source = html.split('<script data-maic-free-design>')[1].split('</script>')[0];
      const target = { addEventListener() {} };
      return runInNewContext(source + ';window.maic', { window: target, document: target },
        { timeout: 500, contextCodeGeneration: { strings: false, wasm: false } });
    };
    expect(api(false).arrow).toBeUndefined();
    const { map, polar, arrow } = api(true);
    expect(map(2, 0, 8, 60, -60)).toBe(30);
    expect(map(1, 3, -1, -8, 8)).toBe(0);
    expect(() => map(0, 1, 1, 2, 3)).toThrow();
    expect(polar(0, 1, 10, 90)[1]).toBeCloseTo(11);
    expect(polar(1, 0, 10, 180)[0]).toBeCloseTo(-9);
    expect(arrow(1, 1, 1, 1)).toBe('');
    for (const [x, y] of [[10, 0], [0, 7], [-8, 1], [-2, -3]]) {
      const path = arrow(0, 0, x, y, 5).split(' ').filter((s: string) => !['M', 'L'].includes(s)).map(Number);
      expect(path.slice(2, 4)).toEqual([x, y]);
      expect(path.slice(6, 8)).toEqual([x, y]);
      for (const i of [4, 8]) expect((x-path[i])*x + (y-path[i+1])*y).toBeGreaterThan(0);
    }
  });
});
