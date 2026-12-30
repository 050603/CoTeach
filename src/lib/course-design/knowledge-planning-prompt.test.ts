import { describe, expect, it } from 'vitest';
import { prepareDurationPlanningPrompt, prepareKnowledgePlanningPrompt } from './knowledge-planning-prompt';
import { teachingSelectionCatalog } from './teaching-material-selection';
import { assertCourseContextCapacity } from '@/lib/openmaic/generation/course-output-budget';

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
  it('keeps exact choices for the same block ID across textbook revisions and retains the original input on ambiguity', () => {
    const catalog = teachingSelectionCatalog({ schemaVersion: 2, version: 1, createdAt: '', fingerprint: 'f',
      selections: [], warnings: [], retrievalMode: 'hybrid', mappings: [],
      items: ['v1', 'v2'].map(revisionId => ({
        id: revisionId, kind: 'source-block' as const, title: '电路', content: '保持电压不变。',
        source: { textbookId: 'physics', textbookTitle: '物理', revisionId, revisionVersion: 1, sectionPath: ['电路'] },
        completeSourceBlocks: [{ sourceBlockId: 'same-key',
          content: Array.from({ length: 28 }, (_, i) => `${revisionId} 仅改变第${i}组电阻。测量通过它的电流。`).join('') }],
      })) });
    const prompt = `教材全文和条件保留。\n${JSON.stringify(catalog)}\n只选有依据的原文。`;
    const baseline = prepareKnowledgePlanningPrompt('system', prompt);
    const result = prepareKnowledgePlanningPrompt('system', prompt, catalog);
    expect(result.prompt.length).toBeLessThan(baseline.prompt.length);
    const wire = result.prompt.includes('course-input-records-v1') ? expand(result.prompt) : result.prompt;
    const indexed = JSON.parse(wire.split('\n')[2]!);
    expect(indexed.evidenceItems).toEqual(catalog.evidenceItems.map(({ blocks, ...item }) =>
      ({ ...item, sourceBlockIds: blocks.map(block => block.sourceBlockId) })));
    for (const [i, block] of catalog.sourceBlocks.entries()) {
      const { wholeBlockExcerptId, excerptIds } = catalog.evidenceItems[i]!.blocks[0]!;
      const actual = indexed.sourceBlocks[i];
      expect(actual).toEqual({ revisionId: block.revisionId, textbookId: 'physics', sourceBlockId: 'same-key',
        wholeBlockExcerptId, excerptIds: block.excerpts.map(e => e.excerptId) });
      expect([actual.wholeBlockExcerptId, ...actual.excerptIds]).toEqual(excerptIds);
    }
    expect(prepareKnowledgePlanningPrompt('system', result.prompt, catalog)).toEqual(result);
    expect(prepareKnowledgePlanningPrompt('system', prompt + '\n' + JSON.stringify(catalog), catalog))
      .toEqual(prepareKnowledgePlanningPrompt('system', prompt + '\n' + JSON.stringify(catalog)));
    const changed = structuredClone(catalog);
    changed.evidenceItems[0]!.blocks[0]!.excerptIds.pop();
    const mismatch = '目录\n' + JSON.stringify(changed);
    expect(prepareKnowledgePlanningPrompt('system', mismatch, changed)).toEqual(prepareKnowledgePlanningPrompt('system', mismatch));
    expect(prepareKnowledgePlanningPrompt('system', mismatch, catalog)).toEqual(prepareKnowledgePlanningPrompt('system', mismatch));
  });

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

describe('duration planning input records', () => {
  it('fits a large textbook timing request inside the short window with an exact input round trip', () => {
    const sourceA = { revisionId: 'book-a', sectionId: 'first', position: 3 };
    const sourceB = { revisionId: 'book-b', sectionId: 'next', position: 14 };
    const paragraph = '先记录完整的前提、观测量和适用条件，再按编号核对每一步。'.repeat(2_000);
    const records = { sourceBlocks: [
      { source: sourceA, content: paragraph, id: 'conditions' },
      { source: sourceB, content: paragraph, id: 'next-source' },
    ], orderedSteps: ['核对条件', '记录观察', '解释比较'] };
    const teacherBrief = [
      '教师要求先举例再解释完整流程。',
      JSON.stringify({ time: 12, requirements: ['保留条件、关系、流程和观察记录'] }),
      '以下是不同教材版本中的完整原文。',
      JSON.stringify(records),
    ].join('\n');
    const input = { course: { name: '流程课' }, teacherBrief,
      teachingClusters: [{ id: 'cluster-1', knowledgePointIds: ['a', 'b'] }], studentTimeReservePercent: 15 };
    const original = JSON.stringify(input);
    const system = 'duration-v1';
    const prepared = prepareDurationPlanningPrompt(system, original);
    const [planning, brief] = expand(prepared.prompt).split('\n完整 teacherBrief 字段\n');
    expect({ ...JSON.parse(planning!.split('\n').at(-1)!), teacherBrief: brief }).toEqual(input);
    expect(prepared.system).toBe(system);
    expect(assertCourseContextCapacity({ system, prompt: original }).estimatedInputTokens + 1440).toBeGreaterThan(96_000);
    expect(assertCourseContextCapacity(prepared).estimatedInputTokens + 1440).toBeLessThan(96_000);
  });

  it('keeps short briefs and literal input record notation in their original form', () => {
    for (const teacherBrief of ['教师已确认顺序和时长。', '$courseInputRecord 是示例。\n{"id":"literal"}']) {
      const prompt = JSON.stringify({ teacherBrief, teachingClusters: [] });
      expect(prepareDurationPlanningPrompt('duration-v1', prompt)).toEqual({ system: 'duration-v1', prompt });
    }
  });
});
