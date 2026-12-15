import type { TeachingBlueprintSection, TeachingExplanationNode } from '@/lib/session/types';
import type { TeachingBlueprintInput } from './teaching-blueprint';
import { directLessonDependencies } from './learning-boundary';

export const PRIOR_TEACHING_EVIDENCE_POLICY = 'direct-spoken-prerequisites-v1';
const MAX_PASSAGES = 4;
const MAX_SPOKEN_CHARACTERS = 1200;

export const PRIOR_TEACHING_GUIDANCE = 'priorTeachingEvidence 是本节直接依赖的前序教学记录。passages 是前面课件实际编入讲稿的原段；只能据这些原话承接具体已讲条件，不能由它们认定学科事实正确或学生已经掌握。planned-only 表示只有安排、未定位到绑定讲词；omitted-for-budget 或 omittedPassages 表示有整段未提供。需要而尚不能据此承接的前提，结合本节采用原文自然补足。learningBoundary.prerequisiteKnowledge 是课前先备声明，不是前节讲授记录。';

type PriorPassage = { sectionId: string; pageId: string; nodeId: string; knowledgePointIds: string[]; text: string };

/** Same introducing-page bindings as the spoken manuscript. Ambiguous or orphaned nodes cannot establish coverage. */
function boundPassages(section: TeachingBlueprintSection, relevantIds: ReadonlySet<string>): PriorPassage[] {
  const nodes = new Map<string, TeachingExplanationNode | null>();
  for (const unit of section.units) {
    for (const node of unit.explanationNodes ?? []) nodes.set(node.id, nodes.has(node.id) ? null : node);
  }
  const owners = new Map<string, string | null>();
  for (const page of section.pages) {
    for (const id of new Set(page.introducesNodeIds ?? [])) owners.set(id, owners.has(id) ? null : page.id);
  }
  const passages: PriorPassage[] = [];
  for (const [id, pageId] of owners) {
    const node = nodes.get(id);
    const knowledgePointIds = [...new Set(node?.knowledgePointIds?.filter(pointId => relevantIds.has(pointId)))];
    if (pageId && node?.content.trim() && knowledgePointIds.length) {
      passages.push({ sectionId: section.id, pageId, nodeId: id, knowledgePointIds, text: node.content });
    }
  }
  return passages;
}

export function priorTeachingEvidence(input: TeachingBlueprintInput, index: number, previous: readonly TeachingBlueprintSection[]) {
  const plans = input.sectionPlans;
  if (!plans?.[index] || index === 0) return;
  const current = new Set(plans[index].knowledgePointIds);
  const byTarget = directLessonDependencies(input.knowledgePoints, input.knowledgeGraph);
  const requiredBy = new Map<string, string[]>();
  const background = new Set(input.knowledgeGraph?.nodes.filter(node => node.instructionalRole === 'prerequisite').map(node => node.id));
  for (const target of current) {
    for (const source of byTarget.get(target) ?? []) {
      if (!current.has(source) && !background.has(source)) requiredBy.set(source, [...(requiredBy.get(source) ?? []), target]);
    }
  }
  const priorPlans = plans.slice(0, index);
  const priorIds = [...new Set(priorPlans.flatMap(plan => plan.knowledgePointIds))].filter(id => requiredBy.has(id));
  if (!priorIds.length) return;

  const passages: PriorPassage[] = [];
  const included = new Set<string>();
  const omitted = new Map<string, number>();
  let remaining = MAX_SPOKEN_CHARACTERS;
  for (const [position, plan] of priorPlans.entries()) {
    const section = previous[position];
    if (section?.id !== `teaching-section-${position + 1}` || section.contentMode !== 'spoken') continue;
    const relevantIds = new Set(plan.knowledgePointIds.filter(id => requiredBy.has(id) && section.knowledgePointIds.includes(id)));
    if (!relevantIds.size) continue;
    for (const passage of boundPassages(section, relevantIds)) {
      const characters = Array.from(passage.text).length;
      if (passages.length >= MAX_PASSAGES || characters > remaining) {
        for (const id of passage.knowledgePointIds) omitted.set(id, (omitted.get(id) ?? 0) + 1);
        continue;
      }
      passages.push(passage);
      remaining -= characters;
      for (const id of passage.knowledgePointIds) included.add(id);
    }
  }
  return { policy: PRIOR_TEACHING_EVIDENCE_POLICY, dependencies: priorIds.map(knowledgePointId => ({
    knowledgePointId, requiredBy: requiredBy.get(knowledgePointId)!,
    status: included.has(knowledgePointId) ? 'spoken' : omitted.has(knowledgePointId) ? 'omitted-for-budget' : 'planned-only',
    ...(omitted.has(knowledgePointId) ? { omittedPassages: omitted.get(knowledgePointId) } : {}),
  })), passages };
}
