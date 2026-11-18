/** Resolve PDF outline candidates from source evidence without rewriting their text. */
export type PdfHeadingCandidate = {
  key: string;
  text: string;
  position: number;
  pageNumber?: number;
  /** Positive parser evidence, not a prohibition against recovering a missed heading. */
  isHeading?: boolean;
  blockType?: string;
  /** One-based levels. The caller converts provider-specific zero-based depths. */
  providerLevel?: number;
  bookmarkLevel?: number;
  /** null means a verified contents page defines the outline and has no match for this block. */
  contentsLevel?: number | null;
  fontSize?: number;
  bodyFontSize?: number;
  bbox?: { x: number; y: number; width: number; height: number } | null;
  isDocumentTitle?: boolean;
  /** A structured source caption with its own real page region, not inferred prose. */
  isSourceCaption?: boolean;
  isDirectory?: boolean;
  isHeaderFooter?: boolean;
  reviewStatus?: string;
  /** An explicit teacher decision has precedence over every machine signal. */
  manual?: { isHeading: boolean; level?: number; parentKey?: string | null };
};
export type PdfHeadingMarkerFamily = 'chapter' | 'section' | 'chinese' | 'parenthesized-chinese' | 'arabic' | 'parenthesized-arabic';
export type ResolvedPdfHeading = {
  key: string;
  isHeading: boolean;
  level: number | null;
  parentKey: string | null;
  source: 'manual' | 'contents' | 'bookmark' | 'document-title' | 'numbering' | 'typography' | 'provider' | 'context' | 'excluded';
  markerFamily?: PdfHeadingMarkerFamily;
  diagnostics: string[];
};
type Marker = { family: PdfHeadingMarkerFamily; ordinal: number; path?: number[] };
type Frame = { candidate: PdfHeadingCandidate; resolved: ResolvedPdfHeading; marker: Marker | null };
const validLevel = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 12;
const validSize = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const normalized = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();

function chineseNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  let total = 0; let digit = 0;
  for (const character of text) {
    if (character in digits) digit = digits[character];
    else if (character in units) { total += (digit || 1) * units[character]; digit = 0; }
  }
  return total + digit;
}

function markerOf(text: string): Marker | null {
  const title = normalized(text);
  const chinese = '[零〇一二两三四五六七八九十百千]+';
  let match = title.match(new RegExp(`^第(${chinese}|\\d+)\\s*([编篇部章节])\\s*\\S`, 'u'));
  if (match) return { family: match[2] === '节' ? 'section' : 'chapter', ordinal: chineseNumber(match[1]) };
  match = title.match(new RegExp(`^(${chinese})\\s*[、.]\\s*\\S`, 'u'));
  if (match) return { family: 'chinese', ordinal: chineseNumber(match[1]) };
  match = title.match(new RegExp(`^\\(\\s*(${chinese})\\s*\\)\\s*\\S`, 'u'));
  if (match) return { family: 'parenthesized-chinese', ordinal: chineseNumber(match[1]) };
  match = title.match(/^\(\s*(\d+)\s*\)\s*\S/u);
  if (match) return { family: 'parenthesized-arabic', ordinal: Number(match[1]) };
  match = title.match(/^(\d+(?:\.\d+){0,6})(?:[.、]\s*|\s+)(?=\S)/u);
  if (match) {
    const path = match[1].split('.').map(Number);
    return { family: 'arabic', ordinal: path[path.length - 1], path };
  }
  // Decimal section notation also occurs without a space: "2.1系统结构".
  match = title.match(/^(\d+(?:\.\d+){1,6})(?=[\p{L}\p{Script=Han}])/u);
  if (match) {
    const path = match[1].split('.').map(Number);
    return { family: 'arabic', ordinal: path[path.length - 1], path };
  }
  return null;
}

function hasParserHeading(candidate: PdfHeadingCandidate): boolean {
  return candidate.isHeading === true || candidate.blockType === 'HEADING' || candidate.blockType === 'TITLE' || validLevel(candidate.providerLevel);
}

function looksLikeStandaloneTitle(candidate: PdfHeadingCandidate): boolean {
  const text = normalized(candidate.text);
  return Boolean(text) && text.length <= 90 && !/[。！？!?；;]/u.test(text) && !(candidate.bbox && candidate.bbox.height > 0.075);
}

function matchingLayout(left: PdfHeadingCandidate, right: PdfHeadingCandidate): boolean {
  if (validSize(left.fontSize) && validSize(right.fontSize) && Math.abs(left.fontSize / right.fontSize - 1) > 0.2) return false;
  if (left.bbox && right.bbox && (Math.abs(left.bbox.x - right.bbox.x) > 0.08 || Math.max(left.bbox.height, right.bbox.height) > Math.min(left.bbox.height, right.bbox.height) * 1.8)) return false;
  return true;
}

function typographyLevel(candidate: PdfHeadingCandidate, stack: Frame[]): number | null {
  if (!validSize(candidate.fontSize)) return null;
  for (let index = stack.length - 1; index >= 0; index--) {
    const frame = stack[index];
    if (!validSize(frame.candidate.fontSize)) continue;
    const ratio = candidate.fontSize / frame.candidate.fontSize;
    if (ratio >= 0.9 && ratio <= 1.1) return frame.resolved.level;
    if (ratio < 0.9) return frame.resolved.level! + 1;
  }
  return stack.length ? stack[0].resolved.level : 1;
}

/**
 * The supplied order is resolved by `position`. Numbering families acquire a
 * depth inside the current scope; they are not assigned document-global levels.
 * Missing dotted-number ancestors stay missing and are reported as diagnostics.
 * Non-heading entries are returned too, so callers can safely undo false parser
 * headings without losing body content. This function never mutates its inputs.
 */
export function resolvePdfHeadingHierarchy(candidates: readonly PdfHeadingCandidate[]): ResolvedPdfHeading[] {
  const ordered = [...candidates].sort((left, right) => left.position - right.position);
  const markers = new Map(ordered.map(candidate => [candidate.key, markerOf(candidate.text)]));
  const peerHeadings = ordered.filter(candidate => hasParserHeading(candidate) && looksLikeStandaloneTitle(candidate));
  const textCounts = new Map<string, number>();
  for (const candidate of ordered) textCounts.set(normalized(candidate.text), (textCounts.get(normalized(candidate.text)) ?? 0) + 1);
  const providerLevels = ordered.filter(candidate => !candidate.isDocumentTitle && validLevel(candidate.providerLevel)).map(candidate => candidate.providerLevel!);
  const providerMinimum = providerLevels.length ? Math.min(...providerLevels) : 1;
  const results: ResolvedPdfHeading[] = [];
  const stack: Frame[] = [];
  const byKey = new Map<string, Frame>();
  for (const candidate of ordered) {
    const marker = markers.get(candidate.key)!;
    const diagnostics: string[] = [];
    const implicitManual: PdfHeadingCandidate['manual'] = candidate.reviewStatus === 'corrected' && hasParserHeading(candidate) && validLevel(candidate.providerLevel)
      ? { isHeading: true, level: candidate.providerLevel } : undefined;
    const manual = candidate.manual ?? implicitManual;
    const excluded = !candidate.text.trim() || candidate.isDirectory || candidate.isHeaderFooter || candidate.reviewStatus === 'needs_review'
      || ['TABLE', 'FORMULA', 'IMAGE', 'LIST_ITEM'].includes(candidate.blockType ?? '')
      || (candidate.blockType === 'CAPTION' && !(candidate.isSourceCaption && marker));
    const recoveredPeer = marker && looksLikeStandaloneTitle(candidate) && peerHeadings.some(peer => {
      const other = markers.get(peer.key);
      return peer.key !== candidate.key && other?.family === marker.family && Math.abs(other.ordinal - marker.ordinal) <= 3
        && Math.abs(peer.position - candidate.position) <= 12 && matchingLayout(candidate, peer);
    });
    // A caption is structurally tied to a real source region. A continuing
    // numbered sibling in the active scope proves its role even after a long
    // table or several pages, and recovered siblings extend the same chain.
    // Ordinary numbered paragraphs do not acquire this additional evidence.
    const captionPeer = candidate.isSourceCaption && marker && looksLikeStandaloneTitle(candidate)
      && stack.some(frame => frame.marker?.family === marker.family
        && marker.ordinal === frame.marker.ordinal + 1 && matchingLayout(candidate, frame.candidate));
    const largeFont = validSize(candidate.fontSize) && validSize(candidate.bodyFontSize) && candidate.fontSize >= candidate.bodyFontSize * 1.15 && looksLikeStandaloneTitle(candidate);
    const inlineLabel = /^(?:[•●▪◦]|\\?-\s|[（(]?\s*\d{4}(?:\s*[-–—－]\s*\d{4})?\s*[）)]?$)/u.test(candidate.text.trim());
    const providerHeading = hasParserHeading(candidate) && looksLikeStandaloneTitle(candidate) && !inlineLabel
      && (Boolean(marker) || !validSize(candidate.fontSize) || !validSize(candidate.bodyFontSize) || largeFont);
    const recognized = manual?.isHeading ?? (!excluded && (candidate.contentsLevel !== undefined
      ? validLevel(candidate.contentsLevel)
      : candidate.isDocumentTitle || validLevel(candidate.bookmarkLevel) || providerHeading || recoveredPeer || captionPeer || (largeFont && !inlineLabel)));
    if (!recognized) {
      results.push({ key: candidate.key, isHeading: false, level: null, parentKey: null, source: manual ? 'manual' : 'excluded', ...(marker ? { markerFamily: marker.family } : {}), diagnostics });
      continue;
    }
    let level: number;
    let source: ResolvedPdfHeading['source'];
    let numberedParentOverride: string | null | undefined;
    if (manual && validLevel(manual.level)) { level = manual.level; source = 'manual'; }
    else if (manual && manual.parentKey !== undefined && manual.parentKey !== null && byKey.has(manual.parentKey)) { level = byKey.get(manual.parentKey)!.resolved.level! + 1; source = 'manual'; }
    else if (validLevel(candidate.contentsLevel)) { level = candidate.contentsLevel; source = 'contents'; }
    else if (validLevel(candidate.bookmarkLevel)) { level = candidate.bookmarkLevel; source = 'bookmark'; }
    else if (candidate.isDocumentTitle) { level = 1; source = 'document-title'; }
    else if (marker) {
      source = 'numbering';
      const numberedStack = stack.filter(frame => frame.marker);
      if (marker.family === 'arabic' && marker.path!.length > 1) {
        const numericAncestor = [...numberedStack].reverse().find(frame => frame.marker?.family === 'arabic');
        const prefix = [...numberedStack].reverse().find(frame => frame.marker?.family === 'arabic' && frame.marker.path!.length < marker.path!.length && frame.marker.path!.every((part, index) => marker.path![index] === part));
        const rootLevel = numericAncestor ? numericAncestor.resolved.level! - numericAncestor.marker!.path!.length + 1
          : (stack.at(-1)?.resolved.level ?? 0) + 1;
        level = rootLevel + marker.path!.length - 1;
        numberedParentOverride = prefix?.candidate.key ?? stack.findLast(frame => frame.marker?.family !== 'arabic' && frame.resolved.level! < rootLevel)?.candidate.key ?? null;
        if (!prefix || prefix.marker!.path!.length < marker.path!.length - 1) diagnostics.push('MISSING_NUMBERED_ANCESTOR');
      } else {
        const sibling = [...numberedStack].reverse().find(frame => frame.marker!.family === marker.family && (marker.family !== 'arabic' || frame.marker!.path!.length === 1));
        if (sibling) level = sibling.resolved.level!;
        else if (marker.family === 'chapter') {
          const container = stack.find(frame => frame.candidate.isDocumentTitle || (!frame.marker && frame === stack[0]));
          level = (container?.resolved.level ?? 0) + 1;
        } else if (marker.family === 'section' && numberedStack.some(frame => frame.marker!.family === 'chapter')) {
          level = numberedStack.findLast(frame => frame.marker!.family === 'chapter')!.resolved.level! + 1;
        } else {
          // A newly encountered enumeration family belongs to the current
          // structural scope, even when its punctuation differs from a common
          // Chinese outline convention. Repeated families recover their peers.
          const structural = numberedStack.at(-1) ?? stack[0];
          level = (structural?.resolved.level ?? 0) + 1;
          const visual = typographyLevel(candidate, stack);
          if (structural && validSize(candidate.fontSize) && validSize(structural.candidate.fontSize) && candidate.fontSize > structural.candidate.fontSize * 1.15 && visual !== null) level = visual;
        }
      }
    } else {
      const repeatedLabel = looksLikeStandaloneTitle(candidate) && ((textCounts.get(normalized(candidate.text)) ?? 0) > 1 || /^[【\[][^】\]]+[】\]]$/u.test(normalized(candidate.text)));
      const structural = stack.findLast(frame => frame.marker);
      const visual = typographyLevel(candidate, stack);
      if (repeatedLabel && structural) { level = structural.resolved.level! + 1; source = 'context'; }
      else if (visual !== null && validSize(candidate.fontSize)) { level = visual; source = 'typography'; }
      else if (structural) { level = structural.resolved.level! + 1; source = 'context'; }
      else {
        const documentRoot = stack.find(frame => frame.candidate.isDocumentTitle);
        level = (documentRoot?.resolved.level ?? 0) + (validLevel(candidate.providerLevel) ? candidate.providerLevel - providerMinimum + 1 : 1);
        source = validLevel(candidate.providerLevel) ? 'provider' : 'context';
      }
    }
    if (manual) source = 'manual';
    level = Math.max(1, level);
    if (numberedParentOverride !== undefined && !manual) {
      while (stack.length && stack.at(-1)!.candidate.key !== numberedParentOverride) stack.pop();
    }
    while (stack.length && stack.at(-1)!.resolved.level! >= level) stack.pop();
    const inferredParent = stack.at(-1)?.candidate.key ?? null;
    const parentKey = manual?.parentKey !== undefined ? manual.parentKey : inferredParent;
    if (manual?.parentKey && !byKey.has(manual.parentKey)) diagnostics.push('MANUAL_PARENT_UNRESOLVED');
    if (validLevel(candidate.providerLevel) && candidate.providerLevel !== level && source !== 'manual') diagnostics.push('PROVIDER_LEVEL_OVERRIDDEN');
    const resolved: ResolvedPdfHeading = { key: candidate.key, isHeading: true, level, parentKey, source, ...(marker ? { markerFamily: marker.family } : {}), diagnostics };
    const frame = { candidate, resolved, marker };
    stack.push(frame); byKey.set(candidate.key, frame); results.push(resolved);
  }
  return results;
}
