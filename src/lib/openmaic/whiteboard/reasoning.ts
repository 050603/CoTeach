import type { Action, SpeechAnchor, WbDrawTextAction } from '../types/action';
import { minimumWhiteboardTextHeight, WHITEBOARD_HEIGHT, WHITEBOARD_WIDTH, measureWhiteboardCode, getWhiteboardActionBox } from './layout';

export const REASONING_REPRESENTATIONS = ['formula-derivation', 'worked-example', 'causal-process',
  'concept-contrast', 'code-evolution', 'structure'] as const;
export type WhiteboardTeachingIntent = {
  question: string;
  reason: string;
  representation: typeof REASONING_REPRESENTATIONS[number];
  /** Exact adopted source passages supporting this explanation, not invented citations. */
  sourceBasis: string[];
};
export type WhiteboardReasoningObject = {
  key: string;
  kind: 'text' | 'formula' | 'code' | 'image';
  role: 'condition' | 'step' | 'conclusion';
  content?: string;
  latex?: string;
  code?: string;
  language?: string;
  src?: string;
  aspectRatio?: number;
  /** The reason this change is valid; displayed beside the current reasoning. */
  basis?: string;
  dependsOn?: string[];
  /** Evolve one visible code block in place; earlier versions remain seekable. */
  replaces?: string;
};
export type WhiteboardReasoning = { objects: WhiteboardReasoningObject[] };
export type ReasoningBinding = { speechId: string; speechAnchor: SpeechAnchor };
export type ReasoningStep = ReasoningBinding & { reveal: string[]; emphasize?: string[] };
export type WhiteboardFormulaMeasurements = Record<string, { width: number; height: number }>;
type BoundAction = Action & ReasoningBinding;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function text(value: unknown): value is string { return typeof value === 'string' && Boolean(value.trim()); }
/** Some JSON authors escape the entire LaTeX source twice. Decode only a
 * consistent extra transport layer, including its aligned-row separators. */
export function normalizeReasoningLatex(latex: string): string {
  const doubledCommand = /(^|[^\\])\\\\(?:frac|cdots|ldots|sqrt|sum|text|left|right|begin|end|times|cdot)\b/u;
  const singleCommand = /(^|[^\\])\\[A-Za-z]+/u;
  return doubledCommand.test(latex) && !singleCommand.test(latex) ? latex.replace(/\\\\/g, '\\') : latex;
}
export function parseWhiteboardTeachingIntent(value: unknown): WhiteboardTeachingIntent | undefined {
  const raw = record(value);
  if (!raw || !text(raw.question) || !text(raw.reason)
    || !REASONING_REPRESENTATIONS.includes(raw.representation as WhiteboardTeachingIntent['representation'])
    || !Array.isArray(raw.sourceBasis) || !raw.sourceBasis.length || !raw.sourceBasis.every(text)) return undefined;
  return { question: raw.question.trim(), reason: raw.reason.trim(),
    representation: raw.representation as WhiteboardTeachingIntent['representation'], sourceBasis: raw.sourceBasis.map((item) => item.trim()) };
}

/** Reject malformed declarations intact; never silently prune a premise or dependency. */
export function parseWhiteboardReasoning(value: unknown): WhiteboardReasoning | undefined {
  const raw = record(value);
  if (!Array.isArray(raw?.objects) || !raw.objects.length) return undefined;
  const keys = new Set<string>();
  const objects: WhiteboardReasoningObject[] = [];
  for (const value of raw.objects) {
    const item = record(value);
    if (!item || !text(item.key) || keys.has(item.key) || !['text', 'formula', 'code', 'image'].includes(String(item.kind))
      || !['condition', 'step', 'conclusion'].includes(String(item.role))
      || item.basis !== undefined && !text(item.basis)
      || item.replaces !== undefined && (item.kind !== 'code' || !text(item.replaces))
      || item.dependsOn !== undefined && (!Array.isArray(item.dependsOn) || !item.dependsOn.every(text))
      || item.kind === 'text' && !text(item.content) || item.kind === 'formula' && !text(item.latex)
      || item.kind === 'code' && (!text(item.code) || !text(item.language))
      || item.kind === 'image' && (!text(item.src) || typeof item.aspectRatio !== 'number' || !Number.isFinite(item.aspectRatio) || item.aspectRatio <= 0)) return undefined;
    keys.add(item.key);
    objects.push({ key: item.key, kind: item.kind as WhiteboardReasoningObject['kind'], role: item.role as WhiteboardReasoningObject['role'],
      ...(item.kind === 'text' ? { content: item.content as string } : {}),
      ...(item.kind === 'formula' ? { latex: normalizeReasoningLatex(item.latex as string) } : {}),
      ...(item.kind === 'code' ? { code: item.code as string, language: item.language as string } : {}),
      ...(item.kind === 'image' ? { src: item.src as string, aspectRatio: item.aspectRatio as number } : {}),
      ...(item.basis ? { basis: item.basis as string } : {}),
      ...(item.replaces ? { replaces: item.replaces as string } : {}),
      ...(item.dependsOn ? { dependsOn: item.dependsOn as string[] } : {}) });
  }
  if (objects.some((item) => item.dependsOn?.some((key) => key === item.key || !keys.has(key)))) return undefined;
  for (const item of objects) {
    const visited = new Set([item.key]);
    let predecessor = item.replaces;
    while (predecessor) {
      const target = objects.find((object) => object.key === predecessor);
      if (!target || target.kind !== 'code' || visited.has(predecessor)) return undefined;
      visited.add(predecessor);
      predecessor = target.replaces;
    }
  }
  return { objects };
}

export function whiteboardReasoningElementId(id: string, key: string): string {
  return `${id}:reasoning:${encodeURIComponent(key)}`;
}

const X = 50;
const WIDTH = WHITEBOARD_WIDTH - X * 2;
const GAP = 24;
const INK = '#1e293b';
const ACCENT = '#1d4ed8';
function escape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/\r?\n/g, '<br/>');
}
function note(id: string, content: string, size = 24): WbDrawTextAction {
  const action: WbDrawTextAction = { id, elementId: id, type: 'wb_draw_text', content: `<p>${escape(content)}</p>`,
    x: X, y: 0, width: WIDTH, height: 0, fontSize: size, fontName: 'Noto Sans SC', color: INK };
  action.height = minimumWhiteboardTextHeight(action, WIDTH);
  return action;
}

/** Measured semantic board construction; geometry and IDs never come from the model. */
export function compileWhiteboardReasoning(input: {
  id: string;
  title: string;
  teaching?: WhiteboardTeachingIntent;
  reasoning: WhiteboardReasoning;
  steps: ReasoningStep[];
  exit: ReasoningBinding;
  formulaMeasurements?: WhiteboardFormulaMeasurements;
}): { actions: BoundAction[]; issues: string[] } {
  const issues: string[] = [];
  const actions: BoundAction[] = [];
  const add = (action: Action, binding: ReasoningBinding) => actions.push({ ...action,
    speechId: binding.speechId, speechAnchor: binding.speechAnchor });
  // The spoken teaching question remains in the contract; the visible title
  // names this derivation while condition objects retain the actual problem.
  const heading = note(`${input.id}:title`, input.title, 30);
  const top = 28 + heading.height! + GAP;
  const bottom = WHITEBOARD_HEIGHT - 28;
  const objects = new Map(input.reasoning.objects.map((item) => [item.key, item]));
  const codeRoot = (item: WhiteboardReasoningObject) => {
    const visited = new Set<string>();
    while (item.replaces && objects.has(item.replaces) && !visited.has(item.key)) {
      visited.add(item.key);
      item = objects.get(item.replaces)!;
    }
    return item.key;
  };
  type Block = { draws: Action[]; height: number };
  const blocks = new Map<string, Block>();
  for (const item of objects.values()) {
    const id = whiteboardReasoningElementId(input.id, item.key);
    let draw: Action;
    if (item.kind === 'text') draw = note(id, item.content!);
    else if (item.kind === 'formula') {
      const measured = input.formulaMeasurements?.[item.latex!];
      if (!measured || !Number.isFinite(measured.width) || !Number.isFinite(measured.height) || measured.width <= 0 || measured.height <= 0) {
        issues.push(`公式“${item.key}”缺少实际渲染度量，尚未核验可读布局`);
        continue;
      }
      draw = { id, elementId: id, type: 'wb_draw_latex', latex: item.latex!, x: X, y: 0,
        width: measured.width, height: measured.height, color: INK };
    } else if (item.kind === 'code') {
      const measured = measureWhiteboardCode(item.code!, 24);
      draw = { id, elementId: whiteboardReasoningElementId(input.id, codeRoot(item)), type: 'wb_draw_code', code: item.code!, language: item.language!,
        x: X, y: 0, width: Math.max(measured.width, 480), height: measured.height, fontSize: 24 };
    } else {
      const width = Math.min(WIDTH, 240 * item.aspectRatio!);
      draw = { id, elementId: id, type: 'wb_draw_image', src: item.src!, x: X, y: 0, width, height: width / item.aspectRatio! };
    }
    const height = 'height' in draw ? draw.height! : 0;
    const draws: Action[] = [draw];
    let total = height;
    if (item.basis) {
      const basis = { ...note(`${id}:basis`, item.basis), y: height + 8 };
      draws.push(basis);
      total += 8 + basis.height!;
    }
    if ('width' in draw && draw.width! > WIDTH || total > bottom - top) {
      issues.push(`对象“${item.key}”在可读字号下超出单板容量，完整内容保留在板书合同中`);
      continue;
    }
    blocks.set(item.key, { draws, height: total });
  }
  // Reserve the largest version before the first reveal; an edit never moves earlier content.
  for (const item of objects.values()) {
    if (item.kind !== 'code') continue;
    const family = [...objects.values()].filter((other) => other.kind === 'code' && codeRoot(other) === codeRoot(item));
    const members = family.flatMap((other) => blocks.has(other.key) ? [blocks.get(other.key)!] : []);
    const width = Math.max(...members.map((block) => (block.draws[0] as Extract<Action, { type: 'wb_draw_code' }>).width!));
    const height = Math.max(...members.map((block) => (block.draws[0] as Extract<Action, { type: 'wb_draw_code' }>).height!));
    const total = Math.max(...members.map((block) => height + (block.draws[1] ? 8 + (block.draws[1] as WbDrawTextAction).height! : 0)));
    const block = blocks.get(item.key);
    if (!block) continue;
    block.draws[0] = { ...block.draws[0], width, height } as Action;
    if (block.draws[1]) block.draws[1] = { ...block.draws[1], y: height + 8 } as Action;
    block.height = total;
  }
  const seen = new Set<string>();
  const placed = new Map<string, Action[]>();
  let page = 0;
  let cursor = top;
  let serial = 0;
  let emphasized = new Set<string>();
  const activeCodeKey = (key: string) => [...placed.keys()].find((placedKey) => objects.get(placedKey)?.kind === 'code'
    && codeRoot(objects.get(placedKey)!) === codeRoot(objects.get(key)!));
  const contextLayout = (keys: Set<string>) => {
    const draws: Array<{ key: string; draw: Action }> = [];
    let x = X;
    let y = 0;
    let rowHeight = 0;
    for (const key of keys) {
      // A continuation reuses the known fact/result, not its already spoken justification.
      const source = blocks.get(key)?.draws[0];
      if (!source || !('width' in source) || !('height' in source)) continue;
      const plain = source.type === 'wb_draw_text' ? source.content.replace(/<[^>]*>/g, '') : undefined;
      const natural = plain ? [...plain].reduce((width, character) => width + 24 * (/[^\u0000-\u00ff]/.test(character) ? 1 : 0.6), 0) + 20 : source.width!;
      const width = Math.min(source.width!, Math.ceil(natural));
      if (x !== X && x + width > X + WIDTH) { y += rowHeight + GAP; x = X; rowHeight = 0; }
      const height = source.type === 'wb_draw_text' ? minimumWhiteboardTextHeight(source, width) : source.height!;
      draws.push({ key, draw: { ...source, x, y, width, height } as Action });
      x += width + GAP;
      rowHeight = Math.max(rowHeight, height);
    }
    return { draws, height: draws.length ? y + rowHeight + GAP : 0 };
  };
  const write = (key: string, binding: ReasoningBinding, active: boolean) => {
    const block = blocks.get(key);
    if (!block) return;
    const draws = block.draws.map((draw) => ({ ...draw, y: cursor + ('y' in draw ? draw.y : 0),
      ...((draw.type === 'wb_draw_text' || draw.type === 'wb_draw_latex') ? { color: active ? ACCENT : INK } : {}) } as Action));
    placed.set(key, draws);
    draws.forEach((draw) => add({ ...draw, id: `${draw.id}:write-${serial++}` }, binding));
    cursor += block.height + GAP;
  };
  const recolor = (key: string, active: boolean, binding: ReasoningBinding) => {
    for (const draw of placed.get(key) ?? []) {
      if (draw.type === 'wb_draw_text' || draw.type === 'wb_draw_latex') add({ ...draw,
        id: `${draw.id}:focus-${serial++}`, color: active ? ACCENT : INK }, binding);
    }
  };
  for (const [index, step] of input.steps.entries()) {
    const reveal = [...new Set(step.reveal)];
    const focus = step.emphasize ?? reveal;
    let valid = true;
    if (index === 0 && reveal.some((key) => objects.get(key)?.role === 'conclusion')
      && input.reasoning.objects.some((item) => item.role === 'step')) {
      issues.push('推演结论在第一步提前展示，尚未展开必要过程');
      valid = false;
    }
    const thisStep = new Set<string>();
    for (const key of reveal) {
      const object = objects.get(key);
      if (!object || !blocks.has(key)) { issues.push(`第 ${index + 1} 步无法显示对象“${key}”`); valid = false; continue; }
      if (object.dependsOn?.some((dependency) => !seen.has(dependency) && !thisStep.has(dependency))) {
        issues.push(`第 ${index + 1} 步的“${key}”先于必要条件或中间结果出现`); valid = false;
      }
      if (object.replaces && !seen.has(object.replaces)) {
        issues.push(`第 ${index + 1} 步修改了尚未显示的代码“${object.replaces}”`); valid = false;
      }
      thisStep.add(key);
    }
    if (focus.some((key) => !seen.has(key) && !thisStep.has(key))) {
      issues.push(`第 ${index + 1} 步强调了尚未显示的对象`); valid = false;
    }
    if (!valid) continue;
    const fresh = reveal.filter((key) => !seen.has(key));
    const fullHeight = fresh.reduce((sum, key) => sum + blocks.get(key)!.height + GAP, 0);
    const height = fresh.reduce((sum, key) => sum + (objects.get(key)?.replaces && activeCodeKey(key)
      ? 0 : blocks.get(key)!.height + GAP), 0);
    const needed = [...reveal, ...focus, ...fresh.flatMap((key) => objects.get(key)?.dependsOn ?? [])];
    const missingContext = needed.some((key) => seen.has(key) && !placed.has(key)
      && !fresh.some((freshKey) => objects.get(freshKey)?.replaces === key));
    const replacementOverlaps = fresh.some((key) => {
      if (!objects.get(key)?.replaces) return false;
      const previousKey = activeCodeKey(key);
      const previous = previousKey ? placed.get(previousKey)?.[0] : undefined;
      const box = previous ? getWhiteboardActionBox(previous) : undefined;
      if (!box) return false;
      const reservedBottom = box.top + blocks.get(key)!.height;
      return [...placed].some(([otherKey, draws]) => otherKey !== previousKey && draws.some((draw) => {
        const other = getWhiteboardActionBox(draw);
        return other && other.top < reservedBottom + GAP && other.top + other.height > box.top - GAP;
      }));
    });
    if (!page || cursor + height - GAP > bottom || missingContext || replacementOverlaps) {
      // Carry only already taught premises and actual dependencies; never future answers.
      const context = new Set<string>();
      const visit = (requestedKey: string) => {
        const key = objects.get(requestedKey)?.kind === 'code' && objects.get(requestedKey)?.role === 'condition'
          ? activeCodeKey(requestedKey) ?? requestedKey : requestedKey;
        if (!seen.has(key) || context.has(key)) return;
        context.add(key);
      };
      for (const item of objects.values()) if (item.role === 'condition') visit(item.key);
      for (const key of fresh) for (const dependency of objects.get(key)?.dependsOn ?? []) visit(dependency);
      for (const key of [...reveal, ...focus]) visit(key);
      for (const key of fresh) if (objects.get(key)?.replaces) {
        for (const contextKey of context) if (objects.get(contextKey)?.kind === 'code'
          && codeRoot(objects.get(contextKey)!) === codeRoot(objects.get(key)!)) context.delete(contextKey);
      }
      const continuation = contextLayout(context);
      if (top + continuation.height + fullHeight - GAP > bottom) {
        issues.push(`第 ${index + 1} 步及其必要上下文超出单板容量，需要局部拆分推演`);
        continue;
      }
      if (!page) add({ id: `${input.id}:open`, type: 'wb_open' }, step);
      page++;
      add({ id: `${input.id}:page-${page}:clear`, type: 'wb_clear' }, step);
      add({ ...heading, id: `${input.id}:page-${page}:title`, y: 28 }, step);
      cursor = top;
      placed.clear();
      for (const { key, draw } of continuation.draws) {
        const positioned = { ...draw, y: top + ('y' in draw ? draw.y : 0),
          ...((draw.type === 'wb_draw_text' || draw.type === 'wb_draw_latex') ? { color: INK } : {}) } as Action;
        placed.set(key, [positioned]);
        add({ ...positioned, id: `${draw.id}:context-${serial++}` }, step);
      }
      cursor += continuation.height;
      emphasized = new Set();
    }
    for (const key of emphasized) if (!focus.includes(key)) recolor(key, false, step);
    for (const key of fresh) {
      const replaced = objects.get(key)?.replaces;
      const previousKey = replaced ? activeCodeKey(key) : undefined;
      const previous = previousKey ? placed.get(previousKey) : undefined;
      if (previous?.length) {
        for (const draw of previous.slice(1)) if ('elementId' in draw && draw.elementId) {
          add({ id: `${input.id}:remove-basis-${serial++}`, type: 'wb_delete', elementId: draw.elementId }, step);
        }
        const nextCursor = cursor;
        cursor = 'y' in previous[0] ? previous[0].y : top;
        write(key, step, focus.includes(key));
        cursor = nextCursor;
        placed.delete(previousKey!);
      } else write(key, step, focus.includes(key));
      seen.add(key);
    }
    for (const key of focus) if (!fresh.includes(key)) {
      if (!placed.has(key)) {
        issues.push(`第 ${index + 1} 步回看对象“${key}”已在前一板，当前板缺少该上下文`);
      } else recolor(key, true, step);
    }
    emphasized = new Set(focus);
  }
  for (const item of objects.values()) if (!seen.has(item.key)) issues.push(`板书对象“${item.key}”未在讲解中展示`);
  if (!input.reasoning.objects.some((item) => item.role === 'conclusion')) issues.push('推演缺少明确结论');
  if (page) add({ id: `${input.id}:close`, type: 'wb_close' }, input.exit);
  return { actions, issues: [...new Set(issues)] };
}
