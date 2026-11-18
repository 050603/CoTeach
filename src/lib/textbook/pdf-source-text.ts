import type { DocumentBlock } from '@/lib/openmaic/document/types';
import type { TextbookPdfPageReport } from './pdf-parser';

type SourceLine = TextbookPdfPageReport['localBlocks'][number];
const vertical = new Map(Array.from('︐︑︒︓︔︕︖︰', (character, index) => [character, '，、。：；！？：'[index]]));

function sourceLines(page: TextbookPdfPageReport, box: NonNullable<DocumentBlock['bbox']>): SourceLine[] {
  if (page.diagnostics.some(code => ['GARBLED_TEXT', 'ROTATED_CONTENT', 'SCANNED_OR_OUTLINED_TEXT'].includes(code))) return [];
  return page.localBlocks.filter(({ bbox: line }) => {
    const centerY = line.y + line.height / 2;
    const centerX = line.x + line.width / 2;
    const overlap = Math.min(line.x + line.width, box.x + box.width + .012) - Math.max(line.x, box.x - .012);
    return centerY >= box.y - .004 && centerY <= box.y + box.height + .004
      && centerX >= box.x - .008 && centerX <= box.x + box.width + .008 && overlap >= line.width * .68;
  });
}

function sourceParagraph(lines: SourceLine[]): string {
  return lines.reduce((text, line) => {
    const next = line.text.trim().replace(/[︐︑︒︓︔︕︖︰]/gu, character => vertical.get(character)!);
    return text + (/[\p{Script=Latin}\d)]$/u.test(text) && /^[\p{Script=Latin}\d(]/u.test(next) ? ' ' : '') + next;
  }, '');
}

const comparable = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Correct a merged text result that spans two separately located source boxes. */
export function splitPdfTextRegions(page: TextbookPdfPageReport, blocks: DocumentBlock[]): Map<DocumentBlock, string> {
  const repairs = new Map<DocumentBlock, string>();
  const textBlocks = blocks.filter(block => block.type === 'text' && block.bbox && !block.metadata?.isHeaderFooter);
  for (const empty of textBlocks.filter(block => !block.text?.trim() && block.bbox!.height < .06)) {
    const right = empty.bbox!;
    const lines = sourceLines(page, right);
    if (lines.length !== 1) continue;
    const rightText = sourceParagraph(lines);
    const rightKey = comparable(rightText);
    if (rightKey.length < 4) continue;
    const matches = textBlocks.filter(block => {
      const left = block.bbox!;
      return Boolean(block.text?.trim()) && !repairs.has(block) && left.height < .09 && left.x + left.width <= right.x + .004
        && Math.abs(left.y - right.y) <= .025 && comparable(block.text!).endsWith(rightKey);
    }).flatMap(block => {
      const leftText = sourceParagraph(sourceLines(page, block.bbox!));
      return leftText && comparable(leftText + rightText) === comparable(block.text!) ? [{ block, leftText }] : [];
    });
    if (matches.length !== 1) continue;
    repairs.set(matches[0].block, matches[0].leftText);
    repairs.set(empty, rightText);
  }
  return repairs;
}

/** Edit distance is used only after a layout match, with a fixed input bound. */
function similar(left: string, right: string): boolean {
  if (left === right) return true;
  if (Math.max(left.length, right.length) > 1600) return false;
  const budget = Math.floor(Math.max(left.length, right.length) * .17);
  if (Math.abs(left.length - right.length) > budget) return false;
  let row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 0; i < left.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < right.length; j++) next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + Number(left[i] !== right[j])));
    row = next;
  }
  return row[right.length] <= budget;
}

function referenceCodes(text: string): Set<string> {
  return new Set(text.normalize('NFKC').match(/(?<![A-Za-z\d])\d{1,3}[A-Z]{2,5}\d{1,4}(?![A-Za-z\d])/gu) ?? []);
}

/** Keep OCR layout and assets. Substitute text only for the corresponding visible PDF region. */
export function comparePdfSourceText(page: TextbookPdfPageReport, block: DocumentBlock): {
  content?: string; diagnostic?: string; missingReferenceCodes?: string[];
} {
  if (!block.bbox || !block.text?.trim() || block.metadata?.isHeaderFooter || !['text', 'table'].includes(block.type)) return {};
  const lines = sourceLines(page, block.bbox);
  if (!lines.length) return {};
  if (block.type === 'table') {
    const expected = referenceCodes(lines.map(line => line.text).join(' '));
    const observed = referenceCodes(block.text);
    const missing = [...expected].filter(code => !observed.has(code));
    return expected.size >= 2 && observed.size >= 2 && missing.length
      ? { diagnostic: 'PDF_TABLE_REFERENCE_CODE_MISMATCH', missingReferenceCodes: missing } : {};
  }
  // Preserve provider markup for real math and superscript reference marks.
  if (/\$[^$]+\$/u.test(block.text)) return {};
  const content = sourceParagraph(lines);
  const native = comparable(content), recognized = comparable(block.text);
  if (!native || !recognized) return {};
  if (similar(native, recognized)) return { content };
  const lengthRatio = Math.min(native.length, recognized.length) / Math.max(native.length, recognized.length);
  return lengthRatio >= .85 && native.length >= 12
    ? { diagnostic: 'PDF_TEXT_LAYER_CONFLICT' } : {};
}
