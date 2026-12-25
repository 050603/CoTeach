import type { PageDisplayGroup } from '@openmaic/generation';
import type { GeneratedSlideContent } from '../types/generation';

type Comparison = Extract<PageDisplayGroup, { kind: 'comparison' }>;
type Row = Comparison['rows'][number];
type Cell = { text: string };
const compact = (s: string) => s.replace(/\s+/gu, '');
const numericLiteral = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u;
const delimiter = /\s*(?:、|，|,|→|->)\s*/u;
const ordered = (s: string) => {
  const parts = s.trim().replace(/−/gu, '-').split(delimiter);
  return parts.length >= 2 && parts.length <= 128 && parts.every(x => numericLiteral.test(x)
    && Math.abs(Number(x)) < 1e12 && String(Number(x)) === x) ? parts.map(Number) : undefined;
};
const same = (a: number[], b: number[]) => a.length === b.length && a.every((n, i) => n === b[i]);
const unique = (lists: number[][]) => [...new Map(lists.map(list => [JSON.stringify(list), list])).values()];
const perStep = /(?:各|每)(?:一)?(?:轮|步|次|天|日|周|月|年|季度|阶段|期)(?:结束|完成|操作|更新)?(?:时|后|末)|after each (?:round|step|iteration|period)/iu;
const distinctPeriods = /(?:不同|各自)(?:时|周期|步数|轮数)|(?:\d+|[一二三四五六七八九十]+)(?:期|轮|步|天|周|月|年|季度)|另(?:一|换)|换用|改用|更换|换成|不同输入|改(?:变)?(?:输入|列表|数据)/u;
const includeStart = /初始|初值|起点|起始|开始前|第[零0]轮|包含起|含起|initial|start/iu;

// A sentence has to identify both axes of the comparison. A matching number,
// position, or list elsewhere on this page does not identify an owner.
function statedLists(texts: readonly string[], subject: string, dimension: string): number[][] {
  const keys = [subject + dimension, dimension + subject].map(compact);
  return unique(texts.flatMap(text => text.split(/[。；;！!？?\n]/u).flatMap(sentence => {
    const match = /^(.{1,140}?)(?:依次(?:为|是)|分别(?:为|是)|为|是|：|:)\s*([−\d-].*)$/u.exec(sentence.trim());
    if (!match || !keys.includes(compact(match[1]!).replace(/[：:，,]/gu, ''))) return [];
    const values = ordered(match[2]!);
    return values ? [values] : [];
  })));
}

// Direct source observations also work without a formula. The starting value
// must explicitly name the same subject and measure as the complete trace.
function statedStart(texts: readonly string[], subject: string, dimension: string) {
  const measure = compact(dimension).replace(perStep, '').replace(/^的/u, '');
  if (!measure || !subject.trim()) return;
  const key = compact(subject) + measure;
  const starts = new Set(texts.flatMap(text => text.split(/[。；;！!？?\n]/u).flatMap(sentence => {
    const m = /^(.{1,140}?)(?:初值|初始值)(?:为|是|：|:)(-?[\d.]+)$/u.exec(compact(sentence));
    return m?.[1] === key && numericLiteral.test(m[2]!) ? [Number(m[2])] : [];
  })));
  return starts.size === 1 ? [...starts][0] : undefined;
}

// A closed, non-executing subset of ordered observations. Match a single
// literal collection, its iterator and the initial state in the same passage.
// Only a complete condition/update pair can predict the corresponding series.
function calculatedLists(passages: readonly string[], group: Comparison, row: Row) {
  const metric = /^(?:各|每)(?:一)?(?:轮|步|次)(?:结束|完成|更新)?(?:后|时)的?([A-Za-z_]\w*)$/u.exec(compact(row.dimension))?.[1];
  if (!metric) return;
  const candidates = group.rows.filter(r => r !== row && r.values.every(value =>
    /^[A-Za-z_]\w*\s*(?:>=|<=|==|>|<|≥|≤)\s*-?\d+\s*[;；]\s*[A-Za-z_]\w*\s*\+=\s*(?:[A-Za-z_]\w*|-?\d+)$/u.test(value.trim())));
  if (candidates.length !== 1) return;
  const rule = candidates[0]!;
  const programs = [...new Set(passages.filter(t => /^\s*for\s+/mu.test(t)))];
  if (programs.length !== 1) return;
  // Require the whole snippet. Reassignments, filtering, early exits, other
  // blocks and extra updates invalidate this proof, even if the final sum fits.
  const lines = programs[0]!.split(/\r?\n/u).filter(line => line.trim());
  const at = lines.findIndex(line => /^for\s+/u.test(line));
  if (at < 2) return;
  const loop = /^for\s+(\w+)\s+in\s+(\w+)\s*:\s*$/u.exec(lines[at]!);
  const start = /^(\w+)\s*=\s*(-?\d+)\s*$/u.exec(lines[at - 1]!);
  const test = /^( +)if\s+(\w+)\s*(>=|<=|==|>|<)\s*(-?\d+|\w+)\s*:\s*$/u.exec(lines[at + 1] ?? '');
  const update = /^( +)(\w+)\s*\+=\s*(-?\d+|\w+)\s*$/u.exec(lines[at + 2] ?? '');
  if (!loop || !start || !test || !update || test[1]!.length >= update[1]!.length
    || start[1] !== metric || update[2] !== metric || test[2] !== loop[1]) return;
  const [, item, name] = loop;
  if (new Set([item, name, metric]).size !== 3) return;
  const threshold = /^(\w+)\s*=\s*(-?\d+)\s*$/u.exec(lines[at - 2]!);
  if (threshold && (threshold[1] !== test[4] || [item, name, metric].includes(threshold[1]))) return;
  const before = at - (threshold ? 3 : 2);
  const array = /^(\w+)\s*=\s*\[([^\]]+)\]\s*$/u.exec(lines[before] ?? '');
  const after = at + (compact(lines[at + 3] ?? '') === `print(${metric})` ? 4 : 3);
  if (!array || array[1] !== name || [...lines.slice(0, before), ...lines.slice(after)]
    .some(line => !/^(?:[A-Za-z_]\w*\s+)?\p{Script=Han}/u.test(line))) return;
  const input = ordered(array[2]!);
  const initial = Number(start[2]);
  if (!input?.every(Number.isSafeInteger) || !Number.isSafeInteger(initial)) return;
  const baseline = `${item}${test[3]}${threshold?.[2] ?? test[4]};${metric}+=${update[3]}`;
  const lists = rule.values.map(value => {
    const [test, update] = compact(value).split(/[;；]/u);
    const guard = /^(\w+)(>=|<=|==|>|<|≥|≤)(-?\d+)$/u.exec(test!);
    const [target, add] = update!.split('+=');
    if (!guard || guard[1] !== item || target !== metric || (add !== item && !Number.isSafeInteger(Number(add)))) return;
    const limit = Number(guard[3]);
    if (!Number.isSafeInteger(limit)) return;
    let running = initial;
    const values = input.map(x => {
      const pass = guard[2] === '>' ? x > limit : guard[2] === '<' ? x < limit : guard[2] === '==' ? x === limit
        : guard[2] === '>=' || guard[2] === '≥' ? x >= limit : x <= limit;
      if (pass) running += add === item ? x : Number(add);
      return running;
    });
    return values.every(Number.isSafeInteger) ? values : undefined;
  });
  // An independently stated, same-metric source trace must agree with an
  // intact column. Avoid applying a plausible formula to a different example.
  const sourceTraces = unique(passages.flatMap(text => text.split(/[。；;\n]/u).flatMap(sentence => {
    const m = /(?:\d+|[一二三四五六七八九十]+|各|每)(?:轮|步|次)(?:结束|完成|更新)?(?:后|时)的?\s*(\w+)\s*(?:依次|分别)(?:为|是)\s*(.+)$/u.exec(sentence);
    const values = m?.[1] === metric && ordered(m[2]!);
    return values ? [values] : [];
  })));
  if (sourceTraces.length !== 1 || !lists.some((list, i) => list
    && compact(rule.values[i]!).replace('；', ';') === baseline && same(list, sourceTraces[0]!)
    && same(list, ordered(row.values[i]!) ?? []))) return;
  return { lists, initial };
}

function compare(group: Comparison, sources: readonly string[], narration: readonly string[], findings: Set<string>, allowCalculation: boolean): Comparison {
  if (group.subjects.length < 2 || new Set(group.subjects.map(compact)).size !== group.subjects.length
    || group.rows.some(row => row.values.length !== group.subjects.length)) return group;
  const rows = group.rows.map(row => {
    if (!perStep.test(row.dimension) || includeStart.test(row.dimension)) return row;
    const parsed = row.values.map(ordered);
    if (parsed.some(list => !list)) return row;
    const differentScope = group.subjects.some(s => includeStart.test(s) || distinctPeriods.test(s))
      || group.rows.some(r => /(?:输入(?:序列|数据|列表)?|观察次数|步数|轮数|时长|起点|初值|初始值)$/u.test(r.dimension)
        && new Set(r.values.map(compact)).size > 1);
    const calculated = differentScope || !allowCalculation ? undefined : calculatedLists(sources, group, row);
    const values = row.values.map((value, i) => {
      const subject = group.subjects[i]!;
      const label = `PPT「${subject}」的「${row.dimension}」`;
      const actual = parsed[i]!;
      const proof = calculated?.lists[i];
      const source = statedLists(sources, subject, row.dimension);
      const spoken = statedLists(narration, subject, row.dimension);
      const evidence = unique([...(proof ? [proof] : []), ...source, ...spoken]);
      if (evidence.length > 1) {
        findings.add(`${label}的已采用资料、计算条件或讲稿给出了不同序列，请核对。`);
        return value;
      }
      const reference = evidence[0];
      if (!reference || same(actual, reference)) return value;
      // Delete only a proven extra starting value. Never manufacture a
      // missing step, sort a list, or remove legitimate repeated observations.
      const start = proof ? calculated?.initial : source.length ? statedStart(sources, subject, row.dimension) : undefined;
      if (start !== undefined && start === actual[0] && same(actual.slice(1), reference)
        && !includeStart.test(subject)) return value.slice(value.search(delimiter)).replace(delimiter, '');
      findings.add(`${label}与${proof ? '本列条件推算结果' : source.length ? '已采用原文' : '实际讲稿'}不一致，请核对 ${reference.join('、')}。`);
      return value;
    });
    const lengths = values.map(value => ordered(value)!.length);
    const alignedRules = allowCalculation && sources.some(text => /^for\s+/mu.test(text))
      && group.rows.some(r => r.values.every(v => /[;；]\s*\w+\s*\+=/u.test(v)));
    if (!differentScope && new Set(lengths).size > 1
      && (calculated || alignedRules || /(?:相同|同一|同样|同等)(?:数量|输入|数据|时段|周期|步数|轮数|时间|期间)/u.test(row.dimension))) {
      findings.add(`PPT「${row.dimension}」各列分别有 ${lengths.join('、')} 项，请核对各列的观察次数及起点是否一致。`);
    }
    return { ...row, values };
  });
  return { ...group, rows };
}

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Keep the saved plan immutable. Reconcile its projection before authoring,
 * then independently check the literal table before layout and after compilation. */
export function orderedSlideEvidence(sources: readonly string[], narration: readonly string[]) {
  const supported = new Set<string>();
  const identity = (group: Comparison) => JSON.stringify([group.subjects, group.rows.map(r =>
    perStep.test(r.dimension) ? r.dimension : r)]);
  function groups(input: PageDisplayGroup[] | undefined) {
    return input?.map(group => {
      if (group.kind !== 'comparison') return group;
      supported.add(identity(group));
      return compare(group, sources, narration, new Set(), true);
    });
  }
  function inspect(page: unknown, repair: boolean) {
    const findings = new Set<string>();
    let changed = false;
    if (!record(page) || !Array.isArray(page.elements)) return { changed, findings: [] as string[] };
    for (const element of page.elements) {
      if (!record(element) || element.type !== 'table' || !Array.isArray(element.data) || element.opacity === 0) continue;
      const data = element.data;
      if (data.length < 2 || !data.every(row => Array.isArray(row) && row.length === data[0].length
        && row.every(cell => record(cell) && typeof cell.text === 'string'
          && (cell.rowspan ?? 1) === 1 && (cell.colspan ?? 1) === 1))) continue;
      const table = data as Cell[][];
      const group: Comparison = { kind: 'comparison', subjects: table[0]!.slice(1).map(c => c.text),
        rows: table.slice(1).map(([header, ...cells]) => ({ dimension: header?.text ?? '', values: cells.map(c => c.text) })) };
      // Never project a source program onto a new table with different
      // subjects, rules or premises, even if its numeric suffix looks familiar.
      const checked = compare(group, sources, narration, findings, supported.has(identity(group)));
      if (repair) checked.rows.forEach((row, i) => row.values.forEach((value, j) => {
        const cell = table[i + 1]![j + 1]!;
        if (value !== cell.text && !('contentRef' in cell) && !('paragraphRefs' in cell)) {
          cell.text = value;
          changed = true;
        }
      }));
      else if (JSON.stringify(checked.rows) !== JSON.stringify(group.rows)) {
        findings.add(`PPT 表格 ${String(element.id)} 把初值计入了后续观察结果，请核对。`);
      }
    }
    return { changed, findings: [...findings] };
  }
  return { groups, repairTable: (page: unknown) => inspect(page, true).changed,
    diagnostics: (page: GeneratedSlideContent) => inspect(page, false).findings };
}
