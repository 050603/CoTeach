import type { DocumentBlockCandidate } from './document-comment-types';
import type { DelegatedWorkDocumentAction } from './document-policy';
import { resolveDocumentTextTarget } from './document-target';

function indexBlocks(blocks: DocumentBlockCandidate[]) {
  let offset = 0;
  return blocks.map(block => {
    const start = offset;
    offset += block.text.length + 1;
    return { ...block, start, end: start + block.text.length };
  });
}

/** Translate the first response's source quote through stable editor IDs.
 * Never use the old paragraph number as evidence after an edit or move. */
export function rebaseDocumentActions(
  actions: DelegatedWorkDocumentAction[], before: DocumentBlockCandidate[], after: DocumentBlockCandidate[],
): DelegatedWorkDocumentAction[] | null {
  const original = indexBlocks(before);
  const next: DelegatedWorkDocumentAction[] = [];
  for (const action of actions) {
    if (action.operation === 'none' || action.operation === 'append') { next.push(action); continue; }
    const start = action.anchorBlockId ? original.findIndex(block => block.blockId === action.anchorBlockId) : 0;
    const end = action.anchorEndBlockId ? original.findIndex(block => block.blockId === action.anchorEndBlockId)
      : action.anchorBlockId ? start : original.length - 1;
    if (start < 0 || end < start) return null;
    const range = original.slice(start, end + 1);
    const match = resolveDocumentTextTarget(range.map(block => block.text).join('\n'), action.targetText);
    if (!match.ok) return null;
    const from = match.from + range[0].start, to = match.to + range[0].start;
    const owned = range.filter(block => block.start < to && from < block.end);
    const first = owned[0], last = owned.at(-1);
    if (!first || !last) return null;
    const current = owned.map(old => {
      const candidates = after.filter(block => old.blockId ? block.blockId === old.blockId : block.text === old.text && block.type === old.type);
      return candidates.length === 1 && candidates[0].type === old.type ? candidates[0] : undefined;
    });
    if (!current.every(block => block !== undefined)) return null;
    if (current.some((block, i) => i > 0 && block.blockIndex !== current[i - 1].blockIndex + 1)) return null;
    const currentText = current.map(block => block.text).join('\n');
    const located = resolveDocumentTextTarget(currentText, action.targetText);
    let targetText: string;
    const wholeParagraph = owned.length === 1 && Boolean(first.blockId) && from === first.start && to === first.end
      && /^(?:p|h[1-6]|blockquote)$/.test(first.type);
    if (wholeParagraph) {
      if (!currentText.trim()) return null;
      targetText = currentText;
    } else if (located.ok) {
      targetText = located.text;
    } else {
      // A modified subrange needs its unchanged surrounding text on both
      // sides (or the known paragraph boundary). A table's cell boundaries
      // are not represented in the top-level block snapshot.
      if (located.reason === 'ambiguous' || owned.length !== 1 || !first.blockId || !/^(?:p|h[1-6]|blockquote)$/.test(first.type)) return null;
      const prefix = first.text.slice(0, from - first.start);
      const suffix = first.text.slice(to - first.start);
      if (!currentText.startsWith(prefix) || !currentText.endsWith(suffix) || currentText.length <= prefix.length + suffix.length) return null;
      targetText = currentText.slice(prefix.length, currentText.length - suffix.length);
      if (!targetText.trim() || !resolveDocumentTextTarget(currentText, targetText).ok) return null;
    }
    // Legacy documents without a durable ID can only use a globally unique quote.
    if (!first.blockId || !last.blockId) {
      if (!resolveDocumentTextTarget(after.map(block => block.text).join('\n'), targetText).ok) return null;
      next.push({ ...action, targetText });
    } else {
      next.push({ ...action, targetText, anchorBlockId: first.blockId, anchorEndBlockId: last.blockId });
    }
  }
  return next;
}
