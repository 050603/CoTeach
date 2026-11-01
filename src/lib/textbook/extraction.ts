import { normalizeConceptName } from "./text";
import type { ParsedTextbookDocument, TextbookConceptKind } from "./types";
import { isTextbookBlockUsable } from "./quality";
import { assembleTextbookLogicalBlocks } from "./logical-blocks";

export type ExtractedTextbookConcept = {
  key: string;
  sectionKey: string;
  name: string;
  normalizedName: string;
  aliases: string[];
  kind: TextbookConceptKind;
  explanation: string;
  evidenceBlockKeys: string[];
};

export type ExtractedTextbookRelation = {
  key: string;
  sourceConceptKey: string;
  targetConceptKey: string;
  relationType: "PARENT_OF" | "PRECEDES";
  sourceBlockKey: string | null;
};

export type ExtractedTextbookExample = {
  key: string;
  sectionKey: string;
  sourceBlockKey: string;
  /** Physical source identities; offsets remain local to each original block. */
  sourceBlockKeys: string[];
  conceptKeys: string[];
  title: string;
  content: string;
};

export type ExtractedTextbookKnowledge = {
  concepts: ExtractedTextbookConcept[];
  relations: ExtractedTextbookRelation[];
  examples: ExtractedTextbookExample[];
  conceptFigureKeys: Array<{ conceptKey: string; figureKey: string }>;
};

function conceptKind(name: string): TextbookConceptKind {
  if (/流程|步骤|过程|阶段/u.test(name)) return "PROCESS";
  if (/原则|要求|建议|策略/u.test(name)) return "PRINCIPLE";
  if (/方法|教学法|模式/u.test(name)) return "METHOD";
  if (/机制|原理/u.test(name)) return "MECHANISM";
  return "CONCEPT";
}

function exampleTitle(content: string, fallback: string): string {
  const explicit = content.match(/(?:例如|比如|举例来说)[，,:：]?\s*([^。！？!?]{4,100})/u)?.[1];
  return (explicit ?? fallback).replace(/[，,；;：:]$/u, "").slice(0, 120);
}

/**
 * Safe deterministic baseline used even when no LLM is configured. It treats
 * authored headings as concepts and never promotes generated text to source
 * evidence.
 */
export function extractTextbookKnowledge(document: ParsedTextbookDocument): ExtractedTextbookKnowledge {
  const sections = [...document.sections].sort((left, right) => left.position - right.position);
  const sectionsByKey = new Map(sections.map((section) => [section.key, section]));
  const logicalUnits = assembleTextbookLogicalBlocks(document.blocks.map((block) => ({ block, id: block.key,
    sectionId: block.sectionKey, type: block.type, content: block.content, position: block.position, metadata: block.metadata })));
  const blocksBySection = new Map<string, typeof logicalUnits>();
  for (const unit of logicalUnits) {
    const block = unit.blocks[0]!;
    if (!block.sectionKey || !unit.blocks.every((physical) => isTextbookBlockUsable(physical.metadata))) continue;
    const values = blocksBySection.get(block.sectionKey) ?? [];
    values.push(unit);
    blocksBySection.set(block.sectionKey, values);
  }
  const headingsBySection = new Map(sections.map((section) => {
    const headings = document.blocks.filter((block) => block.sectionKey === section.key
      && (block.type === "HEADING" || block.type === "TITLE") && block.content.trim()).sort((left, right) => left.position - right.position);
    // An unresolved heading later in the same section must not invalidate its
    // actual accepted title. Only that title controls the section's identity.
    return [section.key, headings.find((block) => block.position === section.position)
      ?? headings.find((block) => normalizeConceptName(block.content) === normalizeConceptName(section.title))] as const;
  }));
  const uncertainSectionKeys = new Set(sections.filter((section) => {
    const heading = headingsBySection.get(section.key);
    return heading && !isTextbookBlockUsable(heading.metadata);
  }).map((section) => section.key));
  const cyclicSectionKeys = new Set<string>();
  for (const section of sections) {
    const chain: string[] = [], seen = new Map<string, number>();
    let key: string | null = section.key;
    while (key && sectionsByKey.has(key)) {
      const cycleStart = seen.get(key);
      if (cycleStart !== undefined) { for (const member of chain.slice(cycleStart)) cyclicSectionKeys.add(member); break; }
      seen.set(key, chain.length); chain.push(key);
      key = sectionsByKey.get(key)!.parentKey;
    }
  }
  const eligibleSections = sections.filter((section) => section.kind !== "FRONT_MATTER" && !uncertainSectionKeys.has(section.key));
  const eligibleKeys = new Set(eligibleSections.map((section) => section.key));
  const bodyBySection = new Map(sections.map((section) => [section.key, (blocksBySection.get(section.key) ?? [])
    .filter((unit) => unit.blocks[0]!.type !== "HEADING" && unit.blocks[0]!.type !== "TITLE" && unit.content.trim())]));
  const supportedAncestors = new Set<string>();
  for (const section of eligibleSections) {
    if (!bodyBySection.get(section.key)?.length || cyclicSectionKeys.has(section.key)) continue;
    const visited = new Set([section.key]);
    let parentKey = section.parentKey;
    while (parentKey && eligibleKeys.has(parentKey) && !visited.has(parentKey) && !cyclicSectionKeys.has(parentKey)) {
      visited.add(parentKey); supportedAncestors.add(parentKey);
      parentKey = sectionsByKey.get(parentKey)?.parentKey ?? null;
    }
  }
  const conceptSections = eligibleSections.filter((section) => bodyBySection.get(section.key)?.length
    || (headingsBySection.get(section.key) && supportedAncestors.has(section.key)));
  const concepts: ExtractedTextbookConcept[] = conceptSections.map((section) => {
    const body = bodyBySection.get(section.key) ?? [];
    // A heading-only parent is a real category, not a definition synthesized
    // from a child's prose. Keep its quote and location in its own section.
    const heading = headingsBySection.get(section.key);
    const explanationBlocks = body.length ? body.slice(0, 2) : [{ blocks: [heading!], content: heading!.content }];
    return {
      key: `concept-${section.key}`,
      sectionKey: section.key,
      name: section.title,
      normalizedName: normalizeConceptName(section.title),
      aliases: [],
      kind: conceptKind(section.title),
      explanation: explanationBlocks.map((block) => block.content).join("\n"),
      evidenceBlockKeys: [...new Set(explanationBlocks.flatMap((unit) => unit.blocks.map((block) => block.key)))],
    };
  });
  const conceptBySection = new Map(concepts.map((concept) => [concept.sectionKey, concept]));
  const nearestConcept = (start: string | null) => {
    const visited = new Set<string>();
    let key = start;
    while (key && !visited.has(key) && !uncertainSectionKeys.has(key) && !cyclicSectionKeys.has(key)) {
      visited.add(key);
      const concept = conceptBySection.get(key);
      if (concept) return concept;
      key = sectionsByKey.get(key)?.parentKey ?? null;
    }
    return undefined;
  };
  const relations: ExtractedTextbookRelation[] = [];
  for (const concept of concepts) {
    const parent = cyclicSectionKeys.has(concept.sectionKey) ? undefined
      : nearestConcept(sectionsByKey.get(concept.sectionKey)?.parentKey ?? null);
    if (parent) relations.push({
      key: `relation-${parent.key}-${concept.key}`,
      sourceConceptKey: parent.key,
      targetConceptKey: concept.key,
      relationType: "PARENT_OF",
      sourceBlockKey: null,
    });
  }
  const siblings = new Map<string | null, ExtractedTextbookConcept[]>();
  for (const concept of concepts) {
    const parent = sectionsByKey.get(concept.sectionKey)?.parentKey ?? null;
    if (cyclicSectionKeys.has(concept.sectionKey) || (parent && cyclicSectionKeys.has(parent))) continue;
    const values = siblings.get(parent) ?? [];
    values.push(concept);
    siblings.set(parent, values);
  }
  for (const values of siblings.values()) {
    // This edge records authored sibling order, not conceptual causality or
    // a prerequisite inferred merely from adjacent directory entries.
    for (let index = 1; index < values.length; index++) relations.push({
      key: `relation-order-${values[index - 1].key}-${values[index].key}`,
      sourceConceptKey: values[index - 1].key,
      targetConceptKey: values[index].key,
      relationType: "PRECEDES",
      sourceBlockKey: null,
    });
  }

  const examples: ExtractedTextbookExample[] = [];
  for (const unit of logicalUnits) {
    const block = unit.blocks[0]!;
    if (!block.sectionKey || !unit.blocks.every((physical) => isTextbookBlockUsable(physical.metadata))
      || block.type === "HEADING" || block.type === "TITLE") continue;
    if (!/(?:例如|比如|举例|案例|游戏.{0,20}(?:体验|模拟))/u.test(unit.content)) continue;
    const section = sectionsByKey.get(block.sectionKey);
    const direct = conceptBySection.get(block.sectionKey);
    const parent = nearestConcept(section?.parentKey ?? null);
    examples.push({
      key: `example-${block.key}`,
      sectionKey: block.sectionKey,
      sourceBlockKey: block.key,
      sourceBlockKeys: unit.blocks.map((physical) => physical.key),
      conceptKeys: [direct?.key, parent?.key].filter((value): value is string => Boolean(value)),
      title: exampleTitle(unit.content, direct?.name
        ?? (uncertainSectionKeys.has(block.sectionKey) ? undefined : section?.title) ?? "教材案例"),
      content: unit.content,
    });
  }

  const conceptFigureKeys: Array<{ conceptKey: string; figureKey: string }> = [];
  const blockByKey = new Map(document.blocks.map((block) => [block.key, block]));
  for (const figure of document.figures) {
    if (!isTextbookBlockUsable(figure.metadata)) continue;
    if (figure.sourceBlockKey && !isTextbookBlockUsable(blockByKey.get(figure.sourceBlockKey)?.metadata)) continue;
    const concept = (figure.sectionKey ? conceptBySection.get(figure.sectionKey) : undefined) ?? nearestConcept(figure.sectionKey);
    if (concept) conceptFigureKeys.push({ conceptKey: concept.key, figureKey: figure.key });
  }
  return { concepts, relations, examples, conceptFigureKeys };
}
