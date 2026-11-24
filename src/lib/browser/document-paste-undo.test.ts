import { describe, expect, it } from 'vitest';
import { applyDocumentPasteUndo, captureDocumentPasteUndo } from './document-paste-undo';

const p = (id: string, text: string) => `<p data-openpbl-block-id="${id}">${text}</p>`;
const before = p('one', '前<strong>原选区</strong>后') + p('two', '另一个段落');
const pasted = p('one', '前<em>粘贴片段</em>后') + p('two', '另一个段落');
const op = captureDocumentPasteUndo(before, pasted)!;
describe('native paste reversal', () => {
  it('restores exactly the selected rich text, including after serialization and readback', () => {
    expect(applyDocumentPasteUndo(pasted, [JSON.parse(JSON.stringify(op))])).toBe(before);
    expect(applyDocumentPasteUndo(before, [op])).toBe(before);
  });
  it('retains later writing adjacent to and outside the paste', () => {
    const current = pasted.replace('后', '后来写的内容').replace('另一个段落', '已修订的段落');
    expect(applyDocumentPasteUndo(current, [op])).toBe(before.replace('后', '后来写的内容').replace('另一个段落', '已修订的段落'));
  });
  it('restores all batched pastes in reverse and refuses a changed or ambiguous target', () => {
    const second = pasted.replace('另一个段落', '另一个段落，更多材料');
    const more = captureDocumentPasteUndo(pasted, second)!;
    expect(applyDocumentPasteUndo(second, [op, more])).toBe(before);
    expect(applyDocumentPasteUndo(second.replace('粘贴片段', '已经改写'), [op, more])).toBeNull();
    expect(applyDocumentPasteUndo(pasted + pasted, [op])).toBeNull();
  });
  it('preserves identical text in a different block and can restore the initial empty document', () => {
    const withCopy = pasted + p('other', '前<em>粘贴片段</em>后');
    expect(applyDocumentPasteUndo(withCopy, [op])).toBe(before + p('other', '前<em>粘贴片段</em>后'));
    const first = captureDocumentPasteUndo(p('new', ''), p('new', '第一次粘贴'))!;
    expect(applyDocumentPasteUndo(p('new', '第一次粘贴'), [first])).toBe(p('new', ''));
    expect(applyDocumentPasteUndo(p('new', ''), [first])).toBe(p('new', ''));
    expect(applyDocumentPasteUndo('current', [])).toBeNull();
  });
});
