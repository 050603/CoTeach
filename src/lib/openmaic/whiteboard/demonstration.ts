import type { Action, SpeechAnchor, WbDrawImageAction } from '../types/action';
import { compileWhiteboardReasoning } from './reasoning';
import { WHITEBOARD_HEIGHT, WHITEBOARD_WIDTH } from './layout';

export const DEMONSTRATION_VISUALS = ['leaf', 'flower', 'person', 'book', 'checklist', 'card', 'token', 'computer', 'balance', 'beaker'] as const;
export type WhiteboardDemonstration = {
  zones: { key: string; label: string }[];
  objects: { key: string; label: string; detail?: string; visual: typeof DEMONSTRATION_VISUALS[number]; zone: string;
    role: 'evidence' | 'support' | 'result' }[];
  relations?: { key: string; from: string; to: string; label?: string }[];
};
export type DemonstrationOperation = {
  type: 'reveal' | 'withdraw' | 'focus' | 'connect'; keys: string[]; basis: string;
} | { type: 'move'; keys: string[]; toZone: string; basis: string };
type Binding = { speechId: string; speechAnchor: SpeechAnchor };
export type DemonstrationStep = Binding & { operations: DemonstrationOperation[] };
type BoundAction = Action & Binding;
const record = (v: unknown): Record<string, unknown> | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const text = (v: unknown): v is string => typeof v === 'string' && Boolean(v.trim());

/** Data only: models supply teaching objects/changes, never executable markup or geometry. */
export function parseWhiteboardDemonstration(value: unknown): WhiteboardDemonstration | undefined {
  const raw = record(value);
  if (!Array.isArray(raw?.zones) || !raw.zones.length || !Array.isArray(raw.objects) || !raw.objects.length
    || raw.relations !== undefined && !Array.isArray(raw.relations)) return;
  const keys = new Set<string>();
  const claim = (v: unknown) => { if (!text(v) || keys.has(v.trim())) return; keys.add(v.trim()); return v.trim(); };
  const zones: WhiteboardDemonstration['zones'] = [];
  for (const v of raw.zones) {
    const z = record(v); const key = claim(z?.key);
    if (!key || !text(z?.label)) return;
    zones.push({ key, label: z.label.trim() });
  }
  const objects: WhiteboardDemonstration['objects'] = [];
  for (const v of raw.objects) {
    const o = record(v); const key = claim(o?.key);
    if (!key || !text(o?.label) || !zones.some((z) => z.key === o?.zone)
      || !DEMONSTRATION_VISUALS.includes(o?.visual as typeof DEMONSTRATION_VISUALS[number])
      || !['evidence', 'support', 'result'].includes(String(o?.role)) || o?.detail !== undefined && !text(o.detail)) return;
    objects.push({ key, label: o.label.trim(), zone: o.zone as string, visual: o.visual as typeof DEMONSTRATION_VISUALS[number],
      role: o.role as 'evidence' | 'support' | 'result', ...(o.detail ? { detail: (o.detail as string).trim() } : {}) });
  }
  const relations: NonNullable<WhiteboardDemonstration['relations']> = [];
  for (const v of Array.isArray(raw.relations) ? raw.relations : []) {
    const r = record(v); const key = claim(r?.key);
    if (!r || !key || !objects.some((o) => o.key === r.from) || !objects.some((o) => o.key === r.to)
      || r?.from === r?.to || r?.label !== undefined && !text(r.label)) return;
    relations.push({ key, from: r.from as string, to: r.to as string, ...(r.label ? { label: r.label as string } : {}) });
  }
  return { zones, objects, ...(relations.length ? { relations } : {}) };
}

export function parseDemonstrationOperations(value: unknown): DemonstrationOperation[] | undefined {
  if (!Array.isArray(value) || !value.length) return;
  const result: DemonstrationOperation[] = [];
  for (const v of value) {
    const op = record(v);
    if (!op || !['reveal', 'move', 'withdraw', 'focus', 'connect'].includes(String(op.type))
      || !Array.isArray(op.keys) || !op.keys.length || !op.keys.every(text) || new Set(op.keys).size !== op.keys.length
      || !text(op.basis) || op.type === 'move' && !text(op.toZone)) return;
    result.push(op.type === 'move' ? { type: 'move', keys: op.keys, toZone: op.toZone as string, basis: op.basis }
      : { type: op.type as 'reveal' | 'withdraw' | 'focus' | 'connect', keys: op.keys, basis: op.basis });
  }
  return result;
}

export function demonstrationContent(scene: WhiteboardDemonstration): string[] {
  return [...scene.zones.map((z) => z.label), ...scene.objects.flatMap((o) => [o.label, ...(o.detail ? [o.detail] : [])]),
    ...(scene.relations ?? []).flatMap((r) => r.label ? [r.label] : [])];
}
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const INK = '#29394f'; const BLUE = '#365fca'; const GREEN = '#16766d';
// The same conservative line widths are used for measurement and SVG output.
function wrap(s: string, width: number, size: number): string[] {
  const lines: string[] = []; let line = ''; let used = 0;
  for (const c of s) {
    const w = /[^\u0000-\u00ff]/.test(c) ? size : size * 0.62;
    if (c === '\n' || used + w > width && line) { lines.push(line); line = ''; used = 0; }
    if (c !== '\n') { line += c; used += w; }
  }
  if (line) lines.push(line);
  return lines;
}
function label(value: string, x: number, y: number, width: number, size = 24, color = INK, weight = 500): string {
  return `<text x="${x}" y="${y}" fill="${color}" font-family="Noto Sans SC" font-size="${size}" font-weight="${weight}">${wrap(value, width, size).map((s, i) => `<tspan x="${x}" y="${y + i * size * 1.35}">${escape(s)}</tspan>`).join('')}</text>`;
}
const sketches: Record<typeof DEMONSTRATION_VISUALS[number], string> = {
  leaf: '<path d="M8 43C-4 16 13 1 47 5C49 34 31 51 8 43Z" fill="#e7f1eb"/><path d="M5 49L40 12M19 34L15 23M28 24L39 26"/>',
  flower: '<path d="M27 16C11-8-7 17 12 29C-7 45 19 61 28 43C41 63 62 43 44 30C63 14 40-7 27 16Z" fill="#eef1fc"/><circle cx="28" cy="29" r="7"/>',
  person: '<circle cx="28" cy="12" r="10"/><path d="M8 53V43C8 17 48 17 48 43V53M28 31V53"/>',
  book: '<path d="M28 12C17 5 10 6 3 8V45C14 43 20 44 28 49C37 44 43 43 53 45V8C46 6 38 5 28 12V49M10 18L20 20M10 28L20 30M36 20L46 18M36 30L46 28"/>',
  checklist: '<path d="M13 5H7V53H49V5H41M17 2H39V12H17Z"/><path d="M14 25L18 29L24 21M29 25H41M14 40L18 44L24 36M29 40H41"/>',
  card: '<path d="M5 7Q28 3 51 7L51 49Q28 53 5 49ZM15 18H41M15 28H41M15 38H33"/>',
  token: '<circle cx="28" cy="28" r="23"/><path d="M16 28H40M28 16V40"/>',
  computer: '<path d="M4 7H52V42H4ZM1 51H55M20 43V51M36 43V51M14 18L21 24L14 30M28 31H39"/>',
  balance: '<path d="M28 6V51M13 52H43M5 16H51M13 16L3 36H23ZM43 16L33 36H53Z"/>',
  beaker: '<path d="M19 3H37M22 3V20L8 45Q5 53 14 53H42Q51 53 48 45L34 20V3M15 33H41M21 43H26M31 36H36"/>',
};
function sketch(visual: typeof DEMONSTRATION_VISUALS[number], compact: boolean): string {
  if (!compact) return sketches[visual];
  // Scale only the curated icon geometry, never its accompanying teaching text.
  return sketches[visual].replace(/\b(d|cx|cy|r)="([^"]+)"/g, (_match, name: string, value: string) =>
    `${name}="${value.replace(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)/g, (n) => String(Number((Number(n) * 0.68).toFixed(3))))}"`);
}
type Pose = { x: number; y: number; opacity: number; zone: string };
function actor(key: string, from: Pose, to: Pose, transition: string, body: string): string {
  return `<g data-scene-key="${escape(key)}" data-scene-transition="${transition}" data-from-x="${from.x}" data-from-y="${from.y}" data-from-opacity="${from.opacity}" transform="translate(${to.x} ${to.y})" opacity="${to.opacity}">${body}</g>`;
}

/** Every snapshot contains only already-taught objects, plus their previous and
 * final poses. It is an ordinary static SVG at rest and a pure clocked scene in
 * playback, so seek/history need no new persisted format or asynchronous work. */
export function compileWhiteboardDemonstration(input: {
  id: string; title: string; demonstration: WhiteboardDemonstration; steps: DemonstrationStep[]; exit: Binding;
}): { actions: BoundAction[]; issues: string[] } {
  const scene = input.demonstration; const issues: string[] = [];
  const actions: BoundAction[] = [];
  const objectMap = new Map(scene.objects.map((o) => [o.key, o]));
  const titleLines = wrap(input.title, 928, 30);
  const top = 32 + titleLines.length * 40;
  const columnWidth = (928 - (scene.zones.length - 1) * 28) / scene.zones.length;
  const objectWidth = columnWidth - 24;
  const compact = scene.zones.length === 4;
  const textX = compact ? 48 : 70;
  const headingHeight = (o: WhiteboardDemonstration['objects'][number]) =>
    Math.max(compact ? 38 : 56, wrap(o.label, objectWidth - textX, 26).length * 35);
  const heights = new Map(scene.objects.map((o) => [o.key, Math.max(66,
    headingHeight(o) + (o.detail ? wrap(o.detail, objectWidth, 24).length * 33 + 10 : 0) + 14)]));
  const memberships = new Map(scene.zones.map((z) => [z.key, scene.objects.filter((o) => o.zone === z.key).map((o) => o.key)]));
  for (const step of input.steps) for (const op of step.operations) if (op.type === 'move') {
    const members = memberships.get(op.toZone);
    for (const key of op.keys) if (members && objectMap.has(key) && !members.includes(key)) members.push(key);
  }
  // A moving object keeps its row in every crossed category/stage. Reserve
  // these lanes before placing static support, so a diagonal shortcut never
  // sweeps an example through another example's already-taught conditions.
  const mobileKeys = new Set(input.steps.flatMap((s) => s.operations.filter((op) => op.type === 'move').flatMap((op) => op.keys)));
  const mobile = scene.objects.filter((o) => mobileKeys.has(o.key));
  const laneZones = new Set<number>();
  for (const object of mobile) {
    const visits = scene.zones.flatMap((z, index) => memberships.get(z.key)!.includes(object.key) ? [index] : []);
    for (let index = Math.min(...visits); index <= Math.max(...visits); index++) laneZones.add(index);
  }
  const laneY = new Map<string, number>(); let laneBottom = top + 63;
  for (const object of mobile) { laneY.set(object.key, laneBottom); laneBottom += heights.get(object.key)! + 12; }
  const positions = new Map<string, Pose>();
  for (const [index, zone] of scene.zones.entries()) {
    let y = laneZones.has(index) ? laneBottom : top + 63;
    for (const key of memberships.get(zone.key)!) {
      const mobileY = laneY.get(key);
      positions.set(`${zone.key}:${key}`, { x: 48 + index * (columnWidth + 28), y: mobileY ?? y, opacity: 1, zone: zone.key });
      if (mobileY === undefined) y += heights.get(key)! + 12;
    }
    if (y > 475 || wrap(zone.label, columnWidth - 12, 24).length > 1) issues.push(`区域“${zone.label}”在24px可读字号下超出连续场景容量`);
  }
  if (columnWidth < 200 || titleLines.length > 2) issues.push('连续演示布局过密，需要分成完整教学阶段');
  for (const [index, step] of input.steps.entries()) {
    const basis = [...new Set(step.operations.map((op) => op.basis))].join('；');
    if (wrap(basis, 928, 24).length > 2) issues.push(`第${index + 1}步依据超出可读的场景说明区，需拆分教学动作`);
  }
  if (issues.length) {
    // Preserve a readable first draft rather than shrinking or dropping facts.
    const fallback = compileWhiteboardReasoning({ id: input.id, title: input.title,
      reasoning: { objects: scene.objects.map((o) => ({ key: o.key, kind: 'text', role: o.role === 'evidence' ? 'condition' : o.role === 'result' ? 'conclusion' : 'step',
        content: `${scene.zones.find((z) => z.key === o.zone)!.label}：${o.label}${o.detail ? `；${o.detail}` : ''}`,
        basis: [...new Set(input.steps.flatMap((s) => s.operations.filter((op) => op.keys.includes(o.key)).map((op) => op.basis)))].join('；') || undefined })) },
      steps: input.steps.map((step) => ({ ...step, reveal: step.operations.filter((op) => op.type === 'reveal').flatMap((op) => op.keys),
        emphasize: step.operations.filter((op) => ['move', 'focus'].includes(op.type)).flatMap((op) => op.keys) })), exit: input.exit });
    return { actions: fallback.actions, issues: [...issues, ...fallback.issues] };
  }
  const poses = new Map<string, Pose>(); const seen = new Set<string>(); const shownZones = new Set<string>();
  const linked = new Set<string>(); let serial = 0;
  for (const [stepIndex, step] of input.steps.entries()) {
    const before = new Map([...poses].map(([key, pose]) => [key, { ...pose }]));
    const beforeLinks = new Set(linked); const focused = new Set<string>();
    for (const op of step.operations) for (const key of op.keys) {
      if (op.type === 'connect') {
        const edge = scene.relations?.find((r) => r.key === key);
        if (!edge || !poses.get(edge.from)?.opacity || !poses.get(edge.to)?.opacity) issues.push(`第${stepIndex + 1}步关系“${key}”缺少已显示端点`);
        else linked.add(key);
        continue;
      }
      const object = objectMap.get(key);
      if (!object) { issues.push(`第${stepIndex + 1}步引用不存在的演示对象“${key}”`); continue; }
      if (op.type === 'reveal') {
        if (poses.get(key)?.opacity) { focused.add(key); continue; }
        const pose = positions.get(`${object.zone}:${key}`)!;
        poses.set(key, { ...pose }); seen.add(key); shownZones.add(object.zone); focused.add(key);
      } else if (!poses.get(key)?.opacity) issues.push(`第${stepIndex + 1}步操作了尚未显示的对象“${key}”`);
      else if (op.type === 'withdraw') {
        if (object.role !== 'support') issues.push(`对象“${key}”是必要条件或结果，不能作为支架撤去`);
        else poses.set(key, { ...poses.get(key)!, opacity: 0 });
      } else if (op.type === 'move') {
        const pose = positions.get(`${op.toZone}:${key}`);
        if (!pose) issues.push(`第${stepIndex + 1}步的目标区域“${op.toZone}”不存在`);
        else { poses.set(key, { ...pose }); shownZones.add(op.toZone); focused.add(key); }
      } else focused.add(key);
    }
    if (!poses.size) continue;
    const usedRelations = [...linked].flatMap((key) => {
      const edge = scene.relations!.find((r) => r.key === key)!;
      const from = poses.get(edge.from)!; const to = poses.get(edge.to)!;
      if (!from.opacity || !to.opacity) return [];
      const oldFrom = before.get(edge.from) ?? from; const oldTo = before.get(edge.to) ?? to;
      const path = (a: Pose, b: Pose) => {
        const rightward = b.x > a.x; const sameColumn = a.x === b.x;
        const x1 = a.x + (sameColumn ? -10 : rightward ? objectWidth + 3 : -3);
        const x2 = b.x + (sameColumn ? -10 : rightward ? -3 : objectWidth + 3);
        const y1 = a.y + heights.get(edge.from)! / 2, y2 = b.y + heights.get(edge.to)! / 2;
        return `M ${x1} ${y1} Q ${sameColumn ? x1 - 22 : (x1 + x2) / 2} ${(y1 + y2) / 2} ${x2} ${y2}`;
      };
      const body = `<path d="${path(from, to)}"${beforeLinks.has(key) ? ` data-from-d="${path(oldFrom, oldTo)}"` : ''} fill="none" stroke="${BLUE}" stroke-width="3"/>`
        + (edge.label ? label(edge.label, (from.x + to.x + objectWidth) / 2 - 70,
          Math.min(from.y, to.y) - 8, 170, 24, BLUE) : '');
      return [actor(`relation:${key}`, { x: 0, y: 0, opacity: beforeLinks.has(key) ? 1 : 0, zone: '' },
        { x: 0, y: 0, opacity: 1, zone: '' }, beforeLinks.has(key) ? 'move' : 'reveal', body)];
    });
    const bodies = [...poses].map(([key, to]) => {
      const object = objectMap.get(key)!; const from = before.get(key) ?? { ...to, opacity: 0 };
      const color = focused.has(key) ? BLUE : object.visual === 'leaf' || object.visual === 'person' ? GREEN : INK;
      const body = `<g fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${sketch(object.visual, compact)}</g>`
        + label(object.label, textX, 25, objectWidth - textX, 26, color, 600)
        + (object.detail ? label(object.detail, 0, headingHeight(object) + 27, objectWidth, 24, INK) : '');
      const transition = !from.opacity && to.opacity ? 'reveal' : !to.opacity && from.opacity ? 'withdraw'
        : from.x !== to.x || from.y !== to.y ? 'move' : 'hold';
      return actor(key, from, to, transition, body);
    });
    const basis = [...new Set(step.operations.map((op) => op.basis))].join('；');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="562.5" viewBox="0 0 1000 562.5" data-teaching-scene="1">`
      + `<rect width="1000" height="562.5" fill="#ffffff"/>`
      + label(input.title, 36, 43, 928, 30, INK, 700)
      + scene.zones.flatMap((zone, index) => shownZones.has(zone.key) ? [label(zone.label, 48 + index * (columnWidth + 28), top + 25, columnWidth - 12, 24, GREEN, 600)] : []).join('')
      + usedRelations.join('') + bodies.join('')
      + label(basis, 36, 493, 928, 24, '#53647a') + '</svg>';
    if (!actions.length) actions.push({ id: `${input.id}:open`, type: 'wb_open', speechId: step.speechId, speechAnchor: step.speechAnchor },
      { id: `${input.id}:page-1:clear`, type: 'wb_clear', speechId: step.speechId, speechAnchor: step.speechAnchor });
    const draw: WbDrawImageAction = { id: `${input.id}:scene-${serial++}`, type: 'wb_draw_image', elementId: `${input.id}:demonstration`,
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, x: 0, y: 0, width: WHITEBOARD_WIDTH, height: WHITEBOARD_HEIGHT };
    actions.push({ ...draw, speechId: step.speechId, speechAnchor: step.speechAnchor });
  }
  for (const object of scene.objects) if (!seen.has(object.key)) issues.push(`演示对象“${object.key}”尚未在讲稿步骤中呈现`);
  for (const relation of scene.relations ?? []) if (!linked.has(relation.key)) issues.push(`演示关系“${relation.key}”尚未在讲稿步骤中建立`);
  if (actions.length) actions.push({ id: `${input.id}:close`, type: 'wb_close', ...input.exit });
  return { actions, issues };
}
