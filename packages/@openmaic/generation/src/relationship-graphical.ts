import type { PPTElement, PPTLineElement, PPTShapeElement, RelationshipPresentation } from '@openmaic/dsl';
import type { DiagramComponent } from './diagram-compiler.js';
import type { RelationshipEdge } from './relationship-layout.js';
import type { TextMeasure } from './text-layout-compiler.js';

type Region = RelationshipPresentation['regions'][number];
type Box = { left: number; top: number; width: number; height: number };
interface Dimensions { width: number; height: number }
interface Palette { accent: string; fill: string; text: string }
interface Fork { prefix: string[]; prefixEdges: RelationshipEdge[]; paths: Array<{ nodes: string[]; edges: RelationshipEdge[] }> }
export interface GraphicalRelationshipResult { elements: PPTElement[]; presentation: RelationshipPresentation; overflow: boolean }

function escape(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
}
function roundRect(width: number, height: number, radius = 10): string {
  const r = Math.min(radius, width / 2, height / 2);
  return `M${r} 0H${width - r}Q${width} 0 ${width} ${r}V${height - r}Q${width} ${height} ${width - r} ${height}H${r}Q0 ${height} 0 ${height - r}V${r}Q0 0 ${r} 0Z`;
}

function chainOrder(component: DiagramComponent, edges: readonly RelationshipEdge[]): string[] | undefined {
  if (edges.length !== component.nodes.length - 1) return;
  const incoming = new Map<string, number>(), outgoing = new Map<string, string>();
  for (const edge of edges) {
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    if (incoming.get(edge.to)! > 1 || outgoing.has(edge.from)) return;
    outgoing.set(edge.from, edge.to);
  }
  const roots = component.nodes.filter((node) => !incoming.has(node.id));
  if (roots.length !== 1) return;
  const order = [roots[0]!.id];
  while (outgoing.has(order.at(-1)!)) {
    const next = outgoing.get(order.at(-1)!)!;
    if (order.includes(next)) return;
    order.push(next);
  }
  return order.length === component.nodes.length ? order : undefined;
}

function forkPaths(component: DiagramComponent, edges: readonly RelationshipEdge[]): Fork | undefined {
  const incoming = new Map<string, number>(), outgoing = new Map<string, RelationshipEdge[]>();
  for (const edge of edges) {
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    outgoing.set(edge.from, [...outgoing.get(edge.from) ?? [], edge]);
  }
  if ([...incoming.values()].some((count) => count > 1)) return;
  const roots = component.nodes.filter((node) => !incoming.has(node.id));
  const forks = component.nodes.filter((node) => (outgoing.get(node.id)?.length ?? 0) > 1);
  if (roots.length !== 1 || forks.length !== 1) return;
  const prefix = [roots[0]!.id], prefixEdges: RelationshipEdge[] = [];
  while (prefix.at(-1) !== forks[0]!.id) {
    const edge = outgoing.get(prefix.at(-1)!)?.[0];
    if (!edge || prefix.includes(edge.to)) return;
    prefix.push(edge.to); prefixEdges.push(edge);
  }
  const seen = new Set(prefix), paths: Fork['paths'] = [];
  for (const first of outgoing.get(forks[0]!.id)!) {
    const path = { nodes: [first.to], edges: [first] };
    while (true) {
      const id = path.nodes.at(-1)!;
      if (seen.has(id)) return;
      seen.add(id);
      const next = outgoing.get(id)?.[0];
      if (!next) break;
      path.nodes.push(next.to); path.edges.push(next);
    }
    paths.push(path);
  }
  return seen.size === component.nodes.length ? { prefix, prefixEdges, paths } : undefined;
}

class Builder {
  readonly elements: PPTElement[] = [];
  readonly region: Region;
  readonly palette: Palette;
  readonly labels: Map<string, string>;
  private invalidConnector = false;
  constructor(readonly component: DiagramComponent, readonly edges: readonly RelationshipEdge[],
    readonly measure: TextMeasure, readonly size: number, readonly layoutVersion: RelationshipPresentation['layoutVersion'],
    readonly sourceFingerprint: string, mode: Region['mode'], readonly minimumDiagramFontSize = 0) {
    this.palette = { accent: component.accentColor ?? '#1E40AF', fill: component.nodeFill ?? '#EFF6FF', text: component.textColor ?? '#1E3A8A' };
    this.labels = new Map(component.nodes.map((node) => [node.id, node.label]));
    this.region = { id: component.id, sourceFingerprint, mode, nodes: component.nodes.map((node) => ({ ...node })),
      edges: edges.map((edge) => ({ ...edge })), elementIds: [], nodeElementIds: {}, edgeElementIds: {}, frames: [],
      ...((component.sequenceGroups?.length || component.graphGroups?.length) ? {
        groups: [...component.sequenceGroups ?? [], ...component.graphGroups ?? []].map((group) => ({ ...group, nodeIds: [...group.nodeIds] })),
      } : {}) };
  }
  async dimensions(text: string, width: number, size = this.size, padding = 6, bold = true): Promise<Dimensions | undefined> {
    size = Math.max(size, this.minimumDiagramFontSize);
    if (width <= padding * 2 + size) return;
    const result = await this.measure({ html: `<p style="margin:0;font-size:${size}px;font-weight:${bold ? 700 : 400};line-height:1.25">${escape(text).replace(/\n/gu, '<br>')}</p>`,
      text, width, fontSize: size, fontWeight: bold ? 700 : 400, fontFamily: 'Noto Sans SC', padding,
      lineHeight: 1.25, paragraphSpace: 0, align: 'center' });
    if (![result.height, result.naturalWidth].every(Number.isFinite) || result.height <= 0) throw new Error('Invalid measured graphical relationship text result');
    if (result.inkRight !== undefined && result.inkRight > width + 0.5) return;
    return { width, height: Math.ceil(Math.max(result.height, result.inkBottom ?? 0)) };
  }
  add(element: PPTElement, nodeIds: string[] = [], edgeIds: string[] = []): void {
    this.elements.push(element); this.region.elementIds.push(element.id);
    for (const id of new Set(nodeIds)) (this.region.nodeElementIds[id] ??= []).push(element.id);
    for (const id of new Set(edgeIds)) (this.region.edgeElementIds[id] ??= []).push(element.id);
  }
  shape(id: string, text: string, box: Box, options: { size?: number; padding?: number; fill?: string; color?: string; border?: number; circle?: boolean; bold?: boolean } = {}): PPTShapeElement {
    const size = Math.max(options.size ?? this.size, this.minimumDiagramFontSize);
    return { id, type: 'shape', ...box, rotate: 0, viewBox: [box.width, box.height], fixedRatio: false,
      path: options.circle ? `M${box.width / 2} 0A${box.width / 2} ${box.height / 2} 0 1 1 ${box.width / 2} ${box.height}A${box.width / 2} ${box.height / 2} 0 1 1 ${box.width / 2} 0Z` : roundRect(box.width, box.height, options.padding === 3 ? 12 : 10),
      fill: options.fill ?? this.palette.fill,
      outline: { color: this.palette.accent, width: options.border ?? 1.5, style: 'solid' },
      text: { content: `<p style="margin:0;text-align:center;font-family:Noto Sans SC;font-size:${size}px;font-weight:${options.bold === false ? 400 : 700};line-height:1.25">${escape(text).replace(/\n/gu, '<br>')}</p>`,
        defaultFontName: 'Noto Sans SC', defaultColor: options.color ?? this.palette.text, align: 'middle',
        lineHeight: 1.25, paragraphSpace: 0, padding: options.padding ?? 6 } };
  }
  node(id: string, box: Box, judgment = false): void {
    this.add(this.shape(`${this.component.id}-node-${id}`, this.labels.get(id)!, box,
      judgment ? { fill: '#DBEAFE', border: 2 } : {}), [id]);
  }
  line(edge: RelationshipEdge, start: [number, number], end: [number, number]): void {
    const dx = end[0] - start[0], dy = end[1] - start[1], length = Math.hypot(dx, dy);
    // 2px renderer marker projects 3px from its endpoint; leave 6px beyond it.
    // Also retain 8px of shaft before the marker's 3px backwards extent.
    if (length < 6 + 9 + 3 + 8) { this.invalidConnector = true; return; }
    start = [start[0] + dx / length * 6, start[1] + dy / length * 6];
    end = [end[0] - dx / length * 9, end[1] - dy / length * 9];
    const left = Math.min(start[0], end[0]), top = Math.min(start[1], end[1]);
    const line: PPTLineElement = { id: edge.id, type: 'line', left, top, width: 2,
      start: [start[0] - left, start[1] - top], end: [end[0] - left, end[1] - top], points: ['', 'arrow'],
      color: this.palette.accent, style: 'solid' };
    this.add(line, [], [edge.id]);
  }
  pill(edge: RelationshipEdge, box: Box): void {
    if (!edge.label) return;
    const index = this.edges.findIndex((candidate) => candidate.id === edge.id);
    this.add(this.shape(`${this.component.id}-edge-label-${index}`, edge.label, box,
      { size: 16, padding: 3, bold: false, fill: '#FFFFFF', color: this.palette.accent, border: 1 }), [], [edge.id]);
  }
  async pillSize(edge: RelationshipEdge, maximum: number): Promise<Dimensions | undefined> {
    if (!edge.label) return { width: 0, height: 0 };
    const natural = await this.measure({ html: `<p>${escape(edge.label)}</p>`, text: edge.label, width: 10000,
      fontSize: Math.max(16, this.minimumDiagramFontSize), fontWeight: 400, fontFamily: 'Noto Sans SC', padding: 3, lineHeight: 1.25, paragraphSpace: 0, align: 'center' });
    return this.dimensions(edge.label, Math.min(maximum, Math.max(42, natural.naturalWidth + 12)), 16, 3, false);
  }
  finish(overflow = false): GraphicalRelationshipResult | undefined {
    if (this.invalidConnector) return;
    if (this.component.nodes.some((node) => !this.region.nodeElementIds[node.id]?.length)
      || this.edges.some((edge) => !this.region.edgeElementIds[edge.id]?.length)) throw new Error('Graphical relationship lost source coverage');
    const boxes = this.elements.filter((element): element is PPTShapeElement => element.type === 'shape');
    const captionIds = new Set(this.edges.flatMap((edge) => this.region.edgeElementIds[edge.id] ?? []));
    const nodeIds = new Set(this.component.nodes.flatMap((node) => this.region.nodeElementIds[node.id] ?? []));
    for (const label of boxes.filter((box) => captionIds.has(box.id))) for (const node of boxes.filter((box) => nodeIds.has(box.id))) {
      const stroke = Math.max(0, node.outline?.width ?? 0) / 2;
      const gap = Math.max(node.left - label.left - label.width, label.left - node.left - node.width,
        node.top - label.top - label.height, label.top - node.top - node.height) - stroke;
      if (gap < 1 - 0.01) return;
    }
    for (const [index, first] of boxes.entries()) for (const second of boxes.slice(index + 1)) {
      if (first.left < second.left + second.width - 0.1 && first.left + first.width > second.left + 0.1
        && first.top < second.top + second.height - 0.1 && first.top + first.height > second.top + 0.1) return;
    }
    for (const element of this.elements) if (element.type === 'line') {
      const edge = this.edges.find((item) => item.id === element.id)!;
      const endpoints = new Set([...this.region.nodeElementIds[edge.from] ?? [], ...this.region.nodeElementIds[edge.to] ?? []]);
      const x1 = element.left + element.start[0], x2 = element.left + element.end[0];
      const y1 = element.top + element.start[1], y2 = element.top + element.end[1];
      for (const box of boxes) if (!endpoints.has(box.id)) {
        const gap = box.id.includes('-edge-label-') ? 9 : 0;
        if (Math.abs(x1 - x2) < 0.01 && x1 > box.left - gap + 0.1 && x1 < box.left + box.width + gap - 0.1
          && Math.max(y1, y2) > box.top - gap + 0.1 && Math.min(y1, y2) < box.top + box.height + gap - 0.1
          || Math.abs(y1 - y2) < 0.01 && y1 > box.top - gap + 0.1 && y1 < box.top + box.height + gap - 0.1
          && Math.max(x1, x2) > box.left - gap + 0.1 && Math.min(x1, x2) < box.left + box.width + gap - 0.1) return;
      }
    }
    this.region.frames = [{ id: `${this.component.id}-frame-1`, elementIds: [...this.region.elementIds] }];
    return { elements: this.elements, presentation: { version: 'relationship-presentation-v1', layoutVersion: this.layoutVersion,
      regions: [this.region] }, overflow };
  }
  async annotation(top: number): Promise<number | undefined> {
    if (this.component.annotation) {
      const size = await this.dimensions(this.component.annotation, this.component.width, 18, 6, false);
      if (!size) return;
      this.add(this.shape(`${this.component.id}-annotation`, this.component.annotation,
        { left: this.component.left, top, ...size }, { size: 18, padding: 6, bold: false, fill: '#F8FAFC', border: 1 }));
      top += size.height + 12;
    }
    for (const group of this.region.groups ?? []) if (group.label) {
      const size = await this.dimensions(group.label, this.component.width, 16, 6);
      if (!size) return;
      this.add(this.shape(`${this.component.id}-group-${group.id}`, group.label,
        { left: this.component.left, top, ...size }, { size: 16, padding: 6, fill: '#DBEAFE', border: 1 }));
      top += size.height + 6;
    }
    return top;
  }
}

async function graphicalChain(builder: Builder, order: string[], retainOverflow: boolean): Promise<GraphicalRelationshipResult | undefined> {
  const c = builder.component, top = await builder.annotation(c.top);
  if (top === undefined || c.width < 250) return;
  const ordinal = 32, numberGap = 10, relationWidth = builder.edges.some((edge) => edge.label) ? Math.min(170, c.width * 0.27) : 0;
  const nodeWidth = c.width - ordinal - numberGap - (relationWidth ? relationWidth + 12 : 0);
  const nodes = await Promise.all(order.map((id) => builder.dimensions(builder.labels.get(id)!, nodeWidth)));
  const transitions = order.slice(0, -1).map((id) => builder.edges.find((edge) => edge.from === id)!);
  const pills = await Promise.all(transitions.map((edge) => builder.pillSize(edge, relationWidth || 42)));
  if (nodes.some((node) => !node) || pills.some((pill) => !pill)) return;
  const gaps = pills.map((pill) => Math.max(28, pill!.height - 2));
  const height = nodes.reduce((sum, node) => sum + node!.height, 0) + gaps.reduce((sum, gap) => sum + gap, 0);
  if (!retainOverflow && top + height > c.top + c.height + 0.5) return;
  let y = top;
  const boxes: Box[] = [];
  for (const [index, id] of order.entries()) {
    const box = { left: c.left + ordinal + numberGap, top: y, width: nodeWidth, height: nodes[index]!.height };
    boxes.push(box); builder.node(id, box);
    builder.add(builder.shape(`${c.id}-number-${id}`, String(index + 1), { left: c.left, top: y + (box.height - ordinal) / 2,
      width: ordinal, height: ordinal }, { size: 16, padding: 0, fill: builder.palette.accent, color: '#FFFFFF', circle: true }), [id]);
    y += box.height + (gaps[index] ?? 0);
  }
  for (const [index, edge] of transitions.entries()) {
    const from = boxes[index]!, to = boxes[index + 1]!, x = from.left + from.width / 2;
    builder.line(edge, [x, from.top + from.height], [x, to.top]);
    const pill = pills[index]!;
    if (edge.label) builder.pill(edge, { left: c.left + c.width - relationWidth + (relationWidth - pill.width) / 2,
      top: (from.top + from.height + to.top - pill.height) / 2, ...pill });
  }
  return builder.finish(top + height > c.top + c.height + 0.5);
}

/** Keep a shared causal prefix and its judgment in one measured band.
 * A separate full-width judgment row is needlessly tall for a compact fork.
 * Enumerate bounded width profiles; every candidate still uses real glyphs,
 * the same branch axis, and the normal connector/coverage checks. */
async function graphicalInlineDecision(template: Builder, fork: Fork): Promise<GraphicalRelationshipResult | undefined> {
  const c = template.component;
  if (fork.prefix.length < 2 || fork.paths.length < 2 || fork.paths.length > 3) return;
  const natural = new Map<string, number>();
  for (const node of c.nodes) {
    const result = await template.measure({ html: `<p>${escape(node.label)}</p>`, text: node.label, width: 10000,
      fontSize: template.size, fontWeight: 700, fontFamily: 'Noto Sans SC', padding: 6,
      lineHeight: 1.25, paragraphSpace: 0, align: 'center' });
    if (!Number.isFinite(result.naturalWidth)) throw new Error('Invalid natural graphical relationship width');
    natural.set(node.id, result.naturalWidth + 12);
  }
  const columnsGap = 24, prefixGap = 28, questionId = fork.prefix.at(-1)!;
  const longestChild = Math.max(...fork.paths.flatMap((path) => path.nodes.map((id) => natural.get(id)!)));
  const naturalPills = await Promise.all(fork.paths.flatMap((path) => path.edges.map((edge) => template.pillSize(edge, c.width))));
  if (naturalPills.some((pill) => !pill)) return;
  const labelColumnWidth = Math.max(0, ...naturalPills.map((pill) => pill!.width ? (pill!.width + 20) * 2 : 0));
  const branchWidths = [...new Set([Math.max(longestChild, labelColumnWidth), template.size * 14 + 12,
    template.size * 10 + 12, template.size * 8 + 12].map((width) => Math.max(140, Math.min(width,
      (c.width - columnsGap * (fork.paths.length - 1)) / fork.paths.length))))];
  for (const branchWidth of branchWidths) for (const prefixCap of [6, 8, 10, Infinity]) {
    const builder = new Builder(c, template.edges, template.measure, template.size, template.layoutVersion, template.sourceFingerprint, template.region.mode, template.minimumDiagramFontSize);
    const top = await builder.annotation(c.top);
    if (top === undefined) return;
    const prefixWidths = fork.prefix.map((id) => id === questionId
      ? Math.max(natural.get(id)!, (fork.paths.length - 1) * (branchWidth + columnsGap) + 32)
      : Math.max(72, Math.min(natural.get(id)!, template.size * prefixCap)));
    const usedWidth = prefixWidths.reduce((sum, width) => sum + width, 0) + (fork.prefix.length - 1) * prefixGap;
    if (usedWidth > c.width + 0.01) continue;
    const prefixSizes = await Promise.all(fork.prefix.map((id, index) =>
      builder.dimensions(builder.labels.get(id)!, prefixWidths[index]!)));
    const prefixPills = await Promise.all(fork.prefixEdges.map((edge) => builder.pillSize(edge, prefixGap + 100)));
    const paths = await Promise.all(fork.paths.map(async (path) => ({
      nodes: await Promise.all(path.nodes.map((id) => builder.dimensions(builder.labels.get(id)!, branchWidth))),
      pills: await Promise.all(path.edges.map((edge) => builder.pillSize(edge, branchWidth / 2 - 20))),
    })));
    if (prefixSizes.some((size) => !size) || prefixPills.some((size) => !size)
      || paths.some((path) => path.nodes.some((size) => !size) || path.pills.some((size) => !size))) continue;
    const prefixHeight = Math.max(...prefixSizes.map((size) => size!.height));
    const captionHeight = Math.max(0, ...prefixPills.map((pill, index) => fork.prefixEdges[index]!.label ? pill!.height + 8 : 0));
    const branchGap = Math.max(28, ...paths.map((path) => path.pills[0]!.height + 6));
    const branchTop = top + prefixHeight + captionHeight + branchGap;
    const bottom = branchTop + Math.max(...paths.map((path) => path.nodes.reduce((sum, size) => sum + size!.height, 0)
      + path.pills.slice(1).reduce((sum, pill) => sum + Math.max(28, pill!.height + 6), 0)));
    if (bottom > c.top + c.height + 0.01) continue;
    const questionLeft = c.left + prefixWidths.slice(0, -1).reduce((sum, width) => sum + width + prefixGap, 0);
    const axis = questionLeft + prefixWidths.at(-1)! / 2;
    const branchSpan = fork.paths.length * branchWidth + (fork.paths.length - 1) * columnsGap;
    const origin = axis - branchSpan / 2;
    if (origin < c.left || origin + branchSpan > c.left + c.width) continue;
    let x = c.left;
    const boxes = fork.prefix.map((id, index) => {
      const size = prefixSizes[index]!, box = { left: x, top: top + (prefixHeight - size.height) / 2, ...size };
      builder.node(id, box, id === questionId); x += size.width + prefixGap; return box;
    });
    for (const [index, edge] of fork.prefixEdges.entries()) {
      const from = boxes[index]!, to = boxes[index + 1]!, pill = prefixPills[index]!;
      builder.line(edge, [from.left + from.width, top + prefixHeight / 2], [to.left, top + prefixHeight / 2]);
      if (edge.label) builder.pill(edge, { left: (from.left + from.width + to.left - pill.width) / 2,
        top: top + prefixHeight + 8, ...pill });
    }
    for (const [pathIndex, path] of fork.paths.entries()) {
      const measured = paths[pathIndex]!, left = origin + pathIndex * (branchWidth + columnsGap), lane = left + branchWidth / 2;
      let y = branchTop, previous = boxes.at(-1)!;
      for (const [index, id] of path.nodes.entries()) {
        const box = { left, top: y, ...measured.nodes[index]! }, edge = path.edges[index]!, pill = measured.pills[index]!;
        builder.node(id, box);
        builder.line(edge, [lane, previous.top + previous.height], [lane, box.top]);
        if (edge.label) builder.pill(edge, { left: lane + 10, top: (previous.top + previous.height + box.top - pill.height) / 2, ...pill });
        previous = box;
        y += box.height + (index < path.nodes.length - 1 ? Math.max(28, measured.pills[index + 1]!.height + 6) : 0);
      }
    }
    const result = builder.finish();
    if (result) return result;
  }
  return;
}

async function graphicalDecision(builder: Builder, fork: Fork, retainOverflow: boolean): Promise<GraphicalRelationshipResult | undefined> {
  const c = builder.component, top = await builder.annotation(c.top);
  if (top === undefined || c.width < 600 || fork.paths.length > 3) return;
  const prefix = fork.prefix.slice(0, -1), question = fork.prefix.at(-1)!, prefixGap = 36;
  const available = c.width - Math.max(0, prefix.length - 1) * prefixGap;
  const weights = prefix.map((id) => Math.max(6, [...builder.labels.get(id)!].length));
  const weightSum = weights.reduce((sum, value) => sum + value, 0);
  const balanced = weights.map((weight) => Math.max(0.2, Math.min(0.4, weight / weightSum)));
  const total = balanced.reduce((sum, value) => sum + value, 0);
  const widths = balanced.map((weight) => available * weight / total);
  const prefixSizes = await Promise.all(prefix.map((id, index) => builder.dimensions(builder.labels.get(id)!, widths[index]!)));
  const prefixPills = await Promise.all(fork.prefixEdges.map((edge) => builder.pillSize(edge, Math.min(230, c.width * 0.3))));
  const questionSize = await builder.dimensions(builder.labels.get(question)!, c.width);
  const columnsGap = 24, columnWidth = (c.width - (fork.paths.length - 1) * columnsGap) / fork.paths.length;
  const paths = await Promise.all(fork.paths.map(async (path) => ({
    nodes: await Promise.all(path.nodes.map((id) => builder.dimensions(builder.labels.get(id)!, columnWidth))),
    pills: await Promise.all(path.edges.map((edge) => builder.pillSize(edge, columnWidth - 44))),
  })));
  if (!questionSize || prefixSizes.some((item) => !item) || prefixPills.some((item) => !item)
    || paths.some((path) => path.nodes.some((item) => !item) || path.pills.some((item) => !item))) return;
  const prefixHeight = Math.max(0, ...prefixSizes.map((item) => item!.height));
  const prefixBand = prefix.length ? Math.max(28, ...prefixPills.map((pill) => pill!.height + 6)) : 0;
  const questionTop = top + prefixHeight + prefixBand;
  const branchGap = Math.max(28, ...paths.map((path) => path.pills[0]!.height + 6));
  const branchTop = questionTop + questionSize.height + branchGap;
  const pathHeights = paths.map((path) => path.nodes.reduce((sum, item) => sum + item!.height, 0)
    + path.pills.slice(1).reduce((sum, pill) => sum + Math.max(28, pill!.height + 6), 0));
  const bottom = branchTop + Math.max(...pathHeights);
  if (!retainOverflow && bottom > c.top + c.height + 0.5) return;
  let x = c.left;
  const prefixBoxes: Box[] = [];
  for (const [index, id] of prefix.entries()) {
    const size = prefixSizes[index]!;
    const box = { left: x, top: top + (prefixHeight - size.height) / 2, ...size };
    prefixBoxes.push(box); builder.node(id, box); x += size.width + prefixGap;
  }
  for (const [index, edge] of fork.prefixEdges.entries()) {
    const from = prefixBoxes[index]!;
    const pill = prefixPills[index]!;
    if (index < prefixBoxes.length - 1) {
      const to = prefixBoxes[index + 1]!, middle = top + prefixHeight / 2;
      builder.line(edge, [from.left + from.width, middle], [to.left, middle]);
      if (edge.label) builder.pill(edge, { left: (from.left + from.width + to.left - pill.width) / 2,
        top: top + prefixHeight + 3, ...pill });
    } else {
      const lane = c.left + c.width - 10;
      builder.line(edge, [lane, from.top + from.height], [lane, questionTop]);
      if (edge.label) builder.pill(edge, { left: lane - pill.width - 14, top: top + prefixHeight + 3, ...pill });
    }
  }
  builder.node(question, { left: c.left, top: questionTop, ...questionSize }, true);
  for (const [pathIndex, path] of fork.paths.entries()) {
    const measured = paths[pathIndex]!, left = c.left + pathIndex * (columnWidth + columnsGap);
    let y = branchTop;
    const boxes: Box[] = [];
    for (const [index, id] of path.nodes.entries()) {
      const box = { left, top: y, ...measured.nodes[index]! };
      boxes.push(box); builder.node(id, box);
      y += box.height + (index < path.nodes.length - 1 ? Math.max(28, measured.pills[index + 1]!.height + 6) : 0);
    }
    for (const [index, edge] of path.edges.entries()) {
      const to = boxes[index]!, previous = boxes[index - 1];
      const start = previous ? previous.top + previous.height : questionTop + questionSize.height;
      const pill = measured.pills[index]!;
      const lane = pill.width <= columnWidth / 2 - 18 ? left + columnWidth / 2 : left + 16;
      builder.line(edge, [lane, start], [lane, to.top]);
      if (edge.label) builder.pill(edge, { left: lane + 10, top: (start + to.top - pill.height) / 2, ...pill });
    }
  }
  return builder.finish(bottom > c.top + c.height + 0.5);
}

/** Render source-preserving relationship components as native cards and real
 * boundary-connected arrows. No concatenated prose replaces graph nodes. */
export async function compileGraphicalRelationship(component: DiagramComponent, edges: readonly RelationshipEdge[], measure: TextMeasure,
  options: { nodeFontSize: number; minimumDiagramFontSize?: number; layoutVersion: RelationshipPresentation['layoutVersion']; sourceFingerprint: string; retainOverflow?: boolean },
): Promise<GraphicalRelationshipResult | undefined> {
  const order = chainOrder(component, edges), fork = order ? undefined : forkPaths(component, edges);
  if (!order && !fork) return;
  const createBuilder = () => new Builder(component, edges, measure, options.nodeFontSize, options.layoutVersion, options.sourceFingerprint,
    order ? 'steps' : 'decision-table', options.minimumDiagramFontSize);
  if (order) return graphicalChain(createBuilder(), order, !!options.retainOverflow);
  const inline = await graphicalInlineDecision(createBuilder(), fork!);
  return inline ?? graphicalDecision(createBuilder(), fork!, !!options.retainOverflow);
}
