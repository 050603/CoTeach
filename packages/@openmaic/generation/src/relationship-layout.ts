import type { PPTElement, PPTShapeElement, PPTTextElement, RelationshipPresentation } from '@openmaic/dsl';
import type { DiagramComponent } from './diagram-compiler.js';
import type { DiagramPlan } from './outline-types.js';
import type { TextMeasure } from './text-layout-compiler.js';
import { compileGraphicalRelationship } from './relationship-graphical.js';

/** Included in page/cache fingerprints when the relationship projection changes. */
export const RELATIONSHIP_LAYOUT_VERSION = 'measured-relations-v8' as const;

export interface RelationshipEdge { id: string; from: string; to: string; label?: string }
type Region = RelationshipPresentation['regions'][number];
type Box = { left: number; top: number; width: number; height: number };
interface Cell {
  id: string;
  text: string;
  left: number;
  width: number;
  size: number;
  bold?: boolean;
  nodeIds?: string[];
  edgeIds?: string[];
  treatment?: 'number' | 'node' | 'plain';
}
interface Row { cells: Cell[]; gap?: number; group?: string; header?: boolean }
interface MeasuredRow extends Row { height: number; heights: number[] }
interface LayoutResult { elements: PPTElement[]; presentation: RelationshipPresentation; overflow: boolean }

function escape(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;').replace(/'/gu, '&#39;');
}

/** Geometry and generated IDs do not alter the identity of the adopted graph. */
export function relationshipSourceFingerprint(plan: DiagramPlan): string {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
      .filter(([, item]) => item !== undefined).sort(([first], [second]) => first.localeCompare(second))
      .map(([key, item]) => [key, canonical(item)])) : value;
  const source = JSON.stringify(canonical({ topology: plan.topology, nodes: plan.nodes, edges: plan.edges,
    sequenceGroups: plan.sequenceGroups, graphGroups: plan.graphGroups, annotation: plan.annotation,
    ...(plan.rendering ? { rendering: plan.rendering } : {}) }));
  let hash = 0x811c9dc5;
  for (const char of source) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 0x01000193); }
  return `relations-v1-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function groups(component: DiagramComponent): NonNullable<Region['groups']> {
  return [...component.sequenceGroups ?? [], ...component.graphGroups ?? []]
    .map((group) => ({ ...group, nodeIds: [...group.nodeIds] }));
}

function region(component: DiagramComponent, edges: readonly RelationshipEdge[], mode: Region['mode']): Region {
  return { id: component.id, sourceFingerprint: relationshipSourceFingerprint(component), mode,
    nodes: component.nodes.map((node) => ({ ...node })), edges: edges.map((edge) => ({ ...edge })),
    ...(groups(component).length ? { groups: groups(component) } : {}),
    elementIds: [], nodeElementIds: {}, edgeElementIds: {}, frames: [] };
}

function presentation(value: Region): RelationshipPresentation {
  return { version: 'relationship-presentation-v1', layoutVersion: RELATIONSHIP_LAYOUT_VERSION, regions: [value] };
}

/** Record the strict native renderer using the same semantic contract as alternatives. */
export function diagramRelationshipPresentation(
  component: DiagramComponent, edges: readonly RelationshipEdge[], elements: readonly PPTElement[],
): RelationshipPresentation {
  const value = region(component, edges, 'diagram');
  const known = new Set(elements.map((element) => element.id));
  value.elementIds = [...known];
  for (const node of component.nodes) value.nodeElementIds[node.id] = [
    `${component.id}-node-${node.id}`, `${component.id}-node-label-${node.id}`, `${component.id}-number-${node.id}`,
  ].filter((id) => known.has(id));
  for (const [index, edge] of edges.entries()) value.edgeElementIds[edge.id] = [
    `${component.id}-edge-${index}`, `${component.id}-edge-label-${index}`,
  ].filter((id) => known.has(id));
  value.frames = [{ id: `${component.id}-frame-1`, elementIds: [...known] }];
  return presentation(value);
}

function relationRows(component: DiagramComponent, edges: readonly RelationshipEdge[], size: number): Row[] {
  const nodes = new Map(component.nodes.map((node) => [node.id, node]));
  const sourceGroups = groups(component);
  const blocks = sourceGroups.length ? sourceGroups : [{ id: 'relationships', nodeIds: component.nodes.map((node) => node.id) }];
  const rows: Row[] = [];
  for (const block of blocks) {
    if (block.label) rows.push({ gap: 4, group: block.id, header: true, cells: [{ id: `group-${block.id}`, text: block.label,
      left: 0, width: component.width, size: 18, bold: true }] });
    const local = edges.filter((edge) => block.nodeIds.includes(edge.from));
    for (const edge of local) {
      // Every row explicitly names its source and destination, so a return or
      // cross-link is never mistaken for adjacency between table rows.
      const narrow = component.width < 440;
      const sourceWidth = Math.floor(component.width * 0.36), labelWidth = Math.floor(component.width * 0.24);
      rows.push({ gap: 6, group: block.id, cells: narrow ? [{
        id: `relation-${edge.id}`, text: `${nodes.get(edge.from)!.label}\n↓${edge.label ? ` ${edge.label}` : ''}\n${nodes.get(edge.to)!.label}`,
        left: 0, width: component.width, size, nodeIds: [edge.from, edge.to], edgeIds: [edge.id], treatment: 'node',
      }] : [
        { id: `source-${edge.id}`, text: nodes.get(edge.from)!.label, left: 0, width: sourceWidth - 6,
          size, nodeIds: [edge.from], treatment: 'node' },
        { id: `relation-${edge.id}`, text: edge.label ? `→ ${edge.label}` : '→', left: sourceWidth, width: labelWidth - 6,
          size: 16, edgeIds: [edge.id] },
        { id: `target-${edge.id}`, text: nodes.get(edge.to)!.label, left: sourceWidth + labelWidth,
          width: component.width - sourceWidth - labelWidth, size, nodeIds: [edge.to], treatment: 'node' },
      ] });
    }
    for (const id of block.nodeIds.filter((nodeId) => !local.some((edge) => edge.from === nodeId || edge.to === nodeId))) {
      rows.push({ gap: 6, group: block.id, cells: [{ id: `isolated-${id}`, text: nodes.get(id)!.label,
        left: 0, width: component.width, size, nodeIds: [id], treatment: 'node' }] });
    }
  }
  return rows;
}

function annotationRows(component: DiagramComponent): Row[] {
  return component.annotation ? [{ gap: 12, header: true, cells: [{ id: 'annotation', text: component.annotation,
    left: 0, width: component.width, size: 18, bold: true }] }] : [];
}

async function measureRows(rows: Row[], textMeasure: TextMeasure): Promise<MeasuredRow[]> {
  return Promise.all(rows.map(async (row) => {
    const heights = await Promise.all(row.cells.map(async (cell) => {
      if (cell.width <= 20) throw new RelationshipLayoutError('the region is too narrow for readable native text');
      if (cell.treatment === 'number') return 36;
      const padding = cell.treatment === 'node' ? 6 : cell.edgeIds?.length ? 3 : 10;
      const result = await textMeasure({ html: `<p style="margin:0;line-height:1.25">${escape(cell.text).replace(/\n/gu, '<br>')}</p>`,
        text: cell.text, width: cell.width, fontSize: cell.size, fontWeight: cell.bold ? 700 : 400,
        fontFamily: 'Noto Sans SC', padding, lineHeight: 1.25, paragraphSpace: 0, align: 'left' });
      if (!Number.isFinite(result.height) || result.height <= 0 || !Number.isFinite(result.naturalWidth)) {
        throw new Error('Invalid measured relationship text result');
      }
      if (result.inkRight !== undefined && result.inkRight > cell.width + 0.5) {
        throw new RelationshipLayoutError('a relationship label cannot fit the allocated width');
      }
      return Math.ceil(Math.max(result.height, result.inkBottom ?? 0));
    }));
    return { ...row, heights, height: Math.max(...heights) };
  }));
}

export class RelationshipLayoutError extends Error {
  constructor(message: string) { super(message); this.name = 'RelationshipLayoutError'; }
}

function nativeCell(cell: Cell, component: DiagramComponent, id: string, box: Box): PPTElement {
  const font = 'Noto Sans SC', color = component.textColor ?? '#30343A';
  const align = cell.treatment === 'number' ? 'center' : 'left';
  const html = `<p style="margin:0;text-align:${align};font-family:${font};font-size:${cell.size}px;font-weight:${cell.bold ? 700 : 400};line-height:1.25">${escape(cell.text).replace(/\n/gu, '<br>')}</p>`;
  if (cell.treatment === 'node' || cell.treatment === 'number' || cell.edgeIds?.length) {
    const element: PPTShapeElement = { id, type: 'shape', ...box, rotate: 0, viewBox: [100, 100], fixedRatio: false,
      path: cell.treatment === 'number' ? 'M50 0 A50 50 0 1 1 50 100 A50 50 0 1 1 50 0 Z'
        : 'M6 0H94Q100 0 100 6V94Q100 100 94 100H6Q0 100 0 94V6Q0 0 6 0Z',
      fill: cell.treatment === 'node' ? component.nodeFill ?? '#EFF6FF' : '#FFFFFF',
      outline: { color: component.accentColor ?? '#1E40AF', width: 1, style: 'solid' as const },
      text: { content: html, defaultFontName: font, defaultColor: color, align: 'middle', lineHeight: 1.25, paragraphSpace: 0,
        padding: cell.treatment === 'node' ? 6 : 3 } };
    return element;
  }
  const element: PPTTextElement = { id, type: 'text', ...box, rotate: 0, content: html,
    defaultFontName: font, defaultColor: color, lineHeight: 1.25, paragraphSpace: 0, vAlign: 'middle' };
  return element;
}

function drawFrames(component: DiagramComponent, edges: readonly RelationshipEdge[], mode: Region['mode'],
  frames: MeasuredRow[][], overflow = false): LayoutResult {
  const value = region(component, edges, frames.length > 1 ? 'phased' : mode), elements: PPTElement[] = [];
  const phased = frames.length > 1;
  for (const [index, rows] of frames.entries()) {
    const frame: Region['frames'][number] = { id: `${component.id}-frame-${index + 1}`,
      ...(phased ? { label: `${index + 1} / ${frames.length}` } : {}), elementIds: [] };
    let top = component.top;
    for (const row of rows) {
      for (const [cellIndex, cell] of row.cells.entries()) {
        const id = `${component.id}-${phased ? `frame-${index + 1}-` : ''}${cell.id}`;
        const height = row.heights[cellIndex]!;
        const element = nativeCell(cell, component, id, { left: component.left + cell.left,
          top: top + (row.height - height) / 2, width: cell.width, height });
        elements.push(element); frame.elementIds.push(id); value.elementIds.push(id);
        for (const nodeId of new Set(cell.nodeIds ?? [])) (value.nodeElementIds[nodeId] ??= []).push(id);
        for (const edgeId of new Set(cell.edgeIds ?? [])) (value.edgeElementIds[edgeId] ??= []).push(id);
      }
      top += row.height + (row.gap ?? 6);
    }
    value.frames.push(frame);
  }
  // Coverage is a launch invariant for every alternative, including tiny regions.
  if (component.nodes.some((node) => !value.nodeElementIds[node.id]?.length)
    || edges.some((edge) => !value.edgeElementIds[edge.id]?.length)) {
    throw new Error('Relationship projection failed to preserve all source nodes and edges');
  }
  return { elements, presentation: presentation(value), overflow };
}

function totalHeight(rows: MeasuredRow[]): number {
  return rows.reduce((height, row, index) => height + row.height + (index === rows.length - 1 ? 0 : row.gap ?? 6), 0);
}

/** Render every source node and edge as measured native cards, bounded readable
 * typography, or grouped relation panels. No fixed grid bypasses fit checks. */
export async function compileRelationshipAlternative(
  component: DiagramComponent, edges: readonly RelationshipEdge[], textMeasure: TextMeasure,
  options: { nodeFontSize?: number; minimumDiagramFontSize?: number; allowPhases: boolean; retainOverflow?: boolean; allowFontReduction?: boolean },
): Promise<LayoutResult> {
  if (component.rendering === 'directed-segment') {
    throw new RelationshipLayoutError('the adopted directed segment cannot be replaced by relationship cards or prose');
  }
  const size = Math.max(options.nodeFontSize ?? 20, options.minimumDiagramFontSize ?? 0);
  if (!Number.isFinite(size) || size <= 0) throw new Error('Relationship node font size must be finite and positive');
  const sizes = [...new Set([size, ...(options.allowFontReduction === false ? [] : [18, 16].filter((candidate) => candidate < size && candidate >= (options.minimumDiagramFontSize ?? 0)))])];
  let measured: MeasuredRow[] | undefined;
  for (const fontSize of sizes) {
    const graphic = await compileGraphicalRelationship(component, edges, textMeasure, {
      nodeFontSize: fontSize, minimumDiagramFontSize: options.minimumDiagramFontSize, layoutVersion: RELATIONSHIP_LAYOUT_VERSION, sourceFingerprint: relationshipSourceFingerprint(component),
    });
    if (graphic) return graphic;
  }
  // Capacity cannot turn a relationship into hidden frames or prose rows.
  // Only an explicit teaching progression may use that historical projection.
  if (!options.allowPhases || component.presentationMode !== 'teaching-steps') {
    if (options.retainOverflow) {
      const graphic = await compileGraphicalRelationship(component, edges, textMeasure, {
        nodeFontSize: size, minimumDiagramFontSize: options.minimumDiagramFontSize, layoutVersion: RELATIONSHIP_LAYOUT_VERSION,
        sourceFingerprint: relationshipSourceFingerprint(component), retainOverflow: true,
      });
      if (graphic) return graphic;
    }
    throw new RelationshipLayoutError('complete static graphical relationship does not fit the allocated region');
  }
  const minimum = options.minimumDiagramFontSize ?? 0;
  const floorRows = (rows: Row[]) => rows.map(row => ({ ...row, cells: row.cells.map(cell => ({ ...cell, size: Math.max(cell.size, minimum) })) }));
  const heading = floorRows(annotationRows(component)), mode = 'relation-table';
  for (const fontSize of sizes) {
    try {
      const candidate = await measureRows([...heading, ...floorRows(relationRows(component, edges, fontSize))], textMeasure);
      measured ??= candidate;
      if (totalHeight(candidate) <= component.height + 0.5) return drawFrames(component, edges, mode, [candidate]);
    } catch (error) {
      if (!(error instanceof RelationshipLayoutError)) throw error;
    }
  }
  if (options.retainOverflow && !options.allowPhases) {
    const graphic = await compileGraphicalRelationship(component, edges, textMeasure, {
      nodeFontSize: size, minimumDiagramFontSize: options.minimumDiagramFontSize, layoutVersion: RELATIONSHIP_LAYOUT_VERSION, sourceFingerprint: relationshipSourceFingerprint(component), retainOverflow: true,
    });
    if (graphic) return graphic;
    if (measured) return drawFrames(component, edges, mode, [measured], true);
  }
  // Each phased relationship row includes both endpoints. Context never
  // depends on remembering a hidden node or an unrelated previous branch.
  const phaseRows = await measureRows([...heading, ...floorRows(relationRows(component, edges, size))], textMeasure);
  if (options.allowPhases) {
    const frames: MeasuredRow[][] = [], current: MeasuredRow[] = [];
    let repeatedHeader: MeasuredRow | undefined;
    for (const row of phaseRows) {
      if (row.height > component.height + 0.5) throw new RelationshipLayoutError('one complete relationship row exceeds the available frame height');
      if (current.length && totalHeight([...current, row]) > component.height + 0.5) {
        frames.push(current.splice(0));
        if (repeatedHeader && !row.header && repeatedHeader.group === row.group
          && totalHeight([repeatedHeader, row]) <= component.height + 0.5) current.push(repeatedHeader);
      }
      current.push(row);
      if (row.group && row.header) repeatedHeader = row;
    }
    if (current.length) frames.push(current);
    return drawFrames(component, edges, 'relation-table', frames);
  }
  if (options.retainOverflow) {
    // Legacy callers cannot select frames. Keep a complete measured draft
    // with explicit overflow diagnosis instead of stacking invisible frames.
    return drawFrames(component, edges, mode, [measured ?? phaseRows], true);
  }
  throw new RelationshipLayoutError('complete measured relationship presentation does not fit in one frame');
}
