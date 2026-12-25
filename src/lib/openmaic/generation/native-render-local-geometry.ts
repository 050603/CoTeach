import type { RenderedElement, VisibleRect } from '@/lib/course-quality-review/render-measurements';
import type { GeneratedSlideContent } from '../types/generation';
import type { NativeRenderPatch } from './native-render-repair';
import type { SlideLayoutAudit, SlideLayoutFinding } from './slide-layout-audit';

type Edit = NativeRenderPatch['edits'][number];
const right = (r: VisibleRect) => r.left + r.width;
const bottom = (r: VisibleRect) => r.top + r.height;
const isOrphanWarning = (issue: string, id: string) =>
  issue.startsWith(`Text layout: native text ${id} has a single-character wrapped line `);

// One DOM Range per inline run can produce several rectangles on a single row.
// Only a short, wrapped final row confirmed by the text compiler may be joined.
function rows(item: RenderedElement) {
  const lines: VisibleRect[] = [];
  for (const rect of [...item.textRects].sort((a, b) => a.top - b.top)) {
    const previous = lines.at(-1);
    if (previous && bottom(previous) - rect.top >= Math.min(previous.height, rect.height) / 2) {
      const left = Math.min(previous.left, rect.left);
      previous.width = Math.max(right(previous), right(rect)) - left;
      previous.left = left;
      previous.height = Math.max(bottom(previous), bottom(rect)) - previous.top;
    } else lines.push({ ...rect });
  }
  return lines;
}

function joinLastLine(item: RenderedElement, box: VisibleRect, measurements: RenderedElement[]): Edit | undefined {
  const lines = rows(item);
  const tail = lines.at(-1), previous = lines.at(-2), size = item.fontSize;
  if (!size || !tail || !previous || tail.width > 2.1 * size || previous.width < 4 * size) return;
  const extra = Math.ceil(tail.width);
  // Keep the original centre. The text compiler already tried expanding right
  // alone. Use both margins without crossing the owning panel or safe canvas.
  const left = box.left - extra / 2, width = box.width + extra;
  if (extra <= 0 || extra > 48 || left < 50 || left + width > 950) return;
  for (const panel of measurements) {
    if (panel.type !== 'shape' || !panel.opaque || panel.box.top > item.box.top || bottom(panel.box) < bottom(item.box)
      || panel.box.left > item.box.left || right(panel.box) < right(item.box)) continue;
    if (left < panel.box.left || left + width > right(panel.box)) return;
  }
  return { elementId: item.id, left, width };
}

// A caption immediately above or below a painted panel can straddle its edge
// by a few pixels. Move only the text, never the panel, its labels or media.
function clearPanel(item: RenderedElement, top: number, panel: VisibleRect): Edit | undefined {
  const glyphs = item.inkRects ?? item.textRects;
  if (!glyphs.length) return;
  const upper = Math.min(...glyphs.map(r => r.top));
  const lower = Math.max(...glyphs.map(bottom));
  const depth = lower > panel.top && upper < panel.top ? lower - panel.top
    : upper < bottom(panel) && lower > bottom(panel) ? upper - bottom(panel) : 0;
  if (!depth || Math.abs(depth) > Math.min(10, (lower - upper) / 3)) return;
  return { elementId: item.id, top: top - Math.sign(depth) * Math.ceil(Math.abs(depth) + 1) };
}

/** At most one combined geometry candidate and one render, before any paid
 * reservation. Unrelated, ambiguous and grouped layouts stay on the old path. */
export function localTextEdits(content: GeneratedSlideContent, audit: SlideLayoutAudit, severe: SlideLayoutFinding[]) {
  const measurements = audit.measurements ?? [];
  const byId = new Map(measurements.map(item => [item.id, item]));
  const edits: Edit[] = [];
  if (!measurements.length || byId.size !== measurements.length) return edits;
  for (const element of content.elements) {
    if (element.type !== 'text' || element.rotate || element.lock || element.vertical || element.outline || element.shadow) continue;
    const item = byId.get(element.id);
    if (!item?.text.trim() || item.type !== 'text' || item.opaque || !item.textRects.length) continue;
    const collisions = severe.filter(finding => finding.elementId === item.id);
    if (collisions.length === 1) {
      const panel = measurements.find(m => m.type === 'shape' && m.opaque && !m.text.trim()
        && collisions[0]!.id.endsWith(`:collision-${m.id}:${item.id}`));
      const edit = panel && clearPanel(item, element.top, panel.box);
      if (edit) edits.push(edit);
    } else if (!collisions.length && content.qualityDiagnostics?.some(issue => isOrphanWarning(issue, item.id))
      && !/<(?:br|code|pre)\b|white-space\s*:/iu.test(element.content)) {
      const edit = joinLastLine(item, element, measurements);
      if (edit) edits.push(edit);
    }
  }
  if (edits.length > 4 || edits.filter(edit => edit.top !== undefined).length !== severe.length) return [];
  return edits;
}

export function verifiedLocalTextEdits(edits: Edit[], initial: SlideLayoutAudit, final: SlideLayoutAudit) {
  return edits.every(edit => {
    const before = initial.measurements?.find(m => m.id === edit.elementId);
    const after = final.measurements?.find(m => m.id === edit.elementId);
    if (!before || !after || !after.textRects.length || after.text !== before.text || after.fontSize !== before.fontSize) return false;
    if (edit.width === undefined) return true;
    const lines = rows(after);
    return lines.length === rows(before).length - 1 && lines.every(r => r.width > 2.1 * (after.fontSize ?? 0));
  });
}

export function resolvedOrphanWarning(issue: string, edits: Edit[]) {
  return edits.some(edit => edit.width !== undefined && isOrphanWarning(issue, edit.elementId));
}
