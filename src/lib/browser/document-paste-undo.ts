import { DOCUMENT_BLOCK_ID_ATTRIBUTE, isDocumentBlockId } from '@/lib/ai-collaboration/document-comment-anchor';

/** Inverse of one native paste in Plate's canonical HTML, including any replaced selection. */
export type DocumentPasteUndo = {
  before: string;
  after: string;
  left: string;
  right: string;
  blockId?: string;
};

const CONTEXT = 96;
const blockAttribute = ` ${DOCUMENT_BLOCK_ID_ATTRIBUTE}="`;

function precedingBlock(html: string, offset: number): string | undefined {
  const start = html.lastIndexOf(blockAttribute, offset - blockAttribute.length);
  if (start < 0) return undefined;
  const valueStart = start + blockAttribute.length;
  const end = html.indexOf('"', valueStart);
  const id = end < 0 || end >= offset ? undefined : html.slice(valueStart, end);
  return isDocumentBlockId(id) ? id : undefined;
}

export function captureDocumentPasteUndo(beforeHtml: string, afterHtml: string): DocumentPasteUndo | undefined {
  if (beforeHtml === afterHtml) return undefined;
  const limit = Math.min(beforeHtml.length, afterHtml.length);
  let start = 0;
  let suffix = 0;
  while (start < limit && beforeHtml[start] === afterHtml[start]) start++;
  while (suffix < limit - start && beforeHtml[beforeHtml.length - suffix - 1] === afterHtml[afterHtml.length - suffix - 1]) suffix++;
  const end = afterHtml.length - suffix;
  const blockId = precedingBlock(afterHtml, start);
  return {
    before: beforeHtml.slice(start, beforeHtml.length - suffix),
    after: afterHtml.slice(start, end),
    left: afterHtml.slice(Math.max(0, start - CONTEXT), start),
    right: afterHtml.slice(end, end + CONTEXT),
    ...(blockId ? { blockId } : {}),
  };
}

// Look for the entire captured change. Two unchanged neighbours (including
// document edges), or a matching block identity with an unchanged neighbour,
// can locate it after unrelated edits; ambiguous matches cannot be undone.
function locate(html: string, op: DocumentPasteUndo, segment: string, allowOneSide: boolean): number | null {
  const exact = op.left + segment + op.right;
  if (!exact) return html === '' ? 0 : null;
  let minStart = 0, maxStart = html.length;
  if (op.blockId) {
    // Look up this identity once. Scanning backwards for every occurrence of
    // a repeated short edit could otherwise take quadratic time on the server.
    const marker = blockAttribute + op.blockId + '"';
    const block = html.indexOf(marker);
    if (block < 0 || html.indexOf(marker, block + marker.length) >= 0) return null;
    minStart = block + marker.length;
    const next = html.indexOf(blockAttribute, minStart);
    if (next >= 0) maxStart = next + blockAttribute.length - 1;
  }
  let found: number | null = null;
  const pattern = allowOneSide && segment ? segment : exact;
  for (let at = html.indexOf(pattern); at >= 0; at = html.indexOf(pattern, at + 1)) {
    const start = pattern === segment ? at : at + op.left.length;
    if (start > maxStart) break;
    if (start < minStart) continue;
    const end = start + segment.length;
    const left = op.left ? html.slice(Math.max(0, start - op.left.length), start) === op.left : start === 0;
    const right = op.right ? html.startsWith(op.right, end) : end === html.length;
    if (!(left && right || allowOneSide && op.blockId && (left || right))) continue;
    if (found !== null) return null;
    found = start;
  }
  return found;
}

export function applyDocumentPasteUndo(currentHtml: string, operations: readonly DocumentPasteUndo[]): string | null {
  if (!operations.length) return null;
  let html = currentHtml;
  for (let index = operations.length - 1; index >= 0; index--) {
    const op = operations[index];
    if (op.before === op.after) return null;
    const at = locate(html, op, op.after, true);
    if (at === null) {
      // A confirmed draft can outlive the request returning its withdrawal receipt.
      if (locate(html, op, op.before, false) !== null) continue;
      return null;
    }
    html = html.slice(0, at) + op.before + html.slice(at + op.after.length);
  }
  return html;
}
