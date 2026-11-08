import { describe, expect, it } from 'vitest';
import { isPreviousMeasuredDiagramPrompt, restoredComponentAuthoringContract, restorePublishedMeasuredDiagramPrompt } from '../src/restored-component-authoring-contract.js';

const outline = { visualIntent: { representation: 'native-diagram' as const, observationGoal: '检查真实关系', diagram: {
  topology: 'graph' as const, nodes: [{ id: 'a', label: '观察' }, { id: 'b', label: '检验' }], edges: [{ from: 'a', to: 'b', label: '用证据' }],
} } };
const allocations = [{ width: 880, height: 272 }];
const prompt = (advice: boolean | 'v1' | 'v2') => `original evidence\n${restoredComponentAuthoringContract(outline, allocations, advice).user}\noriginal narration`;

describe('graphical relationship authoring migration', () => {
  it('offers optional provenance for whole-page composition without rewriting the archived reference contract', () => {
    const content = [{ id: 'statement', text: '行动与后续状态之间出现依赖。', required: true }];
    const legacy = restoredComponentAuthoringContract(outline, allocations, false, undefined, content);
    const whole = restoredComponentAuthoringContract(outline, allocations, false, undefined, content, undefined, undefined, true);
    expect(whole.system).toContain('sourceContentIds');
    expect(whole.system).toContain('Accurately condense or combine source points');
    expect(whole.user).toContain(JSON.stringify(content));
    expect(whole.user).toContain(JSON.stringify(outline.visualIntent.diagram));
    expect(whole.user).toContain('one complete native drawing or exactly one local diagram component');
    expect(whole.system).toContain('Never include both copies');
    expect(whole.user).not.toContain('Required display-reference ids');
    expect(whole.system).not.toContain('host owns the adopted point text');
    expect(legacy.user).toContain('Required display-reference ids');
    expect(restoredComponentAuthoringContract(outline, allocations, false, undefined, content)).toEqual(legacy);
  });
  it('opts into actual adopted reference slots without changing the published contract when the catalog is absent', () => {
    const legacy = restoredComponentAuthoringContract(outline, allocations);
    const content = [{ id: 'statement', text: '行动与后续状态之间出现依赖。', required: true }];
    const current = restoredComponentAuthoringContract(outline, allocations, false, undefined, content);
    expect(restoredComponentAuthoringContract(outline, allocations, false, undefined, undefined, [])).toEqual(legacy);
    expect(current.system).toContain(legacy.system);
    expect(current.user).toContain(legacy.user);
    expect(current.system).toContain('host owns the adopted point text');
    expect(current.system).toContain('actual JSON PROPERTIES on display slots');
    expect(current.system).toContain('native table DATA CELLS');
    expect(current.system).toContain('There is no missing-point insertion afterward');
    expect(current.system).toContain('produce truthful diagnostics');
    expect(current.system).not.toContain('will reject the response');
    expect(current.user).toContain(JSON.stringify(content));
    expect(current.user).toContain('"contentRef":"statement"');
    expect(current.user).not.toContain('placementRef');
  });
  it('requests real node cards and routes with measured compaction instead of prose', () => {
    const current = prompt(false);
    expect(current).toContain('RELATIONSHIP_GRAPHICAL_PRESENTATION_V3');
    expect(current).toContain('rounded node cards');
    expect(current).toContain('one complete static frame');
    expect(current).toContain('Capacity must never introduce steps');
  });

  it.each([true, 'v1', 'v2'] as const)('preserves the exact published %s request and rejects changed surrounding evidence', (advice) => {
    const current = prompt(false), saved = prompt(advice);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved)).toBe(true);
    expect(restorePublishedMeasuredDiagramPrompt(outline, current, saved)).toBe(saved);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved.replace('original evidence', 'different evidence'))).toBe(false);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved + '\nchanged instructions')).toBe(false);
  });

  it('restores the complete published host reservation when measured height changes from 360 to 320', () => {
    const wrap = (height: number) => `original evidence\n${restoredComponentAuthoringContract(outline,
      [{ width: 900, height: 200 }, { width: 440, height }], false,
      { left: 510, top: 126, width: 440, height }).user}\noriginal narration`;
    const current = wrap(320), saved = wrap(360);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved)).toBe(true);
    expect(restorePublishedMeasuredDiagramPrompt(outline, current, saved)).toBe(saved);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved.replace('original evidence', 'changed source'))).toBe(false);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved + '\nchanged narration')).toBe(false);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, prompt(false))).toBe(false);
    expect(restorePublishedMeasuredDiagramPrompt(outline, current, prompt(false))).toBeNull();

    const originalRectangle = '{"left":510,"top":126,"width":440,"height":360}';
    for (const rectangle of [
      { left: 510, top: 126, width: 440, height: 350 }, // not an adopted measured pair
      { left: 511, top: 126, width: 440, height: 360 }, // outside safe page bounds
      { left: 510, top: 153, width: 440, height: 360 },
      { left: 510, top: 49, width: 440, height: 360 },
      { left: 510, top: 126, width: 440, height: 360, extra: true },
      { left: 510, top: 126, width: 440 },
      { left: 510, top: 126, width: 440, height: null },
    ]) {
      const malformed = saved.replace(originalRectangle, JSON.stringify(rectangle));
      expect(isPreviousMeasuredDiagramPrompt(outline, current, malformed)).toBe(false);
      expect(restorePublishedMeasuredDiagramPrompt(outline, current, malformed)).toBeNull();
    }
    const duplicate = `${saved}\n. HOST_RESERVED_DIAGRAM_RECTANGLE: ${originalRectangle}`;
    expect(isPreviousMeasuredDiagramPrompt(outline, current, duplicate)).toBe(false);
    expect(restorePublishedMeasuredDiagramPrompt(outline, current, duplicate)).toBeNull();
    const rewritten = saved.replace('Emit the planned diagram at exactly', 'Emit a different diagram at');
    expect(isPreviousMeasuredDiagramPrompt(outline, current, rewritten)).toBe(false);
    expect(restorePublishedMeasuredDiagramPrompt(outline, current, rewritten)).toBeNull();
  });
});
