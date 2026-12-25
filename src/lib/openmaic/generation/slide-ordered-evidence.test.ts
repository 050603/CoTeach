import { describe, expect, it, vi } from 'vitest';
import type { PageDisplayGroup } from '@openmaic/generation';
import { generateOpenMaicBaselineContent } from './openmaic-baseline';
import { orderedSlideEvidence } from './slide-ordered-evidence';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import { prepareRestoredSlidePrompt } from './restored-slide-prompt';
import { projectPageDisplayGroups } from '@/lib/course-design/page-display-groups';

type Comparison = Extract<PageDisplayGroup, { kind: 'comparison' }>;
const passage = `levels = [1, 1, 4, 6]
reserve = 2
for level in levels:
    if level >= 4:
        reserve += level
四轮结束时 reserve 依次是 2、2、6、12。`;
const comparison = (): Comparison => ({
  kind: 'comparison', subjects: ['基准', '固定增量'], rows: [
    { dimension: '触发与更新', values: ['level >= 4；reserve += level', 'level >= 4；reserve += 3'] },
    { dimension: '各轮结束后的 reserve', values: ['2、2、6、12', '2、2、2、5、8'] },
  ],
});
const stock = (): Comparison => ({
  kind: 'comparison', subjects: ['甲组', '乙组'], rows: [{ dimension: '每月末库存', values: ['4、4、6、9', '2、3、5'] }],
});
const material = '甲组库存初值为4。甲组每月末库存依次为4、6、9。乙组每月末库存依次为2、3、5。';
const table = (g: Comparison) => ({
  elements: [{ id: 'observations', type: 'table', width: 850, height: 206, left: 60, top: 150, rotate: 0,
    colWidths: [0.3, 0.35, 0.35], cellMinHeight: 40, outline: { width: 1, color: '#112233', style: 'solid' },
    data: [['指标', ...g.subjects], ...g.rows.map(r => [r.dimension, ...r.values])].map((row, i) =>
      row.map((text, j) => ({ text, id: `c${i}-${j}`, rowspan: 1, colspan: 1, style: { fontsize: '18px' } }))) }],
});
function diagnostics(g: Comparison, sources: string[], narration: string[] = []) {
  const plan = orderedSlideEvidence(sources, narration);
  plan.groups([g]);
  return plan.diagnostics(table(g) as GeneratedSlideContent);
}

describe('ordered slide evidence', () => {
  it('removes only a verified extra initial state, retaining actual repeated values, layout, and the saved plan', () => {
    const input = comparison();
    const plan = orderedSlideEvidence([passage], []);
    const [corrected] = plan.groups([input])! as Comparison[];
    expect(corrected!.rows[1]!.values).toEqual(['2、2、6、12', '2、2、5、8']);
    expect(input).toEqual(comparison());
    const page = table(input);
    expect(plan.diagnostics(page as GeneratedSlideContent)).toEqual([expect.stringContaining('初值')]);
    plan.repairTable(page);
    expect(page).toEqual(table(corrected!));
    expect(plan.diagnostics(page as GeneratedSlideContent)).toEqual([]);
  });

  it('binds a non-code observation by measure and owner, leaving unrelated lists and other columns alone', () => {
    const page = table(stock());
    orderedSlideEvidence([material], ['其他组每月末库存依次为1、4、7。']).repairTable(page);
    expect(page.elements[0]!.data[1]!.map(c => c.text)).toEqual(['每月末库存', '4、6、9', '2、3、5']);
  });

  it('reports exact name-bound disagreements, including equal lengths, without overwriting prose or mutating a draft', () => {
    const input = stock();
    const spoken = ['甲组每月末库存依次为4、6、8。'];
    const page = table(input);
    const evidence = orderedSlideEvidence([material], spoken);
    evidence.repairTable(page);
    expect(page).toEqual(table(input));
    expect(diagnostics(input, [material], spoken)).toEqual([expect.stringContaining('不同序列')]);
    input.rows[0]!.values[0] = '4、7、9';
    expect(diagnostics(input, [material])).toEqual([expect.stringContaining('已采用原文')]);
    expect(diagnostics(input, [], spoken)).toEqual([expect.stringContaining('实际讲稿')]);
  });

  it('keeps a length mismatch for review when the suffix is not proved', () => {
    const input = comparison();
    input.rows[1]!.values[1] = '2、2、3、5、8';
    expect(orderedSlideEvidence([passage], []).groups([input])).toEqual([input]);
    expect(diagnostics(input, [passage])).toEqual([expect.stringContaining('推算'), expect.stringContaining('各列分别有')]);
  });

  it('does not project the same snippet across tables or infer around a second assignment or extra update', () => {
    for (const code of [passage.replace('for level', 'reserve = 2\nfor level'),
      passage.replace('reserve += level', 'reserve += level\n        reserve += 0'), passage.replace('if level', 'break\n    if level')]) {
      expect(orderedSlideEvidence([code], []).groups([comparison()])).toEqual([comparison()]);
      expect(diagnostics(comparison(), [code])).toEqual([expect.stringContaining('各列分别有')]);
    }
    const plan = orderedSlideEvidence([passage], []);
    plan.groups([comparison()]);
    const other = comparison();
    other.subjects[1] = '另一组';
    const page = table(other);
    plan.repairTable(page);
    expect(page).toEqual(table(other));
  });

  it('declines ambiguous data, alternate inputs, different durations, and lists explicitly containing a start', () => {
    const cases = [comparison(), comparison(), comparison(), comparison()];
    cases[1]!.subjects[1] = '换用不同输入';
    cases[2]!.rows[1]!.dimension = '初值及每轮结束后的 reserve';
    cases[3]!.subjects[1] = '五轮实验';
    for (const [i, input] of cases.entries()) {
      const sources = i === 0 ? [passage, passage.replace('4, 6', '5, 7')] : [passage];
      expect(orderedSlideEvidence(sources, []).groups([input])).toEqual([input]);
      expect(diagnostics(input, sources)).toEqual(i === 0 ? [expect.stringContaining('各列分别有')] : []);
    }
    expect(diagnostics(stock(), [])).toEqual([]);
  });

  it.each(['v17', 'v18'] as const)('gates corrected plan, native table and prompt as one %s pass', async version => {
    const g = stock();
    const page = { id: 'stock', order: 0, title: '比较库存变动', type: 'slide', description: '按月观察库存',
      keyPoints: projectPageDisplayGroups([g]), displayGroups: [g], teachingMaterialDisplayGroups: [g],
      audience: 'student', generationPurpose: 'knowledge-teaching', knowledgePointIds: ['ref'] } as SceneOutline;
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify(table(g)));
    const output = await generateOpenMaicBaselineContent(page, call, {
      nativePromptVersion: version,
      sourceEvidence: { items: [{ id: 'id', title: '记录', content: material, kind: 'source-block',
        source: { sourceBlockId: 'block', textbookId: 'book', revisionId: 'rev' } }], mappings: [], selections: [] } as never,
      sourceKnowledgePoints: [{ id: 'ref', evidenceItemIds: ['id'] }],
    }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const prepared = prepareRestoredSlidePrompt(...call.mock.calls[0]!);
    expect(prepared.system.includes('one result per observed step')).toBe(version === 'v18');
    expect(prepared.system).toContain('coreVisibleResponsibilities');
    expect(prepared.prompt.includes('4、4、6、9')).toBe(version === 'v17');
    const element = output.elements.find(e => e.type === 'table');
    expect(element?.data[1]![1]!.text).toBe(version === 'v18' ? '4、6、9' : '4、4、6、9');
    expect(page.displayGroups).toEqual([stock()]);
  });
});
