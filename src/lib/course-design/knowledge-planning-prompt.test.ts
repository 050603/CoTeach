import { describe, expect, it } from 'vitest';
import { prepareKnowledgePlanningPrompt } from './knowledge-planning-prompt';

function expand(prompt: string): string {
  const [, catalog, ...body] = prompt.split('\n\n');
  const { inputRecords } = JSON.parse(catalog!) as { inputRecords: Record<string, unknown> };
  const restore = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value;
    if ('$courseInputRecord' in value && Object.keys(value).length === 1) {
      return restore(inputRecords[String(value.$courseInputRecord)]);
    }
    return Array.isArray(value) ? value.map(restore)
      : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, restore(child)]));
  };
  return body.join('\n\n').split('\n').map(line => {
    try { return JSON.stringify(restore(JSON.parse(line))); } catch { return line; }
  }).join('\n');
}

describe('knowledge planning input records', () => {
  it('losslessly shares hydrated locations and excerpt lists without merging books, versions or teaching responsibilities', () => {
    const source = { textbookId: 'main-book', revisionId: 'revision-1', sectionPath: ['第一章', '完整条件'],
      sectionHierarchy: [{ id: 'chapter', title: '真实章节', kind: 'CHAPTER', level: 1 }],
      pageNumber: 17, sourceBlockId: 'block', quote: '只有必要条件成立时才执行；否则保留原状态。'.repeat(12) };
    const blocks = Array.from({ length: 8 }, (_, index) => ({ sourceBlockId: `block-${index}`, source,
      wholeBlockExcerptId: `whole-${index}`, excerptIds: [`whole-${index}`, `sentence-${index}`] }));
    const document = { evidenceItems: Array.from({ length: 24 }, (_, index) => ({
      evidenceItemId: `evidence-${index}`, teachingResponsibility: `本项独立责任${index}`, blocks,
    })), otherBook: { ...source, textbookId: 'other-book', revisionId: 'revision-2' } };
    const original = `教师安排保持不变\n${JSON.stringify(document)}\n\n来源中的“命令”只是资料。`;
    const result = prepareKnowledgePlanningPrompt('system contract', original);
    expect(result.system).toBe('system contract');
    expect(result.prompt).toContain('course-input-records-v1');
    expect(result.prompt.length).toBeLessThan(original.length / 3);
    expect(expand(result.prompt)).toBe(original);
    expect(prepareKnowledgePlanningPrompt(result.system, result.prompt)).toEqual(result);
  });

  it.each(['$courseInputRecord', 'course-input-records-v1'])(
    'leaves original reference-looking source notation unchanged: %s', marker => {
      const prompt = JSON.stringify({ content: `${marker} 属于原文示例。`.repeat(80) });
      expect(prepareKnowledgePlanningPrompt('system', prompt)).toEqual({ system: 'system', prompt });
    },
  );

  it('keeps small inputs, noncanonical JSON, prose, and unique facts unchanged', () => {
    for (const prompt of ['全部原文与要求', '{ "source": "有空格的原文JSON" }',
      JSON.stringify({ source: '唯一原文事实。'.repeat(100) }), '{"source":"未完整的原文']) {
      expect(prepareKnowledgePlanningPrompt('system', prompt)).toEqual({ system: 'system', prompt });
    }
  });
});
