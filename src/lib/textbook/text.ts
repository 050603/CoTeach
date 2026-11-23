import { createHash } from "node:crypto";
import type { ParsedTextbookBlock, ParsedTextbookSection, TextbookEvidenceSearchHit, TextbookRetrievalChunk } from "./types";
import { extractOrderedSourceSequences } from "./figure-sequence";
import { isTextbookBlockUsable } from "./quality";
import { assembleTextbookLogicalBlocks } from "./logical-blocks";

export function normalizeTextbookText(value: string): string {
  return value.normalize("NFKC").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\s+/g, " ").trim();
}

export function normalizeConceptName(value: string): string {
  return normalizeTextbookText(value).toLocaleLowerCase("zh-CN").replace(/[\s，。！？、；：,.!?;:'“”‘’()（）【】\[\]《》<>—_-]+/g, "");
}

/**
 * PostgreSQL `simple` tokenization does not segment Chinese. Emit CJK bigrams
 * plus ordinary latin/number terms so a GIN tsvector can index both reliably.
 */
export function chineseSearchTokens(value: string): string[] {
  const normalized = normalizeTextbookText(value).toLocaleLowerCase("zh-CN");
  const tokens = new Set<string>();
  for (const term of normalized.match(/[a-z0-9]+(?:[._+-][a-z0-9]+)*/g) ?? []) tokens.add(term);
  for (const run of normalized.match(/[\p{Script=Han}]+/gu) ?? []) {
    const chars = Array.from(run);
    if (chars.length === 1) tokens.add(chars[0]);
    for (let index = 0; index < chars.length - 1; index++) tokens.add(chars[index] + chars[index + 1]);
  }
  return [...tokens];
}

export function textbookSearchTokenText(value: string): string {
  return chineseSearchTokens(value).join(" ");
}

const preparationSearchStopWords = new Set(chineseSearchTokens("我想 给学生 上一节 课程 教师 教学 课时 分钟 小学 初中 高中 让他们 学习 了解 掌握 希望 使用 请继续 讨论 方案"));

export function preparationTextbookQueryTerms(query: string): Set<string> {
  const topic = query.replace(/(?:小学|初中|高中)?[一二三四五六七八九十0-9]+年级|[初高][一二三]|\d+\s*(?:分钟|学时|课时)/gu, " ");
  return new Set(chineseSearchTokens(topic).filter((term) => !preparationSearchStopWords.has(term) && !/^\d+$/.test(term)));
}

export function relevantPreparationTextbookHits(hits: TextbookEvidenceSearchHit[], query: string, queryTerms: ReadonlySet<string>) {
  const normalizedQuery = normalizeConceptName(query);
  return hits.filter((hit) => {
    if (hit.semanticRank !== null) return true;
    if (hit.lexicalRank === null) return false;
    const sharedTerms = chineseSearchTokens(`${hit.title ?? ""}\n${hit.content}`).filter((term) => queryTerms.has(term));
    const title = normalizeConceptName(hit.title ?? "");
    const exactTitle = title.length >= 2 && normalizedQuery.includes(title);
    return sharedTerms.length > 0 && (exactTitle || sharedTerms.length >= 2 || queryTerms.size === 1
      || sharedTerms.some((term) => /^[a-z][a-z0-9]{2,}$/i.test(term)));
  });
}

function splitLongText(value: string, maximum: number): string[] {
  if (value.length <= maximum) return [value];
  const sentences = value.split(/(?<=[。！？!?；;])\s*/u).filter(Boolean);
  const parts: string[] = [];
  let current = "";
  for (const sentence of sentences.length ? sentences : [value]) {
    if (sentence.length > maximum) {
      if (current) parts.push(current);
      current = "";
      for (let start = 0; start < sentence.length; start += maximum) parts.push(sentence.slice(start, start + maximum));
    } else if (current && current.length + sentence.length > maximum) {
      parts.push(current);
      current = sentence;
    } else current += sentence;
  }
  if (current) parts.push(current);
  return parts;
}

export function buildRetrievalChunks(
  blocks: ParsedTextbookBlock[],
  sections: ParsedTextbookSection[],
  options: { targetCharacters?: number; maximumCharacters?: number } = {},
): TextbookRetrievalChunk[] {
  const target = options.targetCharacters ?? 1_000;
  const maximum = Math.max(target, options.maximumCharacters ?? 1_200);
  const sectionTitles = new Map(sections.map((section) => [section.key, section.path]));
  const logicalUnits = assembleTextbookLogicalBlocks(blocks.map((block) => ({ block, id: block.key,
    sectionId: block.sectionKey, type: block.type, content: block.content, position: block.position, metadata: block.metadata })));
  const physicalKeysByAnchor = new Map(logicalUnits.map((unit) => [unit.blocks[0]!.key, unit.blocks.map((block) => block.key)]));
  const semanticKeys = new Map<string, string[]>();
  const blocksBySection = Map.groupBy(logicalUnits, (unit) => unit.blocks[0]!.sectionKey ?? "");
  for (const sectionBlocks of blocksBySection.values()) {
    for (const sequence of extractOrderedSourceSequences(sectionBlocks.map((unit) => {
      const block = unit.blocks[0]!;
      const usable = unit.blocks.every((physical) => isTextbookBlockUsable(physical.metadata));
      return { id: block.key, position: block.position, blockType: usable ? block.type : "TITLE", content: usable ? unit.content : "" };
    }))) {
      const keys = [...new Set(sequence.steps.flatMap((step) =>
        [step.sourceBlockId, step.excerptBlockId].filter((key): key is string => Boolean(key)))
        .flatMap((key) => physicalKeysByAnchor.get(key) ?? [key]))];
      for (const key of keys) semanticKeys.set(key, keys);
    }
  }
  const chunks: TextbookRetrievalChunk[] = [];
  let current: { sectionKey: string | null; contents: string[]; keys: string[]; position: number } | null = null;
  const flush = () => {
    if (!current?.contents.length) return;
    const content = current.contents.join("\n");
    const position = current.position;
    chunks.push({
      key: `chunk-${position}-${createHash("sha256").update(content).digest("hex").slice(0, 12)}`,
      sectionKey: current.sectionKey,
      // The searchable excerpt stays bounded, while its source references
      // always point to the complete numbered unit across chunk boundaries.
      sourceBlockKeys: [...new Set(current.keys.flatMap((key) => semanticKeys.get(key) ?? [key]))],
      kind: "SOURCE_BLOCK",
      title: current.sectionKey ? sectionTitles.get(current.sectionKey) ?? null : null,
      content,
      searchTokens: textbookSearchTokenText(`${sectionTitles.get(current.sectionKey ?? "") ?? ""} ${content}`),
      position,
    });
    current = null;
  };
  for (const unit of logicalUnits) {
    const block = unit.blocks[0]!;
    if (!unit.blocks.every((physical) => isTextbookBlockUsable(physical.metadata))) { flush(); continue; }
    if (!unit.content) continue;
    if (block.type === "TITLE" || block.type === "HEADING") { flush(); continue; }
    for (const part of splitLongText(unit.content, maximum)) {
      if (current && (current.sectionKey !== block.sectionKey || current.contents.join("\n").length + 1 + part.length > maximum)) flush();
      current ??= { sectionKey: block.sectionKey, contents: [], keys: [], position: block.position };
      current.contents.push(part);
      current.keys.push(...unit.blocks.map((physical) => physical.key));
      if (current.contents.join("\n").length >= target) flush();
    }
  }
  flush();
  return chunks;
}
