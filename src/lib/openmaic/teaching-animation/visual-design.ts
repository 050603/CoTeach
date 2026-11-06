import type { TeachingAnimationResource, TeachingAnimationVisualDesign } from './types';
import { compileTeachingAnimationHtmlScene } from './html-scene';

const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const text = (value: unknown, limit = 3000): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= limit;
const strings = (value: unknown, limit = 160): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= limit
  && value.every((item) => text(item, 300)) && new Set(value).size === value.length;

/** A malformed design must not discard an otherwise playable first draft. */
export function parseTeachingAnimationVisualDesign(value: unknown): TeachingAnimationVisualDesign | undefined {
  const raw = record(value);
  if (!raw || raw.version !== 'visual-evidence-v1' || !text(raw.objective)
    || !Array.isArray(raw.subjects) || !raw.subjects.length || raw.subjects.length > 80
    || !Array.isArray(raw.moments) || !raw.moments.length || raw.moments.length > 40
    || !Array.isArray(raw.pptComplements) || raw.pptComplements.length > 120) return;
  const kinds = ['illustration', 'relation', 'formula', 'code', 'data', 'text'];
  const ids = new Set<string>();
  const subjects: TeachingAnimationVisualDesign['subjects'] = [];
  for (const value of raw.subjects) {
    const subject = record(value);
    if (!subject || !text(subject.id, 100) || ids.has(subject.id) || !text(subject.label, 500)
      || !kinds.includes(String(subject.kind)) || !strings(subject.nodeIds)
      || !text(subject.sourceQuote, 16_000)) return;
    ids.add(subject.id);
    subjects.push({ id: subject.id, label: subject.label, kind: subject.kind as TeachingAnimationVisualDesign['subjects'][number]['kind'],
      nodeIds: [...subject.nodeIds], sourceQuote: subject.sourceQuote });
  }
  const moments: TeachingAnimationVisualDesign['moments'] = [];
  const beats = new Set<string>();
  for (const value of raw.moments) {
    const moment = record(value);
    if (!moment || !text(moment.beatId, 200) || beats.has(moment.beatId) || !strings(moment.subjectIds, 80)
      || moment.subjectIds.some((id) => !ids.has(id)) || !text(moment.observe) || !text(moment.infer)) return;
    beats.add(moment.beatId);
    moments.push({ beatId: moment.beatId, subjectIds: [...moment.subjectIds], observe: moment.observe, infer: moment.infer });
  }
  const pptComplements: TeachingAnimationVisualDesign['pptComplements'] = [];
  for (const value of raw.pptComplements) {
    const entry = record(value);
    if (!entry || !text(entry.speechId, 300) || !strings(entry.elementIds) || !text(entry.reason)) return;
    pptComplements.push({ speechId: entry.speechId, elementIds: [...entry.elementIds], reason: entry.reason });
  }
  return { version: 'visual-evidence-v1', objective: raw.objective, subjects, moments, pptComplements };
}

/** These checks establish observable design/implementation consistency only.
 * They cannot decide whether artwork is attractive or an inference is true. */
export function auditTeachingAnimationVisualDesign(resource: TeachingAnimationResource): string[] {
  const design = resource.visualDesign;
  if (!design) return ['缺少可执行画面所对应的视觉证据设计，原样首稿已保留；不能把可播放视为视觉解释达标'];
  const scene = resource.version === 2 && compileTeachingAnimationHtmlScene(resource.scene);
  if (!scene) return ['视觉证据设计没有对应的可执行HTML场景'];
  const issues: string[] = [];
  const nodes = new Set(scene.nodeIds);
  const scope = (ids: string[]) => new Set(ids.flatMap((id) => [id, ...(scene.nodeDescendants[id] ?? [])]));
  const evidenceNodes = (subject: TeachingAnimationVisualDesign['subjects'][number]) => {
    const subjectNodes = scope(subject.nodeIds);
    if (subject.kind === 'illustration') return scene.visualGeometryOwners.filter((id) => subjectNodes.has(id));
    if (subject.kind === 'formula') return scene.facts.filter((fact) => subjectNodes.has(fact.nodeId)
      && (fact.math || fact.mathExpressions?.length)).map(({ nodeId }) => nodeId);
    if (subject.kind === 'code') return scene.codeNodeIds.filter((id) => subjectNodes.has(id));
    return [...subjectNodes].filter((id) => scene.nodeOwnText[id]?.trim() || scene.visualGeometryOwners.includes(id)
      || scene.facts.some((fact) => fact.nodeId === id && (fact.math || fact.mathExpressions?.length)));
  };
  for (const subject of design.subjects) {
    if (subject.nodeIds.some((id) => !nodes.has(id))) issues.push(`视觉对象“${subject.label}”引用了不存在的画面节点`);
    if (subject.kind === 'illustration' && !evidenceNodes(subject).length)
      issues.push(`视觉对象“${subject.label}”承诺展示图形或关系，但对应节点没有实际图形笔画；标题或文字卡片不能代替该视觉证据`);
    if (subject.kind === 'formula' && !evidenceNodes(subject).length)
      issues.push(`视觉对象“${subject.label}”缺少承诺的专业公式对象`);
    if (subject.kind === 'code' && !evidenceNodes(subject).length)
      issues.push(`视觉对象“${subject.label}”缺少承诺的实际代码对象`);
    if (!design.moments.some((moment) => moment.subjectIds.includes(subject.id))) issues.push(`视觉对象“${subject.label}”未用于任何讲解事件`);
  }
  for (const beat of resource.beats) if (!design.moments.some((moment) => moment.beatId === beat.id))
    issues.push(`讲解事件“${beat.goal}”没有对应的可观察证据与推理依据`);
  for (const moment of design.moments) {
    const beat = resource.beats.find((beat) => beat.id === moment.beatId);
    if (!beat) { issues.push(`视觉设计引用了不存在的讲解事件“${moment.beatId}”`); continue; }
    const compositions = [beat.states ?? [], ...beat.keyframes?.map((frame) => frame.states ?? []) ?? []];
    for (const id of moment.subjectIds) {
      const subject = design.subjects.find((subject) => subject.id === id)!;
      if (!compositions.some((states) => {
        const shown = new Set(states.filter((state) => state.visible !== false).map(({ nodeId }) => nodeId));
        return evidenceNodes(subject).some((nodeId) => shown.has(nodeId)
          && Object.entries(scene.nodeDescendants).every(([parent, descendants]) => !descendants.includes(nodeId) || shown.has(parent)));
      }))
        issues.push(`讲解事件“${beat.goal}”未展示其承诺的视觉对象“${subject.label}”`);
    }
  }
  return issues;
}

export function auditTeachingAnimationPageCoverage(resources: readonly TeachingAnimationResource[],
  segments: readonly { id: string; text?: string }[], slideElementIds: ReadonlySet<string>): { resourceId: string; message: string }[] {
  if (!resources.length) return [];
  const issues: { resourceId: string; message: string }[] = [];
  const spoken = new Set(segments.map(({ id }) => id));
  const indices = new Map(segments.map(({ id }, index) => [id, index]));
  const covered = new Set(resources.flatMap((resource) => resource.beats.map((beat) => beat.speechId)));
  for (const resource of resources) for (const complement of resource.visualDesign?.pptComplements ?? []) {
    if (!spoken.has(complement.speechId)) issues.push({ resourceId: resource.id, message: '视觉设计的PPT补充说明引用了不存在的原讲稿片段' });
    else if (complement.elementIds.some((id) => !slideElementIds.has(id)))
      issues.push({ resourceId: resource.id, message: '视觉设计声称由PPT承担的证据未指向本页实际元素' });
    else if (resources.some((active) => {
      const index = indices.get(complement.speechId)!;
      const start = indices.get(active.beats[0]?.speechId), end = indices.get(active.exit.speechId);
      return start !== undefined && end !== undefined && index > start && index < end;
    })) issues.push({ resourceId: resource.id, message: '视觉设计声称由PPT承担的片段实际位于动画播放期间，学生当时无法看见PPT证据' });
    else covered.add(complement.speechId);
  }
  // Empty transition actions carry playback control, not a spoken teaching
  // claim. Keep their identity/order for bindings, without inventing a visual
  // obligation. Older callers that provide only IDs still require coverage.
  for (const segment of segments) if (!(typeof segment.text === 'string' && !segment.text.trim()) && !covered.has(segment.id)) issues.push({ resourceId: resources[0].id,
    message: `原讲稿片段“${segment.id}”未由视觉事件或有据可查的PPT补充说明承担；不能通过缩窄动画问题跳过原有解释` });
  return issues;
}
