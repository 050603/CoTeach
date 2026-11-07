import { describe, expect, it } from 'vitest';
import type { PageDisplayGroup } from '@openmaic/generation';
import { pageDisplayComparisonCells, pageDisplayGroupCatalog, projectPageDisplayGroups } from './page-display-groups';

describe('adopted page display references', () => {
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
