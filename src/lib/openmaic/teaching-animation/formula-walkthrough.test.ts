import { describe, it, expect, vi } from 'vitest';
import { generateManuscriptVisualActions } from '../generation/manuscript-visual-actions';
import type { SceneOutline } from '../types/generation';
import { compileFormulaWalkthrough, parseFormulaWalkthrough } from './formula-walkthrough';
import { restoreTeachingAnimationResources } from '../generation/manuscript-teaching-animations';
import { planTeachingAnimations, teachingAnimationAt } from './timeline';

const plan = { formula: 'A=bh', steps: [
  { label: '确定底边', speechQuote: '底边是四厘米', latex: 'b=4' },
  { label: '代入垂直高度', speechQuote: '对应的高是三厘米', latex: 'A=4\\times3', explanation: '底乘对应的高得到面积。' },
], exitQuote: '回到这张图' };
const segments = [{ id: 'a', pageId: 'p', text: '先看平行四边形。底边是四厘米。', semanticIds: [] },
  { id: 'b', pageId: 'p', text: '对应的高是三厘米。回到这张图，你能指出哪两条线段吗？', semanticIds: [] }];

describe('formula board bound to an adopted lesson', () => {
  it('retains mathematical subscripts while dropping the textbook equation number', () => {
    const latex = String.raw`x_{t-1}=\begin{pmatrix}1&2\\3&4\end{pmatrix}`;
    const numbered = latex + String.raw`\tag*{\text{5.1}}`;
    const raw = { ...plan, formula: numbered, steps: plan.steps.map(step => ({ ...step, latex: step.latex + String.raw`\tag{5.1}` })) };
    expect(parseFormulaWalkthrough(raw)).toEqual({ ...plan, formula: latex });
    expect(raw.formula).toBe(numbered);
  });
  it('requires unique ordered quotes and a later return to the slide', () => {
    expect(compileFormulaWalkthrough('p', '底和高', plan, segments)).toBeDefined();
    for (const invalid of [{ ...plan, steps: [...plan.steps].reverse() }, { ...plan, exitQuote: plan.steps[0].speechQuote },
      { ...plan, exitQuote: '另一页的话' }]) {
      expect(compileFormulaWalkthrough('p', '底和高', invalid, segments)).toBeUndefined();
    }
    expect(compileFormulaWalkthrough('p', '底和高', plan, [...segments, ...segments])).toBeUndefined();
  });
  it('persists executable formula states, reveals each on its own phrase, and exits at the saved return phrase', async () => {
    const outline = { id: 'p', type: 'slide', title: '底和高', description: '', keyPoints: [], order: 0,
      teachingBrief: { sectionLecturePolicy: 'progressive-explanation-v4', teachingPlan: {
        teachingSurface: 'mixed', formulaWalkthrough: plan } } } as unknown as SceneOutline;
    const aiCall = vi.fn(async () => JSON.stringify({ pageId: 'p', cues: [] }));
    const common = { outline, narration: { pageId: 'p', segments }, content: { elements: [] }, aiCall,
      teachingAnimationPolicy: 'teaching-animation-v5' as const, teachingAnimationAuthoringVersion: 'planned-ppt-routing-v1' as const };
    const result = await generateManuscriptVisualActions({ ...common, enableInteractiveWhiteboard: true });
    expect(aiCall.mock.calls).toHaveLength(1);
    const [resource] = restoreTeachingAnimationResources(result.teachingAnimations, result.actions, common.teachingAnimationPolicy)!;
    expect(resource.beats.map(b => b.goal)).toEqual(plan.steps.map(s => s.label));
    const timeline = planTeachingAnimations({ actions: result.actions, teachingAnimations: [resource] });
    expect(timeline.diagnostics).toEqual([]);
    const at = (id: string, position: number) => teachingAnimationAt(timeline, { speechId: id, unit: 'character', position }).cursor;
    expect(at('a', 0)).toBeNull();
    expect(at('a', segments[0].text.indexOf(plan.steps[0].speechQuote))?.beatIndex).toBe(0);
    expect(at('b', 0)?.beatIndex).toBe(1);
    expect(at('b', segments[1].text.indexOf(plan.exitQuote))).toBeNull();
    const disabled = await generateManuscriptVisualActions({ ...common, enableInteractiveWhiteboard: false });
    expect(disabled.teachingAnimations ?? []).toEqual([]);
  });
});
