import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PageDisplayGroup } from '@openmaic/generation';
import { DisplayGroupsEditor } from './display-groups-editor';
import { projectPageDisplayGroups } from '@/lib/course-design/page-display-groups';

describe('semantic page display editing', () => {
  it('edits one labeled field without merging or overwriting its neighboring fields', () => {
    const groups: PageDisplayGroup[] = [{ kind: 'labeled-rows', rows: [
      { label: '难点', content: '看清条件' }, { label: '适用', content: '同条件比较' }, { label: '边界', content: '条件必须相同' },
    ] }];
    const onChange = vi.fn();
    render(<DisplayGroupsEditor value={groups} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('展示分组 1 条目 2 内容'), { target: { value: '保持其他变量相同时比较' } });
    const changed = onChange.mock.lastCall![0] as PageDisplayGroup[];
    expect(changed).toEqual([{ kind: 'labeled-rows', rows: [
      { label: '难点', content: '看清条件' }, { label: '适用', content: '保持其他变量相同时比较' }, { label: '边界', content: '条件必须相同' },
    ] }]);
    expect(projectPageDisplayGroups(changed)).toEqual(['难点：看清条件', '适用：保持其他变量相同时比较', '边界：条件必须相同']);
    expect(groups[0]).toEqual({ kind: 'labeled-rows', rows: [
      { label: '难点', content: '看清条件' }, { label: '适用', content: '同条件比较' }, { label: '边界', content: '条件必须相同' },
    ] });
  });

  it('keeps the comparison object and dimension attached to an edited cell', () => {
    const groups: PageDisplayGroup[] = [{ kind: 'comparison', subjects: ['训练集', '测试集'], rows: [
      { dimension: '用途', values: ['学习参数', '检验'] }, { dimension: '时机', values: ['学习时', '学习后'] },
    ] }];
    const onChange = vi.fn();
    render(<DisplayGroupsEditor value={groups} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('展示分组 1 维度 1 对象 2'), { target: { value: '冻结模型后独立检验' } });
    expect(onChange.mock.lastCall![0]).toEqual([{ kind: 'comparison', subjects: ['训练集', '测试集'], rows: [
      { dimension: '用途', values: ['学习参数', '冻结模型后独立检验'] }, { dimension: '时机', values: ['学习时', '学习后'] },
    ] }]);
  });
});
