/** Restore physical-page content before MinerU's cross-page semantic merge.
 * Content List leaves empty continuation placeholders and locates merged text
 * on the first page. Never use that combined text with a single-page bbox. */
import type { DocumentBlock } from '../document/types';
type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
}
function records(value: unknown): RecordValue[] { return Array.isArray(value) ? value.map(record) : []; }
function spans(block: RecordValue): RecordValue[] {
  return [...records(block.lines).flatMap(line => records(line.spans)), ...records(block.blocks).flatMap(spans)];
}
function deleted(block: RecordValue): boolean {
  return block.lines_deleted === true || records(block.blocks).some(deleted);
}
function pageText(block: RecordValue): string {
  const own = records(block.lines).map(line => records(line.spans).map(span => typeof span.content === 'string' ? span.content : '').join('')).join('\n');
  return [own, ...records(block.blocks).map(pageText)].filter(Boolean).join('\n');
}
function family(type: unknown): string {
  return type === 'paragraph' || type === 'list' ? 'text' : String(type ?? '');
}
function physicalContent(block: RecordValue): { text?: string; html?: string; img_path?: string } {
  const parts = spans(block);
  const table = parts.filter(span => typeof span.html === 'string');
  if (block.type === 'table') {
    if (table.length !== 1 || !(table[0].html as string).trim()) return {};
    return { html: table[0].html as string, img_path: typeof table[0].image_path === 'string' ? table[0].image_path : undefined };
  }
  const text = pageText(block);
  return text.trim() ? { text } : {};
}
function scaledBox(value: unknown, page: RecordValue): number[] | undefined {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(n => typeof n === 'number' && Number.isFinite(n))
    || !Array.isArray(page.page_size) || page.page_size.length !== 2 || !page.page_size.every(n => typeof n === 'number' && Number.isFinite(n) && n > 0)) return;
  const [width, height] = page.page_size as number[];
  const [left, top, right, bottom] = value as number[];
  if (left < 0 || top < 0 || right <= left || bottom <= top || right > width || bottom > height) return;
  return [left / width * 1000, top / height * 1000, right / width * 1000, bottom / height * 1000];
}
function sameBox(left: unknown, right: unknown): boolean {
  return Array.isArray(left) && Array.isArray(right) && left.length === 4 && right.length === 4
    && left.every((n, i) => typeof n === 'number' && typeof right[i] === 'number' && Math.abs(n - right[i]) <= 2);
}
function substantive(page: RecordValue): RecordValue[] {
  return records(page.para_blocks).filter(block => !['page_number', 'header', 'footer', 'page_header', 'page_footer'].includes(String(block.type)));
}

/** Captions may be real numbered section headings. Keep their own source box
 * instead of hiding their text inside the table/image metadata. */
export function minerUPageCaptions(item: RecordValue, middle: unknown, blockId: string): DocumentBlock[] {
  if (!['table', 'image'].includes(String(item.type)) || typeof item.page_idx !== 'number') return [];
  const page = records(record(middle).pdf_info).find(page => page.page_idx === item.page_idx);
  if (!page) return [];
  const matches = records(page.preproc_blocks).filter(block => block.type === item.type && sameBox(item.bbox, scaledBox(block.bbox, page)));
  if (matches.length !== 1) return [];
  return records(matches[0].blocks).flatMap((child, index) => {
    if (!['table_caption', 'image_caption'].includes(String(child.type))) return [];
    const text = pageText(child);
    const box = scaledBox(child.bbox, page);
    if (!text.trim() || !box) return [];
    return [{ id: `${blockId}-caption-${index}`, type: 'text' as const, text, pageNumber: Number(item.page_idx) + 1,
      bbox: { x: box[0] / 1000, y: box[1] / 1000, width: (box[2] - box[0]) / 1000, height: (box[3] - box[1]) / 1000 },
      metadata: { rawType: child.type, raw: child, captionOf: blockId, reviewStatus: 'accepted', diagnosticCodes: [],
        pageProvenance: { source: 'mineru-middle-preproc', pageIndex: page.page_idx, blockIndex: child.index, pointBbox: child.bbox, pageSize: page.page_size } },
    }];
  });
}

export function restoreMinerUPageContent(items: RecordValue[], middle: unknown): RecordValue[] {
  const pages = records(record(middle).pdf_info);
  if (!pages.length) return items;
  const result = items.map(item => ({ ...item }));
  const findItem = (page: RecordValue, block: RecordValue): number => {
    const box = scaledBox(block.bbox, page);
    const candidates = result.flatMap((item, index) => item.page_idx === page.page_idx && family(item.type) === family(block.type)
      && sameBox(item.bbox, box) ? [index] : []);
    return candidates.length === 1 ? candidates[0] : -1;
  };
  const originalBlock = (page: RecordValue, block: RecordValue): RecordValue | undefined => {
    const matches = records(page.preproc_blocks).filter(candidate => candidate.type === block.type && sameBox(candidate.bbox, block.bbox));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const restore = (index: number, page: RecordValue, original: RecordValue) => {
    const source = physicalContent(original);
    const item = result[index];
    result[index] = { ...item, originalContentItem: item.originalContentItem ?? item.originalV2 ?? items[index],
      ...(source.html ? { table_body: source.html } : { text: source.text }),
      ...(source.img_path ? { img_path: source.img_path } : {}),
      pageProvenance: { source: 'mineru-middle-preproc', pageIndex: page.page_idx, blockIndex: original.index, pointBbox: original.bbox, pageSize: page.page_size },
      recovery: { status: 'succeeded', reasonCodes: ['CROSS_PAGE_MERGE'], method: 'MINERU_PAGE_BLOCKS' },
    };
  };
  // A deleted first block and a changed last block on the immediately previous
  // page are the provider's merge boundary. Require unique geometry on both
  // sides; ambiguous/missing source records retain their review diagnosis.
  for (const page of [...pages].sort((a, b) => Number(a.page_idx) - Number(b.page_idx))) {
    if (typeof page.page_idx !== 'number') continue;
    const current = substantive(page)[0];
    if (!current || !['text', 'table'].includes(String(current.type)) || !deleted(current)) continue;
    const previousPage = pages.find(previous => previous.page_idx === Number(page.page_idx) - 1);
    if (!previousPage) continue;
    const previous = substantive(previousPage).at(-1);
    if (!previous || previous.type !== current.type) continue;
    const own = originalBlock(page, current);
    const previousOwn = originalBlock(previousPage, previous);
    if (!own || !previousOwn) continue;
    const content = physicalContent(own), previousContent = physicalContent(previousOwn), merged = physicalContent(previous);
    if (!(content.text || content.html) || !(previousContent.text || previousContent.html)) continue;
    const index = findItem(page, current), previousIndex = findItem(previousPage, previous);
    if (index < 0 || previousIndex < 0) continue;
    const continuedChain = deleted(previous) && record(result[previousIndex].recovery).status === 'succeeded';
    if (!continuedChain && (!(merged.text || merged.html) || JSON.stringify(merged) === JSON.stringify(previousContent))) continue;
    if (current.type === 'text' && !continuedChain && !String(merged.text).replace(/\s/g, '').includes(String(content.text).replace(/\s/g, ''))) continue;
    restore(previousIndex, previousPage, previousOwn);
    restore(index, page, own);
    const location = (sourcePage: RecordValue, source: RecordValue) => ({ pageIndex: sourcePage.page_idx, bbox: scaledBox(source.bbox, sourcePage) });
    result[index].continuation = { ...record(result[index].continuation), previous: location(previousPage, previousOwn) };
    result[previousIndex].continuation = { ...record(result[previousIndex].continuation), next: location(page, own) };
  }
  return result;
}
