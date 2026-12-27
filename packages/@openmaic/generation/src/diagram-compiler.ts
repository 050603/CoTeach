import type { PPTElement, PPTLineElement, PPTShapeElement, PPTTextElement, RelationshipPresentation } from '@openmaic/dsl';
import type { DiagramPlan, DiagramSequenceGroup } from './outline-types.js';
import { TextLayoutError } from './text-layout-compiler.js';
import { compileRelationshipAlternative, diagramRelationshipPresentation, RelationshipLayoutError, type RelationshipEdge } from './relationship-layout.js';

/** A planned relationship with a slide-local container chosen during first-pass authoring. */
export interface DiagramComponent extends DiagramPlan {
  type: 'diagram';
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  accentColor?: string;
  nodeFill?: string;
  textColor?: string;
  /** Host-verified complete annotation is displayed in a separate native slot. */
  annotationPlacement?: 'external';
  /** Local reading direction chosen by the page author, never a new edge. */
  orientation?: 'vertical' | 'horizontal';
  /** Only set by the host from the page's own explicit horizontal legend. */
  horizontalAxis?: 'west-east' | 'east-west';
  /** Numbered, open steps are available only for actual ordered sequences. */
  presentation?: 'cards' | 'steps';
}

export interface DiagramCompilerOptions {
  fontName?: string;
  /** Adopted before layout; defaults retain the compatibility diagram profile. */
  nodeFontSize?: number;
  /** Optional minimum for every node, relation label and annotation. */
  minimumDiagramFontSize?: number;
  /** Permit bounded local spacing retries without changing the authored page. */
  preserveNativeComposition?: boolean;
  /** Try a wider measured caption band inside an already authored rectangle. */
  allowWiderGraphCaptions?: boolean;
  /** Host-provided font measurement; the package does not depend on a browser. */
  measureText?: (text: string, fontSize: number, fontName: string, fontWeight: number) => number;
  canvasWidth?: number;
  canvasHeight?: number;
}

interface Point { x: number; y: number }
interface Rect { left: number; top: number; width: number; height: number }
interface PositionedNode { id: string; label: string; rect: Rect; lines: string[] }
interface DirectedEdge { from: string; to: string; label?: string; feedback: boolean }
interface SequencePosition {
  nodes: PositionedNode[];
  vertical: boolean;
  wrapped?: boolean;
  sequenceSideLaneX?: number;
  feedbackX?: number;
  feedbackSide?: 'left' | 'right';
  /** Compact vertical returns share the side band, with measured labels
   * placed separately and checked against every other connector. */
  feedbackLaneGap?: number;
  cycleGeometry?: { middle: Point; radiusX: number; radiusY: number };
  cyclePerimeter?: boolean;
  groupLabels?: Array<{ id: string; text: string; rect: Rect }>;
  /** Each independent sequence retains its own routing geometry and bounds. */
  groupPositions?: Array<{ nodeIds: string[]; position: SequencePosition; bounds: Rect }>;
  graphLaneReserve?: number;
  /** Measured two-line connector captions for a compact horizontal backbone. */
  edgeLabelMaximumWidth?: number;
  graphFeedbackSide?: -1 | 1;
  /** Reserve room around a curve's midpoint for centred inline text. */
  inlineCaptionWidth?: number;
}

export interface DiagramAllocation { width: number; height: number }

/** The unoccupied slide rectangle in which the whole diagram must fit. */
export interface DiagramAllocationBounds {
  left?: number;
  top?: number;
  maxWidth?: number;
  maxHeight?: number;
}

/** Select a measured rectangle before page composition, in the existing
 * preference order (broad, short graphical areas before narrow columns). The
 * authoring host owns this region and must reserve it from other content. */
export function reserveDiagramAllocation(allocations: readonly DiagramAllocation[], bounds: DiagramAllocationBounds = {}): Rect | null {
  const left = bounds.left ?? 50, top = bounds.top ?? 140;
  const maxWidth = Math.min(bounds.maxWidth ?? 900, 950 - left);
  const maxHeight = Math.min(bounds.maxHeight ?? 512.5 - top, 512.5 - top);
  if (![left, top, maxWidth, maxHeight].every(Number.isFinite) || maxWidth <= 0 || maxHeight <= 0) return null;
  const selected = allocations.find((allocation) => finitePositive(allocation.width) && finitePositive(allocation.height)
    && allocation.width <= maxWidth && allocation.height <= maxHeight);
  if (!selected) return null;
  const rectangle = { left: left + (maxWidth - selected.width) / 2, top, ...selected };
  return within(rectangle, { left: 50, top: 50, width: 900, height: 462.5 }) ? rectangle : null;
}

export interface MeasuredDiagramCompilerOptions {
  nodeFontSize?: number;
  /** Optional minimum for every node, relation label and annotation. */
  minimumDiagramFontSize?: number;
  /** Honor annotationPlacement only after upstream verifies the external copy. */
  allowExternalAnnotation?: boolean;
  /** Try bounded local geometry and report a typed allocation failure if the
   * complete graph still cannot fit, unless draft continuation is explicit. */
  preserveNativeComposition?: boolean;
  allowWiderGraphCaptions?: boolean;
  /** Explicit first-draft continuation after a geometric allocation failure.
   * Requires onDiagnostic; the retained graph is not certified to fit. */
  retainDraftOnAllocationFailure?: boolean;
  /** Previously measured choices for this complete plan, including annotation. */
  feasibleAllocations?: readonly DiagramAllocation[];
  /** Host-verified free page rectangles; tried strictly before alternatives. */
  reallocationCandidates?: readonly { left: number; top: number; width: number; height: number }[];
  /** Retain compiler-owned semantic mappings and frame visibility with the page. */
  onPresentation?: (presentation: RelationshipPresentation) => void;
  /** Explicit teaching steps also require presentationMode='teaching-steps'.
   * A host persisting onPresentation alone never enables hidden frames. */
  allowPhases?: boolean;
  /** Adopt bounded native typography at 18/16px before changing graph form. */
  allowFontReduction?: boolean;
  /** Review diagnostics; strict native allocation failures are still thrown. */
  onDiagnostic?: (detail: string) => void;
}

/** A failed authored rectangle needs repositioning, not omitted graph content. */
export class DiagramAllocationError extends Error {
  readonly code = 'diagram-allocation';
  readonly authoredAllocation?: Readonly<Rect>;
  readonly availableArea?: Readonly<Rect>;
  readonly feasibleAllocations: readonly DiagramAllocation[];

  constructor(message: string, details: {
    authoredAllocation?: Rect;
    availableArea?: Rect;
    feasibleAllocations?: readonly DiagramAllocation[];
  } = {}) {
    const authored = details.authoredAllocation;
    const choices = details.feasibleAllocations ?? [];
    const allocation = authored
      ? ` (authored diagram allocation ${authored.width}×${authored.height}px at ${authored.left},${authored.top})` : '';
    const hint = choices.length
      ? `. Measured feasible allocations for all nodes, edges and annotation: ${choices.map((choice) => `${choice.width}×${choice.height}px`).join(', ')}. Reposition into the safe slide area and allocate a fitting rectangle without overlapping other content.` : '';
    super(`${message}${allocation}${hint}`);
    this.name = 'DiagramAllocationError';
    this.authoredAllocation = authored;
    this.availableArea = details.availableArea;
    this.feasibleAllocations = choices.map((choice) => ({ ...choice }));
  }
}

export type DiagramValidationCode = 'diagram-topology' | 'diagram-node-identity' | 'diagram-edge-endpoint'
  | 'diagram-edge-identity' | 'diagram-group-membership' | 'diagram-contract';

/** Source errors cannot be fixed by trying another rectangle or page request. */
export class DiagramValidationError extends Error {
  readonly stage = 'diagram';
  constructor(readonly code: DiagramValidationCode, message: string, readonly artifactId?: string) {
    super(`Invalid diagram component: ${message}`);
    this.name = 'DiagramValidationError';
  }
}

export class DiagramGeometryError extends Error {
  readonly code = 'diagram-geometry';
  readonly stage = 'diagram';
  constructor(message: string) { super(`Invalid diagram component: ${message}`); this.name = 'DiagramGeometryError'; }
}

function geometryMessage(message: string): boolean {
  return /^(?:node label .* (?:cannot fit|exceeds|leaves an orphan)|readable diagram nodes do not fit|(?:sequence|branch|graph|cycle|parallel sequence) (?:nodes|groups|edge labels).* (?:do not fit|overlap)|diagram (?:container lies outside|edge exceeds|edge crosses)|a (?:branch|graph) edge crosses|edge label (?:.* is too long|exceeds|overlaps)|the complete directional graph could not be rendered)/u.test(message);
}

function isDiagramFitError(error: unknown): error is Error {
  return isDiagramGeometryError(error);
}

function isDiagramGeometryError(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  // Preserve this contract across ESM/CJS copies of the package.
  return error instanceof DiagramGeometryError || 'code' in error && error.code === 'diagram-geometry'
    || error instanceof TextLayoutError || error.name === 'TextLayoutError' && error.message.startsWith('Text layout:')
    || error.name !== 'DiagramValidationError' && geometryMessage(error.message.replace(/^Invalid diagram component: /u, ''));
}

const NODE_FONT_SIZE = 20;
const ANNOTATION_FONT_SIZE = 18;
const EDGE_FONT_SIZE = 16;
// Plain text keeps the renderer's 10px padding on both sides.
const diagramFontSize = (size: number, options: { minimumDiagramFontSize?: number }) =>
  Math.max(size, options.minimumDiagramFontSize ?? 0);
const edgeLabelHeight = (options: { minimumDiagramFontSize?: number }) =>
  Math.ceil(diagramFontSize(EDGE_FONT_SIZE, options) * 1.2 + 20);
const NODE_PADDING_X = 15;
const NODE_PADDING_Y = 12;
const NODE_OUTLINE_WIDTH = 2;
const NODE_LINE_HEIGHT = 25;
const NODE_MIN_WIDTH = 104;
const NODE_MAX_WIDTH = 174;
const NODE_MARGIN = 18;
/** Match renderer LinePointMarker: tip projects 1.5 * max(2, strokeWidth). */
const CONNECTOR_WIDTH = 3;
const ARROW_MARKER_RADIUS = Math.max(2, CONNECTOR_WIDTH) * 1.5;
const NODE_CONNECTOR_CLEARANCE = 6;
const LABEL_CONNECTOR_CLEARANCE = 8;
const LABEL_NODE_PAINT_CLEARANCE = 1;
/** Leave a distinct visible line before the marker's backwards envelope. */
function minimumVisibleShaft(strokeWidth: number): number { return Math.max(8, strokeWidth * 3); }
function minimumStraightConnectorGap(strokeWidth: number): number {
  return NODE_CONNECTOR_CLEARANCE * 2 + Math.max(2, strokeWidth) * 3 + minimumVisibleShaft(strokeWidth);
}
const SHAPE_PATH = 'M 12 0 H 88 Q 100 0 100 12 V 88 Q 100 100 88 100 H 12 Q 0 100 0 88 V 12 Q 0 0 12 0 Z';

export function isDiagramComponent(value: unknown): value is DiagramComponent {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'diagram';
}

/** Normalize the local-component vocabulary before counting or compiling diagrams. */
export function normalizeDiagramComponent(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const component = value as Record<string, unknown>;
  if (component.type !== 'diagram' && component.kind !== 'diagram') return value;
  if ((component.type !== undefined && component.type !== 'diagram')
    || (component.kind !== undefined && component.kind !== 'diagram')) {
    fail('diagram component type and kind must not conflict');
  }
  return component.type === 'diagram' ? value : { ...component, type: 'diagram' };
}

function fail(message: string): never {
  if (geometryMessage(message)) throw new DiagramGeometryError(message);
  const code: DiagramValidationCode = /unknown|identical node|source and destination/u.test(message) ? 'diagram-edge-endpoint'
    : /duplicate directed edge/u.test(message) ? 'diagram-edge-identity'
    : /node id|unique id|every node needs/u.test(message) ? 'diagram-node-identity'
    : /group/u.test(message) ? 'diagram-group-membership'
    : /topology|branch|cycle|sequence cross-links/u.test(message) ? 'diagram-topology' : 'diagram-contract';
  throw new DiagramValidationError(code, message);
}

function finitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fallbackMeasure(text: string, fontSize: number): number {
  return Array.from(text).reduce((width, char) => {
    if (/\s/u.test(char)) return width + fontSize * 0.32;
    if (/[\u2E80-\u9FFF\uF900-\uFAFF]/u.test(char)) return width + fontSize * 1.12;
    if (/[A-Z0-9]/u.test(char)) return width + fontSize * 0.76;
    if (/[a-z]/u.test(char)) return width + fontSize * 0.66;
    return width + fontSize * 0.75;
  }, 0);
}

function measure(text: string, size: number, options: DiagramCompilerOptions, weight = 600): number {
  const result = options.measureText?.(text, size, options.fontName ?? 'Noto Sans SC', weight)
    ?? fallbackMeasure(text, size);
  if (!Number.isFinite(result) || result < 0) fail('text measurement returned an invalid width');
  return result;
}

function wrapLabel(label: string, maxWidth: number, options: DiagramCompilerOptions, weight = 700, preferClauses = false): string[] {
  const explicit = label.split('\n').map((line) => line.trim());
  if (explicit.some((line) => !line) || explicit.length > 2) fail(`node label ${JSON.stringify(label)} cannot fit in two lines`);
  if (explicit.length === 2) {
    if (explicit.some((line) => measure(line, options.nodeFontSize ?? NODE_FONT_SIZE, options, weight) > maxWidth)) fail(`node label ${JSON.stringify(label)} exceeds its node`);
    if (Array.from(explicit[1]!).length === 1 && Array.from(label.replace(/\n/g, '')).length > 2) fail(`node label ${JSON.stringify(label)} leaves an orphan character`);
    return explicit;
  }
  if (measure(label, options.nodeFontSize ?? NODE_FONT_SIZE, options, weight) <= maxWidth) return [label];

  const chars = Array.from(label);
  let best: { lines: [string, string]; score: number } | undefined;
  for (let split = 2; split <= chars.length - 2; split += 1) {
    // Keep Latin words and numbers intact; Chinese labels can split at a balanced character boundary.
    if (/[A-Za-z0-9]/u.test(chars[split - 1]!) && /[A-Za-z0-9]/u.test(chars[split]!)) continue;
    const first = chars.slice(0, split).join('').trim();
    const second = chars.slice(split).join('').trim();
    if (!first || !second || /^[，。；：、,.!?！？）】]/u.test(second)) continue;
    const firstWidth = measure(first, options.nodeFontSize ?? NODE_FONT_SIZE, options, weight);
    const secondWidth = measure(second, options.nodeFontSize ?? NODE_FONT_SIZE, options, weight);
    if (firstWidth > maxWidth || secondWidth > maxWidth) continue;
    const score = Math.max(firstWidth, secondWidth) + Math.abs(firstWidth - secondWidth) * 0.35
      - (preferClauses && /[：:；;]$/u.test(first) ? 64 : /\s|[，。；：、,.!?！？]$/u.test(first) ? 8 : 0);
    if (!best || score < best.score) best = { lines: [first, second], score };
  }
  if (!best) fail(`node label ${JSON.stringify(label)} cannot fit without clipping`);
  return best.lines;
}

function center(rect: Rect): Point {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function boundaryPoint(rect: Rect, toward: Point): Point {
  const middle = center(rect);
  const dx = toward.x - middle.x;
  const dy = toward.y - middle.y;
  const divisor = Math.max(Math.abs(dx) / (rect.width / 2), Math.abs(dy) / (rect.height / 2));
  if (divisor === 0) fail('an edge connects coincident nodes');
  return { x: middle.x + dx / divisor, y: middle.y + dy / divisor };
}

function expandRect(rect: Rect, gap: number): Rect {
  return { left: rect.left - gap, top: rect.top - gap, width: rect.width + gap * 2, height: rect.height + gap * 2 };
}

/** Move a port along its actual tangent until the whole marker is outside
 * the node's clearance envelope. This also works for noncentral return ports. */
function clearNodePort(point: Point, toward: Point, node: Rect, clearance: number): Point {
  const dx = toward.x - point.x, dy = toward.y - point.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 0.001) fail('diagram edge exceeds the available connector clearance');
  const direction = { x: dx / distance, y: dy / distance }, bounds = expandRect(node, clearance);
  const exits = [
    direction.x > 0 ? (bounds.left + bounds.width - point.x) / direction.x
      : direction.x < 0 ? (bounds.left - point.x) / direction.x : Infinity,
    direction.y > 0 ? (bounds.top + bounds.height - point.y) / direction.y
      : direction.y < 0 ? (bounds.top - point.y) / direction.y : Infinity,
  ].filter((value) => value >= 0);
  const move = Math.min(...exits);
  return { x: point.x + direction.x * move, y: point.y + direction.y * move };
}

function overlap(a: Rect, b: Rect, gap = 0): boolean {
  return a.left < b.left + b.width + gap && a.left + a.width + gap > b.left
    && a.top < b.top + b.height + gap && a.top + a.height + gap > b.top;
}

function within(rect: Rect, bounds: Rect): boolean {
  const tolerance = 0.001;
  return rect.left >= bounds.left - tolerance && rect.top >= bounds.top - tolerance
    && rect.left + rect.width <= bounds.left + bounds.width + tolerance
    && rect.top + rect.height <= bounds.top + bounds.height + tolerance;
}

function makeText(
  id: string,
  value: string,
  rect: Rect,
  fontSize: number,
  color: string,
  fontName: string,
  options: { weight?: number; fill?: string } = {},
): PPTTextElement {
  const lines = value.split('\n').map(escapeHtml).join('<br>');
  return {
    id, type: 'text', ...rect, rotate: 0, defaultFontName: fontName, defaultColor: color,
    content: `<p style="margin:0;text-align:center;font-family:${escapeHtml(fontName)};font-size:${fontSize}px;font-weight:${(options.weight ?? 500) >= 600 ? 700 : 400};line-height:1.2">${lines}</p>`,
    lineHeight: 1.2, paragraphSpace: 0, vAlign: 'middle',
    ...(options.fill ? { fill: options.fill } : {}),
  };
}

function makeNode(node: PositionedNode, component: DiagramComponent, fontName: string, fontSize = NODE_FONT_SIZE): PPTShapeElement {
  const steps = component.presentation === 'steps';
  const horizontalSteps = steps && component.orientation === 'horizontal';
  // Compact profiles already adopted their own vertical padding during real
  // text layout. Carry that feasible line box to the renderer instead of
  // silently restoring its 10px default (a 37px, 20px label needs 6px).
  const bodyHeight = node.rect.height - (horizontalSteps ? 36 : 0);
  const padding = steps ? 0 : Math.max(0, Math.min(10, (bodyHeight - node.lines.length * fontSize * 1.25) / 2));
  return {
    id: `${component.id}-node-${node.id}`, type: 'shape', ...node.rect,
    ...(horizontalSteps ? { top: node.rect.top + 36, height: node.rect.height - 36 }
      : steps ? { left: node.rect.left + 40, width: node.rect.width - 40 } : {}), rotate: 0,
    viewBox: [100, 100], path: SHAPE_PATH, fixedRatio: false,
    fill: steps ? 'transparent' : component.nodeFill ?? '#FFF4E8',
    ...(steps ? {} : { outline: { color: component.accentColor ?? '#D97706', width: NODE_OUTLINE_WIDTH, style: 'solid' as const } }),
    text: {
      content: `<p style="margin:0;text-align:${steps && !horizontalSteps ? 'left' : 'center'};font-family:${escapeHtml(fontName)};font-size:${fontSize}px;font-weight:${steps ? 400 : 700};line-height:1.25">${node.lines.map(escapeHtml).join('<br>')}</p>`,
      defaultFontName: fontName,
      defaultColor: component.textColor ?? '#30343A',
      align: 'middle', lineHeight: 1.25, paragraphSpace: 0,
      padding,
    },
  };
}

function makeStepNumber(node: PositionedNode, index: number, component: DiagramComponent, fontName: string, fontSize = 16): PPTShapeElement {
  const horizontal = component.orientation === 'horizontal';
  return { id: `${component.id}-number-${node.id}`, type: 'shape',
    left: horizontal ? node.rect.left + (node.rect.width - 28) / 2 : node.rect.left,
    top: horizontal ? node.rect.top : node.rect.top + (node.rect.height - 28) / 2,
    width: 28, height: 28, rotate: 0,
    viewBox: [100, 100], path: 'M 50 0 A 50 50 0 1 1 50 100 A 50 50 0 1 1 50 0 Z', fixedRatio: true,
    fill: component.nodeFill ?? '#EFF6FF', outline: { color: component.accentColor ?? '#1E3A8A', width: 1, style: 'solid' },
    text: { content: `<p style="margin:0;text-align:center;font-family:${escapeHtml(fontName)};font-size:${fontSize}px;font-weight:700;line-height:1.25">${index + 1}</p>`,
      defaultFontName: fontName, defaultColor: component.textColor ?? '#1E3A8A', align: 'middle', lineHeight: 1.25, paragraphSpace: 0, padding: 0 } };
}

function makeLine(id: string, start: Point, end: Point, color: string, controls?: [Point, Point], feedback = false): PPTLineElement {
  const points = [start, end, ...(controls ?? [])];
  const left = Math.min(...points.map((point) => point.x));
  const top = Math.min(...points.map((point) => point.y));
  return {
    id, type: 'line', left, top, width: 3, style: feedback ? 'dashed' : 'solid', color,
    start: [start.x - left, start.y - top], end: [end.x - left, end.y - top], points: ['', 'arrow'],
    ...(controls ? { cubic: controls.map((point) => [point.x - left, point.y - top]) as [[number, number], [number, number]] } : {}),
  };
}

/** Recognize complete explicit chains without turning partial label metadata
 * into missing steps. Legacy sequences with feedback retain adjacency rules. */
export function resolveDiagramSequenceGroups(plan: DiagramPlan): DiagramSequenceGroup[] | undefined {
  plan = normalizeDiagramEdgeEndpoints(plan);
  if (plan.sequenceGroups !== undefined) {
    if (plan.topology !== 'sequence' || !Array.isArray(plan.sequenceGroups) || !plan.sequenceGroups.length) fail('sequenceGroups require a sequence with nonempty independent groups');
    const known = new Set(plan.nodes.map((node) => node.id));
    const assigned = new Set<string>();
    const groupIds = new Set<string>();
    const groups = plan.sequenceGroups.map((group) => {
      if (!group || typeof group.id !== 'string' || !group.id.trim() || groupIds.has(group.id)) fail('each sequence group needs a unique nonempty id');
      groupIds.add(group.id);
      if (group.label !== undefined && (typeof group.label !== 'string' || !group.label.trim())) fail('sequence group labels must be nonempty strings');
      if (!Array.isArray(group.nodeIds) || group.nodeIds.length < 2) fail('each sequence group needs at least two ordered nodes');
      let previous = -1;
      for (const id of group.nodeIds) {
        const index = plan.nodes.findIndex((node) => node.id === id);
        if (!known.has(id) || assigned.has(id) || index <= previous) fail('sequence groups must preserve node order and assign each node exactly once');
        assigned.add(id);
        previous = index;
      }
      return { ...group, nodeIds: [...group.nodeIds] };
    });
    if (assigned.size !== known.size) fail('sequence groups must cover every diagram node');
    return groups;
  }
  if (plan.topology !== 'sequence' || !plan.edges?.length) return undefined;
  const indices = new Map(plan.nodes.map((node, index) => [node.id, index]));
  const incoming = new Map<string, string>();
  const outgoing = new Map<string, string>();
  for (const edge of plan.edges) {
    const from = indices.get(edge.from);
    const to = indices.get(edge.to);
    if (from === undefined || to === undefined || from >= to || incoming.has(edge.to) || outgoing.has(edge.from)) return undefined;
    incoming.set(edge.to, edge.from);
    outgoing.set(edge.from, edge.to);
  }
  // An uncovered node means these may be labels for only some edges of a
  // single sequence, whose unlabelled adjacent edges must still be inferred.
  if (plan.nodes.some((node) => !incoming.has(node.id) && !outgoing.has(node.id))) return undefined;
  const roots = plan.nodes.filter((node) => !incoming.has(node.id));
  if (roots.length < 2) return undefined;
  return roots.map((root, index) => {
    const nodeIds = [root.id];
    while (outgoing.has(nodeIds.at(-1)!)) nodeIds.push(outgoing.get(nodeIds.at(-1)!)!);
    return { id: `sequence-group-${index + 1}`, nodeIds };
  });
}

function parseEdges(component: DiagramPlan): DirectedEdge[] {
  if (!component || !DIAGRAM_TOPOLOGIES.includes(component.topology)) fail('topology must be sequence, cycle, branch or graph');
  if (component.graphGroups !== undefined && component.topology !== 'graph') fail('graphGroups require graph topology');
  const nodes = component.nodes;
  if (!Array.isArray(nodes) || nodes.length < (component.topology === 'cycle' ? 3 : 2)) {
    fail('the topology requires at least 2 sequence/branch/graph nodes or 3 cycle nodes');
  }
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id.trim() || typeof node.label !== 'string' || !node.label.trim()) fail('every node needs a nonempty id and label');
    if (ids.has(node.id)) fail(`duplicate node id ${node.id}`);
    ids.add(node.id);
  }
  if (component.edges !== undefined && !Array.isArray(component.edges)) fail('edges must be an array');
  const supplied = new Map<string, string | undefined>();
  const extra: DirectedEdge[] = [];
  for (const edge of component.edges ?? []) {
    if (!edge || typeof edge.from !== 'string' || typeof edge.to !== 'string' || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to && component.topology !== 'graph') fail('an edge references an unknown or identical node');
    if (edge.label !== undefined && (typeof edge.label !== 'string' || !edge.label.trim())) fail('edge labels must be nonempty strings');
    const key = `${edge.from}\u0000${edge.to}`;
    if (supplied.has(key)) fail('duplicate directed edge');
    supplied.set(key, edge.label);
  }
  // Keep the per-graph routing bound. Only verified independent groups
  // may share a page beyond it, with a separate cap on total work.
  if (nodes.length > 12 && (component.topology !== 'graph' || component.graphGroups === undefined)) {
    fail('graph nodes do not fit the single-page contract of at most 12 nodes');
  }
  if (component.topology === 'graph') {
    if (component.sequenceGroups !== undefined) fail('sequenceGroups require sequence topology; use graphGroups for independent directed graphs');
    if (!supplied.size) fail('graph topology requires explicit directed edges');
    const edges = [...supplied].map(([key, label]) => {
      const [from, to] = key.split('\u0000');
      return { from: from!, to: to!, label, feedback: false };
    });
    validateGraphGroups(component, edges);
    if (nodes.length > 24 || component.graphGroups?.some(group => group.nodeIds.length > 12)) {
      fail('graph nodes do not fit the limit of 12 nodes per independent group and 24 total');
    }
    return graphEdges(component, edges);
  }
  if (component.topology === 'branch') {
    if (component.sequenceGroups !== undefined) fail('sequenceGroups require sequence topology');
    if (!supplied.size) fail('a branch requires explicit directed edges');
    const edges = [...supplied].map(([key, label]) => {
      const [from, to] = key.split('\u0000');
      return { from: from!, to: to!, label, feedback: false };
    });
    branchLevels(component, edges);
    return edges;
  }
  const groups = resolveDiagramSequenceGroups(component);
  if (groups) {
    const required: DirectedEdge[] = groups.flatMap((group) => group.nodeIds.slice(0, -1).map((from, index) => {
      const to = group.nodeIds[index + 1]!;
      const key = `${from}\u0000${to}`;
      if (component.edges !== undefined && !supplied.has(key)) fail('parallel sequence groups require every consecutive edge');
      const label = supplied.get(key);
      supplied.delete(key);
      return { from, to, label, feedback: false };
    }));
    const groupByNode = new Map(groups.flatMap((group) => group.nodeIds.map((id) => [id, group] as const)));
    const feedback: DirectedEdge[] = [];
    for (const [key, label] of supplied) {
      const [from, to] = key.split('\u0000') as [string, string];
      const group = groupByNode.get(from)!;
      if (group !== groupByNode.get(to)) fail('parallel sequence edges must stay within their ordered group; cross-group edges are not allowed');
      if (group.nodeIds.indexOf(from) <= group.nodeIds.indexOf(to)) fail('sequence cross-links must point backward as feedback');
      feedback.push({ from, to, label, feedback: true });
    }
    return [...required, ...feedback];
  }
  const required: DirectedEdge[] = [];
  const count = component.topology === 'cycle' ? nodes.length : nodes.length - 1;
  for (let index = 0; index < count; index += 1) {
    const from = nodes[index]!.id;
    const to = nodes[(index + 1) % nodes.length]!.id;
    const key = `${from}\u0000${to}`;
    required.push({ from, to, label: supplied.get(key), feedback: false });
    supplied.delete(key);
  }
  for (const [key, label] of supplied) {
    const [from, to] = key.split('\u0000');
    if (component.topology === 'cycle') fail('a cycle may contain only its ordered ring edges');
    if (nodes.findIndex((node) => node.id === from) <= nodes.findIndex((node) => node.id === to)) fail('sequence cross-links must point backward as feedback');
    extra.push({ from: from!, to: to!, label, feedback: true });
  }
  return [...required, ...extra];
}

export const DIAGRAM_TOPOLOGIES = ['sequence', 'cycle', 'branch', 'graph'] as const;
export const DIAGRAM_AUTHORING_CONTRACT = `Use topology=graph for new explicit directed relationships: provide all real nodes and every edge, including choices, loop returns and loop exits. Endpoints reference node IDs, never renderer ports or coordinates. Independent graphs require graphGroups:[{id,label,nodeIds}], with each node assigned exactly once and no cross-group edge; group membership never implies order. The host chooses readable geometry and connection points. Existing sequence adjacency/feedback, cycle rings and explicit branch DAGs keep their saved contracts. Never invent a shared root, adjacent transition or missing edge; never delete a node, condition or return relationship to fit.`;

/** Common directed-edge vocabulary is equivalent only when both supplied
 * spellings agree exactly. Return a copy; the paid response stays untouched. */
export function normalizeDiagramEdgeEndpoints<T>(plan: T, artifactId?: string): T {
  if (!plan || typeof plan !== 'object' || !('edges' in plan) || !Array.isArray(plan.edges)) return plan;
  let changed = false;
  const edges = plan.edges.map((edge: unknown) => {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) return edge;
    const raw = edge as Record<string, unknown>;
    if (raw.source === undefined && raw.target === undefined) return edge;
    const endpoint = (key: 'from' | 'to', alias: 'source' | 'target') => {
      if (raw[alias] !== undefined && (typeof raw[alias] !== 'string'
        || raw[key] !== undefined && raw[key] !== raw[alias])) {
        throw new DiagramValidationError('diagram-edge-endpoint', `edge ${key} and ${alias} must identify the same node`, artifactId);
      }
      return raw[key] ?? raw[alias];
    };
    const from = endpoint('from', 'source'), to = endpoint('to', 'target');
    const { source: _source, target: _target, ...rest } = raw;
    changed = true;
    return { ...rest, from, to };
  });
  return changed ? { ...plan, edges } : plan;
}

function validatedDiagramEdges(plan: DiagramPlan, artifactId?: string): DirectedEdge[] {
  try {
    const edges = parseEdges(plan);
    if (plan.annotation !== undefined && typeof plan.annotation !== 'string') fail('annotation must be text');
    return edges;
  } catch (error) {
    if (artifactId && error instanceof DiagramValidationError) {
      throw new DiagramValidationError(error.code, error.message.replace(/^Invalid diagram component: /u, ''), artifactId);
    }
    throw error;
  }
}

/** The authoritative structural contract, before measurement or provider calls. */
export function validateDiagramPlan(plan: DiagramPlan, artifactId?: string): void {
  validatedDiagramEdges(normalizeDiagramEdgeEndpoints(plan, artifactId), artifactId);
}

function fitsDirectedSegment(plan: DiagramPlan, edges: readonly DirectedEdge[]): boolean {
  return plan.nodes.length === 2 && edges.length === 1 && edges[0]!.from !== edges[0]!.to
    && !plan.sequenceGroups?.length && plan.nodes.every(({ mark }) => mark === 'point' || mark === 'surface');
}

/** A rendering hint may be incompatible with an otherwise complete graph.
 * Validate the graph first, then project just the hint on an execution copy. */
export function normalizeDiagramPlan<T extends DiagramPlan>(plan: T, onDiagnostic?: (detail: string) => void, artifactId?: string): T {
  const normalized = projectExplicitBranchDiagram(normalizeDiagramEdgeEndpoints(plan, artifactId), onDiagnostic);
  const edges = validatedDiagramEdges(normalized, artifactId);
  if (normalized.rendering === 'directed-segment' && !fitsDirectedSegment(normalized, edges)) {
    onDiagnostic?.('图示的单线段标记不适用于当前关系，已保留完整关系图的节点、连线和条件。请核对需要体现的空间位置。');
    return { ...normalized, rendering: undefined };
  }
  return normalized;
}

/** Accept a source-level repair only when its executable graph retains every
 * existing teaching node and already-valid relationship. Unknown endpoints
 * need a source-grounded replacement; they are never inferred here. */
export function validateDiagramRepair(original: DiagramPlan, candidate: DiagramPlan): DiagramPlan {
  original = normalizeDiagramEdgeEndpoints(original);
  const repaired = normalizeDiagramPlan(candidate);
  if (original.nodes.length !== repaired.nodes.length || original.nodes.some((node) =>
    !repaired.nodes.some((replacement) => replacement.id === node.id && replacement.label === node.label))) {
    fail('repair must preserve every original node id and label');
  }
  const known = new Set(original.nodes.map((node) => node.id));
  const inferred: Array<{ from: string; to: string; label?: string }> = [];
  if (original.topology === 'sequence' || original.topology === 'cycle') {
    // The saved legacy contract owns adjacency too. Moving its repair to an
    // explicit graph must not silently drop previously implied valid steps.
    let groups: DiagramSequenceGroup[] | undefined;
    let knownMembership = original.sequenceGroups === undefined;
    try { groups = resolveDiagramSequenceGroups(original); knownMembership = true; } catch { /* Invalid memberships need source repair. */ }
    const chains = groups?.map((group) => group.nodeIds) ?? (knownMembership ? [original.nodes.map((node) => node.id)] : []);
    for (const chain of chains) for (let index = 0; index < chain.length - (original.topology === 'cycle' ? 0 : 1); index += 1) {
      const from = chain[index]!, to = chain[(index + 1) % chain.length]!;
      const supplied = original.edges?.find((edge) => edge.from === from && edge.to === to);
      inferred.push({ from, to, ...(supplied?.label ? { label: supplied.label } : {}) });
    }
  }
  const actual = parseEdges(repaired);
  for (const edge of [...original.edges ?? [], ...inferred]) {
    if (!known.has(edge.from) || !known.has(edge.to) || edge.from === edge.to && original.topology !== 'graph') continue;
    if (!actual.some((replacement) => replacement.from === edge.from && replacement.to === edge.to
      && replacement.label === edge.label)) fail('repair must preserve every valid original directed edge and label');
  }
  const validOriginal = (original.edges ?? []).filter((edge) => known.has(edge.from) && known.has(edge.to)
    && (edge.from !== edge.to || original.topology === 'graph'));
  const invalid = [...new Map((original.edges ?? []).filter((edge) => !known.has(edge.from) || !known.has(edge.to)
    || edge.from === edge.to && original.topology !== 'graph').map((edge) => [JSON.stringify(edge), edge])).values()];
  const replacements = actual.filter((edge) => !validOriginal.some((previous) => previous.from === edge.from
    && previous.to === edge.to && previous.label === edge.label));
  for (const broken of invalid) {
    const index = replacements.findIndex((edge) => (!known.has(broken.from) || edge.from === broken.from)
      && (!known.has(broken.to) || edge.to === broken.to) && edge.label === broken.label);
    if (index < 0) fail('repair must resolve every invalid directed edge without removing its known endpoint or label');
    replacements.splice(index, 1);
  }
  if (original.annotation !== undefined && repaired.annotation !== original.annotation) fail('repair must preserve the original annotation');
  return repaired;
}

/** Actual weak components govern local placement, never inferred edges or
 * teaching groups. Stable source order keeps independent flows reproducible. */
function graphComponents(ids: readonly string[], edges: readonly DirectedEdge[]): string[][] {
  const allowed = new Set(ids), neighbors = new Map(ids.map((id) => [id, [] as string[]]));
  for (const edge of edges) if (allowed.has(edge.from) && allowed.has(edge.to)) {
    neighbors.get(edge.from)!.push(edge.to); neighbors.get(edge.to)!.push(edge.from);
  }
  const seen = new Set<string>(), result: string[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id); const pending = [id];
    for (let index = 0; index < pending.length; index++) for (const next of neighbors.get(pending[index]!)!) {
      if (!seen.has(next)) { seen.add(next); pending.push(next); }
    }
    const members = new Set(pending);
    result.push(ids.filter((candidate) => members.has(candidate)));
  }
  return result;
}

function validateGraphGroups(component: DiagramPlan, edges: readonly DirectedEdge[]): void {
  const known = new Set(component.nodes.map((node) => node.id));
  if (component.graphGroups === undefined) {
    if (graphComponents([...known], edges).length > 1) fail('disconnected graph nodes require explicit graphGroups');
    return;
  }
  if (!Array.isArray(component.graphGroups) || !component.graphGroups.length) fail('graphGroups must be nonempty independent groups');
  const names = new Set<string>(), assigned = new Map<string, string>();
  for (const group of component.graphGroups) {
    if (!group || typeof group.id !== 'string' || !group.id.trim() || names.has(group.id)
      || group.label !== undefined && (typeof group.label !== 'string' || !group.label.trim())
      || !Array.isArray(group.nodeIds) || !group.nodeIds.length) fail('graph groups need unique ids and nonempty node membership');
    names.add(group.id);
    for (const id of group.nodeIds) {
      if (!known.has(id) || assigned.has(id)) fail('every graph node must belong to exactly one valid group');
      assigned.set(id, group.id);
    }
  }
  if (assigned.size !== known.size || edges.some((edge) => assigned.get(edge.from) !== assigned.get(edge.to))) {
    fail('graph groups must cover all nodes without cross-group edges');
  }
}

/** Tarjan SCCs identify genuine loop regions. Within an SCC, a deterministic
 * traversal cuts return edges for placement only; the renderer retains all edges. */
function graphEdges(component: DiagramPlan, edges: readonly DirectedEdge[]): DirectedEdge[] {
  const outgoing = new Map(component.nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of edges) outgoing.get(edge.from)!.push(edge.to);
  const indices = new Map<string, number>(), lows = new Map<string, number>();
  const stack: string[] = [], active = new Set<string>(), region = new Map<string, number>();
  let next = 0, regionId = 0;
  const visit = (id: string) => {
    indices.set(id, next); lows.set(id, next); next += 1; stack.push(id); active.add(id);
    for (const to of outgoing.get(id)!) {
      if (!indices.has(to)) { visit(to); lows.set(id, Math.min(lows.get(id)!, lows.get(to)!)); }
      else if (active.has(to)) lows.set(id, Math.min(lows.get(id)!, indices.get(to)!));
    }
    if (lows.get(id) === indices.get(id)) {
      let member: string;
      do { member = stack.pop()!; active.delete(member); region.set(member, regionId); } while (member !== id);
      regionId += 1;
    }
  };
  for (const node of component.nodes) if (!indices.has(node.id)) visit(node.id);
  // Visiting external entry nodes first keeps an actual loop entry above its
  // body even when the author enumerated nodes in another reading order.
  const entries = component.nodes.filter((node) => edges.some((edge) => edge.to === node.id && region.get(edge.from) !== region.get(node.id)));
  const visited = new Set<string>(), order = new Map<string, number>();
  const orderRegion = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id); order.set(id, order.size);
    for (const to of outgoing.get(id)!) if (region.get(to) === region.get(id)) orderRegion(to);
  };
  for (const node of [...entries, ...component.nodes]) orderRegion(node.id);
  return edges.map((edge) => ({ ...edge, feedback: region.get(edge.from) === region.get(edge.to)
    && order.get(edge.to)! <= order.get(edge.from)! }));
}

/** A saved plan may label an explicitly complete fork as a sequence. Project
 * only that unambiguous graph for execution; never alter the saved plan, infer
 * an edge, reinterpret a full ordered chain, or relax the strict compiler. */
export function projectExplicitBranchDiagram<T extends DiagramPlan>(plan: T,
  onDiagnostic?: (detail: string) => void): T {
  plan = normalizeDiagramEdgeEndpoints(plan);
  if (plan.topology !== 'sequence' || plan.sequenceGroups !== undefined
    || ('presentation' in plan && plan.presentation === 'steps')
    || !Array.isArray(plan.nodes) || plan.nodes.length < 3 || !Array.isArray(plan.edges) || !plan.edges.length) return plan;
  try { parseEdges(plan); return plan; } catch { /* Preserve valid sequence and feedback contracts unchanged. */ }
  const projected = { ...plan, topology: 'branch' as const };
  try {
    // A mislabeled sequence is projected only for an unambiguous single-root
    // fork. Explicit branch diagrams may also contain converging sources.
    const edges = parseEdges(projected);
    if (plan.nodes.filter((node) => !edges.some((edge) => edge.to === node.id)).length !== 1) return plan;
    const outgoing = new Map<string, number>();
    for (const edge of edges) outgoing.set(edge.from, (outgoing.get(edge.from) ?? 0) + 1);
    if (![...outgoing.values()].some((count) => count > 1)) return plan;
    const missingAdjacent = plan.nodes.slice(0, -1).some((node, index) =>
      !edges.some((edge) => edge.from === node.id && edge.to === plan.nodes[index + 1]!.id));
    if (!missingAdjacent) return plan;
  } catch { return plan; }
  onDiagnostic?.('图示类型误标已归一：完整显式边构成单根分支，按 branch 编译；原节点、边、标签与保存首稿不变，不补充线性相邻边');
  return { ...plan, topology: 'branch' };
}

/** Reserve the same native identities that valid graph compilation emits. */
export function diagramOutputIds(plan: DiagramPlan, id: string): string[] {
  plan = normalizeDiagramPlan(plan);
  const component = { ...plan, type: 'diagram' as const, id } as DiagramComponent;
  const edges = parseEdges(component);
  const groups = resolveDiagramSequenceGroups(component);
  return [id, `${id}-annotation`, ...plan.nodes.flatMap((node) => [`${id}-node-${node.id}`, `${id}-number-${node.id}`,
    ...(plan.rendering === 'directed-segment' ? [`${id}-node-label-${node.id}`] : [])]),
    ...edges.flatMap((edge, index) => [`${id}-edge-${index}`, ...(edge.label ? [`${id}-edge-label-${index}`] : [])]),
    ...(plan.graphGroups ?? []).flatMap((group) => group.label ? [`${id}-group-${group.id}`] : []),
    ...(groups ?? []).flatMap((group) => group.label ? [`${id}-group-${group.id}`] : [])];
}

/** Longest-path levels preserve every fork and merge without inventing a
 * transition between siblings. Node order only breaks ties within a level. */
function branchLevels(component: DiagramPlan, edges: readonly DirectedEdge[], requireConnected = true): string[][] {
  const incoming = new Map(component.nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(component.nodes.map((node) => [node.id, [] as string[]]));
  const neighbors = new Map(component.nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of edges) {
    incoming.set(edge.to, incoming.get(edge.to)! + 1);
    outgoing.get(edge.from)!.push(edge.to);
    neighbors.get(edge.from)!.push(edge.to);
    neighbors.get(edge.to)!.push(edge.from);
  }
  const roots = component.nodes.filter((node) => incoming.get(node.id) === 0);
  if (!roots.length) fail('a branch must be acyclic and have at least one root');
  const connected = new Set([roots[0]!.id]);
  const pending = [roots[0]!.id];
  for (let index = 0; index < pending.length; index += 1) for (const id of neighbors.get(pending[index]!)!) {
    if (!connected.has(id)) { connected.add(id); pending.push(id); }
  }
  if (requireConnected && connected.size !== component.nodes.length) fail('a branch must be connected; every node must be reachable in the same graph');
  const queue = roots.map((node) => node.id);
  const depth = new Map(queue.map((id) => [id, 0]));
  for (let index = 0; index < queue.length; index += 1) {
    const from = queue[index]!;
    for (const to of outgoing.get(from)!) {
      depth.set(to, Math.max(depth.get(to) ?? 0, depth.get(from)! + 1));
      incoming.set(to, incoming.get(to)! - 1);
      if (incoming.get(to) === 0) queue.push(to);
    }
  }
  if (queue.length !== component.nodes.length) fail('a branch must be acyclic and every node must be reachable from a root');
  return Array.from({ length: Math.max(...depth.values()) + 1 }, (_, level) =>
    component.nodes.filter((node) => depth.get(node.id) === level).map((node) => node.id));
}

function nodeSize(component: DiagramComponent, options: DiagramCompilerOptions, widthLimit?: number, maxNodeWidth = NODE_MAX_WIDTH,
  proportionalLimit = true, paddingY = component.presentation === 'steps' ? 5 : NODE_PADDING_Y,
  paddingX = NODE_PADDING_X, preferClauses = false): { width: number; height: number; lines: string[][] } {
  const steps = component.presentation === 'steps';
  const horizontalSteps = steps && component.orientation === 'horizontal';
  const prefix = steps && !horizontalSteps ? 40 : 0;
  const weight = steps ? 400 : 700;
  if (widthLimit !== undefined && widthLimit < NODE_MIN_WIDTH + prefix) fail('readable diagram nodes do not fit inside the container');
  // Vertical native steps are labels beside a number circle, not fixed-width
  // cards. Let the authored frame and real natural label width decide their
  // width; a card-width preference must not force wrapping in unused space.
  const preferredWidth = options.preserveNativeComposition && steps && !horizontalSteps
    ? component.width - 24 - prefix : maxNodeWidth;
  const maxWidth = Math.min(preferredWidth, proportionalLimit && !steps ? Math.max(NODE_MIN_WIDTH, component.width * 0.24) : Infinity,
    steps ? component.width - 24 - prefix : Infinity, widthLimit === undefined ? Infinity : widthLimit - prefix);
  const width = Math.min(maxWidth, Math.max(NODE_MIN_WIDTH, Math.max(...component.nodes.map((node) => measure(node.label.replace(/\n/g, ''), options.nodeFontSize ?? NODE_FONT_SIZE, options, weight))) + paddingX * 2));
  const lines = component.nodes.map((node) => wrapLabel(node.label, width - paddingX * 2, options, weight, preferClauses));
  const labelHeight = Math.max(...lines.map((parts) => parts.length)) * (options.nodeFontSize ? options.nodeFontSize * 1.25 : NODE_LINE_HEIGHT) + paddingY * 2;
  return { width: width + prefix, height: horizontalSteps ? 36 + labelHeight : Math.max(steps ? 28 : 0, labelHeight), lines };
}

function* positionCycleCandidates(component: DiagramComponent, options: DiagramCompilerOptions, edges: DirectedEdge[]): Generator<SequencePosition> {
  const size = nodeSize(component, options);
  const angles = component.nodes.map((_, index) => -Math.PI / 2 + index * (2 * Math.PI / component.nodes.length));
  const minSin = Math.min(...angles.map(Math.sin));
  const maxSin = Math.max(...angles.map(Math.sin));
  const maxCos = Math.max(...angles.map((angle) => Math.abs(Math.cos(angle))));
  const step = 2 * Math.PI / component.nodes.length;
  const controlAngles = angles.flatMap((angle) => [angle + step / 3, angle + step * 2 / 3]);
  const controlCos = Math.max(...controlAngles.map((angle) => Math.abs(Math.cos(angle))));
  const controlSin = Math.max(...controlAngles.map(Math.sin));
  // Try measured widths before rejecting a ring, including wider single-line
  // labels that leave more vertical space. Odd rings have no
  // bottom-centre node: fit their actual extent, rather than wasting the gap
  // between the lowest pair and an imaginary node at the bottom of the ellipse.
  const widths = [...new Set([size.width, Math.min(260, component.width * 0.24), ...Array.from({ length: Math.ceil((size.width - NODE_MIN_WIDTH) / 8) },
    (_, index) => Math.max(NODE_MIN_WIDTH, size.width - (index + 1) * 8))])];
  for (const width of widths) {
    let ringSize = size;
    try {
      if (width !== size.width) ringSize = nodeSize(component, options, width, 260);
    } catch (error) {
      if (!isDiagramFitError(error)) throw error;
      continue;
    }
    const radiusX = Math.min((component.width - ringSize.width - NODE_MARGIN * 2) / (maxCos * 2),
      component.width / (controlCos * 2));
    const radiusY = Math.min((component.height - ringSize.height - NODE_MARGIN * 2) / (maxSin - minSin),
      (component.height - NODE_MARGIN - ringSize.height / 2) / (controlSin - minSin));
    const middle = { x: component.left + component.width / 2,
      y: component.top + NODE_MARGIN + ringSize.height / 2 - radiusY * minSin };
    const positioned = component.nodes.map((node, index) => ({
      ...node, lines: ringSize.lines[index]!, rect: {
        left: middle.x + radiusX * Math.cos(angles[index]!) - ringSize.width / 2,
        top: middle.y + radiusY * Math.sin(angles[index]!) - ringSize.height / 2,
        width: ringSize.width, height: ringSize.height,
      },
    }));
    if (radiusX > 0 && radiusY > 0 && positioned.every((node, index) => positioned.slice(index + 1)
      .every((next) => !overlap(node.rect, next.rect, 8)))) {
      yield { nodes: positioned, vertical: false, cycleGeometry: { middle, radiusX, radiusY } };
    }
  }
  // A shallow ellipse crowds long two-line nodes near its upper/lower arcs.
  // A clockwise perimeter keeps the same ordered ring and closing edge while
  // giving those nodes two separated, readable rows inside the same rectangle.
  // An odd ring must remain a ring, not an uneven pair of rectangular rows.
  if (component.nodes.length < 4 || component.nodes.length % 2 !== 0) return;
  const topCount = Math.ceil(component.nodes.length / 2);
  const bottomCount = component.nodes.length - topCount;
  const turnIndices = new Set([topCount - 1, component.nodes.length - 1]);
  const turnLabels = edges.filter((_, index) => turnIndices.has(index)).map((edge) => edge.label);
  const horizontalLabels = edges.filter((_, index) => !turnIndices.has(index)).map((edge) => edge.label);
  const turnWidth = Math.max(0, ...turnLabels.map((label) => label ? edgeLabelWidth(label, options) : 0));
  const horizontalGap = Math.max(24, ...horizontalLabels.map((label) => label ? edgeLabelWidth(label, options) + 8 : 24));
  const rowGap = turnLabels.some(Boolean) ? 48 : 24;
  const widthLimit = Math.min(
    (component.width - NODE_MARGIN * 2 - (topCount - 1) * horizontalGap) / topCount,
    (component.width - turnWidth - 8) / (topCount - 1) - horizontalGap,
  );
  if (widthLimit < NODE_MIN_WIDTH) return;
  let perimeterSize = size;
  try {
    if (widthLimit < size.width) perimeterSize = nodeSize(component, options, widthLimit);
  } catch (error) {
    if (!isDiagramFitError(error)) throw error;
    return;
  }
  const sideMargin = Math.max(NODE_MARGIN, (turnWidth - perimeterSize.width) / 2 + 4);
  const minimumWidth = topCount * perimeterSize.width + (topCount - 1) * horizontalGap;
  const minimumHeight = perimeterSize.height * 2 + rowGap;
  const availableWidth = component.width - sideMargin * 2;
  const availableHeight = component.height - NODE_MARGIN * 2;
  if (minimumWidth > availableWidth || minimumHeight > availableHeight) return;
  const span = minimumWidth + Math.min((topCount - 1) * 38, availableWidth - minimumWidth);
  const height = minimumHeight + Math.min(38, availableHeight - minimumHeight);
  const left = component.left + (component.width - span) / 2;
  const top = component.top + (component.height - height) / 2;
  const nodes = component.nodes.map((node, index) => {
    const inTop = index < topCount;
    const rowCount = inTop ? topCount : bottomCount;
    const localIndex = inTop ? index : index - topCount;
    const column = inTop ? localIndex : rowCount - 1 - localIndex;
    return { ...node, lines: perimeterSize.lines[index]!, rect: {
      left: left + column * (span - perimeterSize.width) / (rowCount - 1),
      top: inTop ? top : top + height - perimeterSize.height,
      width: perimeterSize.width, height: perimeterSize.height,
    } };
  });
  yield { nodes, vertical: false, wrapped: true, cyclePerimeter: true };
}

function edgeLabelWidth(label: string, options: DiagramCompilerOptions): number {
  return Math.max(40, measure(label, diagramFontSize(EDGE_FONT_SIZE, options), options, 500) + 20);
}

/** Multiple real return relationships need separate lanes, ordered from the
 * shortest return to the longest. Single-return geometry stays compatible. */
function sequenceFeedbackLayout(component: DiagramComponent, edges: readonly DirectedEdge[], options: DiagramCompilerOptions) {
  const indices = new Map(component.nodes.map((node, index) => [node.id, index]));
  const feedback = edges.filter((edge) => edge.feedback).sort((a, b) =>
    (indices.get(a.from)! - indices.get(a.to)!) - (indices.get(b.from)! - indices.get(b.to)!));
  const verticalLane = Math.max(58, ...feedback.map((edge) => edge.label ? edgeLabelWidth(edge.label, options) + 32 : 58));
  return { feedback, horizontalReserve: feedback.length > 1 ? feedback.length * 64 + 24 : feedback.length * 58,
    verticalReserve: feedback.length > 1 ? feedback.length * verticalLane : feedback.length * 58, verticalLane };
}

function* positionNativeSequenceCandidates(component: DiagramComponent, options: DiagramCompilerOptions,
  edges: DirectedEdge[]): Generator<SequencePosition> {
  try { yield positionSequence(component, options, edges); }
  catch (error) { if (!isDiagramGeometryError(error)) throw error; }
  // A narrow authored side column can hold a vertical sequence even when the
  // ordinary proportional card width cannot. Reuse the whole local width,
  // preserve the font and graph, and account for the renderer's actual 10px
  // text padding. Nine pixels leave room for the native 3px arrow's marker.
  if (component.presentation === 'steps' || component.orientation === 'horizontal') return;
  const feedbackLayout = sequenceFeedbackLayout(component, edges, options);
  // Preserve the established single-return path. Multiple returns can use a
  // compact column with individual measured heights and separate side lanes.
  if (feedbackLayout.feedback.length === 1) return;
  const feedbackLaneGap = feedbackLayout.feedback.length > 1 ? 24 : undefined;
  const feedbackReserve = feedbackLaneGap === undefined ? 0
    : feedbackLayout.verticalLane + (feedbackLayout.feedback.length - 1) * feedbackLaneGap;
  const padding = 10, fontSize = options.nodeFontSize ?? NODE_FONT_SIZE;
  const labels = component.nodes.slice(0, -1).map((node, index) => edges.find((edge) =>
    edge.from === node.id && edge.to === component.nodes[index + 1]!.id)?.label);
  for (const sideLane of [false, true]) {
    if (sideLane && (labels.some(Boolean) || feedbackReserve)) continue;
    const margin = sideLane ? 3 : 6;
    const laneWidth = sideLane ? 12 : 0;
    const availableWidth = component.width - margin * 2 - laneWidth - feedbackReserve;
    if (availableWidth <= padding * 2) continue;
    let lines: string[][];
    try { lines = component.nodes.map((node) => wrapLabel(node.label, availableWidth - padding * 2, options)); }
    catch (error) { if (!isDiagramGeometryError(error)) throw error; continue; }
    if (labels.some((label) => label && edgeLabelWidth(label, options) > availableWidth)) continue;
    const gaps = labels.map((label) => label ? 48 : sideLane ? 3 : minimumStraightConnectorGap(CONNECTOR_WIDTH));
    const width = Math.min(availableWidth, Math.max(...lines.flat().map((line) =>
      measure(line, fontSize, options, 700))) + padding * 2);
    const heights = lines.map((parts) => parts.length * fontSize * 1.25 + padding * 2);
    const minimum = heights.reduce((sum, height) => sum + height, 0) + gaps.reduce((sum, gap) => sum + gap, 0);
    const availableHeight = component.height - 12;
    if (minimum > availableHeight) continue;
    const extra = Math.min(12, (availableHeight - minimum) / gaps.length);
    const left = component.left + margin + (availableWidth - width) / 2;
    let top = component.top + 6 + (availableHeight - minimum - extra * gaps.length) / 2;
    yield { vertical: true, feedbackLaneGap, ...(sideLane ? { sequenceSideLaneX: left + width + laneWidth } : {}),
      nodes: component.nodes.map((node, index) => {
        const rect = { left, top, width, height: heights[index]! };
        top += rect.height + (gaps[index] ?? 0) + extra;
        return { ...node, rect, lines: lines[index]! };
      }) };
  }
}

function positionSequence(component: DiagramComponent, options: DiagramCompilerOptions, edges: DirectedEdge[], widthLimit?: number,
  stepProfile?: { paddingY: number; gap: number; paddingX?: number; individualHeights?: boolean }): SequencePosition {
  if (component.presentation === 'steps' && !component.orientation) component = { ...component, orientation: 'vertical' };
  const feedbackLayout = sequenceFeedbackLayout(component, edges, options);
  const feedback = feedbackLayout.feedback.length > 0;
  const nextProfile = options.preserveNativeComposition && component.presentation === 'steps'
    && component.orientation === 'vertical' && !feedback && !stepProfile?.individualHeights
    ? stepProfile ? { paddingY: 4, gap: 12, paddingX: 8, individualHeights: true } : { paddingY: 4, gap: 12 } : undefined;
  let size: ReturnType<typeof nodeSize>;
  try { size = nodeSize(component, options, widthLimit, NODE_MAX_WIDTH, true, stepProfile?.paddingY, stepProfile?.paddingX); }
  catch (error) {
    if (nextProfile && isDiagramGeometryError(error)) return positionSequence(component, options, edges, widthLimit, nextProfile);
    throw error;
  }
  const horizontalSteps = component.presentation === 'steps' && component.orientation === 'horizontal';
  const individualWidths = horizontalSteps ? component.nodes.map((node) =>
    nodeSize({ ...component, nodes: [node] }, options, widthLimit).width) : undefined;
  const individualSizes = stepProfile?.individualHeights ? component.nodes.map((node) =>
    nodeSize({ ...component, nodes: [node] }, options, widthLimit, NODE_MAX_WIDTH, true, stepProfile.paddingY, stepProfile.paddingX)) : undefined;
  const labels = component.nodes.slice(0, -1).map((node, index) => edges.find((edge) => !edge.feedback
    && edge.from === node.id && edge.to === component.nodes[index + 1]!.id)?.label);
  // Labels are part of the first-pass geometry, including their padding. A fixed
  // connector gap can reject even a three-character condition after rendering.
  const margin = component.presentation === 'steps' ? 12 : NODE_MARGIN;
  const orientations = component.orientation ? [component.orientation === 'vertical'] : [false, true];
  for (const useVertical of orientations) {
    const main: Rect = {
      left: component.left + margin,
      top: component.top + margin,
      width: component.width - margin * 2 - (useVertical ? feedbackLayout.verticalReserve : 0),
      height: component.height - margin * 2 - (!useVertical ? feedbackLayout.horizontalReserve : 0),
    };
    if (main.width < size.width || main.height < size.height) continue;
    const hasLabels = labels.some(Boolean);
    if (!useVertical && hasLabels && main.height < 80) continue;
    if (useVertical && labels.some((label) => label && edgeLabelWidth(label, options) > main.width)) continue;
    const gaps = labels.map((label, index) => {
      if (label) return useVertical ? 48 : edgeLabelWidth(label, options) + 8;
      if (component.presentation !== 'steps') return minimumStraightConnectorGap(CONNECTOR_WIDTH);
      // Steps connect 28px circles, not the full adjacent label rectangles.
      // Credit their actual centre separation without adding the complete
      // marker/shaft allowance a second time as body-to-body whitespace.
      const first = useVertical ? individualSizes?.[index]?.height ?? size.height : individualWidths?.[index] ?? size.width;
      const second = useVertical ? individualSizes?.[index + 1]?.height ?? size.height : individualWidths?.[index + 1] ?? size.width;
      return Math.max(stepProfile?.gap ?? 16, minimumStraightConnectorGap(1.5) + 28 - (first + second) / 2);
    });
    const nodeExtent = useVertical ? size.height : size.width;
    const available = useVertical ? main.height : main.width;
    const minimum = (useVertical && individualSizes ? individualSizes.reduce((sum, node) => sum + node.height, 0)
      : individualWidths?.reduce((sum, width) => sum + width, 0) ?? component.nodes.length * nodeExtent)
      + gaps.reduce((sum, gap) => sum + gap, 0);
    if (minimum > available) continue;
    const extra = Math.min(38, (available - minimum) / gaps.length);
    const total = minimum + extra * gaps.length;
    let cursor = (useVertical ? main.top : main.left) + (available - total) / 2;
    return {
      vertical: useVertical,
      nodes: component.nodes.map((node, index) => {
        const width = individualWidths?.[index] ?? size.width;
        const height = individualSizes?.[index]?.height ?? size.height;
        const rect = {
          left: useVertical ? main.left + (main.width - size.width) / 2 : cursor,
          top: useVertical ? cursor : main.top + (main.height - size.height) / 2,
          width, height,
        };
        cursor += (useVertical ? height : width) + (gaps[index] ?? 0) + extra;
        return { ...node, lines: individualSizes?.[index]?.lines[0] ?? size.lines[index]!, rect };
      }),
    };
  }
  // Keep the ordinary rhythm when it fits. The native-only retry reduces
  // empty padding and unlabeled gaps, with the same font, circles and chain.
  if (nextProfile) return positionSequence(component, options, edges, widthLimit, nextProfile);
  if (options.preserveNativeComposition && horizontalSteps && !feedback && widthLimit === undefined) {
    // The default maximum node width is a preference, not a minimum. Long
    // labels may already fit in two measured lines at a smaller width. Try
    // sharing the actual remaining width before rejecting the authored frame;
    // retain every real connector and its measured label gap.
    const gapWidth = labels.reduce((total, label) => total + (label ? edgeLabelWidth(label, options) + 8 : minimumStraightConnectorGap(1.5)), 0);
    const sharedWidth = (component.width - margin * 2 - gapWidth) / component.nodes.length;
    if (sharedWidth >= NODE_MIN_WIDTH && sharedWidth < NODE_MAX_WIDTH) {
      return positionSequence(component, options, edges, sharedWidth);
    }
  }
  if (feedbackLayout.feedback.length > 1 && widthLimit === undefined && component.orientation !== 'vertical') {
    // Sharing the authored width can wrap a long label onto two measured
    // lines without shrinking its font or discarding any return relationship.
    const gapWidth = labels.reduce((sum, label) => sum + (label ? edgeLabelWidth(label, options) + 8 : minimumStraightConnectorGap(CONNECTOR_WIDTH)), 0);
    const sharedWidth = (component.width - margin * 2 - gapWidth) / component.nodes.length;
    if (sharedWidth >= NODE_MIN_WIDTH && sharedWidth < size.width) {
      return positionSequence(component, options, edges, sharedWidth, stepProfile);
    }
  }
  // Ordinary sequences keep one reading direction. A folded return path can
  // look like a cycle even though the source has no feedback relationship.
  // Report the real allocation failure so the page can choose more room;
  // preserve the dedicated folded routing only for an actual feedback edge.
  // Folding currently has one verified outside return lane. Multiple returns
  // must use measured straight lanes or report a real allocation diagnosis.
  if (!feedback || feedbackLayout.feedback.length > 1 || component.nodes.length < 4 || component.orientation || component.presentation === 'steps') fail('sequence nodes and edge labels do not fit inside the container');
  const feedbackEdge = edges.find((edge) => edge.feedback);
  const bounds: Rect = { left: component.left, top: component.top, width: component.width, height: component.height };
  for (let requestedRows = 2; requestedRows < component.nodes.length; requestedRows += 1) {
    const columns = Math.ceil(component.nodes.length / requestedRows);
    if (columns < 2) continue;
    const rowOffsets: number[] = [];
    let assigned = 0;
    const rows = Array.from({ length: requestedRows }, (_, row) => {
      rowOffsets.push(assigned);
      const count = Math.floor(component.nodes.length / requestedRows) + (row < component.nodes.length % requestedRows ? 1 : 0);
      const nodes = component.nodes.slice(assigned, assigned + count);
      assigned += count;
      return nodes;
    });
    const outerSide = (nodeId: string, side: 'left' | 'right'): boolean => {
      const nodeIndex = component.nodes.findIndex((node) => node.id === nodeId);
      const rowIndex = rowOffsets.findIndex((offset, index) => nodeIndex >= offset
        && (index === rowOffsets.length - 1 || nodeIndex < rowOffsets[index + 1]!));
      const localIndex = nodeIndex - rowOffsets[rowIndex]!;
      const lastIndex = rows[rowIndex]!.length - 1;
      return rowIndex % 2 === 0
        ? localIndex === (side === 'left' ? 0 : lastIndex)
        : localIndex === (side === 'left' ? lastIndex : 0);
    };
    const feedbackSide = feedbackEdge
      ? (outerSide(feedbackEdge.from, 'left') && outerSide(feedbackEdge.to, 'left') ? 'left'
        : outerSide(feedbackEdge.from, 'right') && outerSide(feedbackEdge.to, 'right') ? 'right' : undefined)
      : undefined;
    // A feedback line must leave from the outside of both endpoint rows;
    // otherwise it would run through intervening nodes on its way to the lane.
    if (feedbackEdge && !feedbackSide) continue;
    const turnIndices = new Set(rowOffsets.slice(1).map((offset) => offset - 1));
    const turnLabels = rowOffsets.slice(1).map((offset) => labels[offset - 1]);
    const largestTurnLabel = Math.max(0, ...turnLabels.map((label) => label ? edgeLabelWidth(label, options) : 0));
    const turnOverhang = Math.max(0, (largestTurnLabel - size.width) / 2);
    const sideMargin = Math.max(NODE_MARGIN, turnOverhang + 4);
    const feedbackLane = feedbackEdge
      ? Math.max(58, (feedbackEdge.label ? edgeLabelWidth(feedbackEdge.label, options) : 0) + turnOverhang * 2 + 8)
      : 0;
    const main: Rect = {
      left: component.left + sideMargin + (feedbackSide === 'left' ? feedbackLane : 0),
      top: component.top + NODE_MARGIN,
      width: component.width - sideMargin * 2 - feedbackLane,
      height: component.height - NODE_MARGIN * 2,
    };
    if (main.width < size.width || main.height < size.height) continue;
    const horizontalLabels = labels.filter((_, index) => !turnIndices.has(index));
    const horizontalGap = Math.max(24, ...horizontalLabels.map((label) => label ? edgeLabelWidth(label, options) + 8 : 24));
    const minimumWidth = columns * size.width + (columns - 1) * horizontalGap;
    if (minimumWidth > main.width) continue;
    const rowGaps = turnLabels.map((label) => label ? 48 : 24);
    const minimumHeight = requestedRows * size.height + rowGaps.reduce((sum, gap) => sum + gap, 0);
    if (minimumHeight > main.height) continue;
    const columnGap = horizontalGap + Math.min(38, (main.width - minimumWidth) / (columns - 1));
    const totalWidth = columns * size.width + (columns - 1) * columnGap;
    const left = main.left + (main.width - totalWidth) / 2;
    const rowExtra = Math.min(38, (main.height - minimumHeight) / (requestedRows - 1));
    const rowHeight = minimumHeight + rowExtra * (requestedRows - 1);
    let top = main.top + (main.height - rowHeight) / 2;
    const positioned: PositionedNode[] = [];
    for (const [rowIndex, row] of rows.entries()) {
      const rightward = rowIndex % 2 === 0;
      const rowWidth = row.length * size.width + (row.length - 1) * columnGap;
      const rowLeft = left + (totalWidth - rowWidth) / 2;
      for (const [index, node] of row.entries()) {
        const column = rightward ? index : row.length - 1 - index;
        positioned.push({ ...node, lines: size.lines[rowOffsets[rowIndex]! + index]!, rect: {
          left: rowLeft + column * (size.width + columnGap), top,
          width: size.width, height: size.height,
        } });
      }
      top += size.height + (rowGaps[rowIndex] ?? 0) + rowExtra;
    }
    // Turning labels must have their full measured width within the slide.
    if (turnLabels.some((label, index) => {
      if (!label) return false;
      const from = positioned[rowOffsets[index + 1]! - 1]!;
      const to = positioned[rowOffsets[index + 1]!]!;
      const width = edgeLabelWidth(label, options);
      const x = (center(from.rect).x + center(to.rect).x) / 2;
      return x - width / 2 < bounds.left
        || x + width / 2 > bounds.left + bounds.width;
    })) continue;
    return { nodes: positioned, vertical: false, wrapped: true,
      ...(feedbackSide ? { feedbackSide,
        feedbackX: feedbackSide === 'left'
          ? component.left + sideMargin + feedbackLane / 2
          : component.left + component.width - sideMargin - feedbackLane / 2 } : {}),
    };
  }
  fail('sequence nodes and edge labels do not fit inside the container');
}

function positionParallelSequences(
  component: DiagramComponent,
  options: DiagramCompilerOptions,
  edges: DirectedEdge[],
  groups: readonly DiagramSequenceGroup[],
): SequencePosition {
  const groupGap = 20;
  const maximumBand = component.height - (groups.length - 1) * groupGap;
  // A feedback band needs extra routing space. Avoid rounding every band's
  // height up to the old coarse grid and falsely overflowing their shared box.
  const feedbackHeights = edges.some((edge) => edge.feedback)
    ? Array.from({ length: Math.floor(maximumBand) }, (_, index) => index + 1) : [];
  const bands = groups.map((group) => {
    const nodes = group.nodeIds.map((id) => component.nodes.find((node) => node.id === id)!);
    const memberIds = new Set(group.nodeIds);
    const groupEdges = edges.filter((edge) => memberIds.has(edge.from));
    const labelHeight = group.label ? 42 : 0;
    if (group.label && measure(group.label, diagramFontSize(ANNOTATION_FONT_SIZE, options), options, 700) > component.width - 20) fail('sequence group label does not fit without clipping');
    const horizontalGaps = groupEdges.filter((edge) => !edge.feedback)
      .reduce((sum, edge) => sum + (edge.label ? edgeLabelWidth(edge.label, options) + 8 : minimumStraightConnectorGap(CONNECTOR_WIDTH)), 0);
    const compactWidth = (component.width - NODE_MARGIN * 2 - horizontalGaps) / nodes.length;
    const heights = [...new Set([85, 110, 120, 160, 200, 240, 280, 320, ...feedbackHeights, maximumBand]
      .filter((height) => height > labelHeight && height <= maximumBand))].sort((a, b) => a - b);
    for (const height of heights) {
      // Try ordinary nodes first, then balanced two-line labels at the same
      // readable font size. This keeps independent chains out of false folds.
      for (const widthLimit of [undefined, compactWidth]) {
        try {
          const localComponent = { ...component, annotation: undefined, sequenceGroups: undefined,
            nodes, edges: groupEdges, top: component.top + labelHeight, height: height - labelHeight };
          const position = positionSequence(localComponent, options, groupEdges, widthLimit);
          // A band must fit its complete feedback route and label, not only
          // its nodes. Keep trying local heights before reserving the band.
          renderDiagramPosition(localComponent, options, groupEdges, position, localComponent);
          return { group, height, labelHeight, position, bounds: localComponent };
        } catch (error) {
          if (!isDiagramFitError(error)) throw error;
        }
      }
    }
    fail('parallel sequence nodes and edge labels do not fit inside the container');
  });
  const totalHeight = bands.reduce((sum, band) => sum + band.height, 0) + (bands.length - 1) * groupGap;
  if (totalHeight > component.height) fail('parallel sequence groups do not fit together inside the container');
  let top = component.top + (component.height - totalHeight) / 2;
  const positioned = new Map<string, PositionedNode>();
  const groupLabels: NonNullable<SequencePosition['groupLabels']> = [];
  const groupPositions: NonNullable<SequencePosition['groupPositions']> = [];
  for (const band of bands) {
    const offset = top - component.top;
    const nodes = band.position.nodes.map((node) => ({ ...node, rect: { ...node.rect, top: node.rect.top + offset } }));
    for (const node of nodes) positioned.set(node.id, node);
    groupPositions.push({ nodeIds: band.group.nodeIds, position: { ...band.position, nodes },
      bounds: { left: band.bounds.left, top: band.bounds.top + offset, width: band.bounds.width, height: band.bounds.height } });
    if (band.group.label) groupLabels.push({ id: band.group.id, text: band.group.label,
      rect: { left: component.left, top, width: component.width, height: band.labelHeight } });
    top += band.height + groupGap;
  }
  return { nodes: component.nodes.map((node) => positioned.get(node.id)!), vertical: false, wrapped: true, groupLabels, groupPositions };
}

/** A rank may contain unrelated terminal leaves and nested decisions. Lay out
 * a rooted tree by complete subtrees so every parent's child axis is stable. */
function centerTreeSubtrees(nodes: PositionedNode[], edges: DirectedEdge[], vertical: boolean,
  bounds: Rect, gap: number): PositionedNode[] | null {
  const incoming = new Map<string, number>(), children = new Map<string, string[]>();
  for (const edge of edges) {
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    children.set(edge.from, [...children.get(edge.from) ?? [], edge.to]);
  }
  const roots = nodes.filter((node) => !incoming.has(node.id));
  // Shared descendants belong to a DAG layout; they cannot be duplicated as trees.
  if (roots.length !== 1 || [...incoming.values()].some((count) => count > 1)) return nodes;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visited = new Set<string>();
  const layout = (id: string): { width: number; axis: number; positions: Map<string, number> } => {
    if (visited.has(id)) fail('branch tree contains a cycle');
    visited.add(id);
    const node = byId.get(id)!, width = vertical ? node.rect.width : node.rect.height;
    const descendants = (children.get(id) ?? []).map(layout);
    if (!descendants.length) return { width, axis: width / 2, positions: new Map([[id, 0]]) };
    const positions = new Map<string, number>();
    let next = 0;
    const axes: number[] = [];
    for (const child of descendants) {
      for (const [childId, left] of child.positions) positions.set(childId, left + next);
      axes.push(child.axis + next); next += child.width + gap;
    }
    const axis = (axes[0]! + axes.at(-1)!) / 2;
    const left = Math.min(0, axis - width / 2), right = Math.max(next - gap, axis + width / 2);
    positions.set(id, axis - width / 2);
    for (const [childId, value] of positions) positions.set(childId, value - left);
    return { width: right - left, axis: axis - left, positions };
  };
  const tree = layout(roots[0]!.id);
  if (visited.size !== nodes.length) return nodes;
  const available = vertical ? bounds.width : bounds.height;
  if (tree.width > available + 0.001) return null;
  const origin = (vertical ? bounds.left : bounds.top) + (available - tree.width) / 2;
  return nodes.map((node) => ({ ...node, rect: { ...node.rect,
    ...(vertical ? { left: origin + tree.positions.get(node.id)! } : { top: origin + tree.positions.get(node.id)! }) } }));
}

function positionBranch(component: DiagramComponent, options: DiagramCompilerOptions, edges: DirectedEdge[],
  levels = branchLevels(component, edges)): SequencePosition {
  const widestLabel = Math.max(0, ...edges.map((edge) => edge.label ? edgeLabelWidth(edge.label, options) : 0));
  // Keep the established arrangement when it fits. A bounded local retry uses
  // the actual widest rank rather than reserving a quarter-container per node;
  // it reduces only empty padding/gaps, keeping the measured font and topology.
  const orientations = component.orientation ? [component.orientation === 'vertical'] : [true, false];
  for (const captionSpace of [true, false]) for (const profile of [undefined, { paddingY: 10, gap: 18 }, { paddingY: 6, gap: 16 }, { paddingY: 5, gap: 16 }]) for (const vertical of orientations) {
    const margin = profile ? 12 : NODE_MARGIN;
    const main = { left: component.left + margin, top: component.top + margin,
      width: component.width - margin * 2, height: component.height - margin * 2 };
    const widestRank = Math.max(...levels.map((level) => level.length));
    const widthLimit = vertical ? (main.width - 28 * (widestRank - 1)) / widestRank
      : (main.width - (levels.length - 1) * (widestLabel ? widestLabel + 12 : profile?.gap ?? 18)) / levels.length;
    let size: ReturnType<typeof nodeSize>;
    try { size = profile ? nodeSize(component, options, widthLimit, NODE_MAX_WIDTH, false, profile.paddingY) : nodeSize(component, options); }
    catch (error) { if (profile && isDiagramFitError(error)) continue; throw error; }
    const along = vertical ? size.height : size.width;
    const across = vertical ? size.width : size.height;
    const alongSpace = vertical ? main.height : main.width;
    const acrossSpace = vertical ? main.width : main.height;
    const levelGap = widestLabel ? (vertical ? 56 : widestLabel + 12)
      : Math.max(profile?.gap ?? 32, minimumStraightConnectorGap(CONNECTOR_WIDTH));
    // Fork labels sit between the parent and each child. Keep enough space
    // between sibling branches for those labels at their measured font size.
    const crossLabelExtent = vertical ? widestLabel : widestLabel ? edgeLabelHeight(options) : 0;
    const siblingGap = Math.max(28, captionSpace ? crossLabelExtent + LABEL_CONNECTOR_CLEARANCE * 2 : 0,
      crossLabelExtent * 2 + 12 - across);
    const minimumAlong = levels.length * along + (levels.length - 1) * levelGap;
    const maximumAcross = Math.max(...levels.map((level) => level.length * across + (level.length - 1) * siblingGap));
    if (minimumAlong > alongSpace || maximumAcross > acrossSpace) continue;
    const gap = levelGap + Math.min(40, (alongSpace - minimumAlong) / Math.max(1, levels.length - 1));
    const totalAlong = levels.length * along + (levels.length - 1) * gap;
    const origin = (vertical ? main.top : main.left) + (alongSpace - totalAlong) / 2;
    const rects = new Map<string, Rect>();
    for (const [levelIndex, level] of levels.entries()) {
      const totalAcross = level.length * across + (level.length - 1) * siblingGap;
      const crossOrigin = (vertical ? main.left : main.top) + (acrossSpace - totalAcross) / 2;
      for (const [index, id] of level.entries()) rects.set(id, {
        left: vertical ? crossOrigin + index * (across + siblingGap) : origin + levelIndex * (along + gap),
        top: vertical ? origin + levelIndex * (along + gap) : crossOrigin + index * (across + siblingGap),
        width: size.width, height: size.height,
      });
    }
    const nodes = centerTreeSubtrees(component.nodes.map((node, index) => ({ ...node,
      lines: size.lines[index]!, rect: rects.get(node.id)! })), edges, vertical, main, siblingGap);
    if (!nodes) continue;
    return { vertical, nodes };
  }
  fail('branch nodes and edge labels do not fit inside the container');
}

function* positionNativeBranchCandidates(component: DiagramComponent, options: DiagramCompilerOptions,
  edges: DirectedEdge[], suppliedLevels?: string[][], measuredRankSpacing = false): Generator<SequencePosition> {
  // Successful established compositions are returned unchanged. A failed
  // initial wrap must not prevent trying a real rank-based local allocation.
  try { if (!measuredRankSpacing) yield positionBranch(component, options, edges, suppliedLevels); }
  catch (error) { if (!isDiagramGeometryError(error)) throw error; }
  const levels = suppliedLevels ?? branchLevels(component, edges);
  const depths = new Map(levels.flatMap((level, index) => level.map((id) => [id, index] as const)));
  const orientations = component.orientation ? [component.orientation === 'vertical'] : [true, false];
  // Existing compositions retain priority. A graph may place a caption beside
  // its connector, so the inter-rank band only needs the measured caption and
  // the painted node clearance, not two connector clearance bands as well.
  // Routing and all caption/arrow collision checks still validate the result.
  for (const labelSpacing of ['channels', 'compact', 'uniform', 'adjacent'] as const) for (const paddingY of [6, 5, 4]) for (const vertical of orientations) {
    const main = { left: component.left + 12, top: component.top + 12,
      width: component.width - 24, height: component.height - 24 };
    const gaps = levels.slice(0, -1).map((_, index) => {
      const labels = edges.filter((edge) => edge.label && depths.get(edge.from)! <= index && depths.get(edge.to)! > index);
      if (!labels.length) return minimumStraightConnectorGap(CONNECTOR_WIDTH);
      const labelExtent = vertical ? edgeLabelHeight(options) : Math.max(...labels.map((edge) => edgeLabelWidth(edge.label!, options)));
      return !measuredRankSpacing ? vertical ? 56 : labelExtent + 12
        : Math.max(minimumStraightConnectorGap(CONNECTOR_WIDTH),
          labelExtent + 2 * (LABEL_NODE_PAINT_CLEARANCE + NODE_OUTLINE_WIDTH / 2));
    });
    const alongSpace = vertical ? main.height : main.width;
    const acrossSpace = vertical ? main.width : main.height;
    const positioned = new Map<string, PositionedNode>();
    const ranks: Array<{ extent: number; across: number; gap: number; nodes: PositionedNode[] }> = [];
    let failed = false;
    for (const level of levels) {
      const widthLimit = vertical ? (acrossSpace - 28 * (level.length - 1)) / level.length
        : (alongSpace - gaps.reduce((sum, gap) => sum + gap, 0)) / levels.length;
      const nodes: PositionedNode[] = [];
      for (const id of level) {
        const node = component.nodes.find((candidate) => candidate.id === id)!;
        try {
          const size = nodeSize({ ...component, nodes: [node] }, options, widthLimit, 260, false, paddingY, NODE_PADDING_X, true);
          nodes.push({ ...node, lines: size.lines[0]!, rect: { left: 0, top: 0, width: size.width, height: size.height } });
        } catch (error) { if (!isDiagramGeometryError(error)) throw error; failed = true; break; }
      }
      if (failed) break;
      const extent = Math.max(...nodes.map((node) => vertical ? node.rect.height : node.rect.width));
      const labelExtents = nodes.map((node) => Math.max(0, ...edges.filter((edge) => edge.label && edge.to === node.id)
        .map((edge) => vertical ? edgeLabelWidth(edge.label!, options) : edgeLabelHeight(options))));
      // Connector captions meet halfway between a parent and its children.
      // Their separation is therefore smaller than the children's separation,
      // especially when compact ranks have different measured node heights.
      // Preserve established compact and uniform layouts first. A final bounded
      // candidate uses each adjacent pair's actual captions rather than reserving
      // the longest caption twice for an unequal yes/no fork.
      const crossLabelExtent = Math.max(0, ...labelExtents);
      const minimumSiblingGap = labelSpacing === 'channels' ? Math.max(28, crossLabelExtent + LABEL_CONNECTOR_CLEARANCE * 2) : 28;
      const siblingGap = labelSpacing === 'compact' || labelSpacing === 'channels' ? minimumSiblingGap : labelSpacing === 'uniform'
        ? Math.max(minimumSiblingGap, crossLabelExtent * 2 + 24 - Math.min(...nodes.map((node) => vertical ? node.rect.width : node.rect.height)))
        : Math.max(minimumSiblingGap, ...nodes.slice(1).map((node, index) =>
          labelExtents[index]! + labelExtents[index + 1]! + 24 - (vertical
            ? nodes[index]!.rect.width + node.rect.width : nodes[index]!.rect.height + node.rect.height) / 2));
      const across = nodes.reduce((sum, node) => sum + (vertical ? node.rect.width : node.rect.height), 0) + siblingGap * (nodes.length - 1);
      if (across > acrossSpace) { failed = true; break; }
      ranks.push({ extent, across, gap: siblingGap, nodes });
    }
    if (failed) continue;
    const minimum = ranks.reduce((sum, rank) => sum + rank.extent, 0) + gaps.reduce((sum, gap) => sum + gap, 0);
    if (minimum > alongSpace) continue;
    const extra = Math.min(40, (alongSpace - minimum) / Math.max(1, gaps.length));
    let along = (vertical ? main.top : main.left) + (alongSpace - minimum - extra * gaps.length) / 2;
    for (const [index, rank] of ranks.entries()) {
      let across = (vertical ? main.left : main.top) + (acrossSpace - rank.across) / 2;
      for (const node of rank.nodes) {
        const extent = vertical ? node.rect.height : node.rect.width;
        node.rect = { ...node.rect,
          left: vertical ? across : along + (rank.extent - extent) / 2,
          top: vertical ? along + (rank.extent - extent) / 2 : across };
        positioned.set(node.id, node);
        across += (vertical ? node.rect.width : node.rect.height) + rank.gap;
      }
      along += rank.extent + (gaps[index] ?? 0) + extra;
    }
    const nodes = centerTreeSubtrees(component.nodes.map((node) => positioned.get(node.id)!), edges, vertical, main,
      Math.max(...ranks.map((rank) => rank.gap)));
    if (nodes) yield { vertical, nodes };
  }
}

/** A compass direction alone does not define a reading axis. Only use an
 * unambiguous, explicit legend in the adopted display content, never a map
 * name, a place name, or instructions buried in the source manuscript. */
export function diagramHorizontalAxis(keyPoints: readonly string[]): DiagramComponent['horizontalAxis'] {
  const clauses = keyPoints.flatMap(text => typeof text === 'string' ? text.split(/[。！？；;\n]/u) : []).map(text => text.replace(/[\s,，、]/gu, ''));
  const westFirst = clauses.some(text => /^(?:地图|图上|方位|方向)?(?:上北下南|北上南下)?左西右东$/u.test(text));
  const eastFirst = clauses.some(text => /^(?:地图|图上|方位|方向)?(?:上南下北|南上北下)?左东右西$/u.test(text));
  return westFirst === eastFirst ? undefined : westFirst ? 'west-east' : 'east-west';
}

/** Independent acyclic flows may have very different depths, plus context
 * nodes that have no real edges. Give each group a measured horizontal band
 * with its heading and context beside the flow instead of allocating equal
 * rectangles to every connected component. No extra links are inferred. */
function compactGraphBands(component: DiagramComponent, options: DiagramCompilerOptions,
  edges: DirectedEdge[]): SequencePosition | undefined {
  if (!component.graphGroups?.length || component.orientation === 'vertical' || edges.some(edge => edge.feedback)) return;
  const font = options.nodeFontSize ?? NODE_FONT_SIZE;
  const heading = diagramFontSize(ANNOTATION_FONT_SIZE, options);
  const gap = 8, margin = 3, rankGap = 8;
  const place = (node: DiagramComponent['nodes'][number]): PositionedNode => {
    const width = Math.max(54, ...node.label.split('\n').map(line => Math.ceil(measure(line.trim(), font, options, 700)) + 16));
    const lines = wrapLabel(node.label, width - 16, options, 700);
    return { ...node, lines, rect: { left: 0, top: 0, width, height: Math.ceil(font * 1.25 * lines.length) + 8 } };
  };
  const placed = new Map(component.nodes.map(node => [node.id, place(node)]));
  const groups: NonNullable<SequencePosition['groupPositions']> = [];
  const labels: NonNullable<SequencePosition['groupLabels']> = [];
  let top = component.top + margin;
  const right = component.left + component.width - margin;
  for (const group of component.graphGroups) {
    const local = edges.filter(edge => group.nodeIds.includes(edge.from));
    const linked = new Set(local.flatMap(edge => [edge.from, edge.to]));
    const nodes = component.nodes.filter(node => linked.has(node.id));
    const context = group.nodeIds.filter(id => !linked.has(id)).map(id => placed.get(id)!);
    if (group.label?.includes('\n')) return;
    const titleWidth = group.label ? measure(group.label, heading, options, 700) + 20 : 0;
    const titleHeight = group.label ? Math.ceil(heading * 1.2) + 20 : 0;
    const contextWidth = Math.max(0, ...context.map(node => node.rect.width));
    const sideWidth = nodes.length ? Math.max(titleWidth, contextWidth) : titleWidth;
    const left = component.left + margin + (sideWidth ? sideWidth + gap : 0);
    if (left >= right) return;
    const levels = nodes.length ? branchLevels({ ...component, nodes }, local, false) : [];
    const ranks = levels.map(ids => {
      const items = ids.map(id => placed.get(id)!);
      const across = Math.max(...items.map(item => item.rect.width));
      const height = items.reduce((h, item) => h + item.rect.height, 0) + (items.length - 1) * rankGap;
      const outgoing = local.filter(edge => ids.includes(edge.from));
      const space = outgoing.length ? Math.max(minimumStraightConnectorGap(CONNECTOR_WIDTH),
        ...outgoing.map(edge => edge.label ? Math.max(54, edgeLabelWidth(edge.label, options) - 20) : 0)) : 0;
      return { items, across, height, space };
    });
    const used = ranks.reduce((width, rank) => width + rank.across + rank.space, 0);
    const noteHeight = context.reduce((height, item) => height + item.rect.height + 6, 0);
    const singleRow = ranks.every(rank => rank.items.length === 1);
    // Captions share horizontal space with their shafts. A single chain
    // needs one outside band, branches can use both sides of the drawing.
    const labelBand = local.some(edge => edge.label) ? edgeLabelHeight(options) + 6 : 0;
    const height = Math.max(nodes.length ? titleHeight + noteHeight : Math.max(titleHeight, noteHeight),
      ...ranks.map(rank => rank.height + labelBand * (singleRow ? 1 : 2)));
    if (used > right - left || (!nodes.length && contextWidth > right - left)
      || top + height > component.top + component.height - margin) return;
    const middle = top + height / 2;
    if (group.label) labels.push({ id: group.id, text: group.label,
      rect: { left: component.left + margin, top: middle - (titleHeight + (nodes.length ? noteHeight : 0)) / 2,
        width: sideWidth, height: titleHeight } });
    let noteTop = middle - noteHeight / 2 + (nodes.length ? titleHeight / 2 : 0) + 3;
    for (const item of context) {
      item.rect.left = nodes.length ? component.left + margin + (sideWidth - item.rect.width) / 2 : left;
      item.rect.top = noteTop;
      noteTop += item.rect.height + 6;
    }
    const directions = new Set(local.flatMap(edge => edge.label?.match(/向[东西南北]/gu) ?? []));
    const reverse = (component.horizontalAxis === 'west-east' || component.horizontalAxis === 'east-west')
      && directions.size === 1 && graphComponents(nodes.map(node => node.id), local).length === 1
      && directions.has(component.horizontalAxis === 'west-east' ? '向西' : '向东');
    let x = left;
    const extra = (right - left - used) / Math.max(1, ranks.length - 1);
    for (const rank of ranks) {
      let y = middle - rank.height / 2 + (singleRow ? labelBand / 2 : 0);
      for (const item of rank.items) {
        item.rect.left = (reverse ? right - (x - left) - rank.across : x) + (rank.across - item.rect.width) / 2;
        item.rect.top = y;
        y += item.rect.height + rankGap;
      }
      x += rank.across + rank.space + extra;
    }
    const position = { vertical: false, nodes: nodes.map(node => placed.get(node.id)!) };
    groups.push({ nodeIds: group.nodeIds, position, bounds: { left, top, width: right - left, height } });
    top += height + gap;
  }
  return { vertical: false, nodes: [...placed.values()], groupPositions: groups, groupLabels: labels };
}

/** Keep each explicit independent graph in its own region. Cyclic regions
 * are ranked after SCC analysis, with a separately reserved band for returns. */
function* positionGraphCandidates(component: DiagramComponent, options: DiagramCompilerOptions,
  edges: DirectedEdge[]): Generator<SequencePosition> {
  // Source groups express a shared teaching category. Its members may include
  // several real disconnected flows. Partition those flows geometrically
  // inside the category; preserve the original group identity and heading.
  const connectedParts = graphComponents(component.nodes.map((node) => node.id), edges);
  const partitions = component.graphGroups?.length ? component.graphGroups
    : connectedParts.length > 1 ? connectedParts.map((nodeIds, index) => ({
      id: `${component.id}-component-${index}`, nodeIds, label: undefined,
    })) : undefined;
  if (partitions) {
    const preferredBands = component.horizontalAxis && compactGraphBands(component, options, edges);
    if (preferredBands) yield preferredBands;
    for (const stacked of component.graphGroups?.length ? [true, false] : [false, true]) {
      const groups: NonNullable<SequencePosition['groupPositions']> = [];
      const labels: NonNullable<SequencePosition['groupLabels']> = [];
      let failed = false;
      for (const [index, group] of partitions.entries()) {
        const count = partitions.length, gap = 16;
        const bounds: Rect = stacked
          ? { left: component.left, top: component.top + index * (component.height + gap) / count,
            width: component.width, height: (component.height - (count - 1) * gap) / count }
          : { left: component.left + index * (component.width + gap) / count, top: component.top,
            width: (component.width - (count - 1) * gap) / count, height: component.height };
        const caption = group.label ? 36 : 0;
        const child: DiagramComponent = { ...component, ...bounds, graphGroups: undefined,
          top: bounds.top + caption, height: bounds.height - caption,
          nodes: component.nodes.filter((node) => group.nodeIds.includes(node.id)) };
        // The group heading owns its full band. Routing and caption placement
        // must use the same reduced region as the child node layout.
        const childBounds = { left: child.left, top: child.top, width: child.width, height: child.height };
        const localEdges = edges.filter((edge) => group.nodeIds.includes(edge.from));
        let position: SequencePosition | undefined;
        try {
          for (const candidate of positionGraphCandidates(child, options, localEdges)) {
            try { renderDiagramPosition(child, options, localEdges, candidate, childBounds); position = candidate; break; }
            catch (error) { if (!isDiagramGeometryError(error)) throw error; }
          }
        } catch (error) { if (!isDiagramGeometryError(error)) throw error; }
        if (!position) { failed = true; break; }
        groups.push(...position.groupPositions ?? [{ nodeIds: group.nodeIds, position, bounds: childBounds }]);
        labels.push(...position.groupLabels ?? []);
        if (group.label) labels.push({ id: group.id, text: group.label,
          rect: { left: bounds.left, top: bounds.top, width: bounds.width, height: caption } });
      }
      if (!failed) yield { vertical: true, nodes: groups.flatMap((group) => group.position.nodes),
        groupPositions: groups, groupLabels: labels };
    }
    if (!component.horizontalAxis) {
      const bands = compactGraphBands(component, options, edges);
      if (bands) yield bands;
    }
    return;
  }
  const forward = edges.filter((edge) => !edge.feedback);
  const levels = branchLevels(component, forward, false);
  const feedback = edges.filter((edge) => edge.feedback);
  // A complete sequential backbone can share a caption band independently
  // of the card gaps, with or without returns. Rank spacing alone charges
  // each full caption width between cards and rejects readable short rows.
  // This changes geometry only; graph rendering retains every real edge.
  if (forward.length === component.nodes.length - 1
    && levels.length === component.nodes.length && levels.every((level) => level.length === 1)) {
    const ordered = { ...component, nodes: levels.map((level) => component.nodes.find((node) => node.id === level[0])!) };
    const backboneProfiles = new Set<string>();
    const profiles = [undefined, 32, 30].flatMap((channelGap) => [84, 72, 68].map((captionWidth) => ({ channelGap, captionWidth })));
    if (options.allowWiderGraphCaptions) {
      // Long labels can fit above a compact row without widening every gap.
      // Limit the extra profile and validate every caption and return route.
      const widest = Math.max(0, ...forward.map(({ label }) => label ? edgeLabelWidth(label, options) : 0));
      if (widest > 84) for (const channelGap of [32, 30]) profiles.push({ channelGap, captionWidth: Math.min(128, widest) });
    }
    if (component.orientation !== 'vertical') for (const { channelGap, captionWidth } of profiles) for (const nodeLimit of channelGap ? [260, 220, 180, 140] : [260]) {
      try {
        const margin = 12, sizes = ordered.nodes.map((node) => {
          const size = nodeSize({ ...ordered, nodes: [node] }, options,
            nodeLimit, nodeLimit, false, 6, NODE_PADDING_X, true);
          // The measured two-line content owns its card width. A fixed 140px
          // cap fits short state labels but rejects ordinary long statements;
          // a uniform 260px card wastes the different nodes' available space.
          return channelGap ? { ...size, width: Math.max(NODE_MIN_WIDTH,
            ...size.lines.flat().map((line) => measure(line, options.nodeFontSize ?? NODE_FONT_SIZE,
              options, 700) + NODE_PADDING_X * 2)) } : size;
        });
        const profile = JSON.stringify([channelGap, captionWidth, sizes]);
        if (backboneProfiles.has(profile)) continue;
        backboneProfiles.add(profile);
        const captions = forward.map((edge) => edge.label ? Math.min(captionWidth, edgeLabelWidth(edge.label, options)) : 0);
        // Captions sit in a separate band above/below the backbone. Their
        // complete width need not also be charged as empty space between
        // cards. The ordinary wide gaps remain the first choice; this compact
        // profile keeps native font sizes and measured two-line cards while
        // strict connector/label checks verify the shared caption channels.
        const gaps = captions.map((width) => channelGap ?? Math.max(24, width + 12));
        const width = sizes.reduce((total, size) => total + size.width, 0) + gaps.reduce((total, gap) => total + gap, 0);
        const nodeHeight = Math.max(...sizes.map((size) => size.height));
        const captionHeight = Math.max(edgeLabelHeight(options), ...forward.filter((edge) => edge.label).map((edge) =>
          wrapLabel(edge.label!, captionWidth - 20, { ...options, nodeFontSize: diagramFontSize(EDGE_FONT_SIZE, options) }, 500).length * diagramFontSize(EDGE_FONT_SIZE, options) * 1.2 + 20));
        if (width + margin * 2 > component.width || nodeHeight + captionHeight + (feedback.length ? 96 : 36) > component.height) continue;
        let left = component.left + (component.width - width) / 2;
        const top = component.top + margin + captionHeight + LABEL_CONNECTOR_CLEARANCE + CONNECTOR_WIDTH / 2;
        const nodes = ordered.nodes.map((node, index) => {
          const size = sizes[index]!, rect = { left, top: top + (nodeHeight - size.height) / 2, width: size.width, height: size.height };
          left += size.width + (gaps[index] ?? 0);
          return { ...node, rect, lines: size.lines[0]! };
        });
        yield { vertical: false, nodes, edgeLabelMaximumWidth: captionWidth, graphFeedbackSide: 1 };
      } catch (error) { if (!isDiagramGeometryError(error)) throw error; }
    }
    try { yield* positionNativeSequenceCandidates(ordered, options, edges); }
    catch (error) { if (!isDiagramGeometryError(error)) throw error; }
  }
  for (const measuredRankSpacing of [false, true]) for (const compactReturns of [false, true]) for (const vertical of component.orientation ? [component.orientation === 'vertical'] : [true, false]) {
    const labelExtent = Math.max(0, ...feedback.map((edge) => edge.label
      ? vertical ? edgeLabelWidth(edge.label, options) : edgeLabelHeight(options) : 0));
    // Established outside-band layouts stay first. Compact forks can have
    // ample real return/label space beside their sparse ranks even when two
    // symmetric caption bands would leave no room for the nodes. Try that
    // bounded alternative and let strict routing/intersection checks decide.
    const reserve = feedback.length && !compactReturns ? Math.max(48, labelExtent + 20) + (feedback.length - 1) * 18 : 0;
    const frame: DiagramComponent = { ...component, orientation: vertical ? 'vertical' : 'horizontal',
      left: component.left + (vertical ? reserve : 0), top: component.top + (vertical ? 0 : reserve),
      width: component.width - (vertical ? reserve * 2 : 0),
      height: component.height - (vertical ? 0 : reserve * 2) };
    if (frame.width <= 0 || frame.height <= 0) continue;
    try {
      for (const position of positionNativeBranchCandidates(frame, options, forward, levels, measuredRankSpacing)) {
        yield { ...position, graphLaneReserve: reserve };
      }
    } catch (error) { if (!isDiagramGeometryError(error)) throw error; }
  }
}

function routeGraphEdge(component: DiagramComponent, position: SequencePosition, edges: DirectedEdge[],
  edge: DirectedEdge, from: PositionedNode, to: PositionedNode, options: DiagramCompilerOptions): {
  start: Point; end: Point; controls?: [Point, Point]; labelAt: Point; alternateLabelPoints?: Point[];
} {
  if (!edge.feedback) return routeBranchEdge(component, position, from, to);
  const laneIndex = edges.filter((candidate) => candidate.feedback).findIndex((candidate) => candidate.from === edge.from && candidate.to === edge.to);
  const bounds: Rect = component;
  const obstacles = position.nodes.filter((node) => node.id !== from.id && node.id !== to.id);
  // Prefer the nearest outside band; try the other side if a sibling occupies
  // an endpoint's escape route. Each return retains its own distinct lane.
  const origin = position.vertical ? center(from.rect).x : center(from.rect).y;
  const middle = position.vertical ? component.left + component.width / 2 : component.top + component.height / 2;
  const baseSide = position.graphFeedbackSide ?? (origin < middle ? -1 : 1);
  const siblings = edges.filter((candidate) => candidate.feedback && candidate.from === edge.from)
    .sort((first, second) => {
      const source = center(from.rect);
      const target = (candidate: DirectedEdge) => center(position.nodes.find((node) => node.id === candidate.to)!.rect);
      const a = target(first), b = target(second);
      return Math.hypot(b.x - source.x, b.y - source.y) - Math.hypot(a.x - source.x, a.y - source.y)
        || first.to.localeCompare(second.to);
    });
  const siblingIndex = siblings.findIndex((candidate) => candidate.to === edge.to);
  // Returns from one node cannot share a departure port and almost identical
  // cubic envelopes: a short bow then cuts through the longer one. Separate
  // alternating bands and nest any further returns from the outside inward.
  const preferred = siblings.length > 1 && siblingIndex % 2 ? -baseSide : baseSide;
  for (const side of [preferred, -preferred]) {
    const sideSiblings = siblings.filter((_candidate, index) => (index % 2 ? -baseSide : baseSide) === side);
    const ownRank = sideSiblings.findIndex((candidate) => candidate.to === edge.to);
    const rank = ownRank < 0 ? sideSiblings.length : ownRank;
    const sourceAlong = position.vertical ? center(from.rect).y : center(from.rect).x;
    const targetAlong = position.vertical ? center(to.rect).y : center(to.rect).x;
    const slot = (rank + 1) / (sideSiblings.length + (ownRank < 0 ? 2 : 1));
    const preferredPort = siblings.length > 1 ? targetAlong < sourceAlong ? 1 - slot : slot : 0.5;
    for (const port of [...new Set([preferredPort, 0.5, 0.25, 0.75])]) {
      let lane = position.vertical
        ? component.left + (side < 0 ? 12 + laneIndex * 18 : component.width - 12 - laneIndex * 18)
        : component.top + (side < 0 ? 12 + laneIndex * 18 : component.height - 12 - laneIndex * 18);
      if (position.inlineCaptionWidth) {
        const low = position.vertical ? component.left : component.top;
        const extent = position.vertical ? component.width : component.height;
        const midpoint = low + (side < 0 ? position.inlineCaptionWidth / 2 + 4 : extent - position.inlineCaptionWidth / 2 - 4);
        const fromCross = position.vertical ? from.rect.left + (side < 0 ? 0 : from.rect.width)
          : from.rect.top + (side < 0 ? 0 : from.rect.height);
        const toCross = position.vertical ? to.rect.left + (side < 0 ? 0 : to.rect.width)
          : to.rect.top + (side < 0 ? 0 : to.rect.height);
        lane = (midpoint - (fromCross + toCross) / 8) * 4 / 3;
      }
      if (siblings.length > 1) {
        const extent = position.vertical
          ? side < 0 ? Math.min(...position.nodes.map((node) => node.rect.left)) : Math.max(...position.nodes.map((node) => node.rect.left + node.rect.width))
          : side < 0 ? Math.min(...position.nodes.map((node) => node.rect.top)) : Math.max(...position.nodes.map((node) => node.rect.top + node.rect.height));
        const outside = position.vertical ? component.left + (side < 0 ? 12 : component.width - 12)
          : component.top + (side < 0 ? 12 : component.height - 12);
        lane = extent + (outside - extent) / 4 ** rank;
      }
      // A side lane must be outside both endpoint envelopes. A centred narrow
      // column may leave less than 12px on one side; the old fixed inset then
      // put its control point inside a card and projected the port through it.
      const endpointExtent = position.vertical
        ? side < 0 ? Math.min(from.rect.left, to.rect.left) : Math.max(from.rect.left + from.rect.width, to.rect.left + to.rect.width)
        : side < 0 ? Math.min(from.rect.top, to.rect.top) : Math.max(from.rect.top + from.rect.height, to.rect.top + to.rect.height);
      if ((lane - endpointExtent) * side < NODE_CONNECTOR_CLEARANCE + ARROW_MARKER_RADIUS
        + minimumVisibleShaft(CONNECTOR_WIDTH)) continue;
      const self = from.id === to.id;
      const start: Point = position.vertical
        ? { x: from.rect.left + (side < 0 ? 0 : from.rect.width), y: from.rect.top + from.rect.height * (self ? 0.75 : port) }
        : { x: from.rect.left + from.rect.width * (self ? 0.75 : port), y: from.rect.top + (side < 0 ? 0 : from.rect.height) };
      const end: Point = position.vertical
        ? { x: to.rect.left + (side < 0 ? 0 : to.rect.width), y: to.rect.top + to.rect.height * (self ? 0.25 : port) }
        : { x: to.rect.left + to.rect.width * (self ? 0.25 : port), y: to.rect.top + (side < 0 ? 0 : to.rect.height) };
      const controls: [Point, Point] = position.vertical
        ? [{ x: lane, y: start.y }, { x: lane, y: end.y }]
        : [{ x: start.x, y: lane }, { x: end.x, y: lane }];
      if (obstacles.some((node) => edgeIntersectsRect(start, end, controls, node.rect))) continue;
      const offset = edge.label ? position.vertical ? edgeLabelWidth(edge.label, options) / 2 + 6 : edgeLabelHeight(options) / 2 + 6 : 0;
      const alternateLabelPoints = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8].flatMap((t) => {
        const point = curvePoint(start, end, controls, t);
        return [point, ...[-1, 1].map((sign) => ({ x: point.x + (position.vertical ? offset * sign : 0),
          y: point.y + (position.vertical ? 0 : offset * sign) }))];
      }).filter((point) => within({ left: point.x, top: point.y, width: 0, height: 0 }, bounds));
      return { start, end, controls, labelAt: curvePoint(start, end, controls, 0.5), alternateLabelPoints };
    }
  }
  fail('a graph edge crosses an unrelated node; enlarge the diagram container');
}

function segmentRectInterval(start: Point, end: Point, rect: Rect, clearance = 4): [number, number] | null {
  let low = 0;
  let high = 1;
  for (const [origin, destination, minimum, maximum] of [
    [start.x, end.x, rect.left - clearance, rect.left + rect.width + clearance],
    [start.y, end.y, rect.top - clearance, rect.top + rect.height + clearance],
  ]) {
    const delta = destination! - origin!;
    if (Math.abs(delta) < 0.0001) {
      if (origin! < minimum! || origin! > maximum!) return null;
    } else {
      const first = (minimum! - origin!) / delta;
      const last = (maximum! - origin!) / delta;
      low = Math.max(low, Math.min(first, last));
      high = Math.min(high, Math.max(first, last));
      if (low > high) return null;
    }
  }
  return high >= 0 && low <= 1 ? [Math.max(0, low), Math.min(1, high)] : null;
}

function segmentIntersectsRect(start: Point, end: Point, rect: Rect, clearance = 4): boolean {
  return segmentRectInterval(start, end, rect, clearance) !== null;
}

function curvePoint(start: Point, end: Point, controls: [Point, Point], t: number): Point {
  const reverse = 1 - t;
  return { x: reverse ** 3 * start.x + 3 * reverse ** 2 * t * controls[0].x
    + 3 * reverse * t ** 2 * controls[1].x + t ** 3 * end.x,
  y: reverse ** 3 * start.y + 3 * reverse ** 2 * t * controls[0].y
    + 3 * reverse * t ** 2 * controls[1].y + t ** 3 * end.y };
}

function feedbackRoutesCross(first: { start: Point; end: Point; controls?: [Point, Point] },
  second: { start: Point; end: Point; controls?: [Point, Point] }): boolean {
  const points = (route: typeof first) => Array.from({ length: route.controls ? 65 : 2 }, (_, index) => {
    const t = index / (route.controls ? 64 : 1);
    return route.controls ? curvePoint(route.start, route.end, route.controls, t)
      : { x: route.start.x + (route.end.x - route.start.x) * t, y: route.start.y + (route.end.y - route.start.y) * t };
  });
  const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const a = points(first), b = points(second);
  return a.slice(1).some((end, index) => b.slice(1).some((otherEnd, otherIndex) =>
    cross(a[index]!, end, b[otherIndex]!) * cross(a[index]!, end, otherEnd) < -0.000001
      && cross(b[otherIndex]!, otherEnd, a[index]!) * cross(b[otherIndex]!, otherEnd, end) < -0.000001));
}

function edgeIntersectsRect(start: Point, end: Point, controls: [Point, Point] | undefined, rect: Rect, clearance = 4): boolean {
  let previous = start;
  for (let step = 1; step <= (controls ? 64 : 1); step += 1) {
    const next = controls ? curvePoint(start, end, controls, step / 64) : end;
    if (segmentIntersectsRect(previous, next, rect, clearance)) return true;
    previous = next;
  }
  return false;
}

/** Measure the opaque text box against actual shaft length, not the arrow's
 * bounding-box area. Curves use the same finite route as collision checks.
 * Keep at least 20% visible and a distinct final shaft before the arrowhead. */
function inlineLabelFits(route: { start: Point; end: Point; controls?: [Point, Point] }, box: Rect,
  strokeWidth = CONNECTOR_WIDTH): boolean {
  let length = 0, hidden = 0, firstHiddenStart = Infinity, lastHiddenEnd = 0, previous = route.start;
  const steps = route.controls ? 64 : 1;
  for (let step = 1; step <= steps; step++) {
    const next = route.controls ? curvePoint(route.start, route.end, route.controls, step / steps) : route.end;
    const segmentLength = Math.hypot(next.x - previous.x, next.y - previous.y);
    const interval = segmentRectInterval(previous, next, box, strokeWidth / 2);
    if (interval) {
      hidden += segmentLength * (interval[1] - interval[0]);
      firstHiddenStart = Math.min(firstHiddenStart, length + segmentLength * interval[0]);
      lastHiddenEnd = length + segmentLength * interval[1];
    }
    length += segmentLength; previous = next;
  }
  return hidden > 0 && length > 0 && (length - hidden) / length >= 0.2 - 0.000001
    && firstHiddenStart >= minimumVisibleShaft(strokeWidth)
    && length - lastHiddenEnd >= minimumVisibleShaft(strokeWidth);
}

/** The geometric half-length point, including unequal cubic end tangents. */
function connectorMidpoint(route: { start: Point; end: Point; controls?: [Point, Point] }): Point {
  if (!route.controls) return { x: (route.start.x + route.end.x) / 2, y: (route.start.y + route.end.y) / 2 };
  const points = Array.from({ length: 65 }, (_, step) => curvePoint(route.start, route.end, route.controls!, step / 64));
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y));
  let remaining = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [index, length] of lengths.entries()) {
    if (remaining <= length) {
      const a = points[index]!, b = points[index + 1]!, t = length ? remaining / length : 0;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= length;
  }
  return route.end;
}

/** Keep label boxes beside a route, including its own line and marker. The
 * projected half-extents prevent a diagonal from clipping a label corner. */
function connectorLabelPoints(start: Point, end: Point, controls: [Point, Point] | undefined,
  width: number, height: number): Point[] {
  return [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9, 0.05, 0.95].flatMap((t) => {
    const point = controls ? curvePoint(start, end, controls, t)
      : { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
    const before = controls ? curvePoint(start, end, controls, Math.max(0, t - 0.01)) : start;
    const after = controls ? curvePoint(start, end, controls, Math.min(1, t + 0.01)) : end;
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const normal = { x: -(after.y - before.y) / length, y: (after.x - before.x) / length };
    const offset = Math.abs(normal.x) * width / 2 + Math.abs(normal.y) * height / 2
      + LABEL_CONNECTOR_CLEARANCE + ARROW_MARKER_RADIUS + 0.25;
    const beside = [1, 1.25, 1.5, 1.75, 2].flatMap((factor) => [-1, 1].flatMap((side) => [
      { x: point.x + (width / 2 + LABEL_CONNECTOR_CLEARANCE + ARROW_MARKER_RADIUS + 0.25) * side * factor, y: point.y },
      { x: point.x, y: point.y + (height / 2 + LABEL_CONNECTOR_CLEARANCE + ARROW_MARKER_RADIUS + 0.25) * side * factor },
    ]));
    return [...beside, ...[1, 1.5, 2, 2.5, 3].flatMap((factor) => [-1, 1].map((side) => ({
      x: point.x + normal.x * offset * side * factor, y: point.y + normal.y * offset * side * factor,
    })))];
  });
}

/** Rank actual label rectangles against their own route after boundary
 * clamping. Prefer a nearby route projection around its middle, not the first
 * globally clear point on another branch's side of the diagram. */
function connectorLabelRanker(route: { start: Point; end: Point; controls?: [Point, Point] }): (rect: Rect) => number {
  const rectDistance = (point: Point, rect: Rect) => Math.hypot(
    Math.max(rect.left - point.x, 0, point.x - rect.left - rect.width),
    Math.max(rect.top - point.y, 0, point.y - rect.top - rect.height));
  if (!route.controls) {
    const dx = route.end.x - route.start.x, dy = route.end.y - route.start.y;
    const squaredLength = dx * dx + dy * dy, length = Math.sqrt(squaredLength);
    const project = (point: Point) => Math.max(0, Math.min(1,
      ((point.x - route.start.x) * dx + (point.y - route.start.y) * dy) / (squaredLength || 1)));
    const at = (t: number) => ({ x: route.start.x + dx * t, y: route.start.y + dy * t });
    return (rect) => {
      const middle = center(rect), projection = project(middle), closest = at(projection);
      const corners = [rect.left, rect.left + rect.width].flatMap((x) => [rect.top, rect.top + rect.height].map((y) => ({ x, y })));
      const distance = segmentIntersectsRect(route.start, route.end, rect, 0) ? 0
        : Math.min(rectDistance(route.start, rect), rectDistance(route.end, rect), ...corners.map((corner) => {
          const point = at(project(corner)); return Math.hypot(corner.x - point.x, corner.y - point.y);
        }));
      return distance + Math.abs(projection - 0.5) * Math.min(length, 160) / 10
        + Math.hypot(middle.x - closest.x, middle.y - closest.y) / 1000;
    };
  }
  // Ranking needs a shared finite approximation; strict intersection checks
  // below still use the complete route and the unchanged clearance rule.
  const points = Array.from({ length: 33 }, (_, step) => curvePoint(route.start, route.end, route.controls!, step / 32));
  const length = points.slice(1).reduce((sum, point, index) => sum
    + Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y), 0);
  return (rect) => {
    let distance = Infinity, centerDistance = Infinity, projection = 0.5;
    const middle = center(rect);
    for (const [index, point] of points.entries()) {
      distance = Math.min(distance, rectDistance(point, rect));
      const toCenter = Math.hypot(point.x - middle.x, point.y - middle.y);
      if (toCenter < centerDistance) { centerDistance = toCenter; projection = index / 32; }
    }
    return distance + Math.abs(projection - 0.5) * Math.min(length, 160) / 10 + centerDistance / 1000;
  };
}

function routeBranchEdge(component: DiagramComponent, position: SequencePosition, from: PositionedNode, to: PositionedNode,
  sideChannel = false): {
  start: Point; end: Point; controls?: [Point, Point]; labelAt: Point;
} {
  const obstacles = position.nodes.filter((node) => node.id !== from.id && node.id !== to.id);
  const clear = (start: Point, end: Point, controls?: [Point, Point]): boolean => {
    let previous = start;
    for (let step = 1; step <= (controls ? 64 : 1); step += 1) {
      const next = controls ? curvePoint(start, end, controls, step / 64) : end;
      if (obstacles.some((node) => segmentIntersectsRect(previous, next, node.rect))) return false;
      previous = next;
    }
    return true;
  };
  const start = boundaryPoint(from.rect, center(to.rect));
  const end = boundaryPoint(to.rect, center(from.rect));
  if (!sideChannel && clear(start, end)) return { start, end, labelAt: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } };
  // An edge may skip a level in a valid DAG. Route it outside the intervening
  // nodes instead of hiding it or synthesizing a chain through those nodes.
  for (const side of [-1, 1]) {
    let lane = position.vertical
      ? component.left + (side < 0 ? 8 : component.width - 8)
      : component.top + (side < 0 ? 8 : component.height - 8);
    if (position.inlineCaptionWidth) {
      const low = position.vertical ? component.left : component.top;
      const extent = position.vertical ? component.width : component.height;
      const midpoint = low + (side < 0 ? position.inlineCaptionWidth / 2 + 4 : extent - position.inlineCaptionWidth / 2 - 4);
      const fromCross = position.vertical ? from.rect.left + (side < 0 ? 0 : from.rect.width)
        : from.rect.top + (side < 0 ? 0 : from.rect.height);
      const toCross = position.vertical ? to.rect.left + (side < 0 ? 0 : to.rect.width)
        : to.rect.top + (side < 0 ? 0 : to.rect.height);
      lane = (midpoint - (fromCross + toCross) / 8) * 4 / 3;
    }
    const controls: [Point, Point] = position.vertical
      ? [{ x: lane, y: center(from.rect).y }, { x: lane, y: center(to.rect).y }]
      : [{ x: center(from.rect).x, y: lane }, { x: center(to.rect).x, y: lane }];
    const routedStart = boundaryPoint(from.rect, controls[0]);
    const routedEnd = boundaryPoint(to.rect, controls[1]);
    if (clear(routedStart, routedEnd, controls)) return { start: routedStart, end: routedEnd, controls,
      labelAt: curvePoint(routedStart, routedEnd, controls, 0.5) };
  }
  fail('a branch edge crosses an unrelated node; enlarge the diagram container');
}

function edgeLabel(id: string, label: string, at: Point, bounds: Rect, component: DiagramComponent, options: DiagramCompilerOptions,
  maximumWidth?: number): PPTTextElement {
  const availableWidth = 2 * Math.min(at.x - bounds.left, bounds.left + bounds.width - at.x);
  const width = Math.min(availableWidth, maximumWidth ?? Infinity, edgeLabelWidth(label, options));
  const lines = maximumWidth === undefined ? [label] : wrapLabel(label, width - 20, { ...options, nodeFontSize: diagramFontSize(EDGE_FONT_SIZE, options) }, 500);
  if (lines.some((line) => measure(line, diagramFontSize(EDGE_FONT_SIZE, options), options, 500) > width - 20)) fail(`edge label ${JSON.stringify(label)} is too long`);
  const height = Math.max(edgeLabelHeight(options), lines.length * diagramFontSize(EDGE_FONT_SIZE, options) * 1.2 + 20);
  const rect = { left: at.x - width / 2, top: at.y - height / 2, width, height };
  if (!within(rect, bounds)) fail('edge label exceeds the diagram container');
  return makeText(id, lines.join('\n'), rect, diagramFontSize(EDGE_FONT_SIZE, options), component.textColor ?? '#30343A', options.fontName ?? 'Noto Sans SC', { fill: '#FFFFFF' });
}

function outsideAnnotation(component: DiagramComponent, options: DiagramCompilerOptions): PPTTextElement {
  if (typeof component.annotation !== 'string' || !component.annotation.trim()) fail('annotation must be a nonempty string');
  const width = component.width;
  const wrapped: string[] = [];
  for (const paragraph of component.annotation.trim().split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line && measure(line + char, diagramFontSize(ANNOTATION_FONT_SIZE, options), options, 700) > width - 20) {
        wrapped.push(line);
        line = '';
      }
      line += char;
    }
    if (line) wrapped.push(line);
  }
  if (!wrapped.length) fail('annotation must contain visible text');
  if ([...wrapped.at(-1)!].length === 1 && wrapped.length > 1) {
    const previous = [...wrapped[wrapped.length - 2]!];
    if (previous.length > 2) {
      wrapped[wrapped.length - 1] = previous.pop()! + wrapped.at(-1)!;
      wrapped[wrapped.length - 2] = previous.join('');
    }
  }
  return makeText(`${component.id}-annotation`, wrapped.join('\n'), {
    left: component.left, top: component.top, width, height: wrapped.length * 23 + 20,
  }, diagramFontSize(ANNOTATION_FONT_SIZE, options), component.textColor ?? '#30343A', options.fontName ?? 'Noto Sans SC', { weight: 700 });
}

/** A steps circle already carries this exact list ordinal. Keep canonical
 * labels intact and remove only the redundant prefix from the visual label. */
function stepDisplayLabel(label: string, index: number): string {
  const match = new RegExp(`^${index + 1}(?:[ \\t]+|[.．、)）][ \\t]*)([^\\s0-9][\\s\\S]*)$`, 'u').exec(label);
  return match?.[1] ?? label;
}

/** Compile one first-pass diagram into editable DSL shapes, text, and directed lines. */
/** Domain endpoints and their one explicit straight direction. Ordinary
 * relationship cards never opt into this drawing by labels or proximity. */
function compileDirectedSegment(component: DiagramComponent, options: DiagramCompilerOptions, edges: DirectedEdge[]): PPTElement[] {
  if (!fitsDirectedSegment(component, edges)) {
    throw new DiagramGeometryError('directed-segment requires two explicit point/surface endpoint objects and their one real edge');
  }
  const edge = edges[0]!;
  if (component.graphGroups?.length) {
    const group = component.graphGroups[0]!;
    if (component.graphGroups.length !== 1 || group.nodeIds.length !== 2
      || new Set(group.nodeIds).size !== 2 || component.nodes.some((node) => !group.nodeIds.includes(node.id))) {
      throw new DiagramGeometryError('directed-segment supports one semantic group owning its same two endpoint objects');
    }
    // A semantic owner may name the complete physical drawing. Give that
    // exact heading measured space; membership never adds nodes or arrows.
    const { graphGroups: _groups, ...body } = component;
    if (!group.label) return compileDirectedSegment(body, options, edges);
    const margin = 12, fontSize = diagramFontSize(ANNOTATION_FONT_SIZE, options), gap = 8;
    const width = component.width - margin * 2;
    if (width <= 20) throw new DiagramGeometryError('directed-segment semantic group title does not fit its measured region');
    const lines = wrapLabel(group.label, width - 20, { ...options, nodeFontSize: fontSize }, 700);
    const height = Math.ceil(lines.length * fontSize * 1.2 + 20);
    const reserve = margin + height + gap;
    if (reserve >= component.height) {
      throw new DiagramGeometryError('directed-segment semantic group title does not fit its measured region');
    }
    const heading = makeText(`${component.id}-group-${group.id}`, lines.join('\n'), {
      left: component.left + margin, top: component.top + margin, width, height,
    }, fontSize, component.textColor ?? '#1E3A8A', options.fontName ?? 'Noto Sans SC', { weight: 700 });
    return [heading, ...compileDirectedSegment({ ...body, top: component.top + reserve,
      height: component.height - reserve }, options, edges)];
  }
  const first = component.nodes.find((node) => node.id === edge.from)!, last = component.nodes.find((node) => node.id === edge.to)!;
  const vertical = component.orientation === 'vertical', size = options.nodeFontSize ?? NODE_FONT_SIZE, margin = 12;
  const font = options.fontName ?? 'Noto Sans SC', color = component.accentColor ?? '#1E40AF';
  const extent = vertical ? component.height : component.width;
  const labelLimit = Math.min(240, vertical ? component.width / 2 - 44 : (component.width - margin * 2) / 2 - 16);
  const label = (text: string, fontSize: number, weight: 400 | 700, limit = labelLimit) => {
    const lines = wrapLabel(text, limit - 20, { ...options, nodeFontSize: fontSize }, weight);
    return { text: lines.join('\n'), width: Math.ceil(Math.max(...lines.map((line) => measure(line, fontSize, options, weight))) + 20),
      height: Math.ceil(lines.length * fontSize * 1.2 + 20) };
  };
  const firstLabel = label(first.label, size, 700), lastLabel = label(last.label, size, 700);
  const relation = edge.label ? label(edge.label, diagramFontSize(EDGE_FONT_SIZE, options), 400,
    vertical ? component.width / 2 - 24 : component.width - firstLabel.width / 2 - lastLabel.width / 2 - margin * 2 - 20) : undefined;
  const point = 8, surface = 48, stroke = 2;
  const physical = (node: typeof first, x: number, y: number): PPTShapeElement => {
    const width = node.mark === 'point' ? point : vertical ? surface : 3;
    const height = node.mark === 'point' ? point : vertical ? 3 : surface;
    return { id: `${component.id}-node-${node.id}`, type: 'shape', left: x - width / 2, top: y - height / 2,
      width, height, rotate: 0, viewBox: [width, height], fixedRatio: false, fill: color,
      path: node.mark === 'point' ? 'M4 0A4 4 0 1 0 4 8A4 4 0 1 0 4 0Z' : `M0 0H${width}V${height}H0Z`,
      outline: { color, width: stroke, style: 'solid' } };
  };
  const before = vertical ? firstLabel.height / 2 : firstLabel.width / 2;
  const after = vertical ? lastLabel.height / 2 : lastLabel.width / 2;
  const startAlong = margin + Math.max(surface / 2, before), endAlong = extent - margin - Math.max(surface / 2, after);
  const cross = vertical ? (relation?.width ?? 0) + (relation ? LABEL_CONNECTOR_CLEARANCE : 0) + surface / 2 + margin
    : (relation?.height ?? 0) + (relation ? LABEL_CONNECTOR_CLEARANCE : 0) + surface / 2 + margin;
  const requiredCross = cross + surface / 2 + 8 + (vertical ? Math.max(firstLabel.width, lastLabel.width) : Math.max(firstLabel.height, lastLabel.height)) + margin;
  if (requiredCross > (vertical ? component.width : component.height)) {
    throw new DiagramGeometryError('directed-segment endpoints and complete labels do not fit their measured region');
  }
  const origin = physical(first, component.left + (vertical ? cross : startAlong), component.top + (vertical ? startAlong : cross));
  const target = physical(last, component.left + (vertical ? cross : endAlong), component.top + (vertical ? endAlong : cross));
  const start: Point = vertical ? { x: origin.left + origin.width / 2, y: origin.top + origin.height + stroke / 2 + 6 }
    : { x: origin.left + origin.width + stroke / 2 + 6, y: origin.top + origin.height / 2 };
  const end: Point = vertical ? { x: target.left + target.width / 2, y: target.top - stroke / 2 - 6 - ARROW_MARKER_RADIUS }
    : { x: target.left - stroke / 2 - 6 - ARROW_MARKER_RADIUS, y: target.top + target.height / 2 };
  if ((vertical ? end.y - start.y : end.x - start.x) - ARROW_MARKER_RADIUS < minimumVisibleShaft(CONNECTOR_WIDTH)) {
    throw new DiagramGeometryError('directed-segment has no complete visible shaft with the actual marker and endpoint clearance');
  }
  const texts = [[first, firstLabel, origin], [last, lastLabel, target]].map(([node, text, box]) => {
    const n = node as typeof first, t = text as typeof firstLabel, b = box as PPTShapeElement;
    return makeText(`${component.id}-node-label-${n.id}`, t.text, vertical
      ? { left: component.left + cross + surface / 2 + 8, top: b.top + b.height / 2 - t.height / 2, width: t.width, height: t.height }
      : { left: b.left + b.width / 2 - t.width / 2, top: component.top + cross + surface / 2 + 8, width: t.width, height: t.height },
    size, component.textColor ?? '#1E3A8A', font, { weight: 700 });
  });
  const elements: PPTElement[] = [origin, target, ...texts, makeLine(`${component.id}-edge-0`, start, end, color)];
  if (relation) {
    const labelOffset = LABEL_CONNECTOR_CLEARANCE + CONNECTOR_WIDTH / 2;
    const outside = vertical ? { left: component.left + cross - labelOffset - relation.width,
      top: (start.y + end.y - relation.height) / 2, width: relation.width, height: relation.height }
      : { left: (start.x + end.x - relation.width) / 2, top: component.top + cross - labelOffset - relation.height,
        width: relation.width, height: relation.height };
    const middle = { left: (start.x + end.x - relation.width) / 2,
      top: (start.y + end.y - relation.height) / 2, width: relation.width, height: relation.height };
    const box = inlineLabelFits({ start, end }, middle)
      && ![origin, target, ...texts].some((node) => overlap(middle, node, LABEL_NODE_PAINT_CLEARANCE + stroke / 2))
      ? middle : outside;
    if ([origin, target, ...texts].some((node) => overlap(box, node, LABEL_NODE_PAINT_CLEARANCE + stroke / 2))) {
      throw new DiagramGeometryError('directed-segment relation label overlaps an endpoint or its label');
    }
    elements.push(makeText(`${component.id}-edge-label-0`, relation.text, box, diagramFontSize(EDGE_FONT_SIZE, options), component.textColor ?? '#334155', font,
      { weight: 400, fill: '#FFFFFF' }));
  }
  const bounds = { left: component.left, top: component.top, width: component.width, height: component.height };
  if (elements.some((element) => element.type !== 'line' && !within(element, bounds))) {
    throw new DiagramGeometryError('directed-segment complete labels exceed their measured region');
  }
  return elements;
}

export function compileDiagramComponent(component: DiagramComponent, options: DiagramCompilerOptions = {}): PPTElement[] {
  if (options.minimumDiagramFontSize !== undefined) {
    if (!finitePositive(options.minimumDiagramFontSize)) throw new Error('Minimum diagram font size must be finite and positive');
    options = { ...options, nodeFontSize: diagramFontSize(options.nodeFontSize ?? NODE_FONT_SIZE, options) };
  }
  component = normalizeDiagramEdgeEndpoints(component);
  if (!isDiagramComponent(component) || typeof component.id !== 'string' || !component.id.trim()) fail('type must be diagram and id must be nonempty');
  validateDiagramPlan(component);
  if (component.orientation !== undefined && component.orientation !== 'horizontal' && component.orientation !== 'vertical') fail('orientation must be horizontal or vertical');
  if (component.presentation !== undefined && component.presentation !== 'cards' && component.presentation !== 'steps') fail('presentation must be cards or steps');
  if (component.presentation === 'steps' && (component.topology !== 'sequence' || component.sequenceGroups?.length)) fail('steps presentation needs one real ordered sequence');
  if (![component.left, component.top].every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    || !finitePositive(component.width) || !finitePositive(component.height)) fail('container coordinates must be finite and positive');
  const bounds: Rect = { left: component.left, top: component.top, width: component.width, height: component.height };
  if (!within(bounds, { left: 50, top: 50, width: (options.canvasWidth ?? 1000) - 100, height: (options.canvasHeight ?? 562.5) - 100 })) fail('diagram container lies outside the safe slide area');
  if (component.annotation !== undefined) {
    const annotation = outsideAnnotation(component, options);
    const reserve = annotation.height + 12;
    if (reserve >= component.height) fail('graph nodes do not fit below the complete measured annotation');
    const diagram = compileDiagramComponent({ ...component, annotation: undefined,
      top: component.top + reserve, height: component.height - reserve }, options);
    return [...diagram, annotation];
  }
  const edges = parseEdges(component);
  if (component.rendering === 'directed-segment') return compileDirectedSegment(component, options, edges);
  const sequenceGroups = resolveDiagramSequenceGroups(component);
  if (component.presentation === 'steps' && (sequenceGroups || edges.some((edge) => edge.feedback))) fail('steps presentation needs one real ordered sequence');
  if (component.presentation === 'steps') component = { ...component,
    nodes: component.nodes.map((node, index) => ({ ...node, label: stepDisplayLabel(node.label, index) })) };
  const positions = component.topology === 'graph' ? positionGraphCandidates(component, options, edges)
    : component.topology === 'cycle'
    ? positionCycleCandidates(component, options, edges)
    : component.topology === 'branch'
    ? positionNativeBranchCandidates(component, options, edges)
    : component.topology === 'sequence' && !sequenceGroups && options.preserveNativeComposition
    ? positionNativeSequenceCandidates(component, options, edges)
    : [sequenceGroups ? positionParallelSequences(component, options, edges, sequenceGroups)
    : positionSequence(component, options, edges)];
  let lastError: Error | undefined;
  for (const position of positions) {
    try {
      return renderDiagramPosition(component, options, edges, position, bounds);
    } catch (error) {
      if ((component.topology !== 'cycle' && component.topology !== 'graph' && !options.preserveNativeComposition) || !isDiagramFitError(error)) throw error;
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  fail(`${component.topology} nodes and edge labels do not fit inside the container`);
}

function renderDiagramPosition(component: DiagramComponent, options: DiagramCompilerOptions,
  edges: DirectedEdge[], position: SequencePosition, bounds: Rect, requireInline = false): PPTElement[] {
  const byId = new Map(position.nodes.map((node) => [node.id, node]));
  const nodeStyle = component.presentation === 'steps'
    ? { ...component, orientation: position.vertical ? 'vertical' as const : 'horizontal' as const } : component;
  const nodeElements = position.nodes.map((node) => makeNode(node, nodeStyle, options.fontName ?? 'Noto Sans SC', options.nodeFontSize));
  const numberElements = component.presentation === 'steps'
    ? position.nodes.map((node, index) => makeStepNumber(node, index, nodeStyle, options.fontName ?? 'Noto Sans SC', diagramFontSize(16, options))) : [];
  // SVG node strokes paint outside their DSL rectangles. A nominal subpixel
  // gap can still let an opaque label erase the border, including at its own
  // source/target. Test the emitted shapes' paint envelopes and retain clear
  // space beyond them; steps' text bodies and number circles are both real.
  const nodePaintBounds = [...nodeElements, ...numberElements].map((node) => expandRect(node, Math.max(0, node.outline?.width ?? 0) / 2));
  const lines: PPTLineElement[] = [];
  const labels: PPTTextElement[] = [];
  const routes: Array<{ start: Point; end: Point; controls?: [Point, Point]; from: string; feedback: boolean }> = [];
  const pendingLabels: Array<{ text: string; edgeIndex: number; points: Point[]; bounds: Rect; maximumWidth?: number }> = [];
  const color = component.accentColor ?? '#D97706';

  for (const [index, edge] of edges.entries()) {
    const from = byId.get(edge.from)!;
    const to = byId.get(edge.to)!;
    const group = position.groupPositions?.find((item) => item.nodeIds.includes(edge.from));
    const edgePosition = group?.position ?? position;
    const edgeBounds = group?.bounds ?? bounds;
    let start: Point;
    let end: Point;
    let controls: [Point, Point] | undefined;
    let labelAt: Point;
    let alternateLabelPoints: Point[] = [];
    let maximumLabelWidth: number | undefined = !edge.feedback ? edgePosition.edgeLabelMaximumWidth : undefined;
    if (component.topology === 'graph') {
      const local = group ? { ...component, ...group.bounds } : component;
      ({ start, end, controls, labelAt, alternateLabelPoints = [] } = routeGraphEdge(local, edgePosition,
        group ? edges.filter((candidate) => group.nodeIds.includes(candidate.from)) : edges, edge, from, to, options));
    } else if (component.topology === 'branch') {
      ({ start, end, controls, labelAt } = routeBranchEdge(component, edgePosition, from, to));
    } else if (component.topology === 'cycle' && !edgePosition.cyclePerimeter) {
      const fromIndex = component.nodes.findIndex((node) => node.id === edge.from);
      const step = 2 * Math.PI / component.nodes.length;
      const angle = -Math.PI / 2 + fromIndex * step;
      const { middle, radiusX, radiusY } = edgePosition.cycleGeometry!;
      const atAngle = (value: number): Point => ({ x: middle.x + radiusX * Math.cos(value), y: middle.y + radiusY * Math.sin(value) });
      const outsideControl = (point: Point, node: Rect) => {
        const envelope = expandRect(node, minimumStraightConnectorGap(CONNECTOR_WIDTH));
        return within({ left: point.x, top: point.y, width: 0, height: 0 }, envelope)
          ? boundaryPoint(envelope, point) : point;
      };
      controls = [outsideControl(atAngle(angle + step / 3), from.rect),
        outsideControl(atAngle(angle + step * 2 / 3), to.rect)];
      start = boundaryPoint(from.rect, controls[0]);
      end = boundaryPoint(to.rect, controls[1]);
      const labelPoint = atAngle(angle + step / 2);
      const dx = labelPoint.x - middle.x;
      const dy = labelPoint.y - middle.y;
      const distance = Math.hypot(dx, dy) || 1;
      labelAt = { x: labelPoint.x + dx / distance * 22, y: labelPoint.y + dy / distance * 22 };
      // The interior of a shallow ring often has more label space than its
      // narrow outside rim. Try both sides of this edge without moving nodes.
      alternateLabelPoints = [22, 56, 96, 136, 176].map((inset) => ({
        x: labelPoint.x - dx / distance * inset, y: labelPoint.y - dy / distance * inset,
      }));
    } else if (edge.feedback) {
      const localNodes = new Set(edgePosition.nodes.map((node) => node.id));
      const feedbackLayout = sequenceFeedbackLayout(component, edges.filter((item) => localNodes.has(item.from)), options);
      if (feedbackLayout.feedback.length > 1) {
        const lane = feedbackLayout.feedback.findIndex((item) => item.from === edge.from && item.to === edge.to) + 1;
        if (edgePosition.vertical) {
          const right = Math.max(...edgePosition.nodes.map((node) => node.rect.left + node.rect.width));
          const side = right + feedbackLayout.verticalLane + (lane - 1) * (edgePosition.feedbackLaneGap ?? feedbackLayout.verticalLane);
          start = { x: from.rect.left + from.rect.width, y: center(from.rect).y };
          end = { x: to.rect.left + to.rect.width, y: center(to.rect).y };
          controls = [{ x: side, y: start.y }, { x: side, y: end.y }];
        } else {
          const bottom = Math.max(...edgePosition.nodes.map((node) => node.rect.top + node.rect.height)) + 64 * lane;
          start = { x: center(from.rect).x, y: from.rect.top + from.rect.height };
          end = { x: center(to.rect).x, y: to.rect.top + to.rect.height };
          controls = [{ x: start.x, y: bottom }, { x: end.x, y: bottom }];
        }
        labelAt = curvePoint(start, end, controls, 0.5);
        const labelOffset = edgePosition.vertical ? (edge.label ? edgeLabelWidth(edge.label, options) / 2 : 0) + 10
          : edgeLabelHeight(options) / 2 + 10;
        alternateLabelPoints = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8].flatMap((t) => {
          const point = curvePoint(start, end, controls!, t);
          return [point, ...[-1, 1].map((sign) => ({
            x: point.x + (edgePosition.vertical ? sign * labelOffset : 0),
            y: point.y + (edgePosition.vertical ? 0 : sign * labelOffset),
          }))];
        });
        if (edgePosition.feedbackLaneGap !== undefined) {
          // A narrow side band can show complete labels on two measured
          // lines, inside the return arcs. Keep them clear of every other
          // connector rather than masking a return path with a label box.
          maximumLabelWidth = Math.min(128, feedbackLayout.verticalLane - 40);
          const right = Math.max(...edgePosition.nodes.map((node) => node.rect.left + node.rect.width));
          alternateLabelPoints.push(...[0.5, 0.4, 0.6, 0.3, 0.7, 0.25, 0.75, 0.2, 0.8, 0.1, 0.9].map((t) => ({
            x: right + maximumLabelWidth! / 2 + 10,
            y: curvePoint(start, end, controls!, t).y,
          })));
        }
      } else if (edgePosition.wrapped) {
        const side = edgePosition.feedbackX!;
        start = { x: edgePosition.feedbackSide === 'left' ? from.rect.left : from.rect.left + from.rect.width, y: center(from.rect).y };
        end = { x: edgePosition.feedbackSide === 'left' ? to.rect.left : to.rect.left + to.rect.width, y: center(to.rect).y };
        controls = [{ x: side, y: start.y }, { x: side, y: end.y }];
        labelAt = { x: side, y: (start.y + end.y) / 2 };
      } else if (edgePosition.vertical) {
        start = { x: from.rect.left + from.rect.width, y: center(from.rect).y };
        end = { x: to.rect.left + to.rect.width, y: center(to.rect).y };
        const side = edgeBounds.left + edgeBounds.width - 18;
        controls = [{ x: side, y: start.y }, { x: side, y: end.y }];
        labelAt = { x: side - 38, y: (start.y + end.y) / 2 };
      } else {
        start = { x: center(from.rect).x, y: from.rect.top + from.rect.height };
        end = { x: center(to.rect).x, y: to.rect.top + to.rect.height };
        const bottom = edgeBounds.top + edgeBounds.height - 18;
        controls = [{ x: start.x, y: bottom }, { x: end.x, y: bottom }];
        labelAt = { x: (start.x + end.x) / 2, y: bottom - 20 };
      }
    } else if (edgePosition.sequenceSideLaneX !== undefined) {
      // Closely stacked cards keep their full renderer text height. Route
      // consecutive edges in the reserved side lane rather than squeezing
      // arrowheads between cards or crossing any label.
      start = { x: from.rect.left + from.rect.width, y: from.rect.top + from.rect.height * 0.7 };
      end = { x: to.rect.left + to.rect.width, y: to.rect.top + to.rect.height * 0.3 };
      controls = [{ x: edgePosition.sequenceSideLaneX, y: start.y }, { x: edgePosition.sequenceSideLaneX, y: end.y }];
      labelAt = { x: edgePosition.sequenceSideLaneX, y: (start.y + end.y) / 2 };
    } else if (edgePosition.wrapped && !edgePosition.cyclePerimeter && from.rect.top !== to.rect.top) {
      // Use the clear band between centred rows. A diagonal between their
      // centres can enter the last node or a neighbour in the shorter row.
      start = { x: center(from.rect).x, y: from.rect.top + from.rect.height };
      end = { x: center(to.rect).x, y: to.rect.top };
      const turnY = (start.y + end.y) / 2;
      controls = [{ x: start.x, y: turnY }, { x: end.x, y: turnY }];
      labelAt = { x: (start.x + end.x) / 2, y: turnY };
    } else if (edge.label && edgePosition.vertical && component.presentation !== 'steps'
      && edgeLabelWidth(edge.label, options) + LABEL_CONNECTOR_CLEARANCE * 2 > edgeBounds.width / 2) {
      // A long caption in a narrow column belongs in the inter-node band.
      // Route the actual arrow around that band rather than placing text over it.
      ({ start, end, controls, labelAt } = routeBranchEdge(component, edgePosition, from, to, true));
    } else {
      start = boundaryPoint(from.rect, center(to.rect));
      end = boundaryPoint(to.rect, center(from.rect));
      if (component.presentation === 'steps' && edgePosition.vertical) {
        start = { x: from.rect.left + 14, y: from.rect.top + (from.rect.height + 28) / 2 };
        end = { x: to.rect.left + 14, y: to.rect.top + (to.rect.height - 28) / 2 };
      } else if (component.presentation === 'steps') {
        start = { x: center(from.rect).x + 14, y: from.rect.top + 14 };
        end = { x: center(to.rect).x - 14, y: to.rect.top + 14 };
      }
      labelAt = edgePosition.vertical || (edgePosition.wrapped && from.rect.top !== to.rect.top)
        ? { x: start.x, y: (start.y + end.y) / 2 }
        : { x: (start.x + end.x) / 2, y: start.y - 20 };
    }
    // The renderer centers its marker on the line endpoint; placing that
    // endpoint on the node boundary hides half the arrowhead under the card.
    const originalStart = start, originalEnd = end;
    const portRect = (node: PositionedNode): Rect => component.presentation !== 'steps' ? node.rect
      : edgePosition.vertical ? { left: node.rect.left, top: node.rect.top + (node.rect.height - 28) / 2, width: 28, height: 28 }
      : { left: node.rect.left + (node.rect.width - 28) / 2, top: node.rect.top, width: 28, height: 28 };
    start = clearNodePort(originalStart, controls?.[0] ?? originalEnd, portRect(from), NODE_CONNECTOR_CLEARANCE);
    const markerRadius = component.presentation === 'steps' ? Math.max(2, 1.5) * 1.5 : ARROW_MARKER_RADIUS;
    end = clearNodePort(originalEnd, controls?.[1] ?? originalStart, portRect(to),
      NODE_CONNECTOR_CLEARANCE + markerRadius);
    let length = 0, previous = start;
    for (let step = 1; step <= (controls ? 64 : 1); step++) {
      const next = controls ? curvePoint(start, end, controls, step / 64) : end;
      length += Math.hypot(next.x - previous.x, next.y - previous.y); previous = next;
    }
    const strokeWidth = component.presentation === 'steps' ? 1.5 : CONNECTOR_WIDTH;
    if (length - markerRadius < minimumVisibleShaft(strokeWidth) - 0.001) {
      fail('diagram edge exceeds the available visible arrow shaft; enlarge the diagram container');
    }
    if (!controls && (end.x - start.x) * (originalEnd.x - originalStart.x)
      + (end.y - start.y) * (originalEnd.y - originalStart.y) <= 0) fail('diagram edge exceeds the available connector clearance');
    if ([start, end, ...(controls ?? [])].some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y)
      || !within({ left: point.x, top: point.y, width: 0, height: 0 }, edgeBounds))) fail('diagram edge exceeds the container');
    if (edgeIntersectsRect(start, end, controls, portRect(from), 0)
      || edgeIntersectsRect(start, end, controls, portRect(to), 0)) {
      fail('diagram edge crosses its own endpoint node; enlarge the diagram container');
    }
    if (position.nodes.some((node) => node.id !== from.id && node.id !== to.id
        && edgeIntersectsRect(start, end, controls, node.rect))) fail('diagram edge crosses an unrelated node; enlarge the diagram container');
    if (edge.feedback && routes.some((route) => route.feedback && route.from === edge.from
      && feedbackRoutesCross(route, { start, end, controls }))) {
      fail('diagram edge crosses another feedback route from the same source; enlarge the diagram container');
    }
    routes.push({ start, end, controls, from: edge.from, feedback: edge.feedback });
    const line = makeLine(`${component.id}-edge-${index}`, start, end, color, controls, edge.feedback);
    lines.push(component.presentation === 'steps' ? { ...line, width: 1.5 } : line);
    if (edge.label) {
      const width = Math.min(maximumLabelWidth ?? Infinity, edgeLabelWidth(edge.label, options));
      const height = maximumLabelWidth === undefined ? edgeLabelHeight(options)
        : Math.max(edgeLabelHeight(options), wrapLabel(edge.label, width - 20, { ...options, nodeFontSize: diagramFontSize(EDGE_FONT_SIZE, options) }, 500).length * diagramFontSize(EDGE_FONT_SIZE, options) * 1.2 + 20);
      pendingLabels.push({ text: edge.label, edgeIndex: index,
        points: [labelAt, ...alternateLabelPoints, ...connectorLabelPoints(start, end, controls, width, height)].map((point) => ({
          x: Math.max(edgeBounds.left + width / 2, Math.min(edgeBounds.left + edgeBounds.width - width / 2, point.x)),
          y: Math.max(edgeBounds.top + height / 2, Math.min(edgeBounds.top + edgeBounds.height - height / 2, point.y)),
        })),
        bounds: edgeBounds, maximumWidth: maximumLabelWidth });
    }
  }
  // Pick one treatment for the complete diagram. A failed inline candidate
  // discards the whole inline set before the established outside placement.
  // Opaque text is emitted after lines and retains its exact edge ownership.
  const validLabel = (label: PPTTextElement, edgeIndex: number, existing: PPTTextElement[], inline: boolean): boolean =>
    !position.nodes.some((node) => overlap(label, node.rect))
    && !nodePaintBounds.some((node) => overlap(label, node, LABEL_NODE_PAINT_CLEARANCE))
    && !existing.some((other) => overlap(label, other, 4))
    && !routes.some((route, index) => (index !== edgeIndex || !inline)
      && edgeIntersectsRect(route.start, route.end, route.controls, label, LABEL_CONNECTOR_CLEARANCE + CONNECTOR_WIDTH / 2)
      || overlap(label, { left: route.end.x - ARROW_MARKER_RADIUS, top: route.end.y - ARROW_MARKER_RADIUS,
        width: ARROW_MARKER_RADIUS * 2, height: ARROW_MARKER_RADIUS * 2 }, LABEL_CONNECTOR_CLEARANCE));
  const placeInlineLabels = (wrap = false): PPTTextElement[] | undefined => {
    const placed: PPTTextElement[] = [];
    for (const pending of pendingLabels) {
      const route = routes[pending.edgeIndex]!;
      const maximumWidth = wrap ? Math.min(pending.maximumWidth ?? Infinity, pending.bounds.width * 0.3)
        : pending.maximumWidth;
      const label = [connectorMidpoint(route)]
        .flatMap((point) => {
          try {
            return [edgeLabel(`${component.id}-edge-label-${pending.edgeIndex}`, pending.text,
              point, pending.bounds, component, options, maximumWidth)];
          } catch (error) {
            if (!isDiagramFitError(error)) throw error;
            return [];
          }
        }).find((candidate) => inlineLabelFits(route, candidate, lines[pending.edgeIndex]!.width)
          && validLabel(candidate, pending.edgeIndex, placed, true));
      if (!label) return undefined;
      placed.push(label);
    }
    return placed;
  };
  const inlineLabels = placeInlineLabels() ?? placeInlineLabels(true) ?? [];
  if (inlineLabels.length !== pendingLabels.length && requireInline) {
    throw new DiagramGeometryError('edge label overlaps a connector or lacks a complete visible shaft');
  }
  // One bounded geometry candidate uses vacant rank space before sending a
  // caption outside the graph. No extra model request or font reduction, and
  // all routes are revalidated against their new, unchanged endpoint objects.
  if (inlineLabels.length !== pendingLabels.length && component.topology === 'graph' && !position.groupPositions) {
    const vertical = position.vertical;
    const centres = position.nodes.map((node) => vertical ? center(node.rect).y : center(node.rect).x);
    const first = Math.min(...centres), last = Math.max(...centres);
    const start = (vertical ? bounds.top : bounds.left) + 4 + Math.max(...position.nodes
      .filter((_, index) => centres[index] === first).map((node) => vertical ? node.rect.height : node.rect.width)) / 2;
    const end = (vertical ? bounds.top + bounds.height : bounds.left + bounds.width) - 4 - Math.max(...position.nodes
      .filter((_, index) => centres[index] === last).map((node) => vertical ? node.rect.height : node.rect.width)) / 2;
    if (last > first && end - start > last - first + 1) {
      const nodes = position.nodes.map((node, index) => ({ ...node, rect: { ...node.rect,
        ...(vertical ? { top: start + (centres[index]! - first) / (last - first) * (end - start) - node.rect.height / 2 }
          : { left: start + (centres[index]! - first) / (last - first) * (end - start) - node.rect.width / 2 }),
      } }));
      try { return renderDiagramPosition(component, options, edges, { ...position, nodes,
        inlineCaptionWidth: vertical ? bounds.width * 0.3 : edgeLabelHeight(options) }, bounds, true); }
      catch (error) { if (!isDiagramFitError(error)) throw error; }
    }
  }
  if (inlineLabels.length === pendingLabels.length) labels.push(...inlineLabels);
  for (const pending of inlineLabels.length === pendingLabels.length ? [] : pendingLabels) {
    let accepted: PPTTextElement | undefined;
    let lastError: Error | undefined;
    const rank = connectorLabelRanker(routes[pending.edgeIndex]!);
    const candidates = pending.points.map((point) => {
      try {
        const label = edgeLabel(`${component.id}-edge-label-${pending.edgeIndex}`, pending.text, point,
          pending.bounds, component, options, pending.maximumWidth);
        return { point, score: rank(label) };
      } catch (error) {
        if (!isDiagramFitError(error)) throw error;
        return { point, score: Infinity };
      }
    }).sort((first, second) => first.score - second.score);
    for (const { point } of candidates) {
      try {
        const label = edgeLabel(`${component.id}-edge-label-${pending.edgeIndex}`, pending.text, point, pending.bounds, component, options, pending.maximumWidth);
        if (position.nodes.some((node) => overlap(label, node.rect))
          || nodePaintBounds.some((node) => overlap(label, node, LABEL_NODE_PAINT_CLEARANCE))) {
          fail('edge label overlaps a diagram node painted border or its clearance');
        }
        if (labels.some((existing) => overlap(label, existing, 4))) fail(`${component.topology} edge labels overlap; enlarge the diagram container`);
        if (routes.some((route) => edgeIntersectsRect(route.start, route.end, route.controls, label,
          LABEL_CONNECTOR_CLEARANCE + CONNECTOR_WIDTH / 2)
          || overlap(label, { left: route.end.x - ARROW_MARKER_RADIUS, top: route.end.y - ARROW_MARKER_RADIUS,
            width: ARROW_MARKER_RADIUS * 2, height: ARROW_MARKER_RADIUS * 2 }, LABEL_CONNECTOR_CLEARANCE))) {
          fail('edge label overlaps a connector or arrow marker; enlarge the diagram container');
        }
        accepted = label;
        break;
      } catch (error) {
        if (!isDiagramFitError(error)) throw error;
        lastError = error;
      }
    }
    if (!accepted) throw lastError!;
    labels.push(accepted);
  }

  return [...lines, ...nodeElements, ...numberElements, ...labels,
    ...(position.groupLabels ?? []).map((label) => makeText(`${component.id}-group-${label.id}`, label.text, label.rect,
      diagramFontSize(ANNOTATION_FONT_SIZE, options), component.textColor ?? '#30343A', options.fontName ?? 'Noto Sans SC', { weight: 700 }))];
}

/** Use the host's renderer font measurements for every candidate node/annotation wrap. */
export async function compileMeasuredDiagramComponent(
  component: DiagramComponent,
  textMeasure: import('./text-layout-compiler.js').TextMeasure,
  options: MeasuredDiagramCompilerOptions = {},
): Promise<PPTElement[]> {
  component = normalizeDiagramPlan(component, options.onDiagnostic);
  if (options.allowExternalAnnotation && component.annotationPlacement === 'external') {
    component = { ...component, annotation: undefined };
  }
  const edges: RelationshipEdge[] = parseEdges(component).map((edge, index) => ({
    id: `${component.id}-edge-${index}`, from: edge.from, to: edge.to,
    ...(edge.label ? { label: edge.label } : {}),
  }));
  let lastError: unknown;
  // The host supplies only free areas. No local fallback may cover adjacent
  // teaching content merely because a larger diagram would be easier to fit.
  const candidates = [component, ...(options.reallocationCandidates ?? []).map((bounds) => ({ ...component, ...bounds }))];
  const safeCandidates = candidates.filter((candidate) => [candidate.left, candidate.top].every(Number.isFinite)
    && finitePositive(candidate.width) && finitePositive(candidate.height)
    && within(candidate, { left: 50, top: 50, width: 900, height: 462.5 }));
  if (options.minimumDiagramFontSize !== undefined && !finitePositive(options.minimumDiagramFontSize)) {
    throw new Error('Minimum diagram font size must be finite and positive');
  }
  const adoptedFont = diagramFontSize(options.nodeFontSize ?? NODE_FONT_SIZE, options);
  const fontSizes = [...new Set([adoptedFont, ...((options.allowFontReduction ?? !!options.onPresentation)
    ? [18, 16].filter((size) => size < adoptedFont && size >= (options.minimumDiagramFontSize ?? 0)) : [])])];
  for (const fontSize of fontSizes) for (const candidate of candidates) {
    try {
      const elements = await compileMeasuredDiagram(candidate, textMeasure, { ...options, nodeFontSize: fontSize });
      options.onPresentation?.(diagramRelationshipPresentation(candidate, edges, elements));
      if (fontSize < adoptedFont) options.onDiagnostic?.(`Native relationship typography measured at ${fontSize}px (adopted ${adoptedFont}px); every node, edge and label retained`);
      return elements;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      if (!isDiagramFitError(error)) throw error;
      lastError = error;
    }
  }
  const canContinue = !!options.onPresentation || !!options.onDiagnostic
    && (!options.preserveNativeComposition || !!options.retainDraftOnAllocationFailure);
  if (canContinue) {
    // Prefer a complete static alternative in every verified rectangle before
    // enabling phases. Each candidate uses the same real font measurement.
    for (const candidate of safeCandidates) {
      try {
        const result = await compileRelationshipAlternative(candidate, edges, textMeasure, {
          nodeFontSize: options.nodeFontSize, minimumDiagramFontSize: options.minimumDiagramFontSize, allowPhases: false, allowFontReduction: options.allowFontReduction,
        });
        options.onPresentation?.(result.presentation);
        options.onDiagnostic?.(`${lastError instanceof Error ? lastError.message : String(lastError)}; retaining the complete graph with a measured ${result.presentation.regions[0]!.mode} presentation`);
        return result.elements;
      } catch (error) {
        if (!(error instanceof RelationshipLayoutError)) throw error;
        lastError = error;
      }
    }
    const phases = !!options.onPresentation && options.allowPhases === true
      && component.presentationMode === 'teaching-steps';
    if (phases || !options.onPresentation && options.onDiagnostic) {
      for (const candidate of safeCandidates) {
        try {
          const result = await compileRelationshipAlternative(candidate, edges, textMeasure, {
            nodeFontSize: options.nodeFontSize, minimumDiagramFontSize: options.minimumDiagramFontSize, allowPhases: phases, retainOverflow: !phases,
          });
          options.onPresentation?.(result.presentation);
          options.onDiagnostic?.(`${lastError instanceof Error ? lastError.message : String(lastError)}; retaining the complete graph with a measured ${result.presentation.regions[0]!.mode} presentation${result.overflow ? '; draft exceeds its allocated region and requires review' : ''}`);
          return result.elements;
        } catch (error) {
          if (!(error instanceof RelationshipLayoutError)) throw error;
          lastError = error;
        }
      }
    }
  }
  if (safeCandidates.length && options.retainDraftOnAllocationFailure && options.onDiagnostic) {
    // A first-authoring host has explicitly opted to keep complete paid output
    // when geometry alone is unresolved. A readable full-width measured draft
    // is review material, never another certified free-space candidate. Keep
    // all adopted content and a true needs-review marker instead of returning
    // null, inventing a grid, or purchasing the same source response again.
    const draft = { ...component, left: 50, width: 900 };
    let result: Awaited<ReturnType<typeof compileRelationshipAlternative>>;
    try {
      result = await compileRelationshipAlternative(draft, edges, textMeasure, {
        nodeFontSize: options.nodeFontSize, minimumDiagramFontSize: options.minimumDiagramFontSize, allowPhases: false, retainOverflow: true,
      });
    } catch (error) {
      if (!(error instanceof RelationshipLayoutError)) throw error;
      // Keep an unresolved paid draft as actual nodes and directional routes,
      // even if its readable dimensions exceed the current page rectangle.
      const elements = await compileMeasuredDiagram(draft, textMeasure, { ...options, preserveNativeComposition: true }, true);
      result = { elements, presentation: diagramRelationshipPresentation(draft, edges, elements), overflow: true };
    }
    const detail = `${lastError instanceof Error ? lastError.message : String(lastError)}; no verified relationship layout fits the allocated page region; retaining the complete measured draft without a fit claim; requires review`;
    result.presentation.validation = { status: 'needs-review', diagnostics: [detail] };
    options.onPresentation?.(result.presentation);
    options.onDiagnostic(detail);
    return result.elements;
  }
  throw new DiagramAllocationError(lastError instanceof Error ? lastError.message : String(lastError), {
    authoredAllocation: { left: component.left, top: component.top, width: component.width, height: component.height },
    feasibleAllocations: options.feasibleAllocations,
  });
}

async function compileMeasuredDiagram(
  component: DiagramComponent,
  textMeasure: import('./text-layout-compiler.js').TextMeasure,
  measuredOptions: Pick<MeasuredDiagramCompilerOptions, 'nodeFontSize' | 'preserveNativeComposition' | 'minimumDiagramFontSize' | 'allowWiderGraphCaptions'>,
  directionalReview = false,
): Promise<PPTElement[]> {
  const { minimumDiagramFontSize, preserveNativeComposition, allowWiderGraphCaptions } = measuredOptions;
  const nodeFontSize = diagramFontSize(measuredOptions.nodeFontSize ?? NODE_FONT_SIZE, measuredOptions);
  validateDiagramPlan(component);
  if (component.annotation !== undefined) {
    const { compileTextComponents } = await import('./text-layout-compiler.js');
    const [annotation] = await compileTextComponents([{ kind: 'textBox', role: 'body', id: `${component.id}-annotation`,
      left: component.left, top: component.top, width: component.width, maxHeight: directionalReview ? undefined : component.height,
      text: component.annotation, fontSize: diagramFontSize(ANNOTATION_FONT_SIZE, { minimumDiagramFontSize }), bold: true, align: 'left',
      color: component.textColor ?? '#30343A',
    }], textMeasure);
    if (annotation.type !== 'text') fail('annotation must compile to editable text');
    const reserve = annotation.height + 12;
    if (reserve >= component.height) fail('graph nodes do not fit below the complete measured annotation');
    const diagram = await compileMeasuredDiagram({ ...component, annotation: undefined,
      top: component.top + reserve, height: component.height - reserve }, textMeasure, measuredOptions, directionalReview);
    return [...diagram, annotation];
  }
  const widths = new Map<string, number>();
  if (!directionalReview) {
    // A strict card has at most two visible lines. If even the entire region
    // cannot hold half of a label, no prefix/suffix search can make it fit.
    // Measure complete labels once before allocating quadratic substring data;
    // source-preserving card/review alternatives still receive the full text.
    const weight = component.presentation === 'steps' ? 400 : 700;
    await Promise.all(component.nodes.map(async (node) => {
      const text = node.label.replace(/\n/g, '');
      const result = await textMeasure({ html: `<p>${escapeHtml(text)}</p>`, text, width: 10000,
        fontSize: nodeFontSize, fontWeight: weight, fontFamily: 'Noto Sans SC', padding: 10,
        lineHeight: 1.5, paragraphSpace: 5, align: 'center' });
      if (!Number.isFinite(result.naturalWidth) || result.naturalWidth < 0) fail('text measurement returned an invalid width');
      if (result.naturalWidth > component.width * 2 + 1) {
        fail(`node label ${JSON.stringify(node.id)} cannot fit in two measured lines inside the complete diagram width`);
      }
      widths.set(`${nodeFontSize}:${weight}:${text}`, result.naturalWidth);
    }));
  }
  const requests = new Map<string, { text: string; size: number; weight: 400 | 700 }>();
  const collect = (text: string, size: number, weight: 400 | 700) => {
    const add = (value: string) => requests.set(`${size}:${weight}:${value}`, { text: value, size, weight });
    add(text.replace(/\n/g, ''));
    for (const line of text.split('\n')) add(line.trim());
    const chars = [...text];
    for (let index = 1; index < chars.length; index += 1) {
      add(chars.slice(0, index).join('').trim());
      add(chars.slice(index).join('').trim());
    }
  };
  for (const [index, node] of component.nodes.entries()) {
    const weight = component.presentation === 'steps' ? 400 : 700;
    collect(node.label, nodeFontSize, weight);
    // Number circles carry the exact ordinal in steps mode. The synchronous
    // compiler wraps the remaining display label, so its candidate prefixes
    // and suffixes must have real font measurements too. Measuring only the
    // canonical label misses prefixes after the ordinal has been removed.
    if (component.presentation === 'steps') collect(stepDisplayLabel(node.label, index), nodeFontSize, weight);
  }
  for (const group of [...component.sequenceGroups ?? [], ...component.graphGroups ?? []]) if (group.label) collect(group.label, diagramFontSize(ANNOTATION_FONT_SIZE, { minimumDiagramFontSize }), 700);
  if (component.annotation) collect(component.annotation, diagramFontSize(ANNOTATION_FONT_SIZE, { minimumDiagramFontSize }), 700);
  for (const edge of component.edges ?? []) if (edge.label) collect(edge.label, diagramFontSize(EDGE_FONT_SIZE, { minimumDiagramFontSize }), 400);
  await Promise.all([...requests.entries()].filter(([key]) => !widths.has(key)).map(async ([key, request]) => {
    const result = await textMeasure({ html: `<p>${escapeHtml(request.text)}</p>`, text: request.text, width: 10000,
      fontSize: request.size, fontWeight: request.weight, fontFamily: 'Noto Sans SC', padding: 10,
      lineHeight: 1.5, paragraphSpace: 5, align: 'center' });
    widths.set(key, result.naturalWidth);
  }));
  const options: DiagramCompilerOptions = { nodeFontSize, minimumDiagramFontSize, preserveNativeComposition, allowWiderGraphCaptions, measureText: (text, size, _font, weight) => {
    const result = widths.get(`${size}:${weight >= 600 ? 700 : 400}:${text}`);
    if (result === undefined) throw new Error(`Unmeasured diagram text: ${text}`);
    return result;
  } };
  if (!directionalReview || component.rendering === 'directed-segment') return compileDiagramComponent(component, options);
  if (component.orientation !== undefined && component.orientation !== 'horizontal' && component.orientation !== 'vertical') fail('orientation must be horizontal or vertical');
  if (component.presentation !== undefined && component.presentation !== 'cards' && component.presentation !== 'steps') fail('presentation must be cards or steps');
  if (component.presentation === 'steps' && (component.topology !== 'sequence' || component.sequenceGroups?.length)) fail('steps presentation needs one real ordered sequence');
  const edges = parseEdges(component);
  if (component.presentation === 'steps' && (resolveDiagramSequenceGroups(component) || edges.some((edge) => edge.feedback))) fail('steps presentation needs one real ordered sequence');
  const orientation = component.orientation ?? 'vertical';
  const vertical = orientation === 'vertical';
  const margin = component.presentation === 'steps' ? 12 : NODE_MARGIN;
  const natural = nodeSize({ ...component, orientation, width: Math.max(component.width, NODE_MAX_WIDTH + margin * 2 + 40) },
    options, undefined, NODE_MAX_WIDTH, false);
  let width: number, height: number;
  if (component.topology === 'branch') {
    const levels = branchLevels(component, edges);
    const rank = Math.max(...levels.map((level) => level.length));
    const label = Math.max(0, ...edges.map((edge) => edge.label ? edgeLabelWidth(edge.label, options) : 0));
    const cross = vertical ? natural.width : natural.height;
    const sibling = Math.max(28, (vertical ? label : label ? edgeLabelHeight(options) : 0) * 2 + 12 - cross);
    const along = levels.length * (vertical ? natural.height : natural.width)
      + (levels.length - 1) * (label ? vertical ? 56 : label + 12 : 32);
    const across = rank * cross + (rank - 1) * sibling;
    width = (vertical ? across : along) + margin * 2;
    height = (vertical ? along : across) + margin * 2;
  } else if (component.topology === 'sequence') {
    const labels = component.nodes.slice(0, -1).map((node, index) => edges.find((edge) => !edge.feedback
      && edge.from === node.id && edge.to === component.nodes[index + 1]!.id)?.label);
    const gaps = labels.map((label) => label ? vertical ? 48 : edgeLabelWidth(label, options) + 8
      : component.presentation === 'steps' ? minimumStraightConnectorGap(1.5) : minimumStraightConnectorGap(CONNECTOR_WIDTH));
    const nodeExtents = !vertical && component.presentation === 'steps'
      ? component.nodes.map((node) => nodeSize({ ...component, orientation, nodes: [node],
        width: Math.max(component.width, NODE_MAX_WIDTH + margin * 2) }, options, undefined, NODE_MAX_WIDTH, false).width)
      : component.nodes.map(() => vertical ? natural.height : natural.width);
    const along = nodeExtents.reduce((sum, extent) => sum + extent, 0) + gaps.reduce((sum, gap) => sum + gap, 0);
    const feedbackLayout = sequenceFeedbackLayout(component, edges, options);
    width = (vertical ? natural.width : along) + margin * 2 + (vertical ? feedbackLayout.verticalReserve : 0);
    height = (vertical ? along : Math.max(natural.height, labels.some(Boolean) ? 80 : 0)) + margin * 2
      + (!vertical ? feedbackLayout.horizontalReserve : 0);
    for (const label of labels) if (vertical && label) width = Math.max(width, edgeLabelWidth(label, options) + margin * 2);
  } else if (component.topology === 'graph') {
    // An explicitly retained review draft may exceed its allocated page; it
    // must still reserve real connector-caption and feedback channels. Node
    // extents alone underestimate even an ordinary six-node labelled chain
    // and used to turn a capacity diagnosis into an unrecoverable exception.
    const captionWidth = Math.max(0, ...edges.map((edge) => edge.label ? edgeLabelWidth(edge.label, options) : 0));
    width = Math.max(component.width, component.nodes.length * (natural.width + captionWidth + 32) + margin * 2);
    height = Math.max(component.height, component.nodes.length * (natural.height + edgeLabelHeight(options) + 32) + margin * 2);
  } else {
    width = Math.max(component.width, natural.width * component.nodes.length + margin * 2);
    height = Math.max(component.height, natural.height * component.nodes.length + margin * 2);
  }
  const expanded = { ...component, orientation, width: Math.max(component.width, width), height: Math.max(component.height, height) };
  const bounds = { left: expanded.left, top: expanded.top, width: expanded.width, height: expanded.height };
  const groups = resolveDiagramSequenceGroups(expanded);
  const positions = expanded.topology === 'graph' ? positionGraphCandidates(expanded, options, edges)
    : expanded.topology === 'cycle' ? positionCycleCandidates(expanded, options, edges)
    : [expanded.topology === 'branch' ? positionBranch(expanded, options, edges)
      : groups ? positionParallelSequences(expanded, options, edges, groups) : positionSequence(expanded, options, edges)];
  for (const position of positions) {
    try { return renderDiagramPosition(expanded, options, edges, position, bounds); }
    catch (error) { if (expanded.topology !== 'cycle' && expanded.topology !== 'graph' || !isDiagramFitError(error)) throw error; }
  }
  fail('the complete directional graph could not be rendered');
}

/** Give the page author measured local choices before its single content call. */
export async function measureDiagramAllocations(
  plan: DiagramPlan,
  textMeasure: import('./text-layout-compiler.js').TextMeasure,
  bounds: DiagramAllocationBounds = {},
  options: Pick<MeasuredDiagramCompilerOptions, 'nodeFontSize' | 'preserveNativeComposition' | 'minimumDiagramFontSize'>
    & Pick<DiagramComponent, 'orientation' | 'presentation'> & {
      /** Only hosts persisting relationshipPresentation can consume these layouts. */
      allowRelationshipAlternatives?: boolean;
    } = {},
): Promise<DiagramAllocation[]> {
  plan = normalizeDiagramPlan(plan);
  const left = bounds.left ?? 50;
  const top = bounds.top ?? 140;
  const maxWidth = Math.min(bounds.maxWidth ?? 900, 950 - left);
  const maxHeight = Math.min(bounds.maxHeight ?? 512.5 - top, 512.5 - top);
  const availableArea = { left, top, width: maxWidth, height: maxHeight };
  if (!within(availableArea, { left: 50, top: 50, width: 900, height: 462.5 })
    || !finitePositive(maxWidth) || !finitePositive(maxHeight)) fail('diagram allocation bounds must lie inside the safe slide area');
  const measuredText = new Map<string, ReturnType<typeof textMeasure>>();
  const cachedMeasure: typeof textMeasure = (request) => {
    const key = JSON.stringify(request);
    let result = measuredText.get(key);
    if (result === undefined) { result = textMeasure(request); measuredText.set(key, result); }
    return result;
  };
  const allocations: DiagramAllocation[] = [];
  const preferredHeights = plan.topology === 'cycle' ? [220, 240, 260, 280, 300, 320, 340, 360] : [120, 160, 200, 240, 280, 320, 360];
  // The exact remaining height is a candidate too: the old 360px ceiling
  // incorrectly rejected plans that fit between 360px and the safe bottom.
  const heights = [...new Set([...preferredHeights.filter((height) => height <= maxHeight), maxHeight])].sort((a, b) => a - b);
  // Include full-width and side-by-side choices when the actual plan permits.
  const widths = [...new Set([maxWidth, 900, 700, 600, 440, 360, 320, 280].filter((width) => width <= maxWidth))];
  for (const width of widths) {
    for (const height of heights) {
      try {
        // Use the exact static compiler that will consume the reservation.
        // Measuring only ranked nodes rejected valid compact graphical forks,
        // so the first content call received no usable rectangle at all.
        await compileMeasuredDiagramComponent({ ...plan,
          ...(options.orientation ? { orientation: options.orientation } : {}),
          ...(options.presentation ? { presentation: options.presentation } : {}),
          type: 'diagram', id: 'planned-allocation', left, top, width, height }, cachedMeasure, {
          nodeFontSize: options.nodeFontSize, minimumDiagramFontSize: options.minimumDiagramFontSize, preserveNativeComposition: options.preserveNativeComposition,
          allowFontReduction: false, allowPhases: false,
          ...(options.allowRelationshipAlternatives ? { onPresentation: () => {} } : {}),
        });
        allocations.push({ width, height });
        break;
      } catch (error) {
        // The first candidate can be shorter than the outside annotation's
        // measured text. That makes this rectangle infeasible, not the whole
        // teaching plan invalid; continue through the larger candidates.
        if (!isDiagramFitError(error) && !(error instanceof DiagramAllocationError)) throw error;
      }
    }
  }
  if (!allocations.length) throw new DiagramAllocationError('Invalid diagram component: planned diagram has no feasible measured allocation below the page heading', { availableArea });
  return allocations;
}
