import { describe, expect, it } from 'vitest';
import type { PPTElement, PPTLineElement, RelationshipPresentation } from '@openmaic/dsl';
import { compileDiagramComponent, compileMeasuredDiagramComponent, DiagramAllocationError, measureDiagramAllocations, reserveDiagramAllocation,
  type DiagramComponent, validateDiagramPlan } from '../src/diagram-compiler.js';
import { generateSceneContent } from '../src/scene-generator.js';
import { restoredComponentAuthoringContract } from '../src/restored-component-authoring-contract.js';
import type { TextMeasure } from '../src/text-layout-compiler.js';

const measure: TextMeasure = ({ text, width, fontSize, padding, lineHeight }) => {
  const columns = Math.max(1, Math.floor((width - padding * 2) / fontSize));
  const lines = text.split('\n').flatMap((line) => line.match(new RegExp(`.{1,${columns}}`, 'gu')) ?? ['']);
  return { lines, naturalWidth: Math.max(...text.split('\n').map((line) => [...line].length * fontSize)),
    height: lines.length * fontSize * lineHeight + padding * 2 };
};
const decision: DiagramComponent = { type: 'diagram', id: 'nested-decision', topology: 'branch',
  left: 50, top: 140, width: 900, height: 372.5,
  nodes: [{ id: 'start', label: '待判别场景' }, { id: 'first', label: '存在其他主体？' },
    { id: 'early', label: '对抗决策' }, { id: 'second', label: '改变后续状态？' },
    { id: 'yes', label: '是' }, { id: 'no', label: '否' }],
  edges: [{ from: 'start', to: 'first' }, { from: 'first', to: 'early', label: '存在' },
    { from: 'first', to: 'second', label: '不存在' }, { from: 'second', to: 'yes', label: '是' },
    { from: 'second', to: 'no', label: '否' }] };
const credit: DiagramComponent = { type: 'diagram', id: 'credit-allocation', topology: 'graph',
  left: 50, top: 140, width: 430, height: 166,
  nodes: [{ id: 's1', label: '状态s1' }, { id: 'a1', label: '动作a1' }, { id: 's2', label: '状态s2' },
    { id: 'a2', label: '动作a2' }, { id: 'result', label: '最终结果R' }],
  edges: [{ from: 's1', to: 'a1', label: '本轮决策' }, { from: 'a1', to: 's2', label: '行动改变状态' },
    { from: 's2', to: 'a2', label: '下一轮决策' }, { from: 'a2', to: 'result', label: '多步后兑现' },
    { from: 'result', to: 'a1', label: '信用分配' }, { from: 'result', to: 'a2', label: '信用分配' }] };

function elementsOfType<T extends PPTElement['type']>(elements: PPTElement[], type: T) {
  return elements.filter((element): element is Extract<PPTElement, { type: T }> => element.type === type);
}
function point(line: PPTLineElement, t: number): [number, number] {
  const start = [line.left + line.start[0], line.top + line.start[1]];
  const end = [line.left + line.end[0], line.top + line.end[1]];
  if (!line.cubic) return [start[0]! + (end[0]! - start[0]!) * t, start[1]! + (end[1]! - start[1]!) * t];
  const controls = line.cubic.map(([x, y]) => [line.left + x, line.top + y]);
  return [0, 1].map((axis) => (1 - t) ** 3 * start[axis]! + 3 * (1 - t) ** 2 * t * controls[0]![axis]!
    + 3 * (1 - t) * t ** 2 * controls[1]![axis]! + t ** 3 * end[axis]!) as [number, number];
}
function distanceToBox([x, y]: [number, number], box: { left: number; top: number; width: number; height: number }) {
  return Math.hypot(Math.max(box.left - x, 0, x - box.left - box.width),
    Math.max(box.top - y, 0, y - box.top - box.height));
}
function properlyCrosses(first: PPTLineElement, second: PPTLineElement): boolean {
  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const samples = (line: PPTLineElement) => Array.from({ length: 257 }, (_, index) => point(line, index / 256));
  const a = samples(first), b = samples(second);
  return a.slice(1).some((end, index) => b.slice(1).some((otherEnd, otherIndex) =>
    cross(a[index]!, end, b[otherIndex]!) * cross(a[index]!, end, otherEnd) < -0.000001
      && cross(b[otherIndex]!, otherEnd, a[index]!) * cross(b[otherIndex]!, otherEnd, end) < -0.000001));
}
function expectVisibleConnectors(elements: PPTElement[], component: DiagramComponent) {
  const lines = elementsOfType(elements, 'line'), labels = elementsOfType(elements, 'text').filter((label) => label.id.includes('-edge-label-'));
  const nodes = elementsOfType(elements, 'shape');
  const treatment: boolean[] = [];
  for (const label of labels) for (const node of nodes) {
    const stroke = (node.outline?.width ?? 0) / 2;
    const gap = Math.max(node.left - stroke - label.left - label.width,
      label.left - node.left - node.width - stroke, node.top - stroke - label.top - label.height,
      label.top - node.top - node.height - stroke);
    expect(gap, `${label.id} must clear ${node.id}'s painted border`).toBeGreaterThanOrEqual(1 - 0.001);
  }
  for (const [index, line] of lines.entries()) {
    const edge = component.edges![index]!, destination = nodes.find((node) => node.id === `${component.id}-node-${edge.to}`)!;
    const end = point(line, 1), before = point(line, 0.999), length = Math.hypot(end[0] - before[0], end[1] - before[1]);
    const tangent = [(end[0] - before[0]) / length, (end[1] - before[1]) / length];
    const radius = Math.max(2, line.width) * 1.5;
    const tip: [number, number] = [end[0] + tangent[0]! * radius, end[1] + tangent[1]! * radius];
    expect(distanceToBox(tip, destination)).toBeGreaterThanOrEqual(6 - 0.02);
    expect(distanceToBox(tip, destination)).toBeLessThanOrEqual(12);
    const samples = Array.from({ length: 257 }, (_, step) => point(line, step / 256));
    const source = nodes.find((node) => node.id === `${component.id}-node-${edge.from}`)!;
    for (const sample of samples) {
      expect(distanceToBox(sample, source)).toBeGreaterThan(0);
      expect(distanceToBox(sample, destination)).toBeGreaterThan(0);
    }
    const pathLength = samples.slice(1).reduce((sum, next, step) => sum
      + Math.hypot(next[0] - samples[step]![0], next[1] - samples[step]![1]), 0);
    expect(pathLength - radius).toBeGreaterThanOrEqual(Math.max(8, line.width * 3) - 0.05);
    for (const label of labels) {
      const owned = label.id === `${component.id}-edge-label-${index}`;
      const onRoute = samples.some(sample => distanceToBox(sample, label) === 0);
      if (owned) treatment.push(onRoute);
      if (owned && onRoute) {
        expect(label.fill).toBe('#FFFFFF');
        expect(elements.indexOf(label)).toBeGreaterThan(elements.indexOf(line));
        let remaining = pathLength / 2;
        let middle: [number, number] = samples[0]!;
        for (let step = 1; step < samples.length; step++) {
          const a = samples[step - 1]!, b = samples[step]!, length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (remaining <= length) {
            const t = remaining / length;
            middle = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            break;
          }
          remaining -= length;
        }
        expect(Math.hypot(label.left + label.width / 2 - middle[0], label.top + label.height / 2 - middle[1]))
          .toBeLessThan(0.25);
        expect(distanceToBox(samples[0]!, label)).toBeGreaterThanOrEqual(8);
        let visible = 0;
        for (let step = 1; step < samples.length; step++) {
          const a = samples[step - 1]!, b = samples[step]!;
          const middle: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          if (distanceToBox(middle, label) > line.width / 2) visible += Math.hypot(b[0] - a[0], b[1] - a[1]);
        }
        expect(visible / pathLength).toBeGreaterThanOrEqual(0.2 - 0.01);
        expect(distanceToBox(end, label)).toBeGreaterThanOrEqual(radius + 8 - 0.05);
      } else for (const sample of samples) {
        expect(distanceToBox(sample, label)).toBeGreaterThanOrEqual(8 + line.width / 2 - 0.05);
      }
    }
  }
  expect(new Set(treatment).size).toBeLessThanOrEqual(1);
}

describe('first-pass relationship geometry', () => {
  it('keeps every caption on its own arrow in a narrow mutual-influence graph without changing its facts', async () => {
    const graph: DiagramComponent = { type: 'diagram', id: 'mutual-influence', topology: 'graph',
      left: 510, top: 126, width: 440, height: 360,
      nodes: [{ id: 'a', label: '决策主体甲' }, { id: 'b', label: '决策主体乙' },
        { id: 'payoff', label: '共同影响下的收益结果' }],
      edges: [{ from: 'a', to: 'b', label: '甲的行动改变乙的处境与收益' },
        { from: 'b', to: 'a', label: '乙的策略改变甲的处境与收益' },
        { from: 'a', to: 'payoff', label: '甲的行动影响收益结果' },
        { from: 'b', to: 'payoff', label: '乙的行动影响收益结果' }] };
    const original = structuredClone(graph);
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(graph, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false, onPresentation: value => { presentation = value; } });
    const lines = elementsOfType(elements, 'line'), labels = elementsOfType(elements, 'text');
    expect(lines).toHaveLength(4); expect(labels).toHaveLength(4);
    for (const [index, label] of labels.entries()) {
      expect(Array.from({ length: 257 }, (_, step) => distanceToBox(point(lines[index]!, step / 256), label))
        .some(distance => distance === 0)).toBe(true);
      expect(label.content.replace(/<[^>]+>/gu, '').replace(/\s/gu, ''))
        .toBe(graph.edges![index]!.label);
    }
    expectVisibleConnectors(elements, graph);
    expect(presentation!.regions[0]!.nodes).toEqual(graph.nodes);
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(graph.edges);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expect(graph).toEqual(original);
  });

  it.each([false, true])('uses one label treatment for the entire graph (one oversized caption: %s)', (oversized) => {
    const graph: DiagramComponent = { type: 'diagram', id: 'consistent-captions', topology: 'sequence',
      orientation: 'horizontal', left: 50, top: 140, width: 750, height: 250,
      nodes: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }, { id: 'c', label: '丙' }],
      edges: [{ from: 'a', to: 'b', label: '影响' },
        { from: 'b', to: 'c', label: oversized ? '改变后续条件与结果' : '反馈' }] };
    const original = structuredClone(graph);
    const elements = compileDiagramComponent(graph);
    const lines = elementsOfType(elements, 'line');
    const labels = elementsOfType(elements, 'text');
    expect(labels).toHaveLength(2);
    for (const [index, label] of labels.entries()) {
      const line = lines[index]!;
      expect(label.content).toContain(graph.edges![index]!.label);
      expect(Array.from({ length: 257 }, (_, step) => distanceToBox(point(line, step / 256), label))
        .some(distance => distance === 0)).toBe(!oversized);
    }
    if (oversized) {
      const line = lines[1]!, label = labels[1]!;
      const [start, end] = [point(line, 0), point(line, 1)];
      // Even with ideal horizontal centering, this full caption leaves less
      // than 20% of its own shaft. The short first label must move out too.
      expect(1 - label.width / Math.hypot(end[0] - start[0], end[1] - start[1])).toBeLessThan(0.2);
    }
    expectVisibleConnectors(elements, graph);
    expect(graph).toEqual(original);
  });

  it.each(['horizontal', 'vertical'] as const)('measures one semantic group title with the same physical %s endpoints and explicit direction', async (orientation) => {
    const plan = { topology: 'graph' as const, rendering: 'directed-segment' as const,
      nodes: [{ id: 'ray-source', label: '光源', mark: 'point' as const },
        { id: 'ray-target', label: '被照到的物体或屏', mark: 'surface' as const }],
      edges: [{ from: 'ray-source', to: 'ray-target', label: '光的传播方向' }],
      graphGroups: [{ id: 'g2', label: '光线模型示意', nodeIds: ['ray-source', 'ray-target'] }] };
    const original = structuredClone(plan);
    const allocations = await measureDiagramAllocations(plan, measure, { left: 50, top: 126, maxWidth: 900, maxHeight: 386.5 },
      { nodeFontSize: 18, preserveNativeComposition: true });
    expect(allocations.length).toBeGreaterThan(0);
    const component: DiagramComponent = { ...plan, type: 'diagram', id: 'single-domain-group', left: 50, top: 126,
      width: 600, height: 386.5, orientation };
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(component, measure, { nodeFontSize: 18,
      allowFontReduction: false, preserveNativeComposition: true, onPresentation: value => { presentation = value; } });
    const heading = elementsOfType(elements, 'text').find(element => element.id === `${component.id}-group-g2`)!;
    expect(heading.content).toContain(plan.graphGroups[0]!.label);
    expect(heading.height).toBeGreaterThanOrEqual(39);
    for (const element of elements.filter(element => element.id !== heading.id && element.type !== 'line')) {
      expect(element.top).toBeGreaterThanOrEqual(heading.top + heading.height + 8);
    }
    expect(elementsOfType(elements, 'shape')).toHaveLength(2);
    expect(elementsOfType(elements, 'line')).toHaveLength(1);
    expect(presentation!.regions[0]!.groups).toEqual(plan.graphGroups);
    expect(presentation!.regions[0]!.nodes).toEqual(plan.nodes);
    expect(presentation!.regions[0]!.edges.map(({ id: _id, ...edge }) => edge)).toEqual(plan.edges);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expectVisibleConnectors(elements, component);
    expect(plan).toEqual(original);
    await expect(compileMeasuredDiagramComponent({ ...component, width: 100, height: 50 }, measure,
      { nodeFontSize: 18, preserveNativeComposition: true, allowFontReduction: false, onPresentation: () => {} }))
      .rejects.toBeInstanceOf(DiagramAllocationError);
    for (const graphGroups of [[{ id: 'bad', nodeIds: ['ray-source'] }],
      [{ id: 'first', nodeIds: ['ray-source'] }, { id: 'second', nodeIds: ['ray-target'] }]]) {
      await expect(compileMeasuredDiagramComponent({ ...component, graphGroups }, measure,
        { nodeFontSize: 18, onPresentation: () => {} })).rejects.toThrow();
    }
  });

  it.each(['horizontal', 'vertical'] as const)('compiles an explicitly adopted %s domain segment as points/surfaces and one real arrow', async (orientation) => {
    const component: DiagramComponent = { type: 'diagram', id: 'domain-direction', topology: 'graph',
      rendering: 'directed-segment', orientation, left: 50, top: 140, width: 600, height: 360,
      nodes: [{ id: 'source', label: '起始对象', mark: 'point' }, { id: 'target', label: '接收表面', mark: 'surface' }],
      edges: [{ from: 'source', to: 'target', label: '明确的传播方向' }] };
    const before = structuredClone(component); let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(component, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false, onPresentation: value => { presentation = value; } });
    const shapes = elementsOfType(elements, 'shape'), labels = elementsOfType(elements, 'text');
    expect(shapes).toHaveLength(2); expect(elementsOfType(elements, 'line')).toHaveLength(1);
    expect(shapes.every(shape => !shape.text)).toBe(true);
    expect(shapes[0]!.path).toContain('A4 4');
    expect(shapes[0]!.width).toBe(8); expect(shapes[0]!.height).toBe(8);
    expect([shapes[1]!.width, shapes[1]!.height]).toEqual(orientation === 'horizontal' ? [3, 48] : [48, 3]);
    for (const node of component.nodes) expect(labels.some(label => label.id === `${component.id}-node-label-${node.id}`
      && label.content.includes(node.label))).toBe(true);
    expect(presentation!.regions[0]!.nodes).toEqual(component.nodes);
    expect(presentation!.regions[0]!.edges.map(({ id: _id, ...edge }) => edge)).toEqual(component.edges);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expect(presentation!.regions[0]!.nodeElementIds.source).toContain(`${component.id}-node-label-source`);
    expectVisibleConnectors(elements, component); expect(component).toEqual(before);
  });

  it('measures the exact directed profile and rejects missing nodes or edges', async () => {
    const plan = { topology: 'graph' as const, rendering: 'directed-segment' as const,
      nodes: [{ id: 'a', label: '对象甲', mark: 'point' as const }, { id: 'b', label: '对象乙', mark: 'surface' as const }],
      edges: [{ from: 'b', to: 'a', label: '真实方向' }] };
    const allocations = await measureDiagramAllocations(plan, measure, { left: 50, top: 126, maxWidth: 900, maxHeight: 386.5 },
      { nodeFontSize: 18, preserveNativeComposition: true });
    expect(allocations.length).toBeGreaterThan(0);
    const selected = reserveDiagramAllocation(allocations, { left: 50, top: 126, maxWidth: 900, maxHeight: 386.5 })!;
    const elements = await compileMeasuredDiagramComponent({ ...plan, type: 'diagram', id: 'measured-domain', ...selected }, measure,
      { nodeFontSize: 18, allowFontReduction: false, onPresentation: () => {} });
    expect(elementsOfType(elements, 'shape').find(element => element.id.endsWith('-node-b'))!.width).toBe(3);
    for (const partial of [plan.nodes.slice(0, 1), [...plan.nodes, { id: 'c', label: '额外对象', mark: 'point' as const }]]) {
      await expect(compileMeasuredDiagramComponent({ ...plan, nodes: partial, type: 'diagram', id: 'invalid-domain',
        left: 50, top: 140, width: 900, height: 360 }, measure, { nodeFontSize: 18, onPresentation: () => {} })).rejects.toThrow();
    }
    await expect(compileMeasuredDiagramComponent({ ...plan, edges: [], type: 'diagram', id: 'invalid-domain',
      left: 50, top: 140, width: 900, height: 360 }, measure)).rejects.toThrow(/explicit directed edges/u);
    await expect(compileMeasuredDiagramComponent({ ...plan, type: 'diagram', id: 'short-domain', left: 50, top: 140,
      width: 150, height: 80 }, measure, { nodeFontSize: 18, allowFontReduction: false, onPresentation: () => {} }))
      .rejects.toBeInstanceOf(DiagramAllocationError);
  });

  it('keeps branch labels outside painted node borders even when nominal boxes already have a subpixel gap', async () => {
    const component: DiagramComponent = { type: 'diagram', id: 'painted-branch', topology: 'branch',
      left: 50, top: 126, width: 900, height: 360,
      nodes: [{ id: 'n0', label: '待判别的决策问题' }, { id: 'n1', label: '是否存在其他有目的的决策主体？' },
        { id: 'n2', label: '对抗性决策' }, { id: 'n3', label: '本次行动是否改写下一轮状态并影响长期结果？' },
        { id: 'n4', label: '序贯决策' }, { id: 'n5', label: '单步决策' }],
      edges: [{ from: 'n0', to: 'n1', label: '先问主体' }, { from: 'n1', to: 'n2', label: '是' },
        { from: 'n1', to: 'n3', label: '否' }, { from: 'n3', to: 'n4', label: '是' }, { from: 'n3', to: 'n5', label: '否' }] };
    const original = structuredClone(component);
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(component, measure, { preserveNativeComposition: true,
      allowFontReduction: false, nodeFontSize: 18, onPresentation: (value) => { presentation = value; } });
    expect(elementsOfType(elements, 'shape')).toHaveLength(6);
    expect(elementsOfType(elements, 'line')).toHaveLength(5);
    expect(elementsOfType(elements, 'text')).toHaveLength(5);
    expect(presentation!.regions[0]!.nodes).toEqual(component.nodes);
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(component.edges);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expectVisibleConnectors(elements, component);
    expect(component).toEqual(original);
  });

  it('measures and compiles a compact fork with its shared prefix in the same band', async () => {
    const graph: DiagramComponent = { type: 'diagram', id: 'common-prefix-fork', topology: 'graph',
      left: 50, top: 318, width: 900, height: 194,
      nodes: [{ id: 'population', label: '同一物种群体' }, { id: 'geography', label: '地理隔离' },
        { id: 'exchange', label: '基因交流可能减少' }, { id: 'difference', label: '两个群体各自积累可遗传差异' },
        { id: 'reproductive', label: '出现生殖隔离' }, { id: 'new', label: '形成新物种' },
        { id: 'fertile', label: '仍能交配并产生可育后代' }, { id: 'same', label: '仍属同一物种' }],
      edges: [{ from: 'population', to: 'geography' }, { from: 'geography', to: 'exchange' },
        { from: 'exchange', to: 'difference' }, { from: 'difference', to: 'reproductive', label: '若出现' },
        { from: 'reproductive', to: 'new' }, { from: 'difference', to: 'fertile', label: '若没有出现' },
        { from: 'fertile', to: 'same' }] };
    const original = structuredClone(graph);
    // This compact composition needs the semantic relationship renderer;
    // native-only consumers must not receive an unusable reservation.
    await expect(measureDiagramAllocations(graph, measure,
      { left: graph.left, top: graph.top, maxWidth: graph.width, maxHeight: graph.height },
      { nodeFontSize: 18, preserveNativeComposition: true }))
      .rejects.toBeInstanceOf(DiagramAllocationError);
    const allocations = await measureDiagramAllocations(graph, measure,
      { left: graph.left, top: graph.top, maxWidth: graph.width, maxHeight: graph.height },
      { nodeFontSize: 18, preserveNativeComposition: true, allowRelationshipAlternatives: true });
    expect(allocations).toContainEqual({ width: 900, height: 194 });
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(graph, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false,
      onPresentation: (value) => { presentation = value; } });
    const nodes = elementsOfType(elements, 'shape').filter((node) => !node.id.includes('-edge-label-'));
    expect(nodes).toHaveLength(8);
    expect(elementsOfType(elements, 'line')).toHaveLength(7);
    expect(nodes.every((node) => node.text?.content.includes('font-size:18px'))).toBe(true);
    expect(Math.max(...nodes.map((node) => node.top + node.height))).toBeLessThanOrEqual(512.5);
    expect(presentation!.validation).toBeUndefined();
    expect(presentation!.regions[0]!.nodes).toEqual(graph.nodes);
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, ...(label ? { label } : {}) }))).toEqual(graph.edges);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    const question = nodes.find((node) => node.id.endsWith('-difference'))!;
    const left = nodes.find((node) => node.id.endsWith('-reproductive'))!;
    const right = nodes.find((node) => node.id.endsWith('-fertile'))!;
    expect((left.left + left.width / 2 + right.left + right.width / 2) / 2)
      .toBeCloseTo(question.left + question.width / 2, 6);
    // Graphical captions are shapes, while the normal helper also covers text labels.
    expectVisibleConnectors(elements.filter((element) => !element.id.includes('-edge-label-')), graph);
    for (const label of elementsOfType(elements, 'shape').filter((node) => node.id.includes('-edge-label-'))) {
      for (const node of nodes) {
        const stroke = (node.outline?.width ?? 0) / 2;
        expect(Math.max(node.left - stroke - label.left - label.width, label.left - node.left - node.width - stroke,
          node.top - stroke - label.top - label.height, label.top - node.top - node.height - stroke))
          .toBeGreaterThanOrEqual(1);
      }
      for (const line of elementsOfType(elements, 'line')) for (let step = 0; step <= 256; step++) {
        expect(distanceToBox(point(line, step / 256), label)).toBeGreaterThanOrEqual(9 - 0.05);
      }
    }
    expect(graph).toEqual(original);
    const native = [{ id: 'title', type: 'text', left: 50, top: 50, width: 900, height: 58,
      content: '<p style="font-size:26px">地理隔离与生殖隔离</p>' },
    ...[50, 510].map((left, index) => ({ id: `statement-${index}`, type: 'text', left, top: 116, width: 440, height: 72,
      content: '<p style="font-size:16px">保留各自独立的完整条件说明。</p>' })),
    { id: 'comparison', type: 'table', left: 50, top: 196, width: 900, height: 116, colWidths: [0.24, 0.38, 0.38],
      cellMinHeight: 29, outline: { width: 1, color: '#999999' },
      data: Array.from({ length: 4 }, (_, row) => Array.from({ length: 3 }, (_, column) => ({
        id: `${row}-${column}`, text: '真实比较内容', colspan: 1, rowspan: 1, style: { fontsize: '16px' },
      }))) }];
    let calls = 0;
    const authored = await generateSceneContent({ id: 'compact-fork-page', type: 'slide', title: '地理隔离与生殖隔离',
      description: '保留条件、比较表和全部真实分叉', keyPoints: [], order: 0,
      presentationTypography: { bodyFontSize: 18, minimumBodyFontSize: 16, titleFontSize: 32, minimumTitleFontSize: 28 },
      visualIntent: { representation: 'native-diagram', observationGoal: '观察隔离与分化的完整条件路径', diagram: { topology: graph.topology, nodes: graph.nodes, edges: graph.edges } } },
    async (_system, prompt) => {
      calls++;
      expect(prompt).toContain('HOST_RESERVED_DIAGRAM_RECTANGLE:');
      expect(prompt).not.toContain('Measured feasible diagram rectangles for the exact plan: []');
      return JSON.stringify({ elements: native, components: [graph] });
    }, { componentAuthoring: true, preserveNativeComposition: true, nativeDesignBaseline: '4615a98d', textMeasure: measure });
    expect(calls).toBe(1);
    if (!authored || !('elements' in authored)) throw new Error('Expected complete single-response native page');
    expect(authored.relationshipPresentation!.validation).toBeUndefined();
    expect(authored.relationshipPresentation!.regions[0]!.nodes).toEqual(graph.nodes);
    expect(authored.relationshipPresentation!.regions[0]!.edges).toHaveLength(7);
    expect(authored.relationshipPresentation!.regions[0]!.frames).toHaveLength(1);
    const owned = new Set(authored.relationshipPresentation!.regions[0]!.elementIds);
    expect(authored.elements.filter((element) => owned.has(element.id) && element.type !== 'line')
      .every((element) => element.top >= 320 && element.top + ('height' in element ? element.height : 0) <= 512.5)).toBe(true);
    for (const body of native.filter((element) => element.type === 'text')) {
      const { height: _height, ...preserved } = body;
      expect(authored.elements.find((element) => element.id === body.id)).toMatchObject(preserved);
    }
    const comparison = authored.elements.find((element) => element.id === 'comparison');
    expect(comparison).toMatchObject({ type: 'table', left: 50, top: 196, width: 900, data: (native[3] as { data: unknown }).data });
    await expect(measureDiagramAllocations(graph, measure,
      { left: graph.left, top: graph.top, maxWidth: graph.width, maxHeight: 100 },
      { nodeFontSize: 18, preserveNativeComposition: true })).rejects.toBeInstanceOf(DiagramAllocationError);
  });

  it('measures enough space for a visible shaft in an unlabelled five-node chain', async () => {
    const graph: DiagramComponent = { type: 'diagram', id: 'unlabelled-chain', topology: 'graph',
      left: 510, top: 150, width: 440, height: 280,
      nodes: [{ id: 's1', label: '状态 s₁' }, { id: 'a1', label: '动作 a₁' }, { id: 's2', label: '状态 s₂' },
        { id: 'a2', label: '动作 a₂' }, { id: 'feedback', label: '延迟反馈' }],
      edges: [{ from: 's1', to: 'a1' }, { from: 'a1', to: 's2' }, { from: 's2', to: 'a2' }, { from: 'a2', to: 'feedback' }] };
    await expect(compileMeasuredDiagramComponent(graph, measure, { nodeFontSize: 18, preserveNativeComposition: true }))
      .rejects.toBeInstanceOf(DiagramAllocationError);
    const allocations = await measureDiagramAllocations(graph, measure, {}, { nodeFontSize: 18, preserveNativeComposition: true });
    const bounds = reserveDiagramAllocation(allocations, { left: 510, top: 150, maxWidth: 440, maxHeight: 342.5 });
    expect(bounds).not.toBeNull();
    expect(bounds!.height).toBeGreaterThan(280);
    const adopted = { ...graph, ...bounds! };
    const elements = await compileMeasuredDiagramComponent(adopted, measure, { nodeFontSize: 18, preserveNativeComposition: true });
    expect(elementsOfType(elements, 'shape')).toHaveLength(5);
    expect(elementsOfType(elements, 'line')).toHaveLength(4);
    expectVisibleConnectors(elements, adopted);
  });

  it('keeps two disconnected flows under one semantic category without inventing a relation', async () => {
    const graph: DiagramComponent = { type: 'diagram', id: 'independent-classifications', topology: 'graph',
      left: 50, top: 140, width: 600, height: 280,
      nodes: [{ id: 's1', label: '状态一' }, { id: 's2', label: '状态二' },
        { id: 'a1', label: '动作一' }, { id: 'a2', label: '动作二' }],
      edges: [{ from: 's1', to: 'a1' }, { from: 's2', to: 'a2' }],
      graphGroups: [{ id: 'single', label: '两次独立单步决策', nodeIds: ['s1', 's2', 'a1', 'a2'] }] };
    const original = structuredClone(graph);
    expect(() => validateDiagramPlan(graph)).not.toThrow();
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(graph, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false,
      onPresentation: (value) => { presentation = value; } });
    expect(elementsOfType(elements, 'shape')).toHaveLength(4);
    expect(elementsOfType(elements, 'line')).toHaveLength(2);
    expect(elementsOfType(elements, 'text').map((element) => element.content.replace(/<[^>]+>/gu, '')))
      .toEqual(['两次独立单步决策']);
    expect(presentation!.regions[0]!.nodes).toEqual(graph.nodes);
    expect(presentation!.regions[0]!.edges.map(({ from, to }) => ({ from, to }))).toEqual(graph.edges);
    expect(presentation!.regions[0]!.groups).toEqual(graph.graphGroups);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expectVisibleConnectors(elements, graph);
    expect(graph).toEqual(original);
    // Disconnected membership still requires explicit teaching ownership.
    expect(() => validateDiagramPlan({ ...graph, graphGroups: undefined })).toThrow(/graphGroups/);
    expect(() => validateDiagramPlan({ ...graph, edges: [...graph.edges!, { from: 'a1', to: 's2' }],
      graphGroups: [{ id: 'one', nodeIds: ['s1', 'a1'] }, { id: 'two', nodeIds: ['s2', 'a2'] }] }))
      .toThrow(/cross-group/);
  });

  it('measures a twelve-node comparison with disconnected flows inside a shared category', async () => {
    const graph: DiagramComponent = { type: 'diagram', id: 'three-decision-structures', topology: 'graph',
      left: 50, top: 126, width: 900, height: 386.5,
      nodes: [...['s1', 'a1', 's2', 'a2'].map((id) => ({ id: `single-${id}`, label: id[0] === 's' ? '状态' : '动作' })),
        ...['s1', 'a1', 's2', 'a2', 'r'].map((id) => ({ id: `seq-${id}`, label: id === 'r' ? '延迟反馈' : id[0] === 's' ? '状态' : '动作' })),
        { id: 'adv-a', label: '主体甲：决策链' }, { id: 'adv-b', label: '主体乙：决策链' },
        { id: 'adv-e', label: '共同环境状态' }],
      edges: [{ from: 'single-s1', to: 'single-a1' }, { from: 'single-s2', to: 'single-a2' },
        { from: 'seq-s1', to: 'seq-a1' }, { from: 'seq-a1', to: 'seq-s2', label: '行动改写状态' },
        { from: 'seq-s2', to: 'seq-a2' }, { from: 'seq-a2', to: 'seq-r' },
        { from: 'adv-a', to: 'adv-e', label: '行动' }, { from: 'adv-b', to: 'adv-e', label: '行动' },
        { from: 'adv-e', to: 'adv-a', label: '状态反馈' }, { from: 'adv-e', to: 'adv-b', label: '状态反馈' }],
      graphGroups: [{ id: 'single', label: '单步决策', nodeIds: ['s1', 'a1', 's2', 'a2'].map((id) => `single-${id}`) },
        { id: 'seq', label: '序贯决策', nodeIds: ['s1', 'a1', 's2', 'a2', 'r'].map((id) => `seq-${id}`) },
        { id: 'adv', label: '对抗性决策', nodeIds: ['adv-a', 'adv-b', 'adv-e'] }] };
    const allocations = await measureDiagramAllocations(graph, measure,
      { left: graph.left, top: graph.top, maxWidth: graph.width, maxHeight: graph.height }, {
        nodeFontSize: 18, preserveNativeComposition: true,
      });
    const bounds = reserveDiagramAllocation(allocations,
      { left: graph.left, top: graph.top, maxWidth: graph.width, maxHeight: graph.height });
    expect(bounds).not.toBeNull();
    let presentation: RelationshipPresentation | undefined;
    const diagnostics: string[] = [];
    const elements = await compileMeasuredDiagramComponent({ ...graph, ...bounds! }, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false,
      onDiagnostic: (detail) => diagnostics.push(detail), onPresentation: (value) => { presentation = value; } });
    expect(elementsOfType(elements, 'shape')).toHaveLength(12);
    expect(elementsOfType(elements, 'line')).toHaveLength(10);
    expect(elementsOfType(elements, 'shape').every((node) => node.text?.content.includes('font-size:18px'))).toBe(true);
    expect(elementsOfType(elements, 'text').filter((text) => text.id.includes('-group-'))
      .map((text) => text.content.replace(/<[^>]+>/gu, ''))).toEqual(['单步决策', '序贯决策', '对抗性决策']);
    expect(presentation!.regions[0]!.nodes).toEqual(graph.nodes);
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, ...(label ? { label } : {}) })))
      .toEqual(graph.edges);
    expect(presentation!.regions[0]!.groups).toEqual(graph.graphGroups);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expect(presentation!.layoutVersion).toBe('measured-relations-v8');
    expect(diagnostics).toEqual([]);
    expectVisibleConnectors(elements, graph);
  }, 15000);

  it.each([290, 360])('routes both directions outside endpoint cards in a %ipx column', async (width) => {
    const graph: DiagramComponent = { type: 'diagram', id: `bidirectional-${width}`, topology: 'graph',
      left: 50, top: 140, width, height: 360, orientation: 'vertical',
      nodes: [{ id: 'a', label: '主体甲：决策链' }, { id: 'b', label: '主体乙：决策链' },
        { id: 'environment', label: '共同环境状态' }],
      edges: [{ from: 'a', to: 'environment', label: '行动' }, { from: 'b', to: 'environment', label: '行动' },
        { from: 'environment', to: 'a', label: '状态反馈' }, { from: 'environment', to: 'b', label: '状态反馈' }] };
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(graph, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false,
      onPresentation: (value) => { presentation = value; } });
    expect(elementsOfType(elements, 'shape')).toHaveLength(3);
    expect(elementsOfType(elements, 'line')).toHaveLength(4);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(graph.edges);
    expectVisibleConnectors(elements, graph);
  });

  it('packs a complete long-label backbone without requiring feedback edges', async () => {
    const graph: DiagramComponent = { type: 'diagram', id: 'evidence-chain', topology: 'graph',
      left: 50, top: 140, width: 900, height: 174,
      nodes: [{ id: 'variation', label: '污染前已有浅色和深色个体（表中可见）' },
        { id: 'survival', label: '深色个体存活和繁殖机会较大（机制推论）' },
        { id: 'heredity', label: '深色性状可传给后代（机制推论）' },
        { id: 'frequency', label: '深色个体比例上升（表中可见）' }],
      edges: [{ from: 'variation', to: 'survival', label: '环境筛选已有变异' },
        { from: 'survival', to: 'heredity', label: '留下更多后代' },
        { from: 'heredity', to: 'frequency', label: '逐代积累' }] };
    const allocations = await measureDiagramAllocations(graph, measure, {}, {
      nodeFontSize: 18, preserveNativeComposition: true,
    });
    expect(allocations.some((allocation) => allocation.width === 900 && allocation.height <= graph.height)).toBe(true);
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(graph, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false,
      onPresentation: (value) => { presentation = value; } });
    const nodes = elementsOfType(elements, 'shape');
    expect(nodes).toHaveLength(4);
    expect(nodes.map((node) => node.width)).not.toEqual(nodes.map(() => nodes[0]!.width));
    expect(nodes.every((node) => node.text?.content.includes('font-size:18px'))).toBe(true);
    expect(presentation!.regions[0]!.nodes).toEqual(graph.nodes);
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(graph.edges);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expectVisibleConnectors(elements, graph);
  });

  it('keeps nested branch labels next to their own arrow rather than a distant clear area', async () => {
    const graph: DiagramComponent = { ...decision, orientation: 'vertical', height: 360,
      nodes: [{ id: 'start', label: '待判别场景' }, { id: 'first', label: '是否存在其他决策主体' },
        { id: 'early', label: '对抗性决策' }, { id: 'second', label: '行动是否改变后续状态并影响长期结果' },
        { id: 'yes', label: '序贯决策' }, { id: 'no', label: '单步决策' }] };
    const elements = await compileMeasuredDiagramComponent(graph, measure, { nodeFontSize: 18,
      preserveNativeComposition: true, allowFontReduction: false });
    const lines = elementsOfType(elements, 'line');
    const labels = elementsOfType(elements, 'text').filter((element) => element.id.includes('-edge-label-'));
    for (const label of labels) {
      const index = Number(label.id.split('-edge-label-')[1]);
      const distance = Math.min(...Array.from({ length: 257 }, (_, step) => distanceToBox(point(lines[index]!, step / 256), label)));
      expect(distance).toBeLessThanOrEqual(40);
    }
    expectVisibleConnectors(elements, graph);
  });

  it.each(['vertical', 'horizontal'] as const)('centers each nested branch under its own parent (%s)', async (orientation) => {
    const component = { ...decision, orientation };
    const elements = await compileMeasuredDiagramComponent(component, measure, { nodeFontSize: 18, preserveNativeComposition: true });
    const nodes = elementsOfType(elements, 'shape');
    const axis = (id: string) => {
      const node = nodes.find((candidate) => candidate.id === `${component.id}-node-${id}`)!;
      return orientation === 'vertical' ? node.left + node.width / 2 : node.top + node.height / 2;
    };
    expect(axis('second')).toBeCloseTo((axis('yes') + axis('no')) / 2, 6);
    expect(axis('first')).toBeCloseTo((axis('early') + axis('second')) / 2, 6);
    expect(nodes).toHaveLength(component.nodes.length);
    expectVisibleConnectors(elements, component);
  });

  it('reserves the measured complete graph before page composition and keeps both feedbacks visible', async () => {
    const choices = await measureDiagramAllocations(credit, measure, {}, { preserveNativeComposition: true, nodeFontSize: 18 });
    const rectangle = reserveDiagramAllocation(choices);
    expect(rectangle).not.toBeNull();
    let presentation: RelationshipPresentation | undefined;
    const component = { ...credit, ...rectangle! };
    const elements = await compileMeasuredDiagramComponent(component, measure, { preserveNativeComposition: true, nodeFontSize: 18,
      onPresentation: (value) => { presentation = value; } });
    expect(elementsOfType(elements, 'shape')).toHaveLength(5);
    expect(elementsOfType(elements, 'line')).toHaveLength(6);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expect(presentation!.regions[0]!.mode).toBe('diagram');
    const feedbacks = elementsOfType(elements, 'line').filter((line) => line.style === 'dashed');
    expect(feedbacks).toHaveLength(2);
    expect(properlyCrosses(feedbacks[0]!, feedbacks[1]!)).toBe(false);
    expectVisibleConnectors(elements, component);
    const outline = { visualIntent: { representation: 'native-diagram' as const, observationGoal: '观察信用分配', diagram: credit } };
    const contract = restoredComponentAuthoringContract(outline, choices, false, rectangle!);
    expect(contract.user).toContain(`HOST_RESERVED_DIAGRAM_RECTANGLE: ${JSON.stringify(rectangle)}`);
    expect(contract.user).not.toContain('You choose its left/top');
    expect(contract.system).not.toContain('Its rectangle and optional');
  }, 15_000);

  it('does not turn a too-small static allocation into frames or bare relationship rows', async () => {
    let presentation: RelationshipPresentation | undefined;
    await expect(compileMeasuredDiagramComponent({ ...credit, presentationMode: 'static' }, measure, {
      preserveNativeComposition: true, nodeFontSize: 18, allowPhases: true,
      onPresentation: (value) => { presentation = value; },
    })).rejects.toBeInstanceOf(DiagramAllocationError);
    expect(presentation).toBeUndefined();
  });

  it.each(['vertical', 'horizontal'] as const)('gives three same-origin returns independent routes (%s)', async (orientation) => {
    const component: DiagramComponent = { type: 'diagram', id: `three-returns-${orientation}`, topology: 'graph', orientation,
      left: 50, top: 140, width: 900, height: 372.5,
      nodes: ['观察', '解释', '检验', '结果'].map((label, index) => ({ id: `n${index}`, label })),
      edges: [{ from: 'n0', to: 'n1' }, { from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' },
        { from: 'n3', to: 'n0', label: '重看观察' }, { from: 'n3', to: 'n1', label: '修正解释' },
        { from: 'n3', to: 'n2', label: '重复检验' }] };
    for (const edges of [component.edges!, [...component.edges!].reverse()]) {
      const source = { ...component, edges };
      const elements = await compileMeasuredDiagramComponent(source, measure, {
        nodeFontSize: 18, preserveNativeComposition: true, allowFontReduction: false,
      });
      const feedbacks = elementsOfType(elements, 'line').filter((line) => line.style === 'dashed');
      expect(feedbacks).toHaveLength(3);
      expect(elementsOfType(elements, 'line')).toHaveLength(source.edges.length);
      for (let index = 0; index < feedbacks.length; index++) for (const other of feedbacks.slice(index + 1)) {
        expect(properlyCrosses(feedbacks[index]!, other)).toBe(false);
      }
      expectVisibleConnectors(elements, source);
    }
  });

  it.each(['vertical', 'horizontal'] as const)('keeps labels clear of their own straight connector (%s)', async (orientation) => {
    const component: DiagramComponent = { type: 'diagram', id: 'labeled-sequence', topology: 'sequence', orientation,
      left: 50, top: 140, width: 900, height: 372.5,
      nodes: [{ id: 'a', label: '观察' }, { id: 'b', label: '解释' }, { id: 'c', label: '验证' }],
      edges: [{ from: 'a', to: 'b', label: '提出解释' }, { from: 'b', to: 'c', label: '依据证据' }] };
    const elements = await compileMeasuredDiagramComponent(component, measure, { nodeFontSize: 18, preserveNativeComposition: true });
    expect(elementsOfType(elements, 'text')).toHaveLength(2);
    expectVisibleConnectors(elements, component);
  });

  it('measures a six-node credit graph with independent caption channels before authoring', async () => {
    const plan: DiagramComponent = { ...credit, id: 'six-node-credit',
      nodes: [{ id: 'state1', label: '状态 s₁' }, { id: 'action1', label: '动作 a₁' },
        { id: 'state2', label: '状态 s₂' }, { id: 'action2', label: '动作 a₂' },
        { id: 'outcome', label: '延迟反馈与最终结果' }, { id: 'credit', label: '信用分配' }],
      edges: [{ from: 'state1', to: 'action1', label: '选择' },
        { from: 'action1', to: 'state2', label: '改变状态' },
        { from: 'state2', to: 'action2', label: '下一轮决策' },
        { from: 'action2', to: 'outcome', label: '多步后兑现' },
        { from: 'outcome', to: 'credit', label: '末端收益' },
        { from: 'credit', to: 'action1', label: '回溯贡献' },
        { from: 'credit', to: 'action2', label: '回溯贡献' }] };
    const allocations = await measureDiagramAllocations(plan, measure, {}, { preserveNativeComposition: true, nodeFontSize: 18 });
    const rectangle = reserveDiagramAllocation(allocations);
    expect(rectangle).not.toBeNull();
    const component = { ...plan, ...rectangle! };
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(component, measure, { preserveNativeComposition: true,
      nodeFontSize: 18, onPresentation: (value) => { presentation = value; } });
    const nodes = elementsOfType(elements, 'shape'), lines = elementsOfType(elements, 'line');
    expect(nodes).toHaveLength(6);
    expect(lines).toHaveLength(7);
    expect(elementsOfType(elements, 'text').filter((element) => element.id.includes('-edge-label-'))).toHaveLength(7);
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expect(presentation!.regions[0]!.nodes.map((node) => node.label)).toEqual(plan.nodes.map((node) => node.label));
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(plan.edges);
    const feedbacks = lines.filter((line) => line.style === 'dashed');
    expect(properlyCrosses(feedbacks[0]!, feedbacks[1]!)).toBe(false);
    expectVisibleConnectors(elements, component);

    let reviewPresentation: RelationshipPresentation | undefined;
    const diagnostics: string[] = [];
    const review = await compileMeasuredDiagramComponent({ ...plan, left: 552, top: 190, width: 388, height: 240 }, measure, {
      preserveNativeComposition: true, nodeFontSize: 18, retainDraftOnAllocationFailure: true,
      onPresentation: (value) => { reviewPresentation = value; }, onDiagnostic: (detail) => { diagnostics.push(detail); },
    });
    expect(elementsOfType(review, 'shape')).toHaveLength(6);
    expect(elementsOfType(review, 'line')).toHaveLength(7);
    expect(reviewPresentation!.validation?.status).toBe('needs-review');
    expect(reviewPresentation!.regions[0]!.frames).toHaveLength(1);
    expect(reviewPresentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(plan.edges);
    expect(diagnostics.join('\n')).toContain('without a fit claim');
  });
});


describe('measured graph rank spacing', () => {
  const plan: DiagramComponent = { type: 'diagram', id: 'game-decisions', topology: 'graph',
    left: 50, top: 126, width: 600, height: 386.5,
    nodes: [{ id: 'board0', label: '当前棋局' }, { id: 'ai', label: '程序落子' },
      { id: 'opp', label: '对手落子' }, { id: 'board1', label: '新棋局' },
      { id: 'ai2', label: '程序下一步' }, { id: 'outcome', label: '最终胜负' }],
    edges: [{ from: 'board0', to: 'ai', label: '据当前棋局选择' },
      { from: 'ai', to: 'opp', label: '轮到对手回应' },
      { from: 'opp', to: 'board1', label: '改变棋局' },
      { from: 'board1', to: 'ai2', label: '影响下一步选择' },
      { from: 'ai', to: 'outcome', label: '共同影响' },
      { from: 'opp', to: 'outcome', label: '共同影响' }] };

  it.each([18, 16])('fits five ranks and cross-rank convergence at adopted %ipx without hiding content', async (fontSize) => {
    const allocations = await measureDiagramAllocations(plan, measure, { left: 50, top: 126, maxWidth: 600, maxHeight: 386.5 },
      // Capacity passes the adopted font without native authoring's flag.
      { nodeFontSize: fontSize });
    expect(allocations.some((allocation) => allocation.width === 600 && allocation.height <= 386.5)).toBe(true);
    let presentation: RelationshipPresentation | undefined;
    const elements = await compileMeasuredDiagramComponent(plan, measure, { preserveNativeComposition: true,
      nodeFontSize: fontSize, allowFontReduction: false, allowPhases: false,
      onPresentation: (value) => { presentation = value; } });
    expect(elementsOfType(elements, 'shape')).toHaveLength(6);
    expect(elementsOfType(elements, 'line')).toHaveLength(6);
    const labels = elementsOfType(elements, 'text').filter((element) => element.id.includes('-edge-label-'));
    expect(labels).toHaveLength(6);
    expect(labels.every((element) => element.content.includes('font-size:16px'))).toBe(true);
    expect(elementsOfType(elements, 'shape').every((element) => element.text?.content.includes(`font-size:${fontSize}px`))).toBe(true);
    expect(presentation!.layoutVersion).toBe('measured-relations-v8');
    expect(presentation!.regions[0]!.frames).toHaveLength(1);
    expect(presentation!.regions[0]!.nodes).toEqual(plan.nodes);
    expect(presentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(plan.edges);
    for (const element of elements) {
      if (element.type === 'line') continue;
      expect(element.left).toBeGreaterThanOrEqual(plan.left);
      expect(element.top).toBeGreaterThanOrEqual(plan.top);
      expect(element.left + element.width).toBeLessThanOrEqual(plan.left + plan.width + 0.001);
      expect(element.top + element.height).toBeLessThanOrEqual(plan.top + plan.height + 0.001);
    }
    expectVisibleConnectors(elements, plan);
    await expect(compileMeasuredDiagramComponent({ ...plan, width: 900, height: 250 }, measure, {
      preserveNativeComposition: true, nodeFontSize: fontSize, allowFontReduction: false, allowPhases: false,
      onPresentation: () => {},
    })).rejects.toBeInstanceOf(DiagramAllocationError);
  });

  it('retains the established complete geometry when that already fits', async () => {
    const original = { ...plan, top: 50, width: 900, height: 462.5 };
    const legacy = await compileMeasuredDiagramComponent(original, measure, { nodeFontSize: 18, allowFontReduction: false });
    const native = await compileMeasuredDiagramComponent(original, measure, { nodeFontSize: 18, allowFontReduction: false,
      preserveNativeComposition: true });
    expect(native).toEqual(legacy);
  });
});
