import type { Action, SpeechAction, WhiteboardAction } from '../types/action';
import { orderedActionExecutionEntries } from './action-timeline';
import { findSpeechCueAnchorRange } from '../generation/speech-cue-boundaries';
import { editWhiteboardCodeLines } from './code-lines';
import type { CodeLine } from '@openmaic/dsl';

export type WhiteboardDrawingFrame = { progress: number; previousCode?: string };
export const WHITEBOARD_ERASE_FRAME = '__whiteboard_erase__';
export type WhiteboardDrawingCue = {
  elementId: string;
  trigger: number;
  start: number;
  end: number;
  previousCode?: string;
};

/** Cheap candidate check only; the renderer still validates the entire SVG
 * before inlining it. Host-compiled URI scenes need no whole-image decoding. */
export function isWhiteboardDemonstrationSource(src: string): boolean {
  if (!src.startsWith('data:image/svg+xml')) return false;
  const comma = src.indexOf(',');
  if (comma < 0) return false;
  try {
    const beginning = /;base64/i.test(src.slice(0, comma)) ? atob(src.slice(comma + 1)).slice(0, 4096) : src.slice(comma + 1, comma + 4097);
    return /data-teaching-scene(?:=|%3d)(?:"|'|%22|%27)1(?:"|'|%22|%27)/i.test(beginning);
  } catch { return false; }
}

/** Ignore emphasis-only redraws, while retaining real content/geometry changes. */
export function whiteboardDrawingPayload(action: WhiteboardAction): string {
  const { id: _id, speechId: _speechId, speechAnchor: _anchor, speechOffsetMs: _offset,
    color: _color, fillColor: _fill, ...content } = action as WhiteboardAction & { color?: string; fillColor?: string };
  return JSON.stringify(content);
}

export function whiteboardDrawingDuration(action: WhiteboardAction): number {
  if (action.type === 'wb_draw_text') return Math.min(2000, Math.max(420,
    [...action.content.replace(/<[^>]*>/g, '')].length * 42));
  if (action.type === 'wb_draw_line') return Math.min(900, Math.max(240,
    Math.hypot(action.endX - action.startX, action.endY - action.startY) * 2));
  if (action.type === 'wb_draw_code') return Math.min(2800, Math.max(650, action.code.length * 24));
  if (action.type === 'wb_draw_latex') return Math.min(1600, Math.max(650, action.latex.length * 22));
  if (action.type === 'wb_draw_image') {
    if (!action.src.startsWith('data:image/svg+xml')) return 650;
    // Scene actors share one visual beat, regardless of how many paths the
    // host compiler needs to draw their complete geometry.
    if (isWhiteboardDemonstrationSource(action.src)) return 1150;
    return 850;
  }
  return 800;
}

/** Plan writing inside the existing spoken interval. This never changes a cue,
 * speech, saved action or page. Character mode uses actual browser TTS events. */
export function planWhiteboardDrawing(input: {
  actions: readonly Action[];
  speech: SpeechAction;
  duration: number;
  byCharacter?: boolean;
}): WhiteboardDrawingCue[] {
  const entries = orderedActionExecutionEntries(input.actions);
  const visible = new Map<string, WhiteboardAction>();
  const codeLines = new Map<string, CodeLine[]>();
  const groups = new Map<number, Array<{ action: WhiteboardAction; elementId: string; previousCode?: string }>>();
  const boundaries = new Set<number>([input.duration]);
  for (const entry of entries) {
    const action = entry.action;
    if (!action.type.startsWith('wb_')) continue;
    const board = action as WhiteboardAction;
    if (board.speechId && entry.speechBindingValid === false) continue;
    let position: number | undefined;
    if (board.speechId === input.speech.id && entry.speechBindingValid !== false) {
      position = input.byCharacter
        ? (board.speechAnchor ? findSpeechCueAnchorRange(input.speech.text, board.speechAnchor)?.start : undefined)
        : entry.speechOffsetMs;
      if (position !== undefined && position >= 0 && position <= input.duration) boundaries.add(position);
    }
    if (board.type === 'wb_clear') { visible.clear(); codeLines.clear(); continue; }
    if (board.type === 'wb_delete') { visible.delete(board.elementId); codeLines.delete(board.elementId); continue; }
    if (board.type === 'wb_edit_code') {
      const previous = visible.get(board.elementId);
      const lines = codeLines.get(board.elementId);
      if (previous?.type !== 'wb_draw_code' || !lines) continue;
      const edited = editWhiteboardCodeLines(lines, board);
      if (edited === lines) continue;
      codeLines.set(board.elementId, edited);
      const updated = { ...previous, code: edited.map((line) => line.content).join('\n') };
      visible.set(board.elementId, updated);
      if (position !== undefined && position >= 0 && position <= input.duration) {
        const group = groups.get(position) ?? [];
        group.push({ action: updated, elementId: board.elementId, previousCode: previous.code });
        groups.set(position, group);
      }
      continue;
    }
    if (!board.type.startsWith('wb_draw_')) continue;
    const draw = board as Extract<WhiteboardAction, { type: `wb_draw_${string}` }>;
    const elementId = draw.elementId || draw.id;
    const previous = visible.get(elementId);
    visible.set(elementId, draw);
    if (draw.type === 'wb_draw_code') codeLines.set(elementId, draw.code.split('\n').map((content, index) => ({ id: `L${index + 1}`, content })));
    if (position === undefined || position < 0 || position > input.duration
      || previous && whiteboardDrawingPayload(previous) === whiteboardDrawingPayload(draw)) continue;
    // Already taught context is immediately readable on a continuation board.
    if (/:context-\d+$/.test(draw.id)) continue;
    const group = groups.get(position) ?? [];
    group.push({ action: draw, elementId,
      ...(previous?.type === 'wb_draw_code' && draw.type === 'wb_draw_code' ? { previousCode: previous.code } : {}) });
    groups.set(position, group);
  }
  const sortedBoundaries = [...boundaries].sort((a, b) => a - b);
  return [...groups].flatMap(([trigger, objects]) => {
    const next = sortedBoundaries.find((position) => position > trigger) ?? input.duration;
    const natural = objects.map(({ action }) => whiteboardDrawingDuration(action));
    const total = natural.reduce((sum, value) => sum + value, 0);
    // Leave a short reading beat; densely placed anchors compress the motion,
    // never delay later reasoning or expose future objects to make room.
    const available = Math.max(0, next - trigger);
    const budget = input.byCharacter ? available * 0.85 : Math.min(total, available * 0.88);
    let cursor = trigger;
    return objects.map(({ elementId, previousCode }, index) => {
      const start = cursor;
      cursor += total ? budget * natural[index] / total : 0;
      return { elementId, trigger, start, end: cursor, ...(previousCode !== undefined ? { previousCode } : {}) };
    });
  });
}

export function whiteboardDrawingFrame(cues: readonly WhiteboardDrawingCue[], position: number): Record<string, WhiteboardDrawingFrame> {
  const frame: Record<string, WhiteboardDrawingFrame> = {};
  for (const cue of cues) {
    if (position < cue.trigger) continue;
    frame[cue.elementId] = { progress: cue.end <= cue.start ? 1 : Math.max(0, Math.min(1,
      (position - cue.start) / (cue.end - cue.start))),
    ...(cue.previousCode !== undefined ? { previousCode: cue.previousCode } : {}) };
  }
  return frame;
}
