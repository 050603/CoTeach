import type { PPTElement, PPTLineElement, RelationshipPresentation } from '@openmaic/dsl';
import type { DiagramPlan } from './outline-types.js';
import { RELATIONSHIP_LAYOUT_VERSION, relationshipSourceFingerprint } from './relationship-layout.js';

type Box = { left: number; top: number; width: number; height: number };
type Point = [number, number];
type Node = { box: Box; ids: string[] };

const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '');
const plain = (value: string) => normalize(value.replace(/<[^>]*>/gu, '')
  .replace(/&(nbsp|amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/giu, (entity: string, code: string) => {
    const names: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (!code.startsWith('#')) return names[code.toLowerCase()] ?? entity;
    const number = /^#x/iu.test(code) ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
    return number <= 0x10ffff ? String.fromCodePoint(number) : entity;
  }));
const text = (element: PPTElement) => element.type === 'text' ? plain(element.content ?? '')
  : element.type === 'shape' ? plain(element.text?.content ?? '') : '';
const visibleBox = (element: PPTElement): element is PPTElement & Box => element.type !== 'line'
  && [element.left, element.top, element.width, element.height].every(Number.isFinite)
  && element.width > 0 && element.height > 0 && (!('opacity' in element) || element.opacity !== 0)
  && (!('rotate' in element) || !element.rotate);
const contains = (outer: Box, inner: Box) => outer.left <= inner.left + 1 && outer.top <= inner.top + 1
  && outer.left + outer.width >= inner.left + inner.width - 1 && outer.top + outer.height >= inner.top + inner.height - 1;
const boundaryDistance = ([x, y]: Point, box: Box) => {
  const dx = Math.max(box.left - x, 0, x - box.left - box.width);
  const dy = Math.max(box.top - y, 0, y - box.top - box.height);
  return dx || dy ? Math.hypot(dx, dy)
    : Math.min(x - box.left, box.left + box.width - x, y - box.top, box.top + box.height - y);
};
const point = (line: PPTLineElement, value: Point): Point => [line.left + value[0], line.top + value[1]];
function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Recognize a complete native drawing without moving or manufacturing any
 * element. Exact labels alone never establish a graph: every directed line
 * must meet its real node boundaries, with no missing or extra relationship. */
export function groundNativeDiagram(elements: readonly PPTElement[], plan: DiagramPlan,
  outlineId: string): RelationshipPresentation | undefined {
  if (!plan.nodes.length || plan.rendering === 'directed-segment') return undefined;
  const boxes = elements.filter(visibleBox), nodes = new Map<string, Node>();
  for (const node of plan.nodes) {
    const matches = boxes.filter((element) => text(element) === normalize(node.label));
    if (matches.length !== 1) return undefined;
    const label = matches[0]!;
    const surfaces = label.type === 'text' ? boxes.filter((element) => element.type === 'shape' && !text(element)
      && contains(element, label) && element.width * element.height <= label.width * label.height * 2.5
      && Math.max(label.left - element.left, label.top - element.top,
        element.left + element.width - label.left - label.width,
        element.top + element.height - label.top - label.height) <= 24) : [];
    surfaces.sort((a, b) => a.width * a.height - b.width * b.height);
    if (surfaces.length > 1 && surfaces[0]!.width * surfaces[0]!.height === surfaces[1]!.width * surfaces[1]!.height) return undefined;
    const surface = surfaces[0];
    const ids = surface ? [surface.id, label.id] : [label.id];
    if ([...nodes.values()].some((existing) => ids.some((id) => existing.ids.includes(id)))) return undefined;
    nodes.set(node.id, { box: surface ?? label, ids });
  }
  const canonical: NonNullable<DiagramPlan['edges']> = plan.edges ?? (plan.topology === 'sequence' || plan.topology === 'cycle'
    ? (plan.sequenceGroups?.map((group) => group.nodeIds) ?? [plan.nodes.map(({ id }) => id)]).flatMap((ids) => [
      ...ids.slice(1).map((to, index) => ({ from: ids[index]!, to })),
      ...(plan.topology === 'cycle' && ids.length > 1 ? [{ from: ids.at(-1)!, to: ids[0]! }] : []),
    ]) : []);
  if (!canonical.length) return undefined;
  const directed = elements.filter((element): element is PPTLineElement => element.type === 'line' && (!('opacity' in element) || element.opacity !== 0)
    && Number.isFinite(element.width) && element.width > 0
    && Array.isArray(element.start) && element.start.length === 2 && Array.isArray(element.end) && element.end.length === 2
    && [element.left, element.top, ...element.start, ...element.end].every(Number.isFinite)
    && (element.points?.[0] === 'arrow' || element.points?.[1] === 'arrow'));
  const matched = new Map<number, { line: PPTLineElement; tail: Point; head: Point }>();
  for (const line of directed) {
    const tail = point(line, line.points[0] === 'arrow' ? line.end : line.start);
    const head = point(line, line.points[0] === 'arrow' ? line.start : line.end);
    const owners = (endpoint: Point) => [...nodes].filter(([, node]) => boundaryDistance(endpoint, node.box) <= 12).map(([id]) => id);
    const from = owners(tail), to = owners(head);
    if (!from.length && !to.length) continue;
    if (line.width > 6 || line.points[0] === 'arrow' && line.points[1] === 'arrow') return undefined;
    if (from.length !== 1 || to.length !== 1 || from[0] === to[0] || Math.hypot(head[0] - tail[0], head[1] - tail[1]) < 4) return undefined;
    const index = canonical.findIndex((edge) => edge.from === from[0] && edge.to === to[0]);
    if (index < 0 || matched.has(index)) return undefined;
    matched.set(index, { line, tail, head });
  }
  if (matched.size !== canonical.length) return undefined;
  const edgeElementIds: Record<string, string[]> = {}, usedLabels = new Set<string>();
  const nodeIds = new Set([...nodes.values()].flatMap((node) => node.ids));
  const edges = canonical.map((edge, index) => ({ ...edge, id: matched.get(index)!.line.id }));
  for (const [index, edge] of canonical.entries()) {
    const { line, tail, head } = matched.get(index)!;
    let label: PPTElement | undefined;
    if (edge.label) {
      // The complete relation label must occupy a local slot beside its real
      // connector, rather than merely appear in the lecture or a body paragraph.
      const vertices: Point[] = [point(line, line.start),
        ...(line.broken ? [point(line, line.broken)] : []),
        ...(line.broken2 ? [point(line, line.broken2)] : []), point(line, line.end)];
      const candidates = boxes.filter((element) => !nodeIds.has(element.id) && !usedLabels.has(element.id)
        && text(element) === normalize(edge.label!) && vertices.slice(1).some((next, part) =>
        segmentDistance([element.left + element.width / 2, element.top + element.height / 2], vertices[part]!, next) <= 80));
      if (candidates.length !== 1) return undefined;
      label = candidates[0]; usedLabels.add(label!.id);
    }
    if (Math.hypot(head[0] - tail[0], head[1] - tail[1]) < 4) return undefined;
    edgeElementIds[line.id] = [line.id, ...(label ? [label.id] : [])];
  }
  const nodeElementIds = Object.fromEntries([...nodes].map(([id, node]) => [id, node.ids]));
  const elementIds = [...new Set([...Object.values(nodeElementIds).flat(), ...Object.values(edgeElementIds).flat()])];
  const id = `${outlineId}-grounded-native-diagram`;
  return { version: 'relationship-presentation-v1', layoutVersion: RELATIONSHIP_LAYOUT_VERSION, regions: [{
    id, sourceFingerprint: relationshipSourceFingerprint(plan), mode: 'diagram', nodes: plan.nodes.map((node) => ({ ...node })), edges,
    ...((plan.graphGroups ?? plan.sequenceGroups)?.length ? { groups: [...plan.graphGroups ?? [], ...plan.sequenceGroups ?? []] } : {}),
    elementIds, nodeElementIds, edgeElementIds, frames: [{ id: `${id}-frame-1`, elementIds }],
  }] };
}
