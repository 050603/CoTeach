import { describe, expect, it } from 'vitest';
import type { PPTElement, RelationshipPresentation } from '@openmaic/dsl';
import { compileMeasuredDiagramComponent, DiagramAllocationError, type DiagramComponent } from '../src/diagram-compiler.js';
import { compileRelationshipAlternative, RELATIONSHIP_LAYOUT_VERSION, relationshipSourceFingerprint } from '../src/relationship-layout.js';
import type { TextMeasure } from '../src/text-layout-compiler.js';
import { nativeSlideCollisions } from '../src/native-slide-collision.js';

const measured: TextMeasure = ({ text, fontSize, lineHeight, width, padding }) => {
  const columns = Math.max(1, Math.floor((width - padding * 2) / fontSize));
  const lines = text.split('\n').flatMap((paragraph) => paragraph.match(new RegExp(`.{1,${columns}}`, 'gu')) ?? ['']);
  return { lines, height: lines.length * fontSize * lineHeight + padding * 2,
    naturalWidth: Math.max(...text.split('\n').map((line) => [...line].length * fontSize)) };
};

// Minimal, source-preserving versions of the two reported course diagrams.
const evolution: DiagramComponent = { type: 'diagram', id: 'evolution', topology: 'graph',
  left: 60, top: 164, width: 570, height: 292,
  nodes: [{ id: 'variation', label: '种群中已有浅色与深色可遗传变异' },
    { id: 'selection', label: '污染背景下深色个体更易存活和繁殖' },
    { id: 'inheritance', label: '存活个体的可遗传变异传给后代' },
    { id: 'frequency', label: '深色个体比例在种群中逐代上升' }],
  edges: [{ from: 'variation', to: 'selection', label: '提供选择材料' },
    { from: 'selection', to: 'inheritance', label: '差异繁殖' },
    { from: 'inheritance', to: 'frequency', label: '跨世代积累' }] };

const speciation: DiagramComponent = { type: 'diagram', id: 'speciation', topology: 'graph',
  left: 60, top: 154, width: 880, height: 272,
  nodes: [{ id: 'population', label: '同一物种的一个种群' },
    { id: 'separation', label: '被地理障碍分隔成两个种群，基因交流可能减少' },
    { id: 'accumulation', label: '长期分隔后，两个种群的可遗传差异可能逐代积累' },
    { id: 'question', label: '若两个种群相遇，能否交配并产生可育后代' },
    { id: 'no', label: '不能交配或后代不可育' },
    { id: 'yes', label: '能交配并产生可育后代' },
    { id: 'new', label: '出现生殖隔离，标志新物种形成' },
    { id: 'same', label: '尚未出现生殖隔离，仍属同一物种' }],
  edges: [{ from: 'population', to: 'separation', label: '地理隔离' },
    { from: 'separation', to: 'accumulation', label: '长期分隔' },
    { from: 'accumulation', to: 'question', label: '检验是否形成生殖隔离' },
    { from: 'question', to: 'no', label: '不能' }, { from: 'question', to: 'yes', label: '能' },
    { from: 'no', to: 'new', label: '标志新物种形成' }, { from: 'yes', to: 'same', label: '仍属同一物种' }] };

function text(element: PPTElement): string {
  const html = element.type === 'text' ? element.content : element.type === 'shape' ? element.text?.content ?? '' : '';
  return html.replace(/<br\s*\/?\s*>/gu, '\n').replace(/<[^>]+>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
}

async function compile(component: DiagramComponent, allowPhases = false) {
  let presentation: RelationshipPresentation | undefined;
  const diagnostics: string[] = [];
  const elements = await compileMeasuredDiagramComponent(allowPhases ? { ...component, presentationMode: 'teaching-steps' } : component, measured, { preserveNativeComposition: true,
    nodeFontSize: 20, allowPhases, onPresentation: (value) => { presentation = value; }, onDiagnostic: (detail) => diagnostics.push(detail) });
  return { elements, presentation: presentation!, diagnostics };
}

function expectComplete(component: DiagramComponent, result: Awaited<ReturnType<typeof compile>>) {
  const value = result.presentation.regions[0]!;
  expect(value.nodes).toEqual(component.nodes);
  expect(value.edges.map(({ id: _id, ...edge }) => edge)).toEqual(component.edges);
  expect(value.sourceFingerprint).toBe(relationshipSourceFingerprint(component));
  expect(result.presentation.layoutVersion).toBe(RELATIONSHIP_LAYOUT_VERSION);
  const byId = new Map(result.elements.map((element) => [element.id, element]));
  expect(byId.size).toBe(result.elements.length);
  expect([...byId.keys()].sort()).toEqual([...value.elementIds].sort());
  for (const node of value.nodes) expect(value.nodeElementIds[node.id]!.some((id) =>
    text(byId.get(id)!).replace(/\s/gu, '').includes(node.label.replace(/\s/gu, '')))).toBe(true);
  for (const edge of value.edges) {
    expect(value.edgeElementIds[edge.id]?.length).toBeGreaterThan(0);
    if (edge.label) expect(value.edgeElementIds[edge.id]!.some((id) => text(byId.get(id)!).replace(/\s/gu, '').includes(edge.label!.replace(/\s/gu, '')))).toBe(true);
  }
  for (const frame of value.frames) {
    const visible = frame.elementIds.map((id) => byId.get(id)!);
    expect(nativeSlideCollisions(visible)).toEqual([]);
    expect(frame.speechBinding).toBeUndefined();
    for (const element of visible) {
      if (element.type === 'line') continue;
      expect(element.left).toBeGreaterThanOrEqual(component.left);
      expect(element.top).toBeGreaterThanOrEqual(component.top);
      expect(element.left + element.width).toBeLessThanOrEqual(component.left + component.width + 0.5);
      expect(element.top + element.height).toBeLessThanOrEqual(component.top + component.height + 0.5);
      if (element.type === 'shape' && element.id.includes('node-')) {
        const size = Number(/font-size:([\d.]+)px/u.exec(element.text!.content)?.[1]);
        expect(size).toBeGreaterThanOrEqual(16);
        expect(size).toBeLessThanOrEqual(20);
      }
    }
  }
}

describe('measured relationship presentations', () => {
  it('keeps the explicit minimum in graphical alternatives, including relation pills and step numbers', async () => {
    const sizes: number[] = [];
    const diagram: DiagramComponent = { type: 'diagram', id: 'alternate-font-floor', topology: 'sequence',
      left: 50, top: 126, width: 900, height: 360,
      nodes: [{ id: 'observe', label: '观察条件' }, { id: 'choose', label: '选择行动' }],
      edges: [{ from: 'observe', to: 'choose', label: '依据条件选择' }], annotation: '完整保留条件与行动关系' };
    const result = await compileRelationshipAlternative(diagram, [{ ...diagram.edges![0]!, id: 'edge' }], input => {
      sizes.push(input.fontSize); return measured(input);
    }, { nodeFontSize: 24, minimumDiagramFontSize: 18, allowPhases: false });
    const renderedSizes = result.elements.flatMap(element => {
      const html = element.type === 'text' ? element.content : element.type === 'shape' ? element.text?.content ?? '' : '';
      return [...html.matchAll(/font-size:([\d.]+)px/gu)].map(match => Number(match[1]));
    });
    expect(renderedSizes).toContain(18);
    expect(renderedSizes.every(size => size >= 18)).toBe(true);
    expect(sizes.every(size => size >= 18)).toBe(true);
    expect(result.presentation.regions[0]!.nodes).toEqual(diagram.nodes);
    expect(result.presentation.regions[0]!.edges).toEqual([{ ...diagram.edges![0]!, id: 'edge' }]);
  });

  it('uses a canonical source fingerprint independent of nested object key ordering while preserving array order', () => {
    const reordered = { annotation: evolution.annotation, nodes: evolution.nodes.map(({ id, label }) => ({ label, id })),
      edges: evolution.edges!.map(({ from, to, label }) => ({ to, label, from })), topology: evolution.topology };
    expect(relationshipSourceFingerprint(reordered)).toBe(relationshipSourceFingerprint(evolution));
    expect(relationshipSourceFingerprint({ ...evolution, nodes: [...evolution.nodes].reverse() }))
      .not.toBe(relationshipSourceFingerprint(evolution));
  });

  it('replaces the overloaded Chinese chain with four vertical numbered steps inside its own region', async () => {
    const original = structuredClone(evolution), result = await compile(evolution);
    expectComplete(evolution, result);
    expect(result.presentation.regions[0]!.mode).toBe('steps');
    expect(result.presentation.regions[0]!.frames).toHaveLength(1);
    expect(result.elements.filter((element) => element.id.includes('-number-'))).toHaveLength(4);
    expect(result.diagnostics).toHaveLength(1);
    expect(evolution).toEqual(original);
  });

  it('orders a shuffled explicit chain by real edge direction', async () => {
    const shuffled = { ...evolution, nodes: [evolution.nodes[3]!, evolution.nodes[1]!, evolution.nodes[0]!, evolution.nodes[2]!] };
    const result = await compile(shuffled);
    expectComplete(shuffled, result);
    const nodes = result.elements.filter((element) => element.id.includes('-node-'));
    expect(nodes.map((element) => text(element))).toEqual(evolution.nodes.map((node) => node.label));
    expect(nodes.every((element, index) => !index || element.top > nodes[index - 1]!.top)).toBe(true);
  });

  it('keeps every process, question and outcome as a distinct blue native card with real directed connectors', async () => {
    const result = await compile(speciation);
    expectComplete(speciation, result);
    expect(result.presentation.regions[0]!.mode).toBe('decision-table');
    expect(result.presentation.regions[0]!.frames).toHaveLength(1);
    const cards = result.elements.filter((element) => element.type === 'shape' && element.id.includes('-node-'));
    expect(cards).toHaveLength(speciation.nodes.length);
    expect(cards.every((element) => element.type === 'shape' && element.fill !== 'transparent' && element.outline?.width)).toBe(true);
    expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(speciation.edges!.length);
    const conditional = result.presentation.regions[0]!.edges.filter((edge) => edge.from === 'question');
    expect(conditional.map((edge) => edge.label)).toEqual(['不能', '能']);
    expect(cards.some((element) => text(element) === '不能交配或后代不可育')).toBe(true);
    expect(cards.some((element) => text(element) === '出现生殖隔离，标志新物种形成')).toBe(true);
    const region = result.presentation.regions[0]!;
    const clearance = (point: number[], box: { left: number; top: number; width: number; height: number }) => {
      const dx = Math.max(box.left - point[0]!, 0, point[0]! - box.left - box.width);
      const dy = Math.max(box.top - point[1]!, 0, point[1]! - box.top - box.height);
      return Math.max(dx, dy);
    };
    for (const edge of region.edges) {
      const line = result.elements.find((element) => element.id === edge.id)!;
      const from = cards.find((element) => element.id === `${speciation.id}-node-${edge.from}`)!;
      const to = cards.find((element) => element.id === `${speciation.id}-node-${edge.to}`)!;
      if (line.type !== 'line' || from.type !== 'shape' || to.type !== 'shape') throw new Error('Expected editable graph geometry');
      expect(clearance([line.left + line.start[0], line.top + line.start[1]], from)).toBeCloseTo(6);
      expect(clearance([line.left + line.end[0], line.top + line.end[1]], to)).toBeCloseTo(9);
      expect(region.edgeElementIds[edge.id]).toContain(line.id);
    }
  });

  it('gives the judgment question its own measured row when that keeps the decision table static', async () => {
    const graph = { ...speciation, height: 300 };
    const result = await compile(graph);
    expectComplete(graph, result);
    const question = result.elements.find((element) => element.id.endsWith('-node-question'))!;
    const premise = result.elements.find((element) => element.id.endsWith('-node-population'))!;
    if (question.type !== 'shape' || premise.type !== 'shape') throw new Error('Expected editable native relationship rows');
    expect(text(question)).toContain(speciation.nodes.find((node) => node.id === 'question')!.label);
    expect(result.elements.some((element) => text(element) === '检验是否形成生殖隔离')).toBe(true);
    expect(text(premise)).not.toContain(speciation.nodes.find((node) => node.id === 'question')!.label);
    expect(result.presentation.regions[0]!.nodeElementIds.question).toEqual([question.id]);
    expect(result.presentation.regions[0]!.frames).toHaveLength(1);
    expect(question.top).toBeGreaterThanOrEqual(premise.top + premise.height);
  });

  it('retains independent graphs, multiple feedbacks, group labels and the full annotation in phased relation rows', async () => {
    const graph: DiagramComponent = { ...evolution, id: 'loops', width: 880, height: 180,
      annotation: '各流程独立运行，依据自己的反馈返回。',
      nodes: ['a', 'b'].flatMap((group) => ['读取当前温度数值', '比较当前温度与设定阈值', '执行当前加热操作'].map((label, index) => ({ id: `${group}${index}`, label: `${group.toUpperCase()} ${label}` }))),
      graphGroups: ['a', 'b'].map((id) => ({ id, label: `${id.toUpperCase()} 独立温控`, nodeIds: [0, 1, 2].map((index) => `${id}${index}`) })),
      edges: ['a', 'b'].flatMap((id) => [{ from: `${id}0`, to: `${id}1`, label: '读取完成' },
        { from: `${id}1`, to: `${id}2`, label: '温度低于阈值时继续加热' },
        { from: `${id}2`, to: `${id}0`, label: '等待后返回读取新的温度数值' },
        { from: `${id}2`, to: `${id}1`, label: '重新检查阈值' }]) };
    const result = await compile(graph, true);
    expectComplete(graph, result);
    expect(result.presentation.regions[0]!.mode).toBe('phased');
    expect(result.presentation.regions[0]!.groups).toEqual(graph.graphGroups);
    expect(result.elements.some((element) => text(element) === graph.annotation)).toBe(true);
    expect(result.presentation.regions[0]!.frames.length).toBeGreaterThan(2);
    expect(result.elements.some((element) => element.type === 'line')).toBe(false);
  });

  it('preserves a fork and merge as relation rows rather than an invented linear sequence', async () => {
    const graph: DiagramComponent = { ...evolution, width: 880, height: 280,
      nodes: [{ id: 'start', label: '先共同分析真实问题与资料' }, { id: 'a', label: '独立检验第一个可能的解释' },
        { id: 'b', label: '独立检验第二个可能的解释' }, { id: 'end', label: '汇总两个解释的完整检验结果' }],
      edges: [{ from: 'start', to: 'a', label: '检验第一个方向' }, { from: 'start', to: 'b', label: '检验第二个方向' },
        { from: 'a', to: 'end', label: '提交第一个结果' }, { from: 'b', to: 'end', label: '提交第二个结果' }] };
    const result = await compile(graph);
    expectComplete(graph, result);
    expect(result.presentation.regions[0]!.mode).not.toBe('steps');
    expect(result.presentation.regions[0]!.mode).not.toBe('decision-table');
  });

  it('keeps a real return cycle in a static relation table when its long labels cannot fit a ring', async () => {
    const graph: DiagramComponent = { ...evolution, width: 880, height: 292,
      nodes: [{ id: 'first', label: '先完整记录当前系统中的所有真实观察数据' },
        { id: 'second', label: '基于相同的观察证据检验当前提出的解释' },
        { id: 'third', label: '根据检验结果修改解释并开始下一轮观察' }],
      edges: [{ from: 'first', to: 'second', label: '基于观察进行检验' },
        { from: 'second', to: 'third', label: '根据结果修改解释' },
        { from: 'third', to: 'first', label: '返回观察并再次检验' }] };
    const result = await compile(graph);
    expectComplete(graph, result);
    expect(['diagram', 'relation-table']).toContain(result.presentation.regions[0]!.mode);
    expect(result.presentation.regions[0]!.frames).toHaveLength(1);
    if (result.presentation.regions[0]!.mode === 'diagram') {
      expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(graph.edges!.length);
      expect(result.diagnostics).toEqual([]);
      expect(result.elements.filter((element) => element.type === 'shape')
        .every((element) => element.text?.content.includes('font-size:20px'))).toBe(true);
    }
  });

  it('keeps long multiline labels readable in separate same-page frames', async () => {
    const graph: DiagramComponent = { ...evolution, width: 300, height: 292,
      nodes: evolution.nodes.map((node) => ({ ...node, label: node.label + '\n' + node.label })),
      edges: evolution.edges!.map((edge) => ({ ...edge, label: `${edge.label}，保留真实边界与发生条件` })) };
    const result = await compile(graph, true);
    expectComplete(graph, result);
    expect(result.presentation.regions[0]!.mode).toBe('phased');
  });

  it('tries a verified free rectangle with the strict graph renderer before changing presentation', async () => {
    const graph: DiagramComponent = { ...evolution, width: 180, height: 50,
      nodes: [{ id: 'a', label: '开始' }, { id: 'b', label: '检查' }, { id: 'c', label: '完成' }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] };
    let metadata: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(graph, measured, { preserveNativeComposition: true,
      reallocationCandidates: [{ left: 60, top: 154, width: 880, height: 272 }], onPresentation: (value) => { metadata = value; } });
    expect(metadata!.regions[0]!.mode).toBe('diagram');
    expect(metadata!.regions[0]!.nodes).toEqual(graph.nodes);
    expect(elements.filter((element) => element.type === 'line')).toHaveLength(2);
    expect(metadata!.regions[0]!.elementIds).toEqual(elements.map((element) => element.id));
  });

  it('does not overlay phases when the host cannot persist metadata or explicitly disables phases', async () => {
    const graph: DiagramComponent = { ...evolution, height: 130 };
    await expect(compile(graph, false)).rejects.toBeInstanceOf(DiagramAllocationError);
    await expect(compileMeasuredDiagramComponent(graph, measured, { preserveNativeComposition: true }))
      .rejects.toBeInstanceOf(DiagramAllocationError);
    const result = await compile(graph, true);
    expectComplete(graph, result);
    expect(result.presentation.regions[0]!.mode).toBe('phased');
  });

  it('reports an unrenderable tiny region and never emits a falsely validated grid', async () => {
    await expect(compile({ ...evolution, width: 35, height: 25 })).rejects.toBeInstanceOf(DiagramAllocationError);
  });

  it('keeps a complete readable measured draft with a needs-review marker only when draft continuation is explicit', async () => {
    const tiny = { ...evolution, width: 15, height: 25 };
    const diagnostics: string[] = [];
    let metadata: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(tiny, measured, { preserveNativeComposition: true,
      retainDraftOnAllocationFailure: true, onDiagnostic: (detail) => diagnostics.push(detail),
      onPresentation: (value) => { metadata = value; } });
    expect(metadata!.validation).toMatchObject({ status: 'needs-review', diagnostics: [expect.stringContaining('without a fit claim')] });
    expect(metadata!.regions[0]!.nodes).toEqual(evolution.nodes);
    expect(metadata!.regions[0]!.edges.map(({ id: _id, ...edge }) => edge)).toEqual(evolution.edges);
    const byId = new Map(elements.map((element) => [element.id, element]));
    for (const node of evolution.nodes) expect(metadata!.regions[0]!.nodeElementIds[node.id]!
      .some((id) => text(byId.get(id)!).includes(node.label))).toBe(true);
    for (const edge of metadata!.regions[0]!.edges) expect(metadata!.regions[0]!.edgeElementIds[edge.id]!
      .some((id) => text(byId.get(id)!).replace(/\s/gu, '').includes(edge.label!.replace(/\s/gu, '')))).toBe(true);
    expect(diagnostics).toEqual([expect.stringContaining('requires review')]);
    expect(nativeSlideCollisions(elements)).toEqual([]);
    expect(elements.filter((element) => element.type === 'shape' && element.id.includes('-node-'))
      .every((element) => element.width > 300)).toBe(true);
    expect(tiny.width).toBe(15);
    await expect(compileMeasuredDiagramComponent(tiny, measured, { preserveNativeComposition: true,
      retainDraftOnAllocationFailure: true, onPresentation: () => {} })).rejects.toBeInstanceOf(DiagramAllocationError);
  });

  it('keeps malformed endpoints and provider measurement failures as technical errors', async () => {
    await expect(compile({ ...evolution, edges: [{ from: 'variation', to: 'missing' }] })).rejects.toThrow(/unknown/u);
    const failure = new Error('browser font measurement failed');
    await expect(compileMeasuredDiagramComponent(evolution, () => { throw failure; }, { onPresentation: () => {} })).rejects.toBe(failure);
  });
});
