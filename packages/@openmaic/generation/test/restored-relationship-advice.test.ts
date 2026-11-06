import { describe, expect, it } from 'vitest';
import { isPreviousMeasuredDiagramPrompt, restoredComponentAuthoringContract, restorePublishedMeasuredDiagramPrompt } from '../src/restored-component-authoring-contract.js';

const outline = { visualIntent: { representation: 'native-diagram' as const, observationGoal: '检查真实关系', diagram: {
  topology: 'graph' as const, nodes: [{ id: 'a', label: '观察' }, { id: 'b', label: '检验' }], edges: [{ from: 'a', to: 'b', label: '用证据' }],
} } };
const allocations = [{ width: 880, height: 272 }];
const prompt = (advice: boolean | 'v1') => `original evidence\n${restoredComponentAuthoringContract(outline, allocations, advice).user}\noriginal narration`;

describe('graphical relationship authoring migration', () => {
  it('requests real node cards and routes with measured compaction instead of prose', () => {
    const current = prompt(false);
    expect(current).toContain('RELATIONSHIP_GRAPHICAL_PRESENTATION_V2');
    expect(current).toContain('rounded node cards');
    expect(current).toContain('18px or 16px');
    expect(current).toContain('instead of converting the graph into a prose paragraph');
  });

  it.each([true, 'v1'] as const)('preserves the exact published %s request and rejects changed surrounding evidence', (advice) => {
    const current = prompt(false), saved = prompt(advice);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved)).toBe(true);
    expect(restorePublishedMeasuredDiagramPrompt(outline, current, saved)).toBe(saved);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved.replace('original evidence', 'different evidence'))).toBe(false);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, saved + '\nchanged instructions')).toBe(false);
  });
});
