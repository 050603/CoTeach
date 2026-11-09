import { createHash } from 'node:crypto';
import type { TeachingResourceNeed } from '@/lib/course-quality-review/types';
import type { CourseEvidenceSnapshot } from '@/lib/textbook/course-evidence-types';
import { authoringEvidenceBlocks, type AuthoringEvidenceBlock } from './knowledge-authoring';
import type { SpokenSourceBlock } from './spoken-source-bindings';

type SourceImage = NonNullable<TeachingResourceNeed['sourceImage']>;
type SourceBlock = { id: string; text?: string; textRef?: string; source?: {
  evidenceItemId?: string; textbookId?: string; revisionId?: string; sourceBlockIds?: string[];
} };
type SourceRequest = { prompt: string; sourceBlocks: readonly SourceBlock[] };
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object'
  && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const tags = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'title', 'desc', 'defs', 'marker', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'use']);
const attributes = new Set(['xmlns', 'xmlns:xlink', 'viewBox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'id', 'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width',
  'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'opacity', 'transform', 'text-anchor', 'dominant-baseline', 'alignment-baseline', 'font-family', 'font-size',
  'font-weight', 'font-style', 'letter-spacing', 'word-spacing', 'dx', 'dy', 'textLength', 'lengthAdjust',
  'marker-start', 'marker-mid', 'marker-end', 'markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'orient',
  'preserveAspectRatio', 'gradientUnits', 'gradientTransform', 'offset', 'stop-color', 'stop-opacity',
  'clip-path', 'clip-rule', 'clipPathUnits', 'mask', 'maskUnits', 'maskContentUnits', 'href', 'xlink:href',
  'role', 'aria-label', 'aria-labelledby', 'aria-describedby']);

function xmlText(value: string): string | undefined {
  if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-f]+;)/iu.test(value)) return;
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/giu, (_, entity: string) => {
    if (entity.startsWith('#')) {
      const code = entity[1]?.toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\0';
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[entity.toLowerCase()]!;
  });
}

/** A deliberately passive XML subset, preserved byte-for-byte inside an image URL.
 * No DOM insertion, stylesheet, script, event, entity declaration or external fetch is allowed. */
export function passiveSourceSvg(source: string): { src: string; width: number; height: number } | undefined {
  const svg = source.trim();
  if (svg.length > 1_000_000 || !svg.startsWith('<svg') || !svg.endsWith('</svg>') || /<!|<\?/u.test(svg)) return;
  const tokens = svg.match(/<[^<>]*>/gu);
  if (!tokens?.length || tokens.length > 10_000) return;
  const stack: string[] = [];
  let cursor = 0;
  let root: Record<string, string> | undefined;
  for (const token of tokens) {
    const position = svg.indexOf(token, cursor);
    const between = svg.slice(cursor, position);
    if (between.includes('<') || xmlText(between) === undefined || !stack.length && between.trim()) return;
    cursor = position + token.length;
    const closing = /^<\/([A-Za-z][\w-]*)\s*>$/u.exec(token);
    if (closing) {
      if (stack.pop() !== closing[1]) return;
      continue;
    }
    const opening = /^<([A-Za-z][\w-]*)([\s\S]*?)(\/?)>$/u.exec(token);
    if (!opening || !tags.has(opening[1]!) || !stack.length && root) return;
    const attrs: Record<string, string> = {};
    const expression = /\s+([A-Za-z][\w:.-]*)\s*=\s*(["'])([^<>]*?)\2/gyu;
    const raw = opening[2]!;
    let offset = 0;
    while (offset < raw.length && raw.slice(offset).trim()) {
      expression.lastIndex = offset;
      const parsed = expression.exec(raw);
      if (!parsed || !attributes.has(parsed[1]!) || Object.hasOwn(attrs, parsed[1]!)) return;
      const value = xmlText(parsed[3]!);
      if (value === undefined || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) return;
      const name = parsed[1]!;
      if ((name === 'href' || name === 'xlink:href') && !/^#[\w.-]+$/u.test(value)) return;
      if (/url\s*\(/iu.test(value) && !/^url\(#[\w.-]+\)$/u.test(value)) return;
      if (name === 'xmlns' && value !== 'http://www.w3.org/2000/svg') return;
      if (name === 'xmlns:xlink' && value !== 'http://www.w3.org/1999/xlink') return;
      attrs[name] = value;
      offset = expression.lastIndex;
    }
    if (!root) {
      if (opening[1] !== 'svg' || attrs.xmlns !== 'http://www.w3.org/2000/svg') return;
      root = attrs;
    }
    if (!opening[3]) stack.push(opening[1]!);
  }
  if (stack.length || svg.slice(cursor).trim() || !root) return;
  const viewBox = root.viewBox?.trim().split(/[\s,]+/u).map(Number);
  const length = (value: string | undefined) => value && /^\d+(?:\.\d+)?(?:px)?$/u.test(value) ? Number.parseFloat(value) : 0;
  const width = viewBox?.length === 4 && viewBox.every(Number.isFinite) ? viewBox[2]! : length(root.width);
  const height = viewBox?.length === 4 && viewBox.every(Number.isFinite) ? viewBox[3]! : length(root.height);
  if (!(width > 0 && height > 0 && width <= 16_384 && height <= 16_384 && width * height <= 67_108_864)) return;
  return { src: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`, width, height };
}

const imageId = (sourceRef: string, src: string) => `source_svg_${createHash('sha256').update(JSON.stringify([sourceRef, src])).digest('hex').slice(0, 20)}`;

/** A selected paragraph's explicit figure address can retain its original
 * inline asset without adopting unrelated prose from the same source item. */
export function projectReferencedSourceSvgFigures(selected: readonly SpokenSourceBlock[], evidence?: CourseEvidenceSnapshot) {
  const sourceBlocks = [...selected];
  const sourceFigures: Array<{ sourceRef: string; captionSourceRef: string; caption: string;
    referencedBy: string[]; width: number; height: number; required: true;
    resourceNeed: { kind: 'source-image'; sourceRef: string; captionSourceRef: string;
      preserveOriginal: true; purpose: string; required: true } }> = [];
  const number = (value: string) => value.replace(/\s/gu, '').replace(/[－–—]/gu, '-').toLowerCase();
  const references = (value: string) => [...value.matchAll(/(?:图\s*|figure\s+)(\d+(?:\s*[-－–—.]\s*\d+)*)(?!\d)/giu)]
    .map(match => number(match[1]!));
  const sameSection = (a: AuthoringEvidenceBlock, b: AuthoringEvidenceBlock) => Boolean(a.source.sectionId)
    && a.source.sectionId === b.source.sectionId && a.source.textbookId === b.source.textbookId
    && a.source.revisionId === b.source.revisionId;
  const append = (block: AuthoringEvidenceBlock, evidenceItemId: string) => {
    const id = `${evidenceItemId}:${block.id}`;
    if (!sourceBlocks.some(existing => existing.id === id)) sourceBlocks.push({ id, text: block.content,
      source: { evidenceItemId, sourceBlockIds: [block.id], textbookId: block.source.textbookId,
        revisionId: block.source.revisionId, quote: block.content } });
    return id;
  };
  for (const chosen of selected) {
    const item = evidence?.items.find(candidate => candidate.id === chosen.source.evidenceItemId
      && candidate.source.textbookId === chosen.source.textbookId && candidate.source.revisionId === chosen.source.revisionId);
    if (!item) continue;
    const blocks = authoringEvidenceBlocks(item);
    const owners = blocks.filter(block => chosen.source.sourceBlockIds.includes(block.id));
    if (owners.length !== 1) continue;
    const owner = owners[0]!;
    if (!chosen.text || !owner.content.includes(chosen.text)) continue;
    for (const label of new Set(references(chosen.text))) {
      const matches = blocks.flatMap((svg, index) => {
        const caption = blocks[index + 1];
        if (!caption || !sameSection(owner, svg) || !sameSection(svg, caption)
          || svg.position === undefined || caption.position !== svg.position + 1) return [];
        const captionLabel = /^(?:图\s*|figure\s+)(\d+(?:\s*[-－–—.]\s*\d+)*)(?!\d)/iu.exec(caption.content.trim());
        if (!captionLabel || number(captionLabel[1]!) !== label) return [];
        const safe = passiveSourceSvg(svg.content);
        return safe ? [{ svg, caption, safe }] : [];
      });
      // The reference has to resolve to one actual asset, not a caption keyword
      // guess or a choice between repeated figure numbers.
      if (matches.length !== 1) continue;
      const { svg, caption, safe } = matches[0]!;
      const sourceRef = append(svg, item.id), captionSourceRef = append(caption, item.id);
      const existing = sourceFigures.find(figure => figure.sourceRef === sourceRef);
      if (existing) { if (!existing.referencedBy.includes(chosen.id)) existing.referencedBy.push(chosen.id); continue; }
      sourceFigures.push({ sourceRef, captionSourceRef, caption: caption.content, referencedBy: [chosen.id],
        width: safe.width, height: safe.height, required: true,
        resourceNeed: { kind: 'source-image', sourceRef, captionSourceRef, preserveOriginal: true,
          purpose: caption.content, required: true } });
    }
  }
  return { sourceBlocks, sourceFigures };
}

/** Recheck saved runtime artifacts before giving bytes to a renderer or rasterizer. */
export function readSourceSvgImage(value: unknown, assetId: string | undefined): SourceImage | undefined {
  const image = record(value);
  if (!image || typeof image.sourceRef !== 'string' || !image.sourceRef.trim() || typeof image.src !== 'string'
    || image.src.length > 1_400_000 || !/^data:image\/svg\+xml;base64,[A-Za-z0-9+/]*={0,2}$/u.test(image.src)) return;
  const safe = passiveSourceSvg(Buffer.from(image.src.slice(image.src.indexOf(',') + 1), 'base64').toString('utf8'));
  if (!safe || safe.src !== image.src || imageId(image.sourceRef, safe.src) !== assetId) return;
  return { sourceRef: image.sourceRef, ...safe,
    ...(typeof image.captionSourceRef === 'string' ? { captionSourceRef: image.captionSourceRef } : {}),
    ...(typeof image.caption === 'string' ? { caption: image.caption } : {}) };
}

/** Only an explicit adoption of an original actually sent in this section can become an image. */
export function adoptedSourceSvgResources(value: unknown, request: SourceRequest,
  diagnostics: Set<string>, pageTitle: string): TeachingResourceNeed[] {
  if (!Array.isArray(value)) return [];
  const selected = value.map(record).filter((item) => item?.kind === 'source-svg');
  if (!selected.length) return [];
  const sent = record(JSON.parse(request.prompt));
  const offered = Array.isArray(sent?.sourceBlocks) ? sent.sourceBlocks.map(record).filter(Boolean) : [];
  const block = (ref: unknown) => {
    if (typeof ref !== 'string') return;
    const declared = request.sourceBlocks.find((item) => item.id === ref);
    const sentBlock = offered.find((item) => item!.id === ref);
    const source = record(sentBlock?.source);
    if (!declared || !sentBlock || !source || !declared.source?.evidenceItemId || !declared.source.textbookId
      || !declared.source.revisionId || !declared.source.sourceBlockIds?.length
      || (['evidenceItemId', 'textbookId', 'revisionId'] as const).some((key) => source[key] !== declared.source![key])
      || JSON.stringify(source.sourceBlockIds) !== JSON.stringify(declared.source.sourceBlockIds)) return;
    const text = typeof sentBlock.text === 'string' ? sentBlock.text
      : typeof sentBlock.textRef === 'string' ? offered.find((item) => item!.id === sentBlock.textRef)?.text : undefined;
    return typeof text === 'string' && text === declared.text ? { ...declared, text } : undefined;
  };
  return [...new Map(selected.flatMap((item) => {
    // These are explicit addresses of the same offered original, not search
    // hints. Never choose one field over a conflicting second declaration.
    const addresses: unknown[] = [item!.sourceRef, item!.sourceBlockId].filter((ref) => ref !== undefined);
    let validAddress = true;
    if (item!.contentRef !== undefined) {
      const content = record(item!.contentRef);
      if (!content || content.field !== 'sourceBlocks' || content.property !== 'text') validAddress = false;
      else addresses.push(content.id);
    }
    validAddress = validAddress && addresses.length > 0
      && addresses.every((ref) => typeof ref === 'string' && Boolean(ref.trim()))
      && new Set(addresses).size === 1;
    const original = validAddress ? block(addresses[0]) : undefined;
    const originalFlags = [item!.preserveOriginal, item!.useOriginal];
    const useOriginal = originalFlags.some((flag) => flag === true)
      && originalFlags.every((flag) => flag === undefined || flag === true);
    const safe = original && useOriginal && (item!.contentFrom === undefined || item!.contentFrom === 'sourceBlocks')
      ? passiveSourceSvg(original.text) : undefined;
    if (!safe || !original) {
      diagnostics.add(`${pageTitle}：采用的原文 SVG 未获得本次已提供来源身份或不符合静态图片边界，保留讲稿与首稿，不执行或猜造图片`);
      return [];
    }
    const sameRevision = (candidate: ReturnType<typeof block>) => candidate?.source?.textbookId === original.source?.textbookId
      && candidate?.source?.revisionId === original.source?.revisionId;
    let caption: ReturnType<typeof block>;
    if (item!.captionSourceRef !== undefined) {
      const referenced = block(item!.captionSourceRef);
      caption = referenced && sameRevision(referenced) ? referenced : undefined;
      if (!caption) diagnostics.add(`${pageTitle}：原图图注引用不在本次已提供的同教材版本原文中，未补造图注`);
    } else if (item!.caption !== undefined) {
      // A literal caption licenses only an exact unique original in the same
      // textbook revision. No adjacent paragraph or narration can supply it.
      const matches = typeof item!.caption === 'string' && item!.caption.trim()
        ? offered.flatMap((entry) => {
          const candidate = block(entry!.id);
          return candidate && sameRevision(candidate) && candidate.text === item!.caption ? [candidate] : [];
        }) : [];
      caption = matches.length === 1 ? matches[0] : undefined;
      if (!caption) diagnostics.add(`${pageTitle}：原图图注文字未在本次同教材版本原文中唯一匹配，未补造图注`);
    }
    const sourceImage: SourceImage = { sourceRef: original.id, ...safe,
      ...(caption ? { captionSourceRef: caption.id, caption: caption.text } : {}) };
    const assetId = imageId(original.id, safe.src);
    const need: TeachingResourceNeed = { kind: 'source-image', assetId, required: true,
      purpose: caption?.text || '观察本页采用的教材原图。', sourceImage };
    return [[assetId, need] as const];
  })).values()];
}
