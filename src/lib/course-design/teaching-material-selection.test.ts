import { describe, expect, it } from 'vitest';
import type { CourseEvidenceSnapshot } from '@/lib/textbook/course-evidence-types';
import { deriveTeachingConstraints } from '@/lib/openmaic/pedagogy/teaching-constraints';
import { buildAuthoringExcerptCatalog } from './knowledge-authoring';
import { createSpokenSourceResolver, type SpokenSourceBlock } from './spoken-source-bindings';
import { normalizeTeachingMaterialSelection, reconcileReviewedTeachingSelections, projectSelectionLearnerConstraints,
  projectTeachingSelectionSources, teachingSelectionCatalog } from './teaching-material-selection';

const definition = '分类依据约定类别判断对象的归属。分类标准须保持一致。';
const setup = '校园留言分为失物信息和活动通知，当前需要判断一条拾到雨伞的留言。';
const reasoning = '依据留言中的拾物信息，将它归入失物信息；仅出现地点不能决定类别。';
const optional = '邮件也可以分类。新闻也可以分类。';
function evidence(): CourseEvidenceSnapshot {
  return { schemaVersion: 2, version: 1, fingerprint: 'immutable', createdAt: '2026-11-08T00:00:00Z',
    retrievalMode: 'hybrid', warnings: [], selections: [{ revisionId: 'revision', primary: true, sectionIds: [] }],
    mappings: [{ sourceKnowledgePointId: 'upstream', sourceKnowledgePointName: '分类', status: 'direct',
      evidenceItemIds: ['evidence'], rationale: '概念及案例依据' }],
    items: [{ id: 'evidence', kind: 'source-block', title: '分类', content: definition,
      source: { textbookId: 'book', textbookTitle: '教材', revisionId: 'revision', revisionVersion: 1, sectionPath: ['分类'] },
      completeSourceBlocks: [definition, setup, reasoning, optional].map((content, index) => ({ sourceBlockId: `block-${index}`, content })) }],
  };
}
function whole(snapshot: CourseEvidenceSnapshot, blockIndex: number) {
  const item = buildAuthoringExcerptCatalog(snapshot).evidenceItems[0]!;
  const block = item.blocks[blockIndex]!;
  return { evidenceItemId: item.evidenceItemId, sourceBlockId: block.sourceBlockId, excerptId: block.wholeBlockExcerptId };
}
function fallback(snapshot: CourseEvidenceSnapshot): SpokenSourceBlock[] {
  return snapshot.items[0]!.completeSourceBlocks!.map(block => ({ id: `evidence:${block.sourceBlockId}`, text: block.content,
    source: { evidenceItemId: 'evidence', sourceBlockIds: [block.sourceBlockId], textbookId: 'book', revisionId: 'revision' } }));
}

describe('executable teaching-material selection', () => {
  it('invalidates a stale choice after a teacher changes responsibility and retains the adopted fallback', () => {
    const snapshot = evidence();
    const teachingSelection = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '解释定义',
      excerptRefs: [whole(snapshot, 0)] }, snapshot, ['evidence']);
    const saved = { id: 'point', name: '分类', description: '解释定义', evidenceItemIds: ['evidence'], teachingSelection };
    const original = structuredClone(saved);
    const [edited] = reconcileReviewedTeachingSelections([{ ...saved, description: '用校园留言完整解释判断过程' }], [saved]);
    expect(edited!.teachingSelection?.status).toBe('unresolved');
    const projected = projectTeachingSelectionSources([edited!], snapshot, fallback(snapshot));
    expect(projected.sourceBlocks).toEqual(fallback(snapshot));
    expect(projected.diagnostics.join('')).toContain('教师已修改教学责任');
    expect(saved).toEqual(original);
  });

  it('preserves server-owned selections for unchanged responsibilities and ignores submitted or reassigned metadata', () => {
    const snapshot = evidence();
    const teachingSelection = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '解释定义',
      excerptRefs: [whole(snapshot, 0)] }, snapshot, ['evidence']);
    const saved = { id: 'point', name: '分类', description: '解释定义', evidenceItemIds: ['evidence'], teachingSelection };
    const submitted = { ...saved, groupName: '新显示分组', teachingSelection: { ...teachingSelection, purpose: '浏览器伪造目的', excerptRefs: [] } };
    const [same, added] = reconcileReviewedTeachingSelections([submitted, { ...submitted, id: 'new-point' }], [saved]);
    expect(same!.teachingSelection).toEqual(teachingSelection);
    expect(same!.groupName).toBe('新显示分组');
    expect(added!.teachingSelection).toBeUndefined();
  });

  it('sends selected definition and complete multi-block example, excluding parallel examples', () => {
    const snapshot = evidence(), before = structuredClone(snapshot);
    const selection = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '建立概念并用校园留言说明判断依据',
      excerptRefs: [whole(snapshot, 0), whole(snapshot, 1), whole(snapshot, 2)] }, snapshot, ['evidence']);
    expect(selection.status).toBe('selected');
    const projected = projectTeachingSelectionSources([{ id: 'point', name: '分类', evidenceItemIds: ['evidence'], teachingSelection: selection }], snapshot, fallback(snapshot));
    expect(projected.sourceBlocks.map(block => block.text)).toEqual([definition, setup, reasoning]);
    expect(projected.diagnostics).toEqual([]);
    expect(projected.applied).toBe(true);
    expect(JSON.stringify(projected.sourceBlocks)).not.toContain('新闻');
    expect(snapshot).toEqual(before);
    const resolve = createSpokenSourceResolver(projected.sourceBlocks);
    expect(resolve('evidence:block-1')[0]).toMatchObject({ quote: setup, textbookId: 'book', revisionId: 'revision' });
    expect(() => resolve('evidence:block-3')).toThrow();
  });

  it('selects a real sentence from a mixed block without relabeling it as the whole block', () => {
    const snapshot = evidence();
    snapshot.items[0]!.completeSourceBlocks = [{ sourceBlockId: 'mixed', content: `${definition}${optional}` }];
    const catalog = buildAuthoringExcerptCatalog(snapshot);
    const fragments = catalog.sourceBlocks[0]!.excerpts.slice(0, 2);
    const selection = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '只采用概念及必要条件',
      excerptRefs: fragments.map(fragment => ({ evidenceItemId: 'evidence', sourceBlockId: 'mixed', excerptId: fragment.excerptId })) }, snapshot, ['evidence']);
    const projected = projectTeachingSelectionSources([{ id: 'point', name: '分类', evidenceItemIds: ['evidence'], teachingSelection: selection }], snapshot, fallback(snapshot));
    expect(projected.sourceBlocks.map(block => block.text).join('')).toBe(definition);
    expect(projected.sourceBlocks.every(block => block.aliases?.length === 0)).toBe(true);
    const resolve = createSpokenSourceResolver(projected.sourceBlocks);
    expect(resolve(projected.sourceBlocks[0]!.id)[0]!.quote).toBe(fragments[0]!.text);
    expect(() => resolve('mixed')).toThrow();
  });

  it('offers complete blocks as well as stable excerpts without duplicating source prose', () => {
    const snapshot = evidence();
    const catalog = teachingSelectionCatalog(snapshot);
    const complete = catalog.evidenceItems[0]!.blocks[0]!;
    expect(complete.excerptIds).toContain(complete.wholeBlockExcerptId);
    expect(complete.excerptIds.length).toBeGreaterThan(1);
    expect(JSON.stringify(catalog)).not.toContain(definition);
    const normalized = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '完整采用严谨定义及条件',
      excerptRefs: [whole(snapshot, 0)] }, snapshot, ['evidence']);
    const projected = projectTeachingSelectionSources([{ id: 'p', name: '定义', evidenceItemIds: ['evidence'], teachingSelection: normalized }], snapshot, fallback(snapshot));
    expect(projected.sourceBlocks).toHaveLength(1);
    expect(projected.sourceBlocks[0]!.text).toBe(definition);
  });

  it.each(['missing', 'empty', 'partial-invalid', 'wrong-adoption', 'wrong-version'] as const)(
    'retains fallback with diagnostics for %s selection instead of silently erasing evidence', state => {
      const snapshot = evidence();
      const refs = [whole(snapshot, 0)];
      const raw = state === 'missing' ? undefined : { schemaVersion: 1, purpose: '讲清定义与条件',
        excerptRefs: state === 'empty' ? [] : state === 'partial-invalid' ? [...refs, { ...refs[0], excerptId: 'invented' }]
          : state === 'wrong-adoption' ? [{ ...refs[0], evidenceItemId: 'unadopted' }] : refs };
      if (state === 'wrong-version') snapshot.items[0]!.completeSourceBlocks![0]!.content += '版本已更新。';
      const selection = normalizeTeachingMaterialSelection(raw, snapshot, ['evidence']);
      expect(selection.status).toBe('unresolved');
      const projected = projectTeachingSelectionSources([{ id: 'point', name: '分类', evidenceItemIds: ['evidence'], teachingSelection: selection }], snapshot, fallback(snapshot));
      expect(projected.sourceBlocks).toEqual(fallback(snapshot));
      expect(projected.diagnostics.length).toBeGreaterThan(0);
      expect(projected.applied).toBe(false);
    });

  it('keeps a shared source whole when another responsibility has not completed its selection', () => {
    const snapshot = evidence();
    const fragment = buildAuthoringExcerptCatalog(snapshot).sourceBlocks[0]!.excerpts[0]!;
    const selected = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '当前概念',
      excerptRefs: [{ evidenceItemId: 'evidence', sourceBlockId: 'block-0', excerptId: fragment.excerptId }] }, snapshot, ['evidence']);
    const projected = projectTeachingSelectionSources([
      { id: 'p1', name: '已选', evidenceItemIds: ['evidence'], teachingSelection: selected },
      { id: 'p2', name: '待选', evidenceItemIds: ['evidence'] },
    ], snapshot, fallback(snapshot));
    expect(projected.sourceBlocks).toEqual(fallback(snapshot));
    expect(projected.diagnostics.some(message => message.startsWith('待选：'))).toBe(true);
  });

  it('does not rebind a saved choice to a different textbook version even when the words are unchanged', () => {
    const snapshot = evidence();
    const selection = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '定义与条件',
      excerptRefs: [whole(snapshot, 0)] }, snapshot, ['evidence']);
    snapshot.items[0]!.source.revisionId = 'changed-revision';
    const restored = normalizeTeachingMaterialSelection(selection, snapshot, ['evidence']);
    expect(restored.status).toBe('unresolved');
    expect(restored.diagnostics?.join('')).toContain('教材或版本身份与当前原文不一致');
  });

  it('accepts no textbook selection without creating provenance, and rejects invented references', () => {
    const selection = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '依据教师目标直接解释', excerptRefs: [] }, undefined, []);
    expect(selection).toMatchObject({ status: 'not-applicable', excerptRefs: [] });
    const projected = projectTeachingSelectionSources([{ id: 'p', name: '概念', evidenceItemIds: [], teachingSelection: selection },
      { id: 'p2', name: '概念二', evidenceItemIds: [] }], undefined, []);
    expect(projected).toEqual({ sourceBlocks: [], diagnostics: [], applied: false });
    expect(normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '声称有教材', excerptRefs: [{ evidenceItemId: 'fake' }] }, undefined, []).status)
      .toBe('unresolved');
  });

  it('removes fixed case and practice templates from new learner metadata without mutating historical constraints', () => {
    const constraints = deriveTeachingConstraints({ hours: 2, grade: '高中', subject: '数学',
      learnerProfile: { priorKnowledge: '已学一次函数' }, learningObjectives: ['理解定义'] });
    const before = structuredClone(constraints);
    expect(constraints.scopeRule).toContain('at least two examples');
    const projected = projectSelectionLearnerConstraints(constraints)!;
    expect(projected.learnerFoundation).toBe('已学一次函数');
    expect(projected.learningObjectives).toEqual(['理解定义']);
    expect(projected).not.toHaveProperty('scopeRule');
    expect(projected).not.toHaveProperty('recommendedKnowledgePointRange');
    expect(projected).not.toHaveProperty('exampleRule');
    expect(projected).not.toHaveProperty('abstractionRule');
    expect(constraints).toEqual(before);
  });
});
