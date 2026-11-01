/** MinerU's structured output is retained alongside the legacy PDF interface. */
import type { ParsedPdfContent } from '@openmaic/lib/types/pdf';
import type { DocumentArtifact, DocumentBlock } from '@openmaic/lib/document/types';
import { minerUPageCaptions, restoreMinerUPageContent } from './mineru-page-provenance';

function textValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join('\n');
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return textValue(record.text ?? record.content);
  }
  return '';
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** V2 inline spans are adjacent fragments, not separate paragraphs. */
function inlineText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(inlineText).join('');
  if (!value || typeof value !== 'object') return '';
  const span = recordValue(value);
  if (span.type === 'line_break' || span.type === 'break') return '\n';
  return inlineText(span.text ?? span.content ?? span.math_content ?? span.latex ?? span.children);
}

function captionText(value: unknown): string {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.join('\n') : inlineText(value);
}

/** Normalize the published typed V2 payload, retaining its exact source record. */
function normalizeContentItem(item: Record<string, unknown>): Record<string, unknown> {
  const content = recordValue(item.content);
  if (!Object.keys(content).length) return item;
  const type = typeof item.type === 'string' ? item.type : 'unknown';
  const imageSource = recordValue(content.image_source);
  const metadata: Record<string, unknown> = {};
  const normalized: Record<string, unknown> = { ...item, originalV2: item, normalizedV2Metadata: metadata };
  if (typeof imageSource.path === 'string' && imageSource.path) normalized.img_path = imageSource.path;
  switch (type) {
    case 'title': {
      normalized.text = inlineText(content.title_content);
      const level = content.level;
      if (typeof level === 'number' && Number.isInteger(level) && level > 0) {
        // The existing artifact interface uses a zero-based heading depth.
        normalized.text_level = level - 1;
        metadata.originalHeadingLevel = level;
      }
      break;
    }
    case 'paragraph': normalized.text = inlineText(content.paragraph_content); break;
    case 'equation_interline':
      normalized.text = inlineText(content.math_content);
      metadata.mathType = content.math_type;
      break;
    case 'table':
      normalized.table_body = typeof content.html === 'string' ? content.html : undefined;
      normalized.table_caption = captionText(content.table_caption);
      normalized.table_footnote = captionText(content.table_footnote);
      metadata.tableType = content.table_type;
      metadata.tableNestLevel = content.table_nest_level;
      break;
    case 'image': case 'chart': case 'seal': {
      const prefix = type === 'chart' ? 'chart' : 'image';
      normalized.image_caption = captionText(content[`${prefix}_caption`]);
      normalized.image_footnote = captionText(content[`${prefix}_footnote`]);
      metadata.description = inlineText(content.content);
      break;
    }
    case 'list': case 'index': {
      const items = Array.isArray(content.list_items) ? content.list_items : [];
      normalized.list_items = items.map((item) => {
        if (typeof item === 'string' || Array.isArray(item)) return inlineText(item);
        const entry = recordValue(item);
        const text = inlineText(entry.item_content ?? entry.content ?? entry.spans);
        // Preserve an explicit author/provider marker; never invent a sequence.
        return typeof entry.prefix === 'string' && entry.prefix && !text.startsWith(entry.prefix) ? `${entry.prefix}${text}` : text;
      });
      metadata.listItems = items;
      metadata.listType = content.list_type;
      metadata.listAttribute = content.attribute;
      if (type === 'index') metadata.isDirectory = true;
      break;
    }
    case 'code': case 'algorithm':
      normalized.text = inlineText(content[`${type}_content`]);
      normalized.image_caption = captionText(content[`${type}_caption`]);
      normalized.image_footnote = captionText(content[`${type}_footnote`]);
      metadata.codeLanguage = content.code_language;
      break;
    case 'page_header': case 'page_footer': case 'page_number': case 'page_aside_text': case 'page_footnote':
      normalized.text = inlineText(content[`${type}_content`]);
      if (type === 'page_header' || type === 'page_footer' || type === 'page_number') metadata.isHeaderFooter = true;
      break;
    default:
      // Unknown future shapes remain raw and pending review, rather than being
      // reported as successfully recognized empty text.
      metadata.unsupportedV2Type = true;
  }
  return normalized;
}

function decodeHtml(value: string): string {
  return value.replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
}

/** Retain HTML as well as cell text: rowspan/colspan must not silently disappear. */
function tableRows(html: string): string[][] {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) => decodeHtml(cell[1])),
  );
}

function bbox(value: unknown): DocumentBlock['bbox'] {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  const [left, top, right, bottom] = value as number[];
  // Content List V1/V2 documents its coordinates on a 0..1000 scale.
  if (left < 0 || top < 0 || right < left || bottom < top || right > 1000 || bottom > 1000) return undefined;
  return { x: left / 1000, y: top / 1000, width: (right - left) / 1000, height: (bottom - top) / 1000 };
}

function readContentList(value: unknown): Array<Record<string, unknown>> {
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  // Content List V2 groups blocks by page. Retain provided page_idx and fill only
  // the documented implicit page index of an array grouped by page.
  return parsed.flatMap((page, index) => Array.isArray(page)
    ? page.filter((item) => item && typeof item === 'object').map((item) => ({ page_idx: index, ...item }))
    : page && typeof page === 'object' ? [page as Record<string, unknown>] : []);
}

/** Older Cloud archives put page-point geometry in layout/middle JSON only.
 * Enrich only uniquely matched source text/image paths on the same real page. */
function attachMiddleGeometry(items: Array<Record<string, unknown>>, middle: unknown): Array<Record<string, unknown>> {
  if (!middle || typeof middle !== 'object' || !Array.isArray((middle as Record<string, unknown>).pdf_info)) return items;
  const pages = (middle as { pdf_info: Array<Record<string, unknown>> }).pdf_info;
  const normalize = (value: string) => value.replace(/\s+/g, '');
  const spans = (block: Record<string, unknown>): Array<Record<string, unknown>> => {
    const lines = Array.isArray(block.lines) ? block.lines as Array<Record<string, unknown>> : [];
    const own = lines.flatMap((line) => Array.isArray(line.spans) ? line.spans as Array<Record<string, unknown>> : []);
    const children = Array.isArray(block.blocks) ? block.blocks as Array<Record<string, unknown>> : [];
    return [...own, ...children.flatMap(spans)];
  };
  return items.map((item) => {
    if (bbox(item.bbox) || typeof item.page_idx !== 'number') return item;
    const page = pages.find((candidate) => candidate.page_idx === item.page_idx);
    if (!page || !Array.isArray(page.page_size) || page.page_size.length !== 2 || !page.page_size.every((size) => typeof size === 'number' && size > 0)) return item;
    const [width, height] = page.page_size as number[];
    const blocks = Array.isArray(page.para_blocks) ? page.para_blocks as Array<Record<string, unknown>> : [];
    const content = normalize(textValue(item.text || item.content || item.latex));
    const imageName = typeof item.img_path === 'string' ? item.img_path.split('/').pop() : undefined;
    const candidates = blocks.filter((block) => {
      const parts = spans(block);
      if (imageName) return parts.some((part) => typeof part.img_path === 'string' && part.img_path.split('/').pop() === imageName);
      return Boolean(content) && normalize(parts.map((part) => textValue(part.content)).join('')) === content;
    });
    if (candidates.length !== 1 || !Array.isArray(candidates[0].bbox) || candidates[0].bbox.length !== 4 || !candidates[0].bbox.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))) return item;
    const [left, top, right, bottom] = candidates[0].bbox as number[];
    const scaled = [left / width * 1000, top / height * 1000, right / width * 1000, bottom / height * 1000];
    if (!bbox(scaled)) return item;
    return { ...item, bbox: scaled, geometrySource: 'middle-json', originalPointBbox: candidates[0].bbox, originalPageSize: page.page_size };
  });
}

export function extractMinerUArtifact(fileResult: Record<string, unknown>): DocumentArtifact {
  const items = restoreMinerUPageContent(attachMiddleGeometry(readContentList(fileResult.content_list).map(normalizeContentItem), fileResult.middle_json), fileResult.middle_json);
  const images = fileResult.images && typeof fileResult.images === 'object'
    ? fileResult.images as Record<string, unknown> : {};
  const artifact: DocumentArtifact = { metadata: { providerId: 'mineru' }, blocks: [], assets: [], diagnostics: [] };
  let lastPage = -1;
  for (const [index, raw] of items.entries()) {
    artifact.blocks.push(...minerUPageCaptions(raw, fileResult.middle_json, `mineru-block-${index}`));
    const pageIndex = typeof raw.page_idx === 'number' && Number.isInteger(raw.page_idx) && raw.page_idx >= 0 ? raw.page_idx : undefined;
    if (pageIndex !== undefined) lastPage = Math.max(lastPage, pageIndex);
    const pageNumber = pageIndex === undefined ? undefined : pageIndex + 1;
    const rawType = typeof raw.type === 'string' ? raw.type : 'unknown';
    const blockType = rawType === 'table' ? 'table' : rawType === 'equation' || rawType === 'formula' || rawType === 'interline_equation' || rawType === 'equation_interline' ? 'formula' : rawType === 'image' || rawType === 'chart' || rawType === 'seal' ? 'image' : 'text';
    const caption = captionText(raw.image_caption || raw.table_caption || raw.equation_caption);
    const v2Metadata = recordValue(raw.normalizedV2Metadata);
    const html = typeof raw.table_body === 'string' ? raw.table_body : undefined;
    const content = blockType === 'table' ? (html ? tableRows(html).map((row) => row.join('\t')).join('\n') : textValue(raw.text))
      : blockType === 'image' ? [typeof v2Metadata.description === 'string' ? v2Metadata.description : '', caption].filter(Boolean).join('\n') : textValue(raw.text || raw.list_items || raw.list_text || raw.latex || (raw.originalV2 ? undefined : raw.content));
    const position = bbox(raw.bbox);
    const diagnosticCodes: string[] = [];
    if (!position) diagnosticCodes.push('MISSING_BBOX');
    if (v2Metadata.unsupportedV2Type === true) diagnosticCodes.push('UNSUPPORTED_V2_CONTENT_TYPE');
    if (blockType === 'image' && typeof raw.img_path !== 'string') diagnosticCodes.push('MISSING_IMAGE_SOURCE');
    if (!pageNumber) diagnosticCodes.push('MISSING_PAGE_NUMBER');
    if (blockType !== 'image' && !content.trim()) diagnosticCodes.push('EMPTY_RECOGNITION');
    if (/\uFFFD/.test(content)) diagnosticCodes.push('GARBLED_TEXT');
    const confidence = typeof raw.confidence === 'number' ? raw.confidence : typeof raw.score === 'number' ? raw.score : undefined;
    if (confidence !== undefined && confidence < 0.8) diagnosticCodes.push('LOW_CONFIDENCE');
    artifact.blocks.push({
      id: `mineru-block-${index}`, type: blockType, text: content, html, pageNumber, bbox: position,
      metadata: {
        ...Object.fromEntries(Object.entries(v2Metadata).filter(([, value]) => value !== undefined)),
        rawType, raw: raw.originalContentItem ?? raw.originalV2 ?? raw, caption, footnotes: captionText(raw.image_footnote || raw.table_footnote),
        ...(raw.pageProvenance ? { pageProvenance: raw.pageProvenance, recovery: raw.recovery, continuation: raw.continuation } : {}),
        ...(['header', 'footer', 'page_number'].includes(rawType) ? { isHeaderFooter: true } : {}),
        ...(html ? { data: tableRows(html) } : {}),
        ...(typeof raw.text_level === 'number' ? { headingLevel: raw.text_level } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
        reviewStatus: diagnosticCodes.length ? 'needs_review' : 'accepted', diagnosticCodes,
      },
    });
    if (typeof raw.img_path === 'string') {
      const imageName = raw.img_path.split('/').pop() || raw.img_path;
      const source = images[raw.img_path] ?? images[imageName];
      if (typeof source === 'string') {
        const data = source.startsWith('data:') ? source : `data:image/png;base64,${source}`;
        artifact.assets.push({ id: `mineru-asset-${index}`, type: 'image', data,
          mimeType: /^data:([^;,]+)/.exec(data)?.[1], pageNumber, description: caption,
          metadata: { blockId: `mineru-block-${index}`, bbox: position, originalPath: raw.img_path } });
      } else {
        diagnosticCodes.push('MISSING_IMAGE_ASSET');
        artifact.blocks[artifact.blocks.length - 1].metadata!.reviewStatus = 'needs_review';
      }
    }
    if (diagnosticCodes.length) artifact.diagnostics!.push({ severity: 'warning', message: `Block ${index}: ${diagnosticCodes.join(', ')}`, providerId: 'mineru', metadata: { blockId: `mineru-block-${index}`, pageNumber } });
  }
  // Unreferenced images are retained for compatibility but receive no fabricated page/bbox.
  for (const [key, value] of Object.entries(images)) {
    if (typeof value !== 'string' || artifact.assets.some((asset) => asset.metadata?.originalPath === key || (asset.metadata?.originalPath as string | undefined)?.split('/').pop() === key)) continue;
    const data = value.startsWith('data:') ? value : `data:image/png;base64,${value}`;
    artifact.assets.push({ id: `mineru-unlocated-${artifact.assets.length}`, type: 'image', data, mimeType: /^data:([^;,]+)/.exec(data)?.[1], metadata: { originalPath: key } });
  }
  artifact.metadata.pageCount = lastPage + 1;
  if (!items.length) {
    artifact.diagnostics!.push({ severity: 'warning', message: 'MISSING_STRUCTURED_CONTENT', providerId: 'mineru' });
    const markdown = textValue(fileResult.md_content);
    if (markdown) artifact.blocks.push({ id: 'mineru-unlocated-markdown', type: 'markdown', text: markdown, metadata: { reviewStatus: 'needs_review', diagnosticCodes: ['MISSING_STRUCTURED_CONTENT', 'MISSING_PAGE_NUMBER', 'MISSING_BBOX'] } });
  }
  return artifact;
}

/** Legacy consumers continue to receive Markdown, images, tables and formulas. */
export function extractMinerUResult(fileResult: Record<string, unknown>): ParsedPdfContent {
  const artifact = extractMinerUArtifact(fileResult);
  const imageAssets = artifact.assets.filter((asset) => typeof asset.data === 'string');
  return {
    text: textValue(fileResult.md_content) || artifact.blocks.map((block) => block.text).filter(Boolean).join('\n\n'),
    images: imageAssets.map((asset) => asset.data!),
    tables: artifact.blocks.filter((block) => block.type === 'table').map((block) => ({ page: block.pageNumber ?? 0, data: (block.metadata?.data as string[][] | undefined) ?? [], caption: block.metadata?.caption as string | undefined })),
    formulas: artifact.blocks.filter((block) => block.type === 'formula').map((block) => ({ page: block.pageNumber ?? 0, latex: block.text ?? '', position: block.bbox })),
    layout: artifact.blocks.map((block) => ({ page: block.pageNumber ?? 0, type: block.type === 'image' || block.type === 'table' || block.type === 'formula' ? block.type : typeof block.metadata?.headingLevel === 'number' ? 'title' : 'text', content: block.text ?? '', position: block.bbox })),
    metadata: {
      parser: 'mineru', pageCount: artifact.metadata.pageCount ?? 0,
      documentArtifact: artifact,
      imageMapping: Object.fromEntries(imageAssets.map((asset) => [asset.id, asset.data!])),
      pdfImages: imageAssets.map((asset) => ({ id: asset.id, src: asset.data!, pageNumber: asset.pageNumber ?? 0, description: asset.description })),
    },
  };
}
