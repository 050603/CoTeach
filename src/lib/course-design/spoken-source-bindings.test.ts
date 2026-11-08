import { describe, expect, it, vi } from 'vitest';
import { createSpokenReferenceResolver, createSpokenSourceResolver, UnknownSpokenSourceBlockError, type SpokenSourceBlock } from './spoken-source-bindings';
import { indexGenerationReferenceDocument, selectGenerationReferenceSources, type ReferenceMaterial } from './reference-source-context';

function block(wrapper: string, original: string, text = '同一版本的完整原文。'): SpokenSourceBlock {
  return { id: `${wrapper}:${original}`, text,
    source: { evidenceItemId: wrapper, sourceBlockIds: [original], textbookId: 'book', revisionId: 'r1' } };
}

function catalog(): SpokenSourceBlock[] {
  return [block('concept', 'definition', '概念的完整定义。'), block('process', 'step', '过程的完整原文。')];
}

describe('adopted spoken source bindings', () => {
  it('distinguishes a missing block under a verified adopted wrapper from other unknown identities', () => {
    const resolve = createSpokenSourceResolver(catalog());
    expect(() => resolve('concept:missing')).toThrow(UnknownSpokenSourceBlockError);
    for (const ref of ['missing', 'unadopted:step', 'concept:']) {
      try { resolve(ref); throw new Error('expected rejection'); } catch (error) {
        expect(error).not.toBeInstanceOf(UnknownSpokenSourceBlockError);
        expect(error).toHaveProperty('message', expect.stringContaining('未知原文'));
      }
    }
    const incomplete = catalog();
    incomplete[0]!.source.revisionId = undefined;
    expect(() => createSpokenSourceResolver(incomplete)('concept:missing')).toThrow('缺少完整原文身份');
  });

  it('retains exact and safe bare bindings without normalization diagnostics or catalog mutation', () => {
    const source = catalog();
    const before = structuredClone(source);
    const diagnostic = vi.fn();
    const resolve = createSpokenSourceResolver(source, diagnostic);
    expect(resolve('process:step')).toEqual([source[1]!.source]);
    expect(resolve('step')).toEqual([source[1]!.source]);
    expect(diagnostic).not.toHaveBeenCalled();
    expect(source).toEqual(before);
  });

  it('corrects an adopted wrapper mismatch to the actual original owner and records the correction', () => {
    const source = catalog();
    const before = structuredClone(source);
    const diagnostic = vi.fn();
    const resolve = createSpokenSourceResolver(source, diagnostic);
    expect(resolve('concept:step')).toEqual([source[1]!.source]);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith({ ref: 'concept:step', resolvedCanonicalIds: ['process:step'] });
    expect(source).toEqual(before);
  });

  it('retains all adopted wrappers of the same immutable passage for bare and corrected references', () => {
    const source = [...catalog(), block('second-process', 'step', '过程的完整原文。')];
    const diagnostic = vi.fn();
    const resolve = createSpokenSourceResolver(source, diagnostic);
    expect(resolve('step')).toEqual([source[1]!.source, source[2]!.source]);
    expect(resolve('concept:step')).toEqual([source[1]!.source, source[2]!.source]);
    expect(resolve('process:step')).toEqual([source[1]!.source]);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith({ ref: 'concept:step',
      resolvedCanonicalIds: ['process:step', 'second-process:step'] });
  });

  it.each(['unknown:step', 'unadopted:step', 'concept:unknown', 'unknown', 'concept:'])
    ('rejects unknown or unadopted identities (%s) without a correction diagnostic', (ref) => {
      const diagnostic = vi.fn();
      expect(() => createSpokenSourceResolver(catalog(), diagnostic)(ref)).toThrow('未知原文');
      expect(diagnostic).not.toHaveBeenCalled();
    });

  it.each(['textbookId', 'revisionId'] as const)('rejects a correction across %s', (key) => {
    const source = catalog();
    source[1]!.source[key] = 'another';
    expect(() => createSpokenSourceResolver(source)('concept:step')).toThrow('教材或版本不一致');
    expect(createSpokenSourceResolver(source)('process:step')).toEqual([source[1]!.source]);
  });

  it.each(['textbookId', 'revisionId'] as const)('rejects a wrapper with mixed %s scope', (key) => {
    const source = [...catalog(), block('concept', 'other-definition')];
    source[2]!.source[key] = 'another';
    expect(() => createSpokenSourceResolver(source)('concept:step')).toThrow('混合教材或版本');
  });

  it.each(['textbookId', 'revisionId', 'text'] as const)
    ('rejects every conflicting suffix identity before restricting to the wrapper scope (%s)', (key) => {
      const conflict = block('other-process', 'step', '过程的完整原文。');
      if (key === 'text') conflict.text = '不同的真实原文。';
      else conflict.source[key] = 'another';
      const source = [...catalog(), conflict];
      const resolve = createSpokenSourceResolver(source);
      expect(() => resolve('concept:step')).toThrow('存在歧义');
      expect(() => resolve('step')).toThrow('存在歧义');
      expect(resolve('process:step')).toEqual([source[1]!.source]);
    });

  it.each(['textbookId', 'revisionId', 'evidenceItemId', 'sourceBlockIds', 'text'] as const)
    ('rejects incomplete immutable identities (%s)', (key) => {
      const source = catalog();
      if (key === 'text') source[1]!.text = ' ';
      else if (key === 'sourceBlockIds') source[1]!.source.sourceBlockIds = [];
      else source[1]!.source[key] = '';
      expect(() => createSpokenSourceResolver(source)('process:step')).toThrow('缺少完整原文身份');
    });

  it('rejects an incomplete prefix even when the requested suffix is a complete adopted passage', () => {
    const source = catalog();
    source[0]!.source.revisionId = undefined;
    expect(() => createSpokenSourceResolver(source)('concept:step')).toThrow('缺少完整原文身份');
  });

  it('does not discard an incomplete suffix match to accept another complete one', () => {
    const incomplete = block('other-process', 'step', '过程的完整原文。');
    incomplete.source.textbookId = undefined;
    expect(() => createSpokenSourceResolver([...catalog(), incomplete])('concept:step'))
      .toThrow('缺少完整原文身份');
  });

  it('uses the whole known prefix and whole original ID when either contains colons', () => {
    const source = [block('concept:adopted', 'definition'), block('process', 'step:sub-block')];
    const diagnostic = vi.fn();
    expect(createSpokenSourceResolver(source, diagnostic)('concept:adopted:step:sub-block')).toEqual([source[1]!.source]);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith({ ref: 'concept:adopted:step:sub-block',
      resolvedCanonicalIds: ['process:step:sub-block'] });
    expect(createSpokenSourceResolver(source)('step:sub-block')).toEqual([source[1]!.source]);
  });

  it('rejects ambiguous known prefixes instead of guessing how to split the colon', () => {
    const source = [block('concept', 'definition'), block('concept:adopted', 'other-definition'), block('process', 'step')];
    expect(() => createSpokenSourceResolver(source)('concept:adopted:step')).toThrow('歧义的来源前缀');
  });

  it('rejects conflicting duplicate canonical IDs instead of selecting the last catalog entry', () => {
    const source = [block('process', 'step', '原文一。'), block('process', 'step', '原文二。')];
    expect(() => createSpokenSourceResolver(source)('process:step')).toThrow('存在歧义');
  });
});

describe('sent non-textbook paragraph references', () => {
  const material = (id = 'package-reference:package:2:original'): ReferenceMaterial => {
    const content = '# 原始案例\n当前动作改变后续状态，应在反馈后重新读取状态。';
    return { id, fileName: '原资料.md', mimeType: 'text/markdown', content,
      sourceDocument: indexGenerationReferenceDocument(id, content) };
  };
  const selected = (materials: ReferenceMaterial[]) => selectGenerationReferenceSources(materials).blocks;

  it('verifies the complete sent paragraph identity without manufacturing a textbook binding', () => {
    const materials = [material()], sent = selected(materials), before = structuredClone(sent);
    const resolve = createSpokenReferenceResolver(materials, sent, []);
    expect(resolve(sent[1]!.id)).toEqual(sent[1]);
    expect(resolve(sent[1]!.id)).not.toHaveProperty('textbookId');
    expect(resolve(sent[1]!.id)).not.toHaveProperty('evidenceItemId');
    expect(resolve('an-unknown-reference')).toBeUndefined();
    expect(sent).toEqual(before);
  });

  it('resolves deduplicated text only through an actual sent reference or original block', () => {
    const materials = [material('one'), material('two')], originals = selected(materials);
    const first = originals[1]!, second = originals[3]!;
    const sent = [first, { ...second, text: undefined, textRef: first.id }];
    expect(createSpokenReferenceResolver(materials, sent, [])(second.id)).toEqual(second);
    const textbookPointer = [{ ...second, text: undefined, textRef: 'book:original' }];
    expect(createSpokenReferenceResolver(materials, textbookPointer, [{ id: 'book:original', text: second.text }])(second.id)).toEqual(second);
  });

  it('does not authorize another paragraph merely because its document is supplied', () => {
    const materials = [material()], originals = selected(materials);
    const resolve = createSpokenReferenceResolver(materials, [originals[0]], []);
    expect(resolve(originals[1]!.id)).toBeUndefined();
  });

  it.each(['documentId', 'documentFingerprint', 'text'] as const)('rejects a real sent paragraph with conflicting %s', (field) => {
    const materials = [material()], sent = selected(materials);
    const changed = { ...sent[1]!, [field]: 'another identity or original text' };
    expect(() => createSpokenReferenceResolver(materials, [changed], [])(changed.id)).toThrow('来源身份或正文不一致');
  });

  it('rejects changed original content rather than reopening a different revision', () => {
    const original = material(), sent = selected([original]);
    const changed = { ...original, content: `${original.content}另一版本。`, sourceDocument: undefined };
    expect(() => createSpokenReferenceResolver([changed], sent, [])(sent[1]!.id)).toThrow('原段不存在或版本已改变');
  });

  it('rejects missing or circular textRef pointers and conflicting duplicate identities', () => {
    const materials = [material()], original = selected(materials)[1]!;
    const missing = { ...original, text: undefined, textRef: 'not-sent' };
    expect(() => createSpokenReferenceResolver(materials, [missing], [])(original.id)).toThrow('缺少实际正文');
    const circular = { ...original, text: undefined, textRef: original.id };
    expect(() => createSpokenReferenceResolver(materials, [circular], [])(original.id)).toThrow('回指循环');
    expect(() => createSpokenReferenceResolver(materials, [original, { ...original, text: '冲突正文' }], [])(original.id)).toThrow('身份存在歧义');
  });
});
