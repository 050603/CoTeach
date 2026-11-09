import type { CourseEvidenceSnapshot } from '@/lib/textbook/course-evidence-types';
import type { KnowledgePoint } from '@/lib/session/types';
import type { TeachingConstraints } from '@/lib/openmaic/pedagogy/teaching-constraints';
import { authoringEvidenceBlocks, buildAuthoringExcerptCatalog, type AuthoringExcerptRef } from './knowledge-authoring';
import type { SpokenSourceBlock } from './spoken-source-bindings';

/** References select existing original text; purpose describes its teaching use,
 * never a replacement claim, story, or permission to change the source. */
export type TeachingMaterialSelection = {
  schemaVersion: 1;
  purpose: string;
  excerptRefs: AuthoringExcerptRef[];
  /** Derived locally, not a model declaration of content quality. */
  status: 'selected' | 'unresolved' | 'not-applicable';
  /** Local immutable identity projection protects saved choices during replay. */
  sourceIdentities?: Array<{ evidenceItemId: string; sourceBlockId: string; textbookId: string; revisionId: string }>;
  diagnostics?: string[];
};

type SelectionPoint = Pick<KnowledgePoint,
  'id' | 'name' | 'sourceId' | 'sourceKnowledgePointIds' | 'evidenceItemIds' | 'teachingSelection'>;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/** A saved choice belongs to its teaching responsibility. Teacher edits may
 * change that responsibility, but cannot certify a new source selection by
 * copying or submitting planner metadata from the browser. */
export function reconcileReviewedTeachingSelections(
  reviewed: readonly KnowledgePoint[], saved: readonly KnowledgePoint[],
): KnowledgePoint[] {
  const previous = new Map(saved.map(point => [point.id, point]));
  const responsibility = (point: KnowledgePoint) => JSON.stringify([
    point.name, point.description, point.keyInfo, point.masteryBoundary,
    point.teachingDepth, point.level, point.teachingRole,
    point.sourceId, point.sourceKnowledgePointIds, point.evidenceItemIds,
    point.objectiveIndexes, point.parentKnowledgePointIds,
  ]);
  return reviewed.map(point => {
    const { teachingSelection: _submitted, ...rest } = point;
    void _submitted;
    const original = previous.get(point.id);
    if (!original?.teachingSelection) return rest;
    const selection = structuredClone(original.teachingSelection);
    if (responsibility(point) !== responsibility(original)) {
      selection.status = 'unresolved';
      selection.diagnostics = [...new Set([...(selection.diagnostics ?? []),
        '教师已修改教学责任或采用范围，旧选材仅保留为记录；后续依据当前采用原文重新组织，不按旧选材收窄内容。'])];
    }
    return { ...rest, teachingSelection: selection };
  });
}

/** The existing source context carries the full text once. Selectors add only
 * offsets and identities, including a selector for each entire original block. */
export function teachingSelectionCatalog(evidence?: CourseEvidenceSnapshot) {
  const catalog = buildAuthoringExcerptCatalog(evidence);
  return {
    evidenceItems: catalog.evidenceItems,
    sourceBlocks: catalog.sourceBlocks.map(block => ({
      sourceBlockId: block.sourceBlockId,
      textbookId: block.source.textbookId,
      revisionId: block.source.revisionId,
      excerpts: block.excerpts.map(({ excerptId, start, end }) => ({ excerptId, start, end })),
    })),
  };
}

function resolveSelection(rawRefs: unknown, evidence: CourseEvidenceSnapshot | undefined,
  evidenceItemIds: readonly string[] | undefined) {
  // Resolve all saved source items, not only today's retrieval mapping. The
  // point's explicit adoption below remains the authorization boundary.
  const catalog = buildAuthoringExcerptCatalog(evidence ? { ...evidence, mappings: [] } : undefined);
  const allowed = new Set(evidenceItemIds ?? []);
  const refs: AuthoringExcerptRef[] = [];
  const sourceBlocks: SpokenSourceBlock[] = [];
  const diagnostics: string[] = [];
  if (!Array.isArray(rawRefs)) return { refs, sourceBlocks, diagnostics: ['选材缺少原文引用数组。'] };
  for (const value of rawRefs) {
    const raw = record(value);
    const ref = { evidenceItemId: text(raw.evidenceItemId), sourceBlockId: text(raw.sourceBlockId), excerptId: text(raw.excerptId) };
    const item = evidence?.items.find(candidate => candidate.id === ref.evidenceItemId);
    const block = item && allowed.has(item.id)
      ? authoringEvidenceBlocks(item).find(candidate => candidate.id === ref.sourceBlockId) : undefined;
    const selector = catalog.evidenceItems.find(candidate => candidate.evidenceItemId === ref.evidenceItemId)
      ?.blocks.find(candidate => candidate.sourceBlockId === ref.sourceBlockId);
    const whole = selector?.wholeBlockExcerptId === ref.excerptId;
    const excerpt = block && catalog.sourceBlocks.find(candidate => candidate.sourceBlockId === block.id
      && candidate.source.textbookId === block.source.textbookId && candidate.source.revisionId === block.source.revisionId)
      ?.excerpts.find(candidate => candidate.excerptId === ref.excerptId);
    if (!block || !selector?.excerptIds.includes(ref.excerptId) || (!whole && !excerpt)) {
      diagnostics.push(`选材引用不存在、原文已变化或超出本知识点采用范围：${ref.evidenceItemId}/${ref.sourceBlockId}/${ref.excerptId}`);
      continue;
    }
    const original = whole ? block.content : block.content.slice(excerpt!.start, excerpt!.end);
    refs.push(ref);
    sourceBlocks.push({
      id: `${ref.evidenceItemId}:${ref.sourceBlockId}${whole ? '' : `:excerpt:${ref.excerptId}`}`,
      text: original,
      // Partial excerpts must not claim the whole block as an equivalent alias.
      ...(whole ? {} : { aliases: [] }),
      source: { evidenceItemId: ref.evidenceItemId, sourceBlockIds: [ref.sourceBlockId],
        textbookId: block.source.textbookId, revisionId: block.source.revisionId,
        quote: original },
    });
  }
  return { refs: [...new Map(refs.map(ref => [JSON.stringify(ref), ref])).values()],
    sourceBlocks: [...new Map(sourceBlocks.map(block => [block.id, block])).values()], diagnostics };
}

/** Invalid choices retain diagnostics and are explicitly unresolved. Callers
 * must retain the original fallback instead of interpreting partial refs as a
 * complete selection or purchasing another planning request. */
export function normalizeTeachingMaterialSelection(rawValue: unknown, evidence: CourseEvidenceSnapshot | undefined,
  evidenceItemIds: readonly string[] | undefined): TeachingMaterialSelection {
  const raw = record(rawValue);
  const purpose = text(raw.purpose);
  const resolved = resolveSelection(raw.excerptRefs, evidence, evidenceItemIds);
  const diagnostics = [...resolved.diagnostics];
  const sourceIdentities = [...new Map(resolved.sourceBlocks.map(block => {
    const identity = { evidenceItemId: block.source.evidenceItemId, sourceBlockId: block.source.sourceBlockIds[0]!,
      textbookId: block.source.textbookId!, revisionId: block.source.revisionId! };
    return [JSON.stringify(identity), identity] as const;
  })).values()];
  const identityKey = (values: unknown) => Array.isArray(values) ? JSON.stringify(values.map(value => {
    const identity = record(value);
    return [identity.evidenceItemId, identity.sourceBlockId, identity.textbookId, identity.revisionId];
  }).map(identity => JSON.stringify(identity)).sort()) : undefined;
  if (raw.sourceIdentities !== undefined && identityKey(raw.sourceIdentities) !== identityKey(sourceIdentities)) {
    diagnostics.push('已保存选材的教材或版本身份与当前原文不一致，不能重新标记来源后继续采用。');
  }
  if (raw.schemaVersion !== 1) diagnostics.push('未返回当前版本的显式选材，原文范围保留。');
  if (!purpose) diagnostics.push('未说明所选材料承担的解释责任。');
  if (raw.status === 'unresolved') {
    diagnostics.push('已保存选材仍有未解决的引用诊断，不能按部分引用缩小原文。');
    if (Array.isArray(raw.diagnostics)) diagnostics.push(...raw.diagnostics.map(text).filter(Boolean));
  }
  const hasAdoptedSources = Boolean(evidenceItemIds?.length);
  if (hasAdoptedSources && resolved.refs.length === 0) diagnostics.push('已采用教材但尚无有效选材，保留采用原文而非空来源。');
  // No textbook adoption legitimately has no textbook selector. Arbitrary
  // supplied references still fail validation rather than fabricating sources.
  const notApplicable = !hasAdoptedSources && Array.isArray(raw.excerptRefs) && raw.excerptRefs.length === 0;
  return { schemaVersion: 1, purpose, excerptRefs: resolved.refs,
    status: diagnostics.length ? 'unresolved' : notApplicable ? 'not-applicable' : 'selected',
    ...(sourceIdentities.length ? { sourceIdentities } : {}),
    ...(diagnostics.length ? { diagnostics: [...new Set(diagnostics)] } : {}),
  };
}

function adoptedIds(point: SelectionPoint, evidence?: CourseEvidenceSnapshot): string[] {
  if (point.evidenceItemIds !== undefined) return point.evidenceItemIds;
  const sourceIds = new Set([point.id, point.sourceId, ...(point.sourceKnowledgePointIds ?? [])]);
  return (evidence?.mappings ?? []).filter(mapping => mapping.status !== 'none' && sourceIds.has(mapping.sourceKnowledgePointId))
    .flatMap(mapping => mapping.evidenceItemIds);
}

/** Pure section projection. The caller supplies the existing source catalog as
 * fallback; a missing/invalid new selection never silently erases source text.
 * Complete immutable evidence stays in course/checkpoint storage. */
export function projectTeachingSelectionSources(points: readonly SelectionPoint[], evidence: CourseEvidenceSnapshot | undefined,
  fallbackBlocks: readonly SpokenSourceBlock[]): { sourceBlocks: SpokenSourceBlock[]; diagnostics: string[]; applied: boolean } {
  const blocks = new Map<string, SpokenSourceBlock>();
  const diagnostics: string[] = [];
  let applied = false;
  for (const point of points) {
    const ids = adoptedIds(point, evidence);
    if (!ids.length && point.teachingSelection === undefined) continue;
    const selection = normalizeTeachingMaterialSelection(point.teachingSelection, evidence, ids);
    if (selection.status === 'selected') {
      const resolved = resolveSelection(selection.excerptRefs, evidence, ids);
      resolved.sourceBlocks.forEach(block => blocks.set(block.id, block));
      applied = true;
    } else if (selection.status === 'not-applicable') {
      // Explicitly no adopted textbook evidence is not a missing source.
      continue;
    } else {
      diagnostics.push(...(selection.diagnostics ?? []).map(message => `${point.name || point.id}：${message}`));
      const retained = fallbackBlocks.filter(block => ids.includes(block.source.evidenceItemId));
      retained.forEach(block => blocks.set(block.id, block));
      if (ids.length && !retained.length) diagnostics.push(`${point.name || point.id}：当前回退目录缺少对应原文，选材未完成。`);
    }
  }
  const result = [...blocks.values()];
  // A whole block adopted by another responsibility already contains its exact
  // fragments. Keep it once, without pretending a fragment contains the whole.
  return { sourceBlocks: result.filter(block => !block.id.includes(':excerpt:') || !result.some(other =>
    other.id === `${block.source.evidenceItemId}:${block.source.sourceBlockIds[0]}`)),
  diagnostics: [...new Set(diagnostics)], applied };
}

/** New-policy request projection. Historical TeachingConstraints and paid
 * prompts remain untouched; fixed case counts and practice templates do not
 * become extra lesson duties through the learner metadata. */
export function projectSelectionLearnerConstraints(constraints?: TeachingConstraints) {
  if (!constraints) return undefined;
  return {
    grade: constraints.grade, subject: constraints.subject, topic: constraints.topic,
    courseHours: constraints.courseHours, totalMinutes: constraints.totalMinutes,
    gradeBand: constraints.gradeBand, supportLevel: constraints.supportLevel,
    learnerFoundation: constraints.learnerFoundation,
    learningNeeds: [...constraints.learningNeeds], familiarContexts: [...constraints.familiarContexts],
    learningObjectives: [...constraints.learningObjectives],
    allowedKnowledgePoints: constraints.allowedKnowledgePoints.map(point => ({ ...point })),
  };
}
