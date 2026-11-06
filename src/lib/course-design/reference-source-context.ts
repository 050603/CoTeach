import { createHash } from 'node:crypto';
import { buildRetrievalChunks, chineseSearchTokens } from '@/lib/textbook/text';
import type { ParsedTextbookBlock, ParsedTextbookSection } from '@/lib/textbook/types';

export type ReferenceSourceDocument = {
  schemaVersion: 1;
  fingerprint: string;
  /** Offsets into the one persisted content string, never truncated excerpts. */
  blocks: Array<{ id: string; start: number; end: number; position: number;
    sectionId: string | null; sectionTitle?: string; type: 'HEADING' | 'PARAGRAPH' | 'LIST_ITEM' }>;
};
export type ReferenceMaterial = { id: string; fileName: string; mimeType: string; content: string; sourceDocument?: ReferenceSourceDocument;
  /** Retrieval labels only; never projected as original factual wording. */
  retrievalContext?: string };
export type ReferenceSourceBlock = { id: string; documentId: string; documentFingerprint: string;
  fileName: string; mimeType: string; text: string; position: number; sectionTitle?: string };
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
const heading = (value: string) => /^#{1,6}\s+\S/u.test(value)
  || /^第[一二三四五六七八九十百零〇\d]+[章节篇]\s*\S/u.test(value)
  || /^第\s*\d+\s*页$/u.test(value);
const listItem = (value: string) => /^(?:[-*•]\s+|\d+[.、)）]\s*|[（(][一二三四五六七八九十\d]+[)）]|[一二三四五六七八九十]+、)/u.test(value);

/** New extractions keep complete text once and a stable paragraph index. */
export function indexGenerationReferenceDocument(documentId: string, content: string): ReferenceSourceDocument {
  const digest = fingerprint(content);
  const blocks: ReferenceSourceDocument['blocks'] = [];
  let sectionId: string | null = null;
  let sectionTitle: string | undefined;
  for (const match of content.matchAll(/[^\n]+/gu)) {
    if (!match[0].trim()) continue;
    const position = blocks.length;
    const id = `reference:${documentId}:${digest.slice(0, 16)}:${position}`;
    const isHeading = heading(match[0].trim());
    if (isHeading) { sectionId = id; sectionTitle = match[0].trim(); }
    blocks.push({ id, start: match.index, end: match.index + match[0].length, position, sectionId,
      ...(sectionTitle ? { sectionTitle } : {}), type: isHeading ? 'HEADING' : listItem(match[0]) ? 'LIST_ITEM' : 'PARAGRAPH' });
  }
  return { schemaVersion: 1, fingerprint: digest, blocks };
}

function documentIndex(material: ReferenceMaterial): ReferenceSourceDocument {
  const index = material.sourceDocument;
  if (!index) return indexGenerationReferenceDocument(material.id, material.content);
  if (index.schemaVersion !== 1 || index.fingerprint !== fingerprint(material.content)
    || index.blocks.some((block, position) => block.position !== position
      || block.id !== `reference:${material.id}:${index.fingerprint.slice(0, 16)}:${position}`
      || !Number.isInteger(block.start) || !Number.isInteger(block.end) || block.start < 0
      || block.end <= block.start || block.end > material.content.length
      || position > 0 && block.start < index.blocks[position - 1]!.end)
    || new Set(index.blocks.map((block) => block.id)).size !== index.blocks.length) {
    throw new Error(`参考资料正文与原段身份不一致：${material.fileName}`);
  }
  return index;
}

/** Search excerpts rank candidates; adopted output always reopens complete
 * original paragraphs. Explicit IDs replay the accepted source selection. */
export function selectGenerationReferenceSources(materials: readonly ReferenceMaterial[], options: {
  queries?: readonly string[];
  sourceBlockIds?: readonly string[];
  maxCharacters?: number;
  maxResults?: number;
  /** Opt-in authoring policy only. No lexical overlap must not erase already
   * confirmed originals; explicit adopted IDs, including [], remain exact. */
  fallbackToCompleteSources?: boolean;
} = {}): { blocks: ReferenceSourceBlock[]; omittedBlockCount: number; exceededBudget: boolean; legacyDocumentIds: string[];
  fallbackReason?: 'no-lexical-match' } {
  const documents = materials.map((material) => ({ material, index: documentIndex(material) }));
  const all = documents.flatMap(({ material, index }) => index.blocks.map((block): ReferenceSourceBlock => ({
    id: block.id, documentId: material.id, documentFingerprint: index.fingerprint,
    fileName: material.fileName, mimeType: material.mimeType, text: material.content.slice(block.start, block.end),
    position: block.position, ...(block.sectionTitle ? { sectionTitle: block.sectionTitle } : {}),
  })));
  const byId = new Map(all.map((block) => [block.id, block]));
  const selected = new Set<string>();
  let fallbackReason: 'no-lexical-match' | undefined;
  // Retain the prior aggregate reference allowance; this is a soft retrieval
  // target, never a reason to truncate an adopted source unit.
  const budget = Math.max(1, options.maxCharacters ?? 60_000);
  if (options.sourceBlockIds !== undefined) {
    for (const id of options.sourceBlockIds) {
      if (!byId.has(id)) throw new Error(`已采用参考资料原段不存在或版本已改变：${id}`);
      selected.add(id);
    }
  } else {
    const candidates = documents.flatMap(({ material, index }) => {
      const parsed: ParsedTextbookBlock[] = index.blocks.map((block) => ({ key: block.id, sectionKey: block.sectionId,
        type: block.type, content: material.content.slice(block.start, block.end), position: block.position, metadata: {} }));
      const sections: ParsedTextbookSection[] = index.blocks.filter((block) => block.type === 'HEADING').map((block) => ({
        key: block.id, title: block.sectionTitle!, path: block.sectionTitle!, parentKey: null,
        kind: 'SECTION', level: 1, position: block.position,
      }));
      const sectionBlocks = new Map<string, string[]>();
      const blockPositions = new Map(index.blocks.map((block) => [block.id, block.position]));
      for (const block of index.blocks) if (block.sectionId) {
        const ids = sectionBlocks.get(block.sectionId) ?? [];
        ids.push(block.id); sectionBlocks.set(block.sectionId, ids);
      }
      return buildRetrievalChunks(parsed, sections).map((chunk) => {
        // A heading delimits a complete authored source unit (including cases,
        // conditions and lists); never reduce it to the matching sentence.
        const ids = chunk.sectionKey
          ? sectionBlocks.get(chunk.sectionKey)!
          : [...new Set(chunk.sourceBlockKeys.flatMap((id) => {
            const position = blockPositions.get(id)!;
            return index.blocks.slice(Math.max(0, position - 1), position + 2)
              .filter((block) => block.sectionId === null).map((block) => block.id);
          }))];
        const text = [material.retrievalContext, chunk.title, chunk.content].filter(Boolean).join('\n');
        return { ids, text, tokens: new Set(chineseSearchTokens(text)) };
      });
    });
    const queries = (options.queries ?? []).map((query) => query.trim()).filter(Boolean);
    // A course duration/page number alone is not topical evidence. Keep
    // numerical queries when numbers are the whole query (e.g. an identifier).
    const queryTokens = queries.map((query) => {
      const tokens = chineseSearchTokens(query);
      const lexical = tokens.filter((token) => !/^\d+(?:[.\-]\d+)*$/u.test(token));
      return lexical.length ? lexical : tokens;
    });
    const frequencies = new Map<string, number>();
    for (const candidate of candidates) for (const token of candidate.tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    const ranked = candidates.map((candidate, order) => ({ ...candidate, order,
      scores: queryTokens.map((tokens, i) => tokens.reduce((sum, token) => sum + (candidate.tokens.has(token)
        ? Math.log(1 + candidates.length / (frequencies.get(token) ?? 1)) : 0), 0)
        + (candidate.text.includes(queries[i]!) ? 10 : 0)),
    }));
    const matches = ranked.filter((candidate) => !queries.length || candidate.scores.some((score) => score > 0));
    if (!matches.length && all.length && options.fallbackToCompleteSources) {
      // There is no evidence for choosing one unmatched paragraph over
      // another. Reopen the complete confirmed scope in original order;
      // never invent a topical summary or retain only a truncated first hit.
      all.forEach((block) => selected.add(block.id));
      fallbackReason = 'no-lexical-match';
    }
    // First consider each requested topic's best evidence, then other relevant
    // units. A long complete unit may exceed the soft budget; disclose it.
    const topicWinners = queryTokens.flatMap((_, i) => [...matches].filter((candidate) => candidate.scores[i]! > 0)
      .sort((a, b) => b.scores[i]! - a.scores[i]! || a.order - b.order).slice(0, 1));
    const primaryUnits = new Set(topicWinners.map((candidate) => candidate.ids.join('|')));
    const ordered = [...topicWinners,
    ...matches.sort((a, b) => Math.max(0, ...b.scores) - Math.max(0, ...a.scores) || a.order - b.order)];
    const used = new Set<string>();
    let characters = 0;
    for (const candidate of ordered) {
      const key = candidate.ids.join('|');
      if (used.has(key)) continue;
      const added = candidate.ids.filter((id) => !selected.has(id));
      const size = added.reduce((sum, id) => sum + byId.get(id)!.text.length, 0);
      if (!added.length) continue;
      if (!primaryUnits.has(key) && (used.size >= (options.maxResults ?? 8) || characters > 0 && characters + size > budget)) continue;
      used.add(key); added.forEach((id) => selected.add(id)); characters += size;
    }
  }
  const blocks = all.filter((block) => selected.has(block.id));
  return { blocks, omittedBlockCount: all.length - blocks.length,
    exceededBudget: blocks.reduce((sum, block) => sum + block.text.length, 0) > budget,
    legacyDocumentIds: documents.filter(({ material }) => !material.sourceDocument).map(({ material }) => material.id),
    ...(fallbackReason ? { fallbackReason } : {}) };
}

/** Prompt projection for new indexed uploads. Legacy snapshots retain their
 * saved content verbatim; an excerpt is never mislabeled as a full document. */
export function projectGenerationReferenceMaterials(
  materials: readonly (Pick<ReferenceMaterial, 'fileName' | 'content'> & Partial<ReferenceMaterial>)[],
  queries: readonly string[],
) {
  const indexed = materials.filter((material): material is ReferenceMaterial => Boolean(material.sourceDocument));
  if (indexed.some((material) => !material.id || !material.mimeType)) throw new Error('参考资料原段缺少文件身份');
  const selected = selectGenerationReferenceSources(indexed, { queries });
  return materials.map((material) => {
    if (!material.sourceDocument) return { fileName: material.fileName, content: material.content };
    const blocks = selected.blocks.filter((block) => block.documentId === material.id);
    return { fileName: material.fileName, content: blocks.map((block) => block.text).join('\n'),
      sourceDocumentId: material.id, sourceFingerprint: material.sourceDocument.fingerprint,
      sourceBlockIds: blocks.map((block) => block.id),
      selection: 'topic-retrieval' as const,
      omittedBlockCount: material.sourceDocument.blocks.length - blocks.length,
      exceededBudget: selected.exceededBudget,
    };
  });
}

export function knowledgeReferenceQueries(input: { name: string; summary?: string; learningObjectives?: string[] },
  context: { teacherKnowledgePoints?: Array<{ name: string; description: string }>; teacherRequiredKnowledgePoints?: string[] } = {},
  adoptedPoints: readonly { name: string; description: string }[] = [],
) {
  return [...new Set([input.name, input.summary ?? '', ...(input.learningObjectives ?? []),
    ...(context.teacherRequiredKnowledgePoints ?? []),
    ...(context.teacherKnowledgePoints ?? []).flatMap((point) => [point.name, point.description]),
    ...adoptedPoints.flatMap((point) => [point.name, point.description]),
  ].map((query) => query.trim()).filter(Boolean))];
}
