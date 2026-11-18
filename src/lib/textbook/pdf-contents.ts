import type { TextbookPdfPageReport } from './pdf-parser';
import type { ParsedTextbookBlock } from './types';

type ContentsEntry = { title: string; printedPage: number; indent: number };
type Contents = { pages: Set<number>; entries: ContentsEntry[] };
export type PdfContentsAnchor = { level: number; title: string };

export function pdfContentsTitle(text: string): boolean {
  return /^(?:目[錄录]|(?:tableof)?contents)$/iu.test(text.replace(/\s+/gu, ''));
}

function titleKey(text: string): string {
  return text.replace(/\$\^\{\d+\}\$\s*$/u, '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function readEntries(page: TextbookPdfPageReport): ContentsEntry[] {
  const entries: ContentsEntry[] = [];
  const lines = page.localBlocks.filter(line => line.bbox.y >= .07 && line.bbox.y <= .93);
  const pageNumbers = lines.filter(line => /^\d{1,4}$/u.test(line.text.trim()) && line.bbox.x >= .55);
  for (const line of lines) {
    const inline = line.text.trim().match(/^(.+?)\s*[.．·…]{2,}\s*(\d{1,4})$/u);
    if (inline) {
      entries.push({ title: inline[1].trim(), printedPage: Number(inline[2]), indent: line.bbox.x });
      continue;
    }
    if (line.bbox.x >= .55 || !/[\p{L}]/u.test(line.text) || line.text.length > 100) continue;
    const numeric = pageNumbers.filter(number => Math.abs(number.bbox.y - line.bbox.y) <= .005
      && number.bbox.x - line.bbox.x - line.bbox.width >= .06);
    if (numeric.length === 1) entries.push({ title: line.text.trim(), printedPage: Number(numeric[0].text), indent: line.bbox.x });
  }
  return entries;
}

/** Continuation pages require a run of aligned title/page-number pairs. */
export function readPdfContents(pages: TextbookPdfPageReport[]): Contents {
  const result: Contents = { pages: new Set(), entries: [] };
  for (const [index, page] of pages.entries()) {
    const title = page.localBlocks.slice(0, 7).some(line => line.bbox.y < .35 && pdfContentsTitle(line.text));
    const entries = readEntries(page);
    const follows = index > 0 && result.pages.has(pages[index - 1].pageNumber);
    const continuing = follows && entries.length >= 4
      && entries[0].printedPage >= (result.entries.at(-1)?.printedPage ?? 0)
      && entries.every((entry, i) => i === 0 || entry.printedPage >= entries[i - 1].printedPage);
    if (title || continuing) {
      result.pages.add(page.pageNumber);
      result.entries.push(...entries);
    }
  }
  return result;
}

function contentsLevel(entry: ContentsEntry, indents: number[]): number {
  const dotted = entry.title.normalize('NFKC').match(/^(\d+(?:\.\d+)+)(?=\s|[\p{L}])/u);
  if (dotted) return dotted[1].split('.').length;
  if (/^(?:第\s*[零〇一二两兩三四五六七八九十百\d]+\s*[編编篇部章]|chapter\s+\w+)/iu.test(entry.title)) return 1;
  return Math.max(1, indents.findIndex(indent => Math.abs(indent - entry.indent) < .035) + 1);
}

/** Only adopt a printed outline when its titles agree with body text and page offsets. */
export function resolvePdfContents(contents: Contents, blocks: ParsedTextbookBlock[]) {
  if (contents.entries.length < 3) return null;
  const matches = new Map<string, Array<{ block: ParsedTextbookBlock; page: number }>>();
  const entryKeys = new Set(contents.entries.map(entry => titleKey(entry.title)));
  const text = blocks.filter(block => ['HEADING', 'PARAGRAPH', 'TITLE'].includes(block.type) && !block.metadata.isDirectory
    && !block.metadata.isHeaderFooter && block.metadata.reviewStatus !== 'needs_review' && block.content.trim());
  for (const [i, start] of text.entries()) {
    const page = Number(start.metadata.pageNumber);
    let title = '';
    for (const block of text.slice(i, i + 3)) {
      if (Number(block.metadata.pageNumber) !== page || block.position - start.position > 2) break;
      title += block.content;
      const key = titleKey(title);
      if (!entryKeys.has(key)) continue;
      const candidates = matches.get(key) ?? [];
      candidates.push({ block: start, page });
      matches.set(key, candidates);
    }
  }
  const votes = new Map<number, number>();
  for (const entry of contents.entries) for (const offset of new Set((matches.get(titleKey(entry.title)) ?? []).map(match => match.page - entry.printedPage))) {
    votes.set(offset, (votes.get(offset) ?? 0) + 1);
  }
  const ranked = [...votes].sort((left, right) => right[1] - left[1]);
  const strongest = ranked[0];
  if (!strongest || strongest[1] < Math.max(3, Math.ceil(contents.entries.length * .65)) || strongest[1] === ranked[1]?.[1]) return null;

  const indents: number[] = [];
  for (const indent of contents.entries.map(entry => entry.indent).sort((left, right) => left - right)) {
    if (indent - (indents.at(-1) ?? -1) >= .035) indents.push(indent);
  }
  const anchors = new Map<string, PdfContentsAnchor>();
  let previousPosition = -1;
  for (const entry of contents.entries) {
    const match = matches.get(titleKey(entry.title))?.find(candidate => candidate.page === entry.printedPage + strongest[0] && candidate.block.position > previousPosition);
    if (!match) continue;
    anchors.set(match.block.key, { title: entry.title, level: contentsLevel(entry, indents) });
    previousPosition = match.block.position;
  }
  return anchors.size >= Math.max(3, Math.ceil(contents.entries.length * .65))
    ? { anchors, unresolved: contents.entries.length - anchors.size } : null;
}
