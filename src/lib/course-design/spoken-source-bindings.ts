import type { AuthoringSourceBinding } from './knowledge-authoring';
import { selectGenerationReferenceSources, type ReferenceMaterial, type ReferenceSourceBlock } from './reference-source-context';

export type SpokenSourceBlock = {
  id: string;
  text: string;
  source: AuthoringSourceBinding;
  /** A complete adopted passage can be cited by its canonical ID without
   * pretending each constituent block contains the entire passage. */
  aliases?: string[];
};

export type SpokenSourceNormalization = {
  ref: string;
  resolvedCanonicalIds: string[];
};

/** The wrapper has a verified adopted identity, but this block was not sent.
 * Other lookup/identity failures must never be treated as this model typo. */
export class UnknownSpokenSourceBlockError extends Error {
  constructor(readonly ref: string, readonly sourceBlockId: string) {
    super(`口播段落引用未知原文：${ref}`);
    this.name = 'UnknownSpokenSourceBlockError';
  }
}

const nonempty = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());

function requireIdentity(block: SpokenSourceBlock, ref: string): void {
  if (!nonempty(block.id) || !nonempty(block.text) || !nonempty(block.source.evidenceItemId)
    || !nonempty(block.source.textbookId) || !nonempty(block.source.revisionId)
    || !block.source.sourceBlockIds.length || block.source.sourceBlockIds.some((id) => !nonempty(id))) {
    throw new Error(`口播段落引用缺少完整原文身份：${ref}`);
  }
}

function immutableIdentity(block: SpokenSourceBlock): string {
  return JSON.stringify([block.source.textbookId, block.source.revisionId,
    block.source.sourceBlockIds, block.text]);
}

function scopeIdentity(block: SpokenSourceBlock): string {
  return JSON.stringify([block.source.textbookId, block.source.revisionId]);
}

function requireOnePassage(matches: readonly SpokenSourceBlock[], ref: string): void {
  matches.forEach((block) => requireIdentity(block, ref));
  if (new Set(matches.map(immutableIdentity)).size !== 1) {
    throw new Error(`口播段落引用存在歧义的原文：${ref}，需使用完整来源编号`);
  }
}

function bindings(matches: readonly SpokenSourceBlock[]): AuthoringSourceBinding[] {
  return [...new Map(matches.map((block) => [JSON.stringify(block.source), block.source])).values()];
}

/** Resolve only the adopted catalog. A misplaced wrapper can be corrected
 * when both its scope and the complete original passage are unambiguous. */
export function createSpokenSourceResolver(
  blocks: readonly SpokenSourceBlock[],
  onNormalization?: (event: SpokenSourceNormalization) => void,
): (ref: string) => AuthoringSourceBinding[] {
  const exact = new Map<string, SpokenSourceBlock[]>();
  const aliases = new Map<string, SpokenSourceBlock[]>();
  const wrappers = new Map<string, SpokenSourceBlock[]>();
  for (const block of blocks) {
    exact.set(block.id, [...(exact.get(block.id) ?? []), block]);
    wrappers.set(block.source.evidenceItemId, [...(wrappers.get(block.source.evidenceItemId) ?? []), block]);
    for (const id of block.aliases ?? block.source.sourceBlockIds) {
      aliases.set(id, [...(aliases.get(id) ?? []), block]);
    }
  }

  return (ref) => {
    const direct = exact.get(ref);
    if (direct) {
      requireOnePassage(direct, ref);
      return bindings(direct);
    }
    const bare = aliases.get(ref);
    if (bare) {
      requireOnePassage(bare, ref);
      return bindings(bare);
    }

    // Source and wrapper IDs may themselves contain colons. Match actual
    // adopted prefixes; never infer a wrapper by splitting an arbitrary ID.
    const prefixes = [...wrappers.keys()].filter((id) => nonempty(id) && ref.startsWith(`${id}:`));
    if (!prefixes.length) throw new Error(`口播段落引用未知原文：${ref}`);
    if (prefixes.length !== 1) throw new Error(`口播段落引用存在歧义的来源前缀：${ref}`);
    const prefix = prefixes[0]!;
    const owner = wrappers.get(prefix)!;
    owner.forEach((block) => requireIdentity(block, ref));
    const scopes = new Set(owner.map(scopeIdentity));
    if (scopes.size !== 1) throw new Error(`口播段落引用的来源前缀混合教材或版本：${ref}`);

    const suffix = ref.slice(prefix.length + 1);
    const matches = aliases.get(suffix);
    if (!matches?.length) {
      if (!nonempty(suffix)) throw new Error(`口播段落引用未知原文：${ref}`);
      throw new UnknownSpokenSourceBlockError(ref, suffix);
    }
    // Inspect every adopted suffix match before comparing the wrapper scope.
    // Filtering first could conceal an identity conflict in another source.
    requireOnePassage(matches, ref);
    if (scopeIdentity(matches[0]!) !== scopeIdentity(owner[0]!)) {
      throw new Error(`口播段落引用的原文与来源前缀教材或版本不一致：${ref}`);
    }
    onNormalization?.({ ref, resolvedCanonicalIds: [...new Set(matches.map((block) => block.id))] });
    return bindings(matches);
  };
}

/** Additional reference paragraphs have their own document/content identity.
 * Verify only exact IDs in the immutable request; never manufacture a textbook
 * binding or reopen an unsent paragraph because its document is available. */
export function createSpokenReferenceResolver(
  materials: readonly ReferenceMaterial[],
  sentReferences: unknown,
  originalBlocks: readonly Pick<SpokenSourceBlock, 'id' | 'text'>[],
): (ref: string) => ReferenceSourceBlock | undefined {
  const references = new Map<string, Record<string, unknown>[]>();
  for (const value of Array.isArray(sentReferences) ? sentReferences : []) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (!nonempty(record.id)) continue;
    references.set(record.id, [...(references.get(record.id) ?? []), record]);
  }
  const originals = new Map<string, string[]>();
  for (const block of originalBlocks) originals.set(block.id, [...(originals.get(block.id) ?? []), block.text]);
  const resolved = new Map<string, ReferenceSourceBlock>();
  const oneReference = (id: string): Record<string, unknown> | undefined => {
    const matches = references.get(id);
    if (!matches) return undefined;
    if (new Set(matches.map((value) => JSON.stringify(value))).size !== 1) {
      throw new Error(`已发送参考资料原段身份存在歧义：${id}`);
    }
    return matches[0];
  };
  const sentText = (id: string, visited = new Set<string>()): string => {
    if (visited.has(id)) throw new Error(`已发送参考资料原段回指循环：${id}`);
    visited.add(id);
    const sourceTexts = originals.get(id);
    if (sourceTexts) {
      if (new Set(sourceTexts).size !== 1 || !nonempty(sourceTexts[0])) throw new Error(`已发送原文正文身份存在歧义：${id}`);
      return sourceTexts[0]!;
    }
    const reference = oneReference(id);
    if (reference && nonempty(reference.text)) return reference.text;
    if (reference && nonempty(reference.textRef)) return sentText(reference.textRef, visited);
    throw new Error(`已发送参考资料原段缺少实际正文：${id}`);
  };
  return (ref) => {
    const sent = oneReference(ref);
    if (!sent) return undefined;
    if (resolved.has(ref)) return resolved.get(ref);
    const originals = selectGenerationReferenceSources(materials, { sourceBlockIds: [ref] }).blocks;
    if (originals.length !== 1) throw new Error(`参考资料原段身份存在歧义：${ref}`);
    const original = originals[0]!;
    if (sent.documentId !== original.documentId || sent.documentFingerprint !== original.documentFingerprint
      || sentText(ref) !== original.text) {
      throw new Error(`参考资料原段与已发送来源身份或正文不一致：${ref}`);
    }
    resolved.set(ref, original);
    return original;
  };
}
