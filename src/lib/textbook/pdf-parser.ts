import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import type { DocumentArtifact, DocumentBlock } from '@/lib/openmaic/document/types';
import { parseWithMinerUCloud, type MinerUCloudCheckpoint } from '@/lib/openmaic/pdf/mineru-cloud';
import type { PDFParserConfig } from '@/lib/openmaic/pdf/types';
import { parsedPdfToDocumentArtifact } from '@/lib/openmaic/document/pdf-compat';
import { TextbookError } from './errors';
import { resolvePdfHeadingHierarchy, type PdfHeadingCandidate } from './pdf-heading-hierarchy';
import { pdfContentsTitle, readPdfContents, resolvePdfContents, type PdfContentsAnchor } from './pdf-contents';
import { comparePdfSourceText, splitPdfTextRegions } from './pdf-source-text';
import type { ParsedTextbookBlock, ParsedTextbookDocument, ParsedTextbookFigure, ParsedTextbookSection } from './types';

export const TEXTBOOK_PDF_LIMITS = { bytes: 200_000_000, pages: 600 } as const;
const PARSER_VERSION = 'textbook-pdf-v1';

type LocalBlock = { text: string; bbox: NonNullable<DocumentBlock['bbox']>; fontSize: number; headingLevel?: number };
export type TextbookPdfPageReport = {
  pageNumber: number;
  printedPageLabel: string | null;
  width: number;
  height: number;
  rotation: number;
  status: 'local' | 'needs_ocr' | 'recognized' | 'needs_review' | 'blank';
  diagnostics: string[];
  localBlocks: LocalBlock[];
};
export type TextbookPdfPageGroup = {
  id: string;
  pages: number[];
  /** Includes at most one context page on each side; only `pages` are imported. */
  sourcePages: number[];
  external?: MinerUCloudCheckpoint;
  artifact?: DocumentArtifact;
  error?: string;
};
export type TextbookPdfCheckpoint = {
  parserVersion: string;
  sourceSha256: string;
  pageCount: number;
  pages: TextbookPdfPageReport[];
  groups: TextbookPdfPageGroup[];
  title: string;
  author: string;
  bookmarks: Array<{ title: string; level: number; pageNumber: number }>;
};
export type TextbookPdfCheckpointChange = { groupIndex: number } | 'pages';
export type ParsedTextbookPdfDocument = ParsedTextbookDocument & {
  sourceFormat: 'PDF';
  pageCount: number;
  pdfPages: TextbookPdfPageReport[];
  pdfCheckpoint: TextbookPdfCheckpoint;
  waitingForConfiguration: boolean;
};
export type ParseTextbookPdfOptions = {
  fileName?: string;
  config?: PDFParserConfig;
  signal?: AbortSignal;
  checkpoint?: TextbookPdfCheckpoint | null;
  onCheckpoint?: (checkpoint: TextbookPdfCheckpoint, change?: TextbookPdfCheckpointChange) => Promise<void> | void;
  forceOcrPages?: number[];
  /** Limit resumed recognition to the pages requested by this revision. */
  onlyOcrPages?: number[];
  /** Re-read completed OCR results with the current extractor; reuse task IDs. */
  refreshStructuredResults?: boolean;
  onProgress?: (progress: { phase: 'inspecting'; processedPages: number; pageCount: number }) => Promise<void> | void;
};

/** Purely local validation; uploads never contact an OCR service. */
export async function validateTextbookPdf(bytes: Buffer): Promise<{ pageCount: number }> {
  if (bytes.byteLength > TEXTBOOK_PDF_LIMITS.bytes) throw new TextbookError('TEXTBOOK_PDF_TOO_LARGE', 'PDF 教材不能超过 200 MB。', 413);
  if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new TextbookError('INVALID_TEXTBOOK_PDF', '文件内容不是有效的 PDF。', 422);
  try {
    const pdf = await PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
    const pageCount = pdf.getPageCount();
    if (!pageCount) throw new TextbookError('INVALID_TEXTBOOK_PDF', 'PDF 没有可读取的页面。', 422);
    if (pageCount > TEXTBOOK_PDF_LIMITS.pages) throw new TextbookError('TEXTBOOK_PDF_TOO_MANY_PAGES', 'PDF 教材不能超过 600 页，请按章节拆分。', 413);
    const readable = await getDocumentProxy(new Uint8Array(bytes));
    try {
      const firstPage = await readable.getPage(1);
      try { await firstPage.getOperatorList(); } finally { firstPage.cleanup(); }
    } finally { await readable.destroy(); }
    return { pageCount };
  } catch (error) {
    if (error instanceof TextbookError) throw error;
    if (error instanceof Error && /encrypt|password/i.test(error.message)) throw new TextbookError('TEXTBOOK_PDF_ENCRYPTED', 'PDF 已加密，请解除密码后重新上传。', 422);
    throw new TextbookError('INVALID_TEXTBOOK_PDF', 'PDF 已损坏或无法读取，请重新导出后上传。', 422);
  }
}

function normalizedBbox(x: number, y: number, width: number, height: number, pageWidth: number, pageHeight: number): NonNullable<DocumentBlock['bbox']> {
  const left = Math.max(0, Math.min(1, x / pageWidth));
  const top = Math.max(0, Math.min(1, y / pageHeight));
  return { x: left, y: top, width: Math.max(0, Math.min(1 - left, width / pageWidth)), height: Math.max(0, Math.min(1 - top, height / pageHeight)) };
}

function sectionLevel(text: string): number | undefined {
  if (/^第[一二三四五六七八九十百零\d]+[篇部章]\s*\S/u.test(text)) return 1;
  if (/^第[一二三四五六七八九十百零\d]+节\s*\S/u.test(text)) return 2;
  const number = /^(\d+(?:\.\d+){0,4})\s+[\p{L}\p{Script=Han}]/u.exec(text)?.[1];
  return number ? number.split('.').length : undefined;
}

export function groupTextbookPdfPages(pages: number[], pageCount: number): TextbookPdfPageGroup[] {
  const sorted = [...new Set(pages)].filter((page) => Number.isInteger(page) && page > 0 && page <= pageCount).sort((a, b) => a - b);
  const groups: TextbookPdfPageGroup[] = [];
  let current: number[] = [];
  const flush = () => {
    if (!current.length) return;
    const start = Math.max(1, current[0] - 1);
    const end = Math.min(pageCount, current[current.length - 1] + 1);
    groups.push({ id: `pages-${current[0]}-${current[current.length - 1]}`, pages: current, sourcePages: Array.from({ length: end - start + 1 }, (_, index) => start + index) });
    current = [];
  };
  for (const page of sorted) {
    if (current.length && (page !== current[current.length - 1] + 1 || current.length >= 18)) flush();
    current.push(page);
  }
  flush();
  return groups;
}

async function inspectPdf(bytes: Buffer, signal?: AbortSignal, onProgress?: ParseTextbookPdfOptions['onProgress']): Promise<TextbookPdfCheckpoint> {
  const { pageCount } = await validateTextbookPdf(bytes);
  signal?.throwIfAborted();
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const pdfjs = await getResolvedPDFJS();
    const [metadata, labels, outline] = await Promise.all([pdf.getMetadata(), pdf.getPageLabels(), pdf.getOutline()]);
    const bookmarks: TextbookPdfCheckpoint['bookmarks'] = [];
    const walk = async (items: NonNullable<typeof outline>, level: number) => {
      for (const item of items) {
        const destination = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
        if (Array.isArray(destination) && destination.length) {
          const reference = destination[0];
          const index = typeof reference === 'number' ? reference : await pdf.getPageIndex(reference).catch(() => -1);
          if (index >= 0 && index < pageCount) bookmarks.push({ title: item.title, level, pageNumber: index + 1 });
        }
        if (item.items?.length) await walk(item.items, level + 1);
      }
    };
    if (outline) await walk(outline, 1);
    const pages: TextbookPdfPageReport[] = [];
    const imageOps = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject]);
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const [text, operators] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
        const items: LocalBlock[] = [];
        let rotatedText = false;
        for (const item of text.items) {
          if (!('str' in item) || !item.str.trim()) continue;
          if (Math.abs(item.transform[1]) > 0.1 || Math.abs(item.transform[2]) > 0.1) rotatedText = true;
          const [left, top, right, bottom] = viewport.convertToViewportRectangle([item.transform[4], item.transform[5], item.transform[4] + item.width, item.transform[5] + item.height]);
          items.push({ text: item.str, fontSize: item.height,
            bbox: normalizedBbox(Math.min(left, right), Math.min(top, bottom), Math.abs(right - left), Math.abs(bottom - top), viewport.width, viewport.height) });
        }
        items.sort((a, b) => Math.abs(a.bbox.y - b.bbox.y) < 0.004 ? a.bbox.x - b.bbox.x : a.bbox.y - b.bbox.y);
        const localBlocks: LocalBlock[] = [];
        let separatedRows = 0;
        for (const item of items) {
          const previous = localBlocks[localBlocks.length - 1];
          if (previous && Math.abs(previous.bbox.y - item.bbox.y) < 0.004) {
            const gap = item.bbox.x - previous.bbox.x - previous.bbox.width;
            if (gap > 0.04) { separatedRows++; localBlocks.push(item); }
            else {
              previous.text += gap > 0.008 ? ` ${item.text}` : item.text;
              previous.bbox.width = Math.max(previous.bbox.width, item.bbox.x + item.bbox.width - previous.bbox.x);
              previous.bbox.height = Math.max(previous.bbox.height, item.bbox.height);
              previous.fontSize = Math.max(previous.fontSize, item.fontSize);
            }
          } else localBlocks.push(item);
        }
        const combined = localBlocks.map((block) => block.text).join('\n');
        const diagnostics: string[] = [];
        const hasImage = operators.fnArray.some((fn) => imageOps.has(fn));
        const paths = operators.fnArray.filter((fn) => fn === pdfjs.OPS.constructPath).length;
        if (hasImage) diagnostics.push('IMAGE_CONTENT');
        if (!combined.trim() && (hasImage || paths)) diagnostics.push('SCANNED_OR_OUTLINED_TEXT');
        if (combined && /[\uFFFD\u0000-\u0008\uE000-\uF8FF]/u.test(combined)) diagnostics.push('GARBLED_TEXT');
        if (separatedRows >= 2) diagnostics.push('MULTICOLUMN_OR_TABLE');
        if (paths >= 8) diagnostics.push('VECTOR_DIAGRAM_OR_TABLE');
        if (/[∑∏∫√≠≤≥∞∂∇]|(?:[A-Za-z]\s*[=^]\s*\S)/u.test(combined)) diagnostics.push('FORMULA_CONTENT');
        if (rotatedText || page.rotate % 360 !== 0) diagnostics.push('ROTATED_CONTENT');
        if (!combined.trim() && !hasImage && !paths) diagnostics.push('BLANK_PAGE');
        for (const block of localBlocks) block.headingLevel = bookmarks.find((bookmark) => bookmark.pageNumber === pageNumber && bookmark.title.replace(/\s/g, '') === block.text.replace(/\s/g, ''))?.level ?? sectionLevel(block.text);
        pages.push({ pageNumber, printedPageLabel: labels?.[pageNumber - 1] ?? null, width: viewport.width, height: viewport.height, rotation: page.rotate,
          status: diagnostics.length === 1 && diagnostics[0] === 'BLANK_PAGE' ? 'blank' : diagnostics.length ? 'needs_ocr' : 'local', diagnostics, localBlocks });
      } finally { page.cleanup(); }
      await onProgress?.({ phase: 'inspecting', processedPages: pageNumber, pageCount });
    }
    const info = metadata.info as Record<string, unknown>;
    return { parserVersion: PARSER_VERSION, sourceSha256: createHash('sha256').update(bytes).digest('hex'), pageCount, pages,
      groups: groupTextbookPdfPages(pages.filter((page) => page.status === 'needs_ocr').map((page) => page.pageNumber), pageCount),
      title: typeof info.Title === 'string' ? info.Title : '', author: typeof info.Author === 'string' ? info.Author : '', bookmarks };
  } finally { await pdf.destroy(); }
}

function decodeDataUrl(value: string): { bytes: Uint8Array; mimeType: string } | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(value);
  return match ? { mimeType: match[1], bytes: Buffer.from(match[2], 'base64') } : null;
}

function rebuildHeadingHierarchy(blocks: ParsedTextbookBlock[], figures: ParsedTextbookFigure[], checkpoint: TextbookPdfCheckpoint, anchors?: Map<string, PdfContentsAnchor>): ParsedTextbookSection[] {
  const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, '');
  const sizes = checkpoint.pages.flatMap(page => page.localBlocks.map(block => block.fontSize)).filter(size => Number.isFinite(size) && size > 0).sort((a, b) => a - b);
  const bodyFontSize = sizes.length ? sizes[Math.floor(sizes.length / 2)] : undefined;
  const candidates: PdfHeadingCandidate[] = blocks.map(block => {
    const pageNumber = Number(block.metadata.pageNumber);
    const page = checkpoint.pages.find(page => page.pageNumber === pageNumber);
    const text = normalize(block.content);
    const local = page?.localBlocks.filter(local => normalize(local.text) === text);
    const box = block.metadata.bbox as DocumentBlock['bbox'];
    const contained = page?.localBlocks.filter(local => box && local.bbox.x + local.bbox.width / 2 >= box.x - .005 && local.bbox.x + local.bbox.width / 2 <= box.x + box.width + .005
      && local.bbox.y + local.bbox.height / 2 >= box.y - .005 && local.bbox.y + local.bbox.height / 2 <= box.y + box.height + .005);
    const fontSize = local?.length === 1 ? local[0].fontSize : contained?.length && normalize(contained.map(local => local.text).join('')) === text ? Math.max(...contained.map(local => local.fontSize)) : undefined;
    const bookmarkLevel = checkpoint.bookmarks.find(bookmark => bookmark.pageNumber === pageNumber && normalize(bookmark.title) === text)?.level;
    const providerLevel = typeof block.metadata.providerHeadingLevel === 'number' ? block.metadata.providerHeadingLevel : undefined;
    return { key: block.key, text: block.content, position: block.position, pageNumber, bbox: box, fontSize, bodyFontSize, bookmarkLevel,
      providerLevel, isHeading: providerLevel !== undefined || bookmarkLevel !== undefined,
      contentsLevel: anchors ? anchors.get(block.key)?.level ?? null : undefined,
      isSourceCaption: Boolean(block.metadata.captionOf && block.metadata.pageProvenance),
      blockType: block.type === 'CAPTION' && block.metadata.captionOf ? 'PARAGRAPH' : ['HEADING', 'TITLE'].includes(block.type) ? 'PARAGRAPH' : block.type,
      isDirectory: block.metadata.isDirectory === true, isHeaderFooter: block.metadata.isHeaderFooter === true, reviewStatus: String(block.metadata.reviewStatus ?? 'accepted') };
  });
  const first = candidates.find(candidate => candidate.isHeading || (candidate.fontSize && bodyFontSize && candidate.fontSize >= bodyFontSize * 1.15));
  if (first && first.pageNumber === 1 && !/^(?:第[零〇一二两三四五六七八九十百千\d]+[编篇部章节]|[零〇一二两三四五六七八九十百千\d]+[、.．]|[（(])/u.test(first.text.trim())
    && (normalize(checkpoint.title) === normalize(first.text) || (first.fontSize && bodyFontSize && first.fontSize >= bodyFontSize * 1.15 && first.bbox && Math.abs(first.bbox.x + first.bbox.width / 2 - .5) <= .15))) first.isDocumentTitle = true;
  const resolved = new Map(resolvePdfHeadingHierarchy(candidates).map(heading => [heading.key, heading]));
  const sections: ParsedTextbookSection[] = [];
  const byHeading = new Map<string, ParsedTextbookSection>();
  const paths = new Set<string>();
  let active: ParsedTextbookSection | undefined;
  for (const block of blocks) {
    const heading = resolved.get(block.key)!;
    if (heading.isHeading && heading.level !== null) {
      const parent = heading.parentKey ? byHeading.get(heading.parentKey) : undefined;
      const title = anchors?.get(block.key)?.title ?? block.content;
      const basePath = parent ? `${parent.path} / ${title}` : title;
      const path = paths.has(basePath) ? `${basePath} · ${block.position}` : basePath;
      active = { key: `section-${block.key}`, parentKey: parent?.key ?? null, title, path, kind: heading.level <= 1 ? 'CHAPTER' : heading.level === 2 ? 'SECTION' : 'SUBSECTION', level: heading.level, position: block.position };
      sections.push(active); paths.add(path); byHeading.set(block.key, active);
      block.type = 'HEADING';
    } else if (block.type === 'HEADING' || block.type === 'TITLE') block.type = block.metadata.captionOf ? 'CAPTION' : 'PARAGRAPH';
    block.metadata.headingLevel = heading.level;
    if (heading.isHeading) block.metadata.headingResolution = { source: heading.source, markerFamily: heading.markerFamily ?? null, diagnosticCodes: heading.diagnostics };
    if (!active && block.metadata.isDirectory !== true) {
      active = { key: 'section-front-matter', parentKey: null, title: '未归类内容', path: '未归类内容', kind: 'FRONT_MATTER', level: 0, position: block.position };
      sections.push(active);
    }
    block.sectionKey = block.metadata.isDirectory === true ? null : active?.key ?? null;
  }
  const blockSections = new Map(blocks.map(block => [block.key, block.sectionKey]));
  for (const figure of figures) if (figure.sourceBlockKey) figure.sectionKey = blockSections.get(figure.sourceBlockKey) ?? null;
  return sections;
}

function mapContinuation(value: unknown, group: TextbookPdfPageGroup): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return;
  const mapped: Record<string, unknown> = {};
  for (const direction of ['previous', 'next']) {
    const source = (value as Record<string, unknown>)[direction];
    if (!source || typeof source !== 'object') continue;
    const location = source as { pageIndex?: number; bbox?: number[] };
    const pageNumber = Number.isInteger(location.pageIndex) ? group.sourcePages[location.pageIndex!] : undefined;
    if (!pageNumber || !Array.isArray(location.bbox) || location.bbox.length !== 4) continue;
    const [left, top, right, bottom] = location.bbox;
    mapped[direction] = { pageNumber, bbox: { x: left / 1000, y: top / 1000, width: (right - left) / 1000, height: (bottom - top) / 1000 } };
  }
  return Object.keys(mapped).length ? mapped : undefined;
}

/** Convert only located structured blocks. Context pages never enter twice. */
function buildDocument(checkpoint: TextbookPdfCheckpoint, waitingForConfiguration: boolean, fileName?: string): ParsedTextbookPdfDocument {
  const blocks: ParsedTextbookBlock[] = [];
  const figures: ParsedTextbookFigure[] = [];
  const warnings: string[] = [];
  const contents = readPdfContents(checkpoint.pages);
  const structured = new Map<number, Array<{ block: DocumentBlock; artifact: DocumentArtifact; group: TextbookPdfPageGroup }>>();
  for (const group of checkpoint.groups) {
    if (!group.artifact) continue;
    for (const block of group.artifact.blocks) {
      const pageNumber = block.pageNumber === undefined ? undefined : group.sourcePages[block.pageNumber - 1];
      if (pageNumber === undefined || !group.pages.includes(pageNumber)) continue;
      const rows = structured.get(pageNumber) ?? [];
      rows.push({ block, artifact: group.artifact, group });
      structured.set(pageNumber, rows);
    }
  }
  const repeated = new Map<string, Set<number>>();
  for (const page of checkpoint.pages) for (const block of page.localBlocks) {
    if (block.bbox.y < 0.08 || block.bbox.y > 0.92) {
      const key = block.text.replace(/\d+/g, '#').trim();
      const occurrences = repeated.get(key) ?? new Set(); occurrences.add(page.pageNumber); repeated.set(key, occurrences);
    }
  }
  const pagePositions = new Map<number, number>();
  const append = (content: string, type: ParsedTextbookBlock['type'], metadata: Record<string, unknown>) => {
    const position = blocks.length;
    const pageNumber = typeof metadata.pageNumber === 'number' ? metadata.pageNumber : 0;
    const pagePosition = pagePositions.get(pageNumber) ?? 0;
    pagePositions.set(pageNumber, pagePosition + 1);
    const stableKey = `pdf-page-${pageNumber}-block-${pagePosition}`;
    metadata.pageBlockOrder = pagePosition;
    const headerKey = content.replace(/\d+/g, '#').trim();
    const box = metadata.bbox as DocumentBlock['bbox'];
    metadata.isHeaderFooter = metadata.isHeaderFooter === true || Boolean(box && (box.y < 0.08 || box.y > 0.92) && (repeated.get(headerKey)?.size ?? 0) >= Math.max(3, Math.ceil(checkpoint.pageCount * 0.4)));
    if (type !== 'IMAGE' && /^\s*\d+\s*$/.test(content) && box && (box.y < 0.07 || box.y > 0.92)) metadata.isHeaderFooter = true;
    const block: ParsedTextbookBlock = { key: stableKey, sectionKey: null, type, position, content, metadata };
    blocks.push(block);
    return block;
  };
  for (const page of checkpoint.pages) {
    const rows = structured.get(page.pageNumber);
    const directory = contents.pages.has(page.pageNumber)
      || rows?.slice(0, 5).some(({ block }) => pdfContentsTitle(block.text ?? ''))
      || page.localBlocks.filter(block => /\.{3,}\s*\d+\s*$/.test(block.text)).length >= 3;
    if (!rows?.length && checkpoint.groups.some((group) => group.artifact && group.pages.includes(page.pageNumber)) && page.status !== 'blank') {
      if (!page.diagnostics.includes('MISSING_RECOGNIZED_PAGE')) page.diagnostics.push('MISSING_RECOGNIZED_PAGE');
    }
    if (rows?.length) {
      let suspect = false;
      const splitText = directory ? undefined : splitPdfTextRegions(page, rows.map(({ block }) => block));
      for (const { block, artifact, group } of rows) {
        const restored = splitText?.get(block);
        const verified = directory || restored ? {} : comparePdfSourceText(page, block);
        const diagnostics = Array.isArray(block.metadata?.diagnosticCodes) ? [...block.metadata.diagnosticCodes] : [];
        const emptyDiagnostic = diagnostics.indexOf('EMPTY_RECOGNITION');
        const restoredEmpty = Boolean(restored) && emptyDiagnostic >= 0;
        if (restoredEmpty) diagnostics.splice(emptyDiagnostic, 1);
        if (verified.diagnostic) diagnostics.push(verified.diagnostic);
        if (!block.bbox && !diagnostics.includes('MISSING_BBOX')) diagnostics.push('MISSING_BBOX');
        const level = typeof block.metadata?.headingLevel === 'number' ? Math.max(1, block.metadata.headingLevel + 1) : undefined;
        const type = block.type === 'table' ? 'TABLE' : block.type === 'formula' ? 'FORMULA' : block.type === 'image' ? 'IMAGE' : level !== undefined ? 'HEADING' : block.metadata?.captionOf || /^图\s*\d/u.test(block.text ?? '') ? 'CAPTION' : 'PARAGRAPH';
        const reviewStatus = (!restoredEmpty && block.metadata?.reviewStatus === 'needs_review') || diagnostics.length ? 'needs_review' : 'accepted';
        if (reviewStatus === 'needs_review') suspect = true;
        const sourceText = restored ?? verified.content;
        const content = sourceText ?? block.text ?? '';
        const parsed = append(content, type, { ...block.metadata, sourceType: 'PDF', pageNumber: page.pageNumber, printedPageLabel: page.printedPageLabel,
          bbox: block.bbox ?? null, extractionMethod: sourceText !== undefined ? 'PDF_TEXT' : 'MINERU', reviewStatus, diagnosticCodes: diagnostics, isDirectory: directory || block.metadata?.isDirectory === true,
          providerHeadingLevel: level ?? null, continuation: mapContinuation(block.metadata?.continuation, group) ?? null,
          ...(reviewStatus === 'needs_review' && !block.text?.trim() ? { originalPageRequired: true } : {}),
          rawText: content, ...(sourceText !== undefined && sourceText !== block.text ? { ocrText: block.text } : {}),
          ...(verified.missingReferenceCodes ? { missingReferenceCodes: verified.missingReferenceCodes } : {}), originalBlockId: block.id, previousPageNumber: page.pageNumber > 1 ? page.pageNumber - 1 : null, nextPageNumber: page.pageNumber < checkpoint.pageCount ? page.pageNumber + 1 : null, headingLevel: level ?? null, tableHtml: block.html ?? null,
          sourceGroupId: group.id, readingOrder: blocks.length });
        for (const asset of artifact.assets.filter((asset) => asset.metadata?.blockId === block.id && typeof asset.data === 'string')) {
          const decoded = decodeDataUrl(asset.data!);
          if (!decoded) { warnings.push(`第 ${page.pageNumber} 页图片无法解码。`); continue; }
          figures.push({ key: `pdf-figure-${figures.length}`, sectionKey: parsed.sectionKey, sourceBlockKey: parsed.key, relationshipId: asset.id,
            archivePath: String(asset.metadata?.originalPath ?? asset.id), originalName: String(asset.metadata?.originalPath ?? asset.id).split('/').pop()!,
            mimeType: decoded.mimeType, bytes: decoded.bytes, caption: asset.description ?? '', position: figures.length,
            width: asset.width ?? null, height: asset.height ?? null,
            metadata: { sourceType: 'PDF', pageNumber: page.pageNumber, bbox: asset.metadata?.bbox ?? block.bbox ?? null, reviewStatus } });
        }
      }
      page.status = suspect ? 'needs_review' : 'recognized';
    } else {
      const needsReview = page.status !== 'local' && page.status !== 'blank';
      if (needsReview) page.status = 'needs_review';
      for (const block of page.localBlocks) append(block.text, block.headingLevel !== undefined ? 'HEADING' : /^图\s*\d/u.test(block.text) ? 'CAPTION' : 'PARAGRAPH', {
        sourceType: 'PDF', pageNumber: page.pageNumber, printedPageLabel: page.printedPageLabel, bbox: block.bbox,
        extractionMethod: 'PDF_TEXT', reviewStatus: needsReview ? 'needs_review' : 'accepted', diagnosticCodes: needsReview ? page.diagnostics : [],
        isDirectory: directory, rawText: block.text, fontSize: block.fontSize, headingLevel: block.headingLevel ?? null, readingOrder: blocks.length,
      });
      if (needsReview && !page.localBlocks.length) append('', 'PARAGRAPH', { sourceType: 'PDF', pageNumber: page.pageNumber, printedPageLabel: page.printedPageLabel,
        bbox: null, extractionMethod: 'PDF_TEXT', reviewStatus: 'needs_review', diagnosticCodes: page.diagnostics, originalPageRequired: true, rawText: '' });
    }
    if (page.status === 'needs_review') warnings.push(`第 ${page.pageNumber} 页待核对：${page.diagnostics.join('、') || '识别结果缺少可靠定位或文字'}。`);
  }
  const outline = resolvePdfContents(contents, blocks);
  const sections = rebuildHeadingHierarchy(blocks, figures, checkpoint, outline?.anchors);
  if (outline?.unresolved) warnings.push(`原文目录有 ${outline.unresolved} 项未能与正文页对应，请对照原件。`);
  else if (!outline && contents.entries.length >= 3) warnings.push('原文目录与正文页码未能可靠对应，章节需要核对。');
  if (waitingForConfiguration) warnings.push('部分页面需要精细识别，正在等待服务器配置 MinerU Cloud。');
  for (const group of checkpoint.groups) if (group.error) warnings.push(`第 ${group.pages[0]}–${group.pages[group.pages.length - 1]} 页识别失败：${group.error}`);
  return { title: checkpoint.title || fileName?.replace(/\.pdf$/i, '') || '未命名教材', author: checkpoint.author, blocks, sections, figures, warnings,
    sourceFormat: 'PDF', pageCount: checkpoint.pageCount, pdfPages: checkpoint.pages, pdfCheckpoint: checkpoint, waitingForConfiguration };
}

export async function parseTextbookPdf(bytes: Buffer, options: ParseTextbookPdfOptions = {}): Promise<ParsedTextbookPdfDocument> {
  options.signal?.throwIfAborted();
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (options.checkpoint && (options.checkpoint.sourceSha256 !== digest || options.checkpoint.parserVersion !== PARSER_VERSION)) throw new TextbookError('TEXTBOOK_PDF_CHECKPOINT_CONFLICT', '解析检查点与当前原文件或解析版本不一致。', 409);
  const checkpoint = options.checkpoint ? structuredClone(options.checkpoint) : await inspectPdf(bytes, options.signal, options.onProgress);
  if (options.refreshStructuredResults) for (const group of checkpoint.groups) {
    if (group.external?.phase === 'done' && group.external.resultUrl) delete group.artifact;
  }
  if (options.forceOcrPages?.length) {
    const forced = new Set(options.forceOcrPages);
    if ([...forced].some((page) => !Number.isInteger(page) || page < 1 || page > checkpoint.pageCount)) throw new TextbookError('TEXTBOOK_PDF_INVALID_PAGES', '重新识别页码超出教材范围。', 400);
    // Existing structured results for unselected pages remain immutable.
    const retained = checkpoint.groups.map((group) => ({ ...group, pages: group.pages.filter((page) => !forced.has(page)) })).filter((group) => group.pages.length);
    checkpoint.groups = [...retained, ...groupTextbookPdfPages([...forced], checkpoint.pageCount)].sort((a, b) => a.pages[0] - b.pages[0]);

  }
  const save = async (change?: TextbookPdfCheckpointChange) => {
    options.signal?.throwIfAborted();
    await options.onCheckpoint?.(structuredClone(checkpoint), change);
  };
  if (!options.checkpoint || options.refreshStructuredResults || options.forceOcrPages?.length) await save();
  if (checkpoint.pages.every((page) => page.status === 'blank')) throw new TextbookError('TEXTBOOK_PDF_EMPTY', 'PDF 教材全部为空白页，没有可入库的内容。', 422);
  const waitingForConfiguration = checkpoint.groups.some((group) => !group.artifact) && !options.config?.apiKey;
  if (!waitingForConfiguration && checkpoint.groups.some((group) => !group.artifact)) {
    const pdf = await PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
    for (const [groupIndex, group] of checkpoint.groups.entries()) {
      options.signal?.throwIfAborted();
      if (group.artifact || ((options.onlyOcrPages ?? options.forceOcrPages)?.length && !group.pages.some(page => (options.onlyOcrPages ?? options.forceOcrPages)!.includes(page)))) continue;
      let checkpointWriteFailed = false;
      try {
        const segment = await PDFDocument.create();
        const pages = await segment.copyPages(pdf, group.sourcePages.map((page) => page - 1));
        for (const page of pages) segment.addPage(page);
        const segmentBytes = Buffer.from(await segment.save());
        const fileName = `textbook-${digest.slice(0, 16)}-${group.id}.pdf`;
        const parsed = await parseWithMinerUCloud(options.config!, segmentBytes, fileName, {
          signal: options.signal, checkpoint: group.external,
          onCheckpoint: async (external) => {
            group.external = external;
            try { await save({ groupIndex }); }
            catch (error) { checkpointWriteFailed = true; throw error; }
          },
        });
        group.artifact = parsedPdfToDocumentArtifact(parsed, { buffer: segmentBytes, fileName, mimeType: 'application/pdf', config: options.config! });
        delete group.artifact.providerRaw;
        const located = group.artifact.blocks.filter((block) => block.pageNumber !== undefined && group.pages.includes(group.sourcePages[block.pageNumber - 1]) && block.text?.trim());
        if (!located.length && !group.artifact.assets.some((asset) => asset.pageNumber && group.pages.includes(group.sourcePages[asset.pageNumber - 1]))) throw new Error('识别结果为空或没有可定位的结构化内容');
        delete group.error;
      } catch (error) {
        options.signal?.throwIfAborted();
        if (checkpointWriteFailed) throw error;
        delete group.artifact;
        group.error = error instanceof Error ? error.message : 'PDF 识别失败';
        // A definitive external failure needs a fresh batch on the next explicit retry.
        if (/parsing failed/i.test(group.error)) delete group.external;
      }
      await save({ groupIndex });
    }
  }
  const document = buildDocument(checkpoint, waitingForConfiguration, options.fileName);
  await save('pages');
  return document;
}
