import { describe, expect, it } from 'vitest';
import { buildRetrievalChunks } from './text';
import type { ParsedTextbookBlock } from './types';

function continuedParagraph(first: string, second: string): ParsedTextbookBlock[] {
  const firstLocation = { pageNumber: 1, bbox: { x: 0.1, y: 0.7, width: 0.8, height: 0.2 } };
  const secondLocation = { pageNumber: 2, bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 } };
  return [
    { key: 'first-page', sectionKey: 's', type: 'PARAGRAPH', position: 1, content: first,
      metadata: { ...firstLocation, reviewStatus: 'accepted', continuation: { next: secondLocation }, raw: { text: first + second } } },
    { key: 'second-page', sectionKey: 's', type: 'PARAGRAPH', position: 3, content: second,
      metadata: { ...secondLocation, reviewStatus: 'accepted', continuation: { previous: firstLocation } } },
  ];
}

describe('textbook retrieval chunk source boundaries', () => {
  it('indexes a confirmed cross-page paragraph as one unit and keeps both physical sources on every bounded excerpt', () => {
    const first = Array.from({ length: 8 }, (_, index) => `第${index + 1}组条件要求输入${index + 2}。`).join('');
    const second = Array.from({ length: 8 }, (_, index) => `另需核对第${index + 9}组条件是否成立。`).join('');
    const blocks = continuedParagraph(first, second);
    blocks.push({ key: 'page-footer', sectionKey: 's', type: 'PARAGRAPH', position: 2,
      content: '教材页脚', metadata: { isHeaderFooter: true } });
    const before = structuredClone(blocks);
    const chunks = buildRetrievalChunks(blocks, [], { targetCharacters: 45, maximumCharacters: 60 });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every(chunk => chunk.content.length <= 60)).toBe(true);
    expect(chunks.every(chunk => chunk.sourceBlockKeys.join('|') === 'first-page|second-page')).toBe(true);
    expect(chunks.map(chunk => chunk.content).join('')).toBe(first + second);
    expect(blocks).toEqual(before);
  });

  it('preserves complete numbered-unit links through a cross-page explanation', () => {
    const blocks = continuedParagraph('第一步的解释横跨页面，', '且必须保留全部原始条件。');
    blocks.push(
      { key: 'step-1', sectionKey: 's', type: 'PARAGRAPH', position: 0, content: '1. 验证输入', metadata: {} },
      { key: 'page-header', sectionKey: 's', type: 'PARAGRAPH', position: 2, content: '教材页眉', metadata: { isHeaderFooter: true } },
      { key: 'step-2', sectionKey: 's', type: 'PARAGRAPH', position: 4, content: '2. 执行处理', metadata: {} },
    );
    const chunks = buildRetrievalChunks(blocks, [], { targetCharacters: 8, maximumCharacters: 20 });
    const firstStep = chunks.find(chunk => chunk.content.includes('验证输入'))!;
    expect(firstStep.sourceBlockKeys).toEqual(['step-1', 'first-page', 'second-page', 'step-2']);
    expect(chunks.some(chunk => chunk.sourceBlockKeys.includes('page-header'))).toBe(false);
  });

  it('does not recover unresolved text from a provider merged paragraph when one page fragment needs review', () => {
    const blocks = continuedParagraph('正常的第一页内容', '疑难识别的第二页内容');
    blocks[1]!.metadata.reviewStatus = 'needs_review';
    blocks.push({ key: 'after-review', sectionKey: 's', type: 'PARAGRAPH', position: 4, content: '后续已确认内容', metadata: {} });
    const chunks = buildRetrievalChunks(blocks, []);
    expect(chunks.map(chunk => chunk.content)).toEqual(['正常的第一页内容', '后续已确认内容']);
    expect(chunks.map(chunk => chunk.sourceBlockKeys)).toEqual([['first-page'], ['after-review']]);
    expect(JSON.stringify(chunks)).not.toContain('疑难识别');
  });

  it('retains real numeric body text while excluding page furniture and directories', () => {
    const blocks: ParsedTextbookBlock[] = [
      { key: 'page-number', sectionKey: 's', type: 'PARAGRAPH', position: 0, content: '2026', metadata: { isHeaderFooter: true } },
      { key: 'numeric-body', sectionKey: 's', type: 'PARAGRAPH', position: 1, content: '123', metadata: {} },
      { key: 'directory', sectionKey: null, type: 'PARAGRAPH', position: 2, content: '目录内容', metadata: { isDirectory: true } },
    ];
    const chunks = buildRetrievalChunks(blocks, []);
    expect(chunks.map(chunk => chunk.content)).toEqual(['123']);
    expect(chunks[0]?.sourceBlockKeys).toEqual(['numeric-body']);
  });

  it('excludes questionable text and its block references even from semantic list expansion', () => {
    const blocks: ParsedTextbookBlock[] = [
      { key: 'b-1', sectionKey: 's', type: 'PARAGRAPH', position: 1, content: '1. 正常步骤', metadata: {} },
      { key: 'b-2', sectionKey: 's', type: 'PARAGRAPH', position: 2,
        content: '疑难识别不得进入检索', metadata: { reviewStatus: 'needs_review' } },
      { key: 'b-3', sectionKey: 's', type: 'PARAGRAPH', position: 3,
        content: '2. 已校对步骤', metadata: { reviewStatus: 'corrected' } },
      { key: 'b-4', sectionKey: 's', type: 'PARAGRAPH', position: 4,
        content: '显式禁用内容', metadata: { reviewStatus: 'corrected', evidenceEligible: false } },
    ];
    const chunks = buildRetrievalChunks(blocks, []);
    expect(chunks.map((chunk) => chunk.sourceBlockKeys)).toEqual([['b-1'], ['b-3']]);
    expect(chunks.map((chunk) => chunk.content).join('')).toBe('1. 正常步骤2. 已校对步骤');
    expect(chunks.map((chunk) => chunk.searchTokens).join('')).not.toContain('疑难');
  });

  it('keeps bounded search text but references a complete numbered unit', () => {
    const contents = ['引入'.repeat(10), '1. 选择项目', '说明'.repeat(20),
      '2. 制定计划', '说明'.repeat(20), '3. 活动探究', '说明'.repeat(20),
      '4. 制作作品', '说明'.repeat(20), '5. 成果交流', '说明'.repeat(20),
      '6. 活动评价', '说明'.repeat(20)];
    const blocks: ParsedTextbookBlock[] = contents.map((content, position) => ({
      key: `b-${position}`, sectionKey: 's', type: 'PARAGRAPH', position,
      content, metadata: {},
    }));
    const chunks = buildRetrievalChunks(blocks, [{
      key: 's', parentKey: null, title: '项目式教学', path: '项目式教学',
      kind: 'SECTION', level: 1, position: 0,
    }], { targetCharacters: 65, maximumCharacters: 90 });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.content.length <= 90)).toBe(true);
    const firstStage = chunks.find((chunk) => chunk.content.includes('选择项目'))!;
    expect(firstStage.sourceBlockKeys).toContain('b-11');
    const lastStage = chunks.find((chunk) => chunk.content.includes('活动评价'))!;
    expect(lastStage.sourceBlockKeys).toContain('b-1');
  });
});
