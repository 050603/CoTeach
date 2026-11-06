// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { indexGenerationReferenceDocument, projectGenerationReferenceMaterials, selectGenerationReferenceSources } from './reference-source-context';

const document = (id: string, content: string) => ({ id, fileName: `${id}.md`, mimeType: 'text/markdown', content,
  sourceDocument: indexGenerationReferenceDocument(id, content) });

describe('complete reference source retrieval', () => {
  it('keeps exact code originals on an opt-in lexical miss while historical retrieval stays unchanged', () => {
    const original = 'total=0\nfor value in [2,3]:\n    total=total+value';
    const material = document('program', original);
    const options = { queries: ['累加必须保留旧值'], maxCharacters: 10, maxResults: 1 };
    expect(selectGenerationReferenceSources([material], options).blocks).toEqual([]);
    const selected = selectGenerationReferenceSources([material], { ...options, fallbackToCompleteSources: true });
    expect(selected.blocks.map((block) => block.text).join('\n')).toBe(original);
    expect(selected.blocks.map((block) => block.id)).toEqual(material.sourceDocument.blocks.map((block) => block.id));
    expect(selected).toMatchObject({ omittedBlockCount: 0, exceededBudget: true, fallbackReason: 'no-lexical-match' });
    expect(selectGenerationReferenceSources([material], options).blocks).toEqual([]);
  });

  it('retains every confirmed unmatched document identity without overriding explicit section adoption', () => {
    const materials = [document('one', 'alpha = [2,3]'), document('two', 'beta = [7,8]')];
    const fallback = selectGenerationReferenceSources(materials, { queries: ['循环旧值'], fallbackToCompleteSources: true });
    expect(fallback.blocks.map((block) => block.documentId)).toEqual(['one', 'two']);
    expect(fallback.omittedBlockCount).toBe(0);
    const explicit = selectGenerationReferenceSources(materials, { queries: ['循环旧值'], fallbackToCompleteSources: true,
      sourceBlockIds: [materials[1]!.sourceDocument.blocks[0]!.id] });
    expect(explicit.blocks.map((block) => block.documentId)).toEqual(['two']);
    expect(explicit.fallbackReason).toBeUndefined();
    expect(selectGenerationReferenceSources(materials, { fallbackToCompleteSources: true, sourceBlockIds: [] }).blocks).toEqual([]);
  });

  it('retrieves a late topic with its complete case, conditions and list rather than sampling positions', () => {
    const other = Array.from({ length: 80 }, (_, i) => `# 无关章节${i}\n${'描述其他教学主题。'.repeat(90)}`).join('\n\n');
    const adopted = '# 分层抽样\n分层抽样的适用条件是各层内部相对同质。\n1. 明确各层\n2. 确定比例\n3. 分别抽取\n案例中甲层60人、乙层40人。\n按比例抽取10人时，各层分别抽6人、4人。\n仅当按比例抽取时才能直接使用这一分配。';
    const material = document('large', `${other}\n\n${adopted}\n\n# 下一主题\n接下来讨论不同问题。`);
    const selected = selectGenerationReferenceSources([material], { queries: ['分层抽样'], maxCharacters: 2000 });
    expect(selected.blocks.map((block) => block.text).join('\n')).toBe(adopted);
    expect(selected.omittedBlockCount).toBeGreaterThan(100);
    expect(selected.blocks.every((block) => block.documentId === material.id && block.documentFingerprint === material.sourceDocument.fingerprint)).toBe(true);
  });

  it('persists one complete string and reopens adopted IDs exactly after JSON round trip', () => {
    const material = document('book', '# 条件\n仅在温度保持不变时适用。\n\n# 例子\n温度发生变化时不能沿用。');
    const initial = selectGenerationReferenceSources([material], { queries: ['温度'], maxCharacters: 2000 });
    const saved = JSON.parse(JSON.stringify(material));
    expect(saved.sourceDocument.blocks.every((block: Record<string, unknown>) => !('text' in block) && !('content' in block))).toBe(true);
    const restored = selectGenerationReferenceSources([saved], { sourceBlockIds: initial.blocks.map((block) => block.id), maxCharacters: 1 });
    expect(restored.blocks).toEqual(initial.blocks);
    expect(restored.exceededBudget).toBe(true);
    expect(() => selectGenerationReferenceSources([{ ...saved, content: `${saved.content}更改` }], { sourceBlockIds: initial.blocks.map((block) => block.id) })).toThrow('身份不一致');
    const revised = document('book', `${material.content}更改`);
    expect(() => selectGenerationReferenceSources([revised], { sourceBlockIds: initial.blocks.map((block) => block.id) })).toThrow('版本已改变');
  });

  it('keeps long source paragraphs whole and discloses soft-budget overflow', () => {
    const original = `边界条件。${'这里是完整案例的必要事实。'.repeat(150)}最后一步仍然成立。`;
    const material = document('case', original);
    const selected = selectGenerationReferenceSources([material], { queries: ['边界条件'], maxCharacters: 200 });
    expect(selected.blocks.map((block) => block.text)).toEqual([original]);
    expect(selected.exceededBudget).toBe(true);
  });

  it('reopens complete unheaded numbered lists across retrieval chunk boundaries', () => {
    const items = Array.from({ length: 12 }, (_, i) => `${i + 1}. ${i === 6 ? '校准温度' : `程序环节${i + 1}`}：${'此项的具体条件与操作要求。'.repeat(20)}`);
    const original = ['以下程序仅适用于设备已经预热时。', ...items, '完成所有步骤后方可记录最终读数。'].join('\n');
    const selected = selectGenerationReferenceSources([document('procedure', original)], { queries: ['校准温度'], maxCharacters: 1000 });
    expect(selected.blocks.map((block) => block.text).join('\n')).toBe(original);
    expect(selected.exceededBudget).toBe(true);
  });

  it('keeps identical wording from different files under distinct source identities and explicit empty scope stays empty', () => {
    const materials = [document('first', '# 随机抽样\n抽样框需要覆盖目标总体。'), document('second', '# 随机抽样\n抽样框需要覆盖目标总体。')];
    const selected = selectGenerationReferenceSources(materials, { queries: ['随机抽样'] });
    expect(new Set(selected.blocks.map((block) => block.documentId)).size).toBe(2);
    expect(new Set(selected.blocks.map((block) => block.id)).size).toBe(selected.blocks.length);
    expect(selectGenerationReferenceSources(materials, { sourceBlockIds: [], queries: ['随机抽样'] }).blocks).toEqual([]);
    expect(selectGenerationReferenceSources(materials, { queries: ['火星地质'] }).blocks).toEqual([]);
  });

  it('labels saved legacy content as legacy and never manufactures the original missing text', () => {
    const material = { id: 'legacy', fileName: 'old.txt', mimeType: 'text/plain', content: '【节选 1/6】\n旧原稿中的片段。' };
    const selected = selectGenerationReferenceSources([material], { queries: ['旧原稿'] });
    expect(selected.legacyDocumentIds).toEqual(['legacy']);
    expect(selected.blocks.map((block) => block.text).join('\n')).toBe(material.content);
    expect(material).not.toHaveProperty('sourceDocument');
  });

  it('keeps one complete match for every requested topic even beyond the soft context budget', () => {
    const topics = ['aardvark', 'beetle', 'cougar', 'dolphin', 'eagle', 'ferret', 'giraffe', 'heron', 'ibis'];
    const material = document('topics', topics.map((topic) => `# ${topic}\n${topic} 的完整条件与例子。`).join('\n'));
    const selected = selectGenerationReferenceSources([material], { queries: topics, maxCharacters: 50, maxResults: 2 });
    for (const topic of topics) expect(selected.blocks.some((block) => block.text === `${topic} 的完整条件与例子。`)).toBe(true);
    expect(selected.exceededBudget).toBe(true);
  });

  it('projects retrieved originals with identities while leaving legacy prompt data unchanged', () => {
    const current = document('current', '# 浮力\n浮力条件。\n# 光学\n光学条件。');
    const legacy = { fileName: 'legacy.txt', content: '  已保存片段  ' };
    const projection = projectGenerationReferenceMaterials([current, legacy], ['浮力']);
    expect(projection[0]).toMatchObject({ content: '# 浮力\n浮力条件。', sourceDocumentId: 'current',
      sourceBlockIds: current.sourceDocument.blocks.slice(0, 2).map((block) => block.id), omittedBlockCount: 2 });
    expect(projection[1]).toEqual(legacy);
    expect(current.content).toContain('光学条件');
  });
});
