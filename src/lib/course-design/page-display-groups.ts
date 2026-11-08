import type { DiagramPlan, AuthoringContentItem, AuthoringContentRequirement, PageDisplayGroup } from '@openmaic/generation';
import { validateDiagramPlan } from '@openmaic/generation/diagram';

/** Internal first-response policy. Durable course requests choose it explicitly. */
export type AdoptedDisplayTextPolicy = 'references-v1' | 'legacy-prose-v1';

export type PageDisplayReferenceGroup =
  | { kind: 'statement'; contentRef: string }
  | { kind: 'labeled-rows'; rows: Array<{ rowRef: string; labelRef: string; contentRef: string }> }
  | { kind: 'comparison'; subjectRefs: string[]; rows: Array<{ dimensionRef: string; valueRefs: string[] }> };

/** References address explicit semantic fields, never guessed sentence fragments.
 * Atomic IDs do not require separate rectangles or add padding to the layout. */
export function pageDisplayGroupCatalog(groups: readonly PageDisplayGroup[], requiredUnits = false): {
  content: AuthoringContentItem[];
  groups: PageDisplayReferenceGroup[];
  requirements?: AuthoringContentRequirement[];
} {
  const content: AuthoringContentItem[] = [];
  const requirements: AuthoringContentRequirement[] = [];
  const add = (id: string, text: string, required = true) => { content.push({ id, text, required }); return id; };
  return { content, ...(requiredUnits ? { requirements } : {}), groups: groups.map((group, index): PageDisplayReferenceGroup => {
    const prefix = `display-group-${index + 1}`;
    if (group.kind === 'statement') return { kind: 'statement', contentRef: add(`${prefix}-statement`, group.text) };
    if (group.kind === 'labeled-rows') return { kind: 'labeled-rows', rows: group.rows.map((row, rowIndex) => {
      const rowRef = add(`${prefix}-row-${rowIndex + 1}`, `${row.label}：${row.content}`, false);
      const labelRef = add(`${prefix}-row-${rowIndex + 1}-label`, row.label, false);
      const contentRef = add(`${prefix}-row-${rowIndex + 1}-content`, row.content, false);
      if (requiredUnits) requirements.push({ id: rowRef, alternatives: [[rowRef], [labelRef, contentRef]] });
      return { rowRef, labelRef, contentRef };
    }) };
    return { kind: 'comparison', subjectRefs: group.subjects.map((subject, subjectIndex) =>
      add(`${prefix}-subject-${subjectIndex + 1}`, subject)), rows: group.rows.map((row, rowIndex) => ({
      dimensionRef: add(`${prefix}-row-${rowIndex + 1}-dimension`, row.dimension),
      valueRefs: row.values.map((value, subjectIndex) => add(`${prefix}-row-${rowIndex + 1}-value-${subjectIndex + 1}`, value)),
    })) };
  }) };
}

/** Same complete comparison cells for capacity and native reference authoring.
 * The first cell is a navigation heading, not an additional factual claim. */
export function pageDisplayComparisonCells(group: Extract<PageDisplayGroup, { kind: 'comparison' }>): string[][] {
  return [['比较维度', ...group.subjects], ...group.rows.map((row) => [row.dimension, ...row.values])];
}

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('展示分组必须是对象');
  return value as Record<string, unknown>;
};

/** Preserve authored meaning and legal punctuation; never infer groups by splitting prose. */
export function normalizePageDisplayGroups(value: unknown, visibleDiagram?: DiagramPlan): PageDisplayGroup[] | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value) && !value.length && visibleDiagram) {
    validateDiagramPlan(visibleDiagram);
    return [];
  }
  if (!Array.isArray(value) || !value.length) throw new Error('展示分组必须是非空数组');
  return value.map((item): PageDisplayGroup => {
    const group = record(item);
    if (group.kind === 'statement' && text(group.text)) return { kind: 'statement', text: text(group.text) };
    if (group.kind === 'labeled-rows' && Array.isArray(group.rows) && group.rows.length) {
      const rows = group.rows.map((item) => {
        const row = record(item), label = text(row.label), content = text(row.content);
        if (!label || !content) throw new Error('标签条目必须保留标签和内容');
        return { label, content };
      });
      return { kind: 'labeled-rows', rows };
    }
    if (group.kind === 'comparison' && Array.isArray(group.subjects) && group.subjects.length >= 2
      && group.subjects.every((subject) => text(subject)) && Array.isArray(group.rows) && group.rows.length) {
      const subjects = group.subjects.map(text);
      const rows = group.rows.map((item) => {
        const row = record(item), dimension = text(row.dimension);
        if (!dimension || !Array.isArray(row.values) || row.values.length !== subjects.length
          || row.values.some((value) => !text(value))) throw new Error('比较必须保留共同维度和各对象对应内容');
        return { dimension, values: row.values.map(text) };
      });
      return { kind: 'comparison', subjects, rows };
    }
    throw new Error('展示分组缺少有效陈述、标签条目或维度比较');
  });
}

/** A saved first draft can contain readable material with an invalid grouping.
 * Recover only explicit display fields, in order; never fill cells, guess their
 * correspondence, or use planning metadata/manuscript as missing screen text.
 * Strict normalization remains the contract for editors and accepted plans. */
export function recoverPageDisplayGroups(value: unknown): {
  groups: PageDisplayGroup[] | undefined;
  diagnostics: string[];
} {
  if (value === undefined) return { groups: undefined, diagnostics: [] };
  if (!Array.isArray(value) || !value.length) return {
    groups: undefined, diagnostics: ['展示分组不是非空数组；保留原始响应，不补造显示内容'],
  };
  const groups: PageDisplayGroup[] = [];
  const diagnostics: string[] = [];
  const displayText = (field: unknown) => typeof field === 'number' && Number.isFinite(field)
    || typeof field === 'boolean' ? String(field) : text(field);
  for (const [index, item] of value.entries()) {
    try {
      groups.push(...normalizePageDisplayGroups([item])!);
    } catch (error) {
      const group = item && typeof item === 'object' && !Array.isArray(item)
        ? item as Record<string, unknown> : {};
      const rows = Array.isArray(group.rows) ? group.rows : [];
      const rowObjects = rows.map((row) => row && typeof row === 'object' && !Array.isArray(row)
        ? row as Record<string, unknown> : {});
      // A one-subject table is a complete set of labeled facts, not a broken
      // multi-subject comparison. Preserve its heading and every paired cell.
      const singleSubject = group.kind === 'comparison' && Array.isArray(group.subjects)
        && group.subjects.length === 1 && displayText(group.subjects[0]);
      if (singleSubject && rows.length && rowObjects.every((row) => displayText(row.dimension)
        && Array.isArray(row.values) && row.values.length === 1 && displayText(row.values[0]))) {
        groups.push({ kind: 'statement', text: singleSubject }, { kind: 'labeled-rows',
          rows: rowObjects.map((row) => ({ label: displayText(row.dimension), content: displayText((row.values as unknown[])[0]) })) });
        diagnostics.push(`展示分组 ${index + 1} 的单对象表格已归一为标题和标签条目；完整保留原有对象、维度与内容，未补造比较对象`);
        continue;
      }
      // Invalid cell counts cannot authorize invented pairings. Keep the
      // authored strings as separate statements and report the lost structure.
      const fields = group.kind === 'statement' ? [group.text]
        : group.kind === 'labeled-rows' ? rowObjects.flatMap((row) => [row.label, row.content])
          : group.kind === 'comparison' ? [
            ...(Array.isArray(group.subjects) ? group.subjects : []),
            ...rowObjects.flatMap((row) => [row.dimension, ...(Array.isArray(row.values) ? row.values : [])]),
          ] : [];
      const retained = fields.map(displayText).filter(Boolean);
      groups.push(...retained.map((content): PageDisplayGroup => ({ kind: 'statement', text: content })));
      diagnostics.push(`展示分组 ${index + 1} 的语义结构无法采用：${error instanceof Error ? error.message : String(error)}；`
        + (retained.length ? '已按原顺序保留明确展示字段，未推断对应关系或补写缺失项；' : '没有可采用的明确展示字段；')
        + '保留其他有效分组与原始响应，结构问题仍待核对');
    }
  }
  return { groups: groups.length ? groups : undefined, diagnostics };
}

/** Compatibility text only. Layout consumes the groups rather than reparsing these strings. */
export function projectPageDisplayGroups(groups: readonly PageDisplayGroup[]): string[] {
  return groups.flatMap((group) => {
    if (group.kind === 'statement') return [group.text];
    if (group.kind === 'labeled-rows') return group.rows.map((row) => `${row.label}：${row.content}`);
    return group.rows.map((row) => `${row.dimension}：${group.subjects.map((subject, index) => `${subject}，${row.values[index]}`).join('；')}`);
  });
}

/** Each known row remains one capacity unit, including its label or subjects. */
export function pageDisplayPoints(groups: readonly PageDisplayGroup[]): PageDisplayGroup[] {
  return groups.flatMap((group): PageDisplayGroup[] => group.kind === 'statement' ? [group]
    : group.kind === 'labeled-rows' ? group.rows.map((row) => ({ kind: 'labeled-rows', rows: [row] }))
      : group.rows.map((row) => ({ kind: 'comparison', subjects: group.subjects, rows: [row] })));
}

/** Select only complete known semantic rows actually assigned to this page.
 * A partial or newly authored fragment stays a statement; punctuation is not a schema. */
export function redistributePageDisplayGroups(groups: readonly PageDisplayGroup[], visible: readonly string[]): PageDisplayGroup[] {
  const known = groups.flatMap((group, sourceIndex) => pageDisplayPoints([group]).map((point) => ({
    sourceIndex, point, text: projectPageDisplayGroups([point])[0]!,
  })));
  const selected: Array<{ sourceIndex: number; group: PageDisplayGroup }> = [];
  for (const text of visible) {
    const match = known.find((point) => point.text.trim() === text.trim());
    if (!match) { selected.push({ sourceIndex: -1, group: { kind: 'statement', text } }); continue; }
    const previous = selected.at(-1);
    const point = structuredClone(match.point);
    if (previous?.sourceIndex === match.sourceIndex && previous.group.kind === 'labeled-rows' && point.kind === 'labeled-rows') {
      previous.group.rows.push(...point.rows);
    } else if (previous?.sourceIndex === match.sourceIndex && previous.group.kind === 'comparison' && point.kind === 'comparison') {
      previous.group.rows.push(...point.rows);
    } else selected.push({ sourceIndex: match.sourceIndex, group: point });
  }
  return selected.map(({ group }) => group);
}

/** Review chips delete a semantic row, retaining the other rows and comparison alignment. */
export function removePageDisplayPoint(groups: readonly PageDisplayGroup[], pointIndex: number): PageDisplayGroup[] {
  let offset = 0;
  return groups.flatMap((group): PageDisplayGroup[] => {
    const length = group.kind === 'statement' ? 1 : group.rows.length;
    const local = pointIndex - offset;
    offset += length;
    if (local < 0 || local >= length) return [structuredClone(group)];
    if (group.kind === 'statement') return [];
    const rows = group.rows.filter((_, index) => index !== local);
    if (!rows.length) return [];
    return [{ ...structuredClone(group), rows } as PageDisplayGroup];
  });
}
