import { describe, expect, it } from 'vitest';
import type { PageDisplayGroup } from '@openmaic/generation';
import { normalizePageTeachingMaterials } from './page-teaching-materials';
import { projectPageDisplayGroups } from './page-display-groups';

function compile(page: Record<string, unknown>, sources: Array<[string, string]> = []) {
  const diagnostics: string[] = [];
  const result = normalizePageTeachingMaterials(page, {
    diagnose: (message) => diagnostics.push(message), sourceTexts: new Map(sources),
  });
  return { result, diagnostics, segments: result.segments as Array<Record<string, unknown>> };
}
const condition = { kind: 'statement', text: '只有设备已校准时，读数才可用于本次比较。' };
const comparison = { kind: 'comparison', subjects: ['甲', '乙'], rows: [
  { dimension: '收益', values: ['8', '5'] }, { dimension: '代价', values: ['3', '1'] },
] };

describe('page teaching material compilation', () => {
  it('projects only adopted conditions and comparison cells beside the complete analysis, retaining concepts and deduplicating', () => {
    const text = '比较甲乙的收益与代价时，先检查设备是否已校准；甲收益8代价3，乙收益5代价1。';
    const page = { displayGroups: [{ kind: 'statement', text: '收益与代价是不同的比较维度。' }, condition],
      teachingMaterials: [{ id: 'case', origin: 'adapted', sourceRefs: ['concept'], displayGroups: [condition, comparison] },
        { id: 'unused', origin: 'fictional', sourceRefs: [], displayGroups: [{ kind: 'statement', text: '未采用的旁例' }] }],
      segments: [{ id: 's', text, caseOrigin: 'source', sourceRefs: ['definition'], materialIds: ['case', 'case'] }] };
    const before = structuredClone(page), { result, segments, diagnostics } = compile(page);
    expect(page).toEqual(before);
    expect(result.displayGroups).toEqual([page.displayGroups[0], condition, comparison]);
    expect(result.teachingMaterialDisplayGroups).toEqual([condition, comparison]);
    expect(projectPageDisplayGroups(result.displayGroups as PageDisplayGroup[])).toEqual([
      '收益与代价是不同的比较维度。', condition.text, '收益：甲，8；乙，5', '代价：甲，3；乙，1',
    ]);
    expect(segments[0]).toMatchObject({ text, materialRefs: ['case'], caseOrigin: 'adapted', sourceRefs: ['definition', 'concept'] });
    expect(diagnostics).toEqual([]);
    expect(JSON.stringify(result.displayGroups)).not.toMatch(/假设|虚构|改编/);
  });

  it('keeps mathematical reasoning without mandatory case material untouched', () => {
    const page = { displayGroups: [{ kind: 'statement', text: '若 a=b 且 b=c，则 a=c。' }],
      segments: [{ id: 'proof', text: '由等式的传递性可以得到结论。', sourceRefs: [] }] };
    expect(compile(page).result).toBe(page);
  });

  it('retains source identity only for complete original sentences with layout changes', () => {
    const { result, segments, diagnostics } = compile({ teachingMaterials: [{ id: 'original', origin: 'source',
      sourceRefs: ['b1'], displayGroups: [{ ...condition, text: '只有设备已校准时，\n读数才可用于本次比较。' }] }],
    segments: [{ id: 's', text: '现在依据这个条件继续分析。', caseOrigin: 'source', materialIds: ['original'] }] },
    [['b1', `先检查设备。${condition.text}然后比较读数。`]]);
    expect(segments[0]).toMatchObject({ caseOrigin: 'source', sourceRefs: ['b1'], materialRefs: ['original'] });
    expect((result.teachingMaterials as Array<Record<string, unknown>>)[0].origin).toBe('source');
    expect(diagnostics).toEqual([]);
  });

  it.each([
    ['missing condition', '读数才可用于本次比较。'],
    ['new parameter', '只有设备已校准时，读数8才可用于本次比较。'],
    ['combined subject', '只有甲设备已校准时，乙的读数才可用于本次比较。'],
  ])('classifies %s as adapted without claiming scattered words establish a source fact', (_name, fact) => {
    const { result, segments, diagnostics } = compile({ teachingMaterials: [{ id: 'm', origin: 'source', sourceRefs: ['b'],
      displayGroups: [{ kind: 'statement', text: fact }] }], segments: [{ id: 's', text: '完整讲稿保留。',
      caseOrigin: 'source', materialIds: ['m'] }] }, [['b', condition.text + '甲设备。乙的读数。8。']]);
    expect(segments[0]).toMatchObject({ text: '完整讲稿保留。', caseOrigin: 'adapted', sourceRefs: ['b'] });
    expect(result.displayGroups).toEqual([{ kind: 'statement', text: fact }]);
    expect((result.teachingMaterials as Array<Record<string, unknown>>)[0].origin).toBe('adapted');
    expect(diagnostics).toHaveLength(1);
  });

  it('does not borrow another page material or choose among conflicting declarations', () => {
    const speech = '保留完整案例分析，供教师核对缺少的材料。';
    const { result, segments, diagnostics } = compile({ displayGroups: [condition], teachingMaterials: [
      { id: 'm', origin: 'fictional', sourceRefs: [], displayGroups: [comparison] },
      { id: 'm', origin: 'fictional', sourceRefs: [], displayGroups: [condition] },
    ], segments: [{ id: 's', text: speech, materialIds: ['m', 'other-page'] }] });
    expect(segments[0]).toMatchObject({ text: speech, materialRefs: [] });
    expect(result.displayGroups).toEqual([condition]);
    expect(result.teachingMaterialDisplayGroups).toBeUndefined();
    expect(diagnostics).toHaveLength(3);
  });

  it('retains unknown references and invalid material shapes as diagnostics without inventing visible facts', () => {
    for (const teachingMaterials of [undefined, {}, [{ id: 'm', origin: 'fictional', displayGroups: [] }]]) {
      const { result, segments, diagnostics } = compile({ teachingMaterials,
        segments: [{ id: 's', text: '不能吞掉的原始讲稿。', materialIds: ['m'] }] });
      expect(segments[0]).toMatchObject({ text: '不能吞掉的原始讲稿。', materialIds: ['m'], materialRefs: [] });
      expect(result.displayGroups).toBeUndefined();
      expect(diagnostics.length).toBeGreaterThan(0);
    }
  });

  it('accepts repeated identical IDs once and carries fictional origin only in metadata', () => {
    const material = { id: 'm', origin: 'fictional', sourceRefs: [], displayGroups: [comparison] };
    const { result, segments, diagnostics } = compile({ teachingMaterials: [material, structuredClone(material)],
      segments: [{ id: 's', text: '观察两种方案。', caseOrigin: 'source', materialIds: ['m'] }] });
    expect(result.displayGroups).toEqual([comparison]);
    expect(segments[0]).toMatchObject({ text: '观察两种方案。', caseOrigin: 'fictional', materialRefs: ['m'] });
    expect(diagnostics).toEqual([]);
  });
});


it('does not merge distinct numeric tokens when checking source facts', () => {
  const diagnostics: string[] = [];
  const result = normalizePageTeachingMaterials({ teachingMaterials: [{ id: 'quantity', origin: 'source',
    sourceRefs: ['source'], displayGroups: [{ kind: 'statement', text: '记录12。' }] }],
  segments: [{ id: 'speech', text: '完整讲解。', materialIds: ['quantity'], caseOrigin: 'source' }] },
  { diagnose: message => diagnostics.push(message), sourceTexts: new Map([['source', '记录1 2。']]) });
  expect((result.segments as Array<{ caseOrigin: string }>)[0]!.caseOrigin).toBe('adapted');
  expect(diagnostics).toHaveLength(1);
});
