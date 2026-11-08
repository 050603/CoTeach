import { describe, expect, it } from 'vitest';
import type { PageDisplayGroup } from '@openmaic/generation';
import { normalizePageDisplayGroups, recoverPageDisplayGroups, pageDisplayComparisonCells, pageDisplayGroupCatalog, projectPageDisplayGroups } from './page-display-groups';

describe('adopted page display references', () => {
  it('accepts an explicit empty prose catalog only with a complete executable diagram', () => {
    const diagram = { topology: 'graph' as const,
      nodes: [{ id: 'a', label: '当前状态' }, { id: 'b', label: '后续状态' }],
      edges: [{ from: 'a', to: 'b', label: '行动改变状态' }] };
    expect(normalizePageDisplayGroups([], diagram)).toEqual([]);
    expect(pageDisplayGroupCatalog(normalizePageDisplayGroups([], diagram)!)).toEqual({ content: [], groups: [] });
    expect(() => normalizePageDisplayGroups([])).toThrow('非空数组');
    expect(() => normalizePageDisplayGroups([], { ...diagram, edges: [{ from: 'a', to: 'unknown' }] })).toThrow();
    expect(() => normalizePageDisplayGroups([], { ...diagram, edges: [] })).toThrow();
    expect(normalizePageDisplayGroups([{ kind: 'statement', text: '仍须显示的限定' }], diagram))
      .toEqual([{ kind: 'statement', text: '仍须显示的限定' }]);
  });
  it('makes a labeled entry mandatory while keeping its whole-row and split-field alternatives optional', () => {
    const groups: PageDisplayGroup[] = [{ kind: 'labeled-rows', rows: [
      { label: '判断标准', content: '不能结合，或者结合后不能延续，都符合条件。' },
      { label: '边界', content: '条件甲可能改变结果，但只有条件乙才标志结论成立。' },
    ] }];
    const old = pageDisplayGroupCatalog(groups), current = pageDisplayGroupCatalog(groups, true);
    expect(current.content).toEqual(old.content); expect(current.groups).toEqual(old.groups);
    expect(old).not.toHaveProperty('requirements');
    expect(current.requirements).toEqual([1, 2].map((index) => ({ id: `display-group-1-row-${index}`,
      alternatives: [[`display-group-1-row-${index}`], [`display-group-1-row-${index}-label`, `display-group-1-row-${index}-content`]] })));
    expect(current.content.every((item) => item.required === false)).toBe(true);
  });
  it('addresses explicit statement, label and comparison cells without rewriting or deduplicating equal values', () => {
    const adoptedStatement = '行动与后续状态之间出现依赖；条件 A|B 保持原义。';
    const groups: PageDisplayGroup[] = [
      { kind: 'statement', text: adoptedStatement },
      { kind: 'labeled-rows', rows: [{ label: '自问三', content: '最终评价何时得到？' }] },
      { kind: 'comparison', subjects: ['序贯', '对抗'], rows: [
        { dimension: '时序依赖', values: ['强', '强'] }, { dimension: '主体', values: ['单个', '多个'] },
      ] },
    ];
    const before = structuredClone(groups);
    const catalog = pageDisplayGroupCatalog(groups);
    expect(catalog.content.map((item) => item.text)).toEqual([
      adoptedStatement, '自问三：最终评价何时得到？', '自问三', '最终评价何时得到？', '序贯', '对抗', '时序依赖', '强', '强', '主体', '单个', '多个',
    ]);
    expect(new Set(catalog.content.map((item) => item.id)).size).toBe(catalog.content.length);
    expect(catalog.groups).toEqual([
      { kind: 'statement', contentRef: 'display-group-1-statement' },
      { kind: 'labeled-rows', rows: [{ rowRef: 'display-group-2-row-1', labelRef: 'display-group-2-row-1-label', contentRef: 'display-group-2-row-1-content' }] },
      { kind: 'comparison', subjectRefs: ['display-group-3-subject-1', 'display-group-3-subject-2'], rows: [
        { dimensionRef: 'display-group-3-row-1-dimension', valueRefs: ['display-group-3-row-1-value-1', 'display-group-3-row-1-value-2'] },
        { dimensionRef: 'display-group-3-row-2-dimension', valueRefs: ['display-group-3-row-2-value-1', 'display-group-3-row-2-value-2'] },
      ] },
    ]);
    expect(groups).toEqual(before);
    expect(pageDisplayGroupCatalog(groups)).toEqual(catalog);
    expect(projectPageDisplayGroups(groups)).toEqual(projectPageDisplayGroups(before));
  });

  it('projects the same comparison fields into real capacity cells, with one navigation heading', () => {
    const group = { kind: 'comparison' as const, subjects: ['甲', '乙'], rows: [
      { dimension: '适用', values: ['条件成立时', '条件不成立时'] },
      { dimension: '边界', values: ['不能推出因果', '不能推出唯一答案'] },
    ] };
    const catalog = pageDisplayGroupCatalog([group]);
    expect(pageDisplayComparisonCells(group)).toEqual([
      ['比较维度', '甲', '乙'], ['适用', '条件成立时', '条件不成立时'], ['边界', '不能推出因果', '不能推出唯一答案'],
    ]);
    expect(pageDisplayComparisonCells(group).flat().slice(1).sort()).toEqual(catalog.content.map((item) => item.text).sort());
  });
});

describe('saved display draft recovery', () => {
  it('retains the complete page when one table describes a single object', () => {
    const raw = [
      { kind: 'statement', text: '同一案例的目标与条件。' },
      { kind: 'comparison', subjects: ['案例中的材料与功能'], rows: [
        { dimension: '观察', values: ['识别两个障碍物，不能遗漏边界。'] },
        { dimension: '选择', values: ['条件允许时绕行，否则停止。'] },
      ] },
      { kind: 'labeled-rows', rows: [{ label: '限定', content: '条件推理，不是实测结果。' }] },
    ];
    const before = structuredClone(raw), recovered = recoverPageDisplayGroups(raw);
    expect(recovered.groups).toEqual([
      raw[0], { kind: 'statement', text: '案例中的材料与功能' },
      { kind: 'labeled-rows', rows: [
        { label: '观察', content: '识别两个障碍物，不能遗漏边界。' },
        { label: '选择', content: '条件允许时绕行，否则停止。' },
      ] }, raw[2],
    ]);
    expect(recovered.diagnostics).toEqual([expect.stringContaining('单对象表格')]);
    expect(raw).toEqual(before);
    expect(() => normalizePageDisplayGroups(raw)).toThrow();
    // Capacity and native authoring consume the same recovered material.
    expect(pageDisplayGroupCatalog(recovered.groups!).content.map(item => item.text))
      .toContain('观察：识别两个障碍物，不能遗漏边界。');
  });

  it('keeps every explicit field without inventing missing comparison cells or deleting equal values', () => {
    const raw = [{ kind: 'comparison', subjects: ['甲', '乙'], rows: [
      { dimension: '条件', values: ['条件成立时'] },
      { dimension: '结果', values: ['不能推出因果', '不能推出因果', '额外结果'] },
    ] }];
    const recovered = recoverPageDisplayGroups(raw);
    expect(projectPageDisplayGroups(recovered.groups!)).toEqual([
      '甲', '乙', '条件', '条件成立时', '结果', '不能推出因果', '不能推出因果', '额外结果',
    ]);
    expect(recovered.groups!.every(group => group.kind === 'statement')).toBe(true);
    expect(recovered.diagnostics).toEqual([expect.stringContaining('未推断对应关系')]);
  });

  it('isolates malformed entries and retains incomplete labeled material with an honest diagnostic', () => {
    const recovered = recoverPageDisplayGroups([null, { kind: 'statement', text: '有效定义。' },
      { kind: 'labeled-rows', rows: [{ label: '缺少说明', content: '' }, { label: '', content: '未归类但必须保留的事实。' }] }]);
    expect(projectPageDisplayGroups(recovered.groups!)).toEqual(['有效定义。', '缺少说明', '未归类但必须保留的事实。']);
    expect(recovered.diagnostics).toHaveLength(2);
    expect(recovered.diagnostics[0]).toContain('没有可采用的明确展示字段');
    expect(recovered.diagnostics[1]).toContain('结构问题仍待核对');
  });

  it('retains zero and false as authored values rather than treating them as missing facts', () => {
    const recovered = recoverPageDisplayGroups([{ kind: 'comparison', subjects: ['状态'], rows: [
      { dimension: '计数', values: [0] }, { dimension: '条件成立', values: [false] },
    ] }, { kind: 'comparison', subjects: ['甲', '乙'], rows: [{ dimension: '观察值', values: [0, false, 2] }] }]);
    expect(projectPageDisplayGroups(recovered.groups!)).toEqual(['状态', '计数：0', '条件成立：false', '甲', '乙', '观察值', '0', 'false', '2']);
    expect(recovered.diagnostics).toHaveLength(2);
  });

  it.each([[], null, [{ kind: 'unknown', description: '内部说明不能冒充屏显正文' }]])(
    'does not fabricate screen content from an unreadable draft (%j)', (raw) => {
      expect(recoverPageDisplayGroups(raw).groups).toBeUndefined();
      expect(recoverPageDisplayGroups(raw).diagnostics.length).toBeGreaterThan(0);
    });
});
