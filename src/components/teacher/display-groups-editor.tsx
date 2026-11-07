'use client';

import type { PageDisplayGroup } from '@openmaic/generation';
import { Plus, Trash2 } from 'lucide-react';

const CONTROL = 'min-h-11 w-full rounded-[8px] border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900';

/** Edit the adopted semantic fields without flattening labels or comparison columns. */
export function DisplayGroupsEditor({ value, onChange }: {
  value: PageDisplayGroup[];
  onChange: (groups: PageDisplayGroup[]) => void;
}) {
  const update = (index: number, mutate: (group: PageDisplayGroup) => void) => {
    const next = structuredClone(value);
    mutate(next[index]!);
    onChange(next);
  };
  return <div className="space-y-3">
    {value.map((group, index) => <div className="space-y-2 rounded-[8px] border border-stone-200 p-3" key={index}>
      {group.kind === 'statement' ? <textarea aria-label={`展示陈述 ${index + 1}`} className={CONTROL} value={group.text}
        onChange={(event) => update(index, (next) => { if (next.kind === 'statement') next.text = event.target.value; })} />
        : group.kind === 'labeled-rows' ? group.rows.map((row, rowIndex) => <div className="grid gap-2 sm:grid-cols-[8rem_minmax(0,1fr)]" key={rowIndex}>
          <input aria-label={`展示分组 ${index + 1} 条目 ${rowIndex + 1} 标签`} className={CONTROL} value={row.label}
            onChange={(event) => update(index, (next) => { if (next.kind === 'labeled-rows') next.rows[rowIndex]!.label = event.target.value; })} />
          <textarea aria-label={`展示分组 ${index + 1} 条目 ${rowIndex + 1} 内容`} className={CONTROL} value={row.content}
            onChange={(event) => update(index, (next) => { if (next.kind === 'labeled-rows') next.rows[rowIndex]!.content = event.target.value; })} />
        </div>) : <div className="space-y-2 overflow-x-auto">
          <div className="grid min-w-max gap-2" style={{ gridTemplateColumns: `8rem repeat(${group.subjects.length}, minmax(10rem, 1fr))` }}>
            <span className="self-center text-sm text-stone-600">比较维度</span>
            {group.subjects.map((subject, subjectIndex) => <input aria-label={`展示分组 ${index + 1} 比较对象 ${subjectIndex + 1}`}
              className={CONTROL} key={subjectIndex} value={subject} onChange={(event) => update(index, (next) => {
                if (next.kind === 'comparison') next.subjects[subjectIndex] = event.target.value;
              })} />)}
            {group.rows.map((row, rowIndex) => [
              <input aria-label={`展示分组 ${index + 1} 比较维度 ${rowIndex + 1}`} className={CONTROL} key={`dimension-${rowIndex}`}
                value={row.dimension} onChange={(event) => update(index, (next) => {
                  if (next.kind === 'comparison') next.rows[rowIndex]!.dimension = event.target.value;
                })} />,
              ...row.values.map((content, subjectIndex) => <textarea aria-label={`展示分组 ${index + 1} 维度 ${rowIndex + 1} 对象 ${subjectIndex + 1}`}
                className={CONTROL} key={`value-${rowIndex}-${subjectIndex}`} value={content} onChange={(event) => update(index, (next) => {
                  if (next.kind === 'comparison') next.rows[rowIndex]!.values[subjectIndex] = event.target.value;
                })} />),
            ])}
          </div>
        </div>}
      <button aria-label={`删除展示分组 ${index + 1}`} className="grid size-11 place-items-center text-red-700" type="button"
        onClick={() => onChange(value.filter((_, position) => position !== index))}><Trash2 size={15} /></button>
    </div>)}
    <button className="inline-flex min-h-11 items-center gap-2 text-sm text-stone-700" type="button"
      onClick={() => onChange([...value, { kind: 'statement', text: '' }])}><Plus size={15} />添加页面要点</button>
  </div>;
}
