import type { RelationshipPresentation, Slide } from '@openmaic/dsl';
import type { Action, SpeechAction } from './types/action';
import type { Scene } from './types/stage';
import { findSpeechCueAnchorRange, resolveAlignedSpeechCueAnchor } from './generation/speech-cue-boundaries';
import { validTeachingAnimationAlignmentSpans } from './teaching-animation/timeline';

type Region = RelationshipPresentation['regions'][number];
type RelationshipSlide = Pick<Slide, 'elements' | 'relationshipPresentation'>;
type Position = { speechIndex: number; char: number; ms?: number };
export type RelationshipFrameSelection = number | Readonly<Record<string, number>>;

function validBinding(binding: Region['frames'][number]['speechBinding']): boolean {
  return Boolean(binding && typeof binding.speechId === 'string' && binding.speechId
    && binding.speechAnchor && typeof binding.speechAnchor.quote === 'string' && binding.speechAnchor.quote.trim()
    && (binding.speechAnchor.occurrence === undefined || Number.isInteger(binding.speechAnchor.occurrence) && binding.speechAnchor.occurrence >= 0));
}

/** Bind saved, native frames without rewriting or purchasing narration. Only
 * unique complete source labels may create a new binding. Existing explicit
 * occurrence bindings remain authoritative when they still resolve. */
export function bindRelationshipPresentationToSpeech<T extends RelationshipSlide>(slide: T, actions: readonly Action[]): {
  slide: T; diagnostics: string[];
} {
  const presentation = slide.relationshipPresentation;
  if (!presentation) return { slide, diagnostics: [] };
  const { regions, diagnostics } = inspect(slide);
  const accepted = new Set(regions);
  const speeches = actions.filter((action): action is SpeechAction => action.type === 'speech');
  let changed = false;
  const unique = (quote: string) => {
    const matches: Array<{ speechId: string; speechAnchor: { quote: string }; position: Position }> = [];
    if (!quote.trim()) return;
    for (let index = 0; index < speeches.length; index++) {
      const range = findSpeechCueAnchorRange(speeches[index].text, { quote });
      if (!range) continue;
      if (findSpeechCueAnchorRange(speeches[index].text, { quote, occurrence: 1 })) return;
      matches.push({ speechId: speeches[index].id, speechAnchor: { quote }, position: { speechIndex: index, char: range.start } });
    }
    return matches.length === 1 ? matches[0] : undefined;
  };
  const after = (position: Position, previous: Position | undefined) => !previous || position.speechIndex > previous.speechIndex
    || position.speechIndex === previous.speechIndex && position.char > previous.char;
  const nextRegions = presentation.regions.map((region) => {
    if (!accepted.has(region) || region.frames.length < 2 || presentation.validation) return region;
    let previous: Position | undefined;
    const revealed = new Set<string>();
    const frames = region.frames.map((frame) => {
      const binding = frame.speechBinding;
      const speechIndex = speeches.findIndex((speech) => speech.id === binding?.speechId);
      const speech = speeches[speechIndex];
      const range = speech && binding && validBinding(binding) && findSpeechCueAnchorRange(speech.text, binding.speechAnchor);
      if (range && after({ speechIndex, char: range.start }, previous)) {
        previous = { speechIndex, char: range.start }; frame.elementIds.forEach((id) => revealed.add(id)); return frame;
      }
      const currentIds = new Set(frame.elementIds);
      const labels = [frame.label, ...region.nodes.filter((node) => region.nodeElementIds[node.id]
        .some((id) => currentIds.has(id) && !revealed.has(id))).map((node) => node.label)];
      const candidate = [...new Set(labels.filter((label): label is string => Boolean(label)))].map(unique)
        .filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate && after(candidate.position, previous)))
        .sort((a, b) => a.position.speechIndex - b.position.speechIndex || a.position.char - b.position.char)[0];
      frame.elementIds.forEach((id) => revealed.add(id));
      if (!candidate) {
        diagnostics.push(`关系步骤“${frame.label ?? frame.id}”无唯一且顺序一致的原讲稿短语，可手动查看`);
        if (!binding) return frame;
        changed = true; const { speechBinding: _binding, ...manual } = frame; return manual;
      }
      changed = true; previous = candidate.position;
      return { ...frame, speechBinding: { speechId: candidate.speechId, speechAnchor: candidate.speechAnchor } };
    });
    return { ...region, frames };
  });
  return { slide: changed ? { ...slide, relationshipPresentation: { ...presentation, regions: nextRegions } } : slide, diagnostics };
}

function inspect(slide: RelationshipSlide): { regions: Region[]; diagnostics: string[] } {
  const presentation = slide.relationshipPresentation;
  if (!presentation) return { regions: [], diagnostics: [] };
  if (presentation.version !== 'relationship-presentation-v1'
    || !['measured-relations-v1', 'measured-relations-v2', 'measured-relations-v3', 'measured-relations-v4', 'measured-relations-v5', 'measured-relations-v6', 'measured-relations-v7', 'measured-relations-v8'].includes(presentation.layoutVersion)
    || !Array.isArray(presentation.regions)) return { regions: [], diagnostics: ['关系呈现版本无效，保留页面全部原生元素'] };
  const existing = new Set(slide.elements.map((element) => element.id));
  const diagnostics: string[] = [...presentation.validation?.diagnostics ?? []];
  const regions: Region[] = [];
  const ownership = new Map<string, number>();
  for (const region of presentation.regions) for (const id of Array.isArray(region?.elementIds) ? region.elementIds : []) ownership.set(id, (ownership.get(id) ?? 0) + 1);
  for (const region of presentation.regions) {
    if (!region || !Array.isArray(region.elementIds) || !Array.isArray(region.nodes) || !Array.isArray(region.edges)
      || !Array.isArray(region.frames) || region.frames.some((frame) => !frame || !Array.isArray(frame.elementIds))) {
      diagnostics.push('关系区域契约无效，保留该区域全部原生元素'); continue;
    }
    const owned = new Set(region?.elementIds ?? []);
    const nodeIds = new Set(region?.nodes?.map((node) => node.id) ?? []);
    const frames = region?.frames;
    const frameIds = new Set(frames?.map((frame) => frame.id) ?? []);
    const shown = new Set(frames?.flatMap((frame) => frame.elementIds ?? []) ?? []);
    const validMapping = (ids: string[] | undefined) => Array.isArray(ids) && ids.length > 0 && ids.every((id) => owned.has(id));
    if (!region?.id || !region.sourceFingerprint || !owned.size || owned.size !== region.elementIds.length
      || [...owned].some((id) => !existing.has(id) || ownership.get(id) !== 1)
      || !Array.isArray(frames) || !frames.length || frameIds.size !== frames.length
      || frames.some((frame) => !frame.id || !validMapping(frame.elementIds))
      || [...owned].some((id) => !shown.has(id))
      || !region.nodes?.length || region.nodes.some((node) => !validMapping(region.nodeElementIds?.[node.id]) && !presentation.validation)
      || !Array.isArray(region.edges) || region.edges.some((edge) => !nodeIds.has(edge.from) || !nodeIds.has(edge.to)
        || !validMapping(region.edgeElementIds?.[edge.id]) && !presentation.validation)) {
      diagnostics.push(`关系区域“${region?.id ?? '未知'}”的元素或步骤引用已失效，保留该区域全部原生元素`);
      continue;
    }
    regions.push(region);
  }
  return { regions, diagnostics };
}

export function relationshipPresentationDiagnostics(slide: RelationshipSlide): string[] {
  return inspect(slide).diagnostics;
}

/** One course page can contain independently authored regions. Short regions
 * retain their last state while a longer region advances. */
export function getRelationshipFrameCount(slide: RelationshipSlide): number {
  return Math.max(1, ...inspect(slide).regions.map((region) => region.frames.length));
}

function frameIndex(value: number, count: number): number {
  return Math.max(0, Math.min(count - 1, Number.isFinite(value) ? Math.floor(value) : 0));
}

export function getRelationshipFrameLabel(slide: RelationshipSlide, index = 0): string | undefined {
  return inspect(slide).regions.flatMap((region) => region.frames[frameIndex(index, region.frames.length)].label ?? []).join(' · ') || undefined;
}

/** References and editor navigation can reveal the exact native target even
 * when it belongs to a different step of this same course page. */
export function getRelationshipFrameIndexForElement(slide: RelationshipSlide, elementId: string): number | undefined {
  const region = inspect(slide).regions.find((region) => region.elementIds.includes(elementId));
  const index = region?.frames.findIndex((frame) => frame.elementIds.includes(elementId));
  return index !== undefined && index >= 0 ? index : undefined;
}

/** Filter only compiler-owned elements. Unknown, edited or unrelated native
 * elements are never silently hidden. This projection never edits the saved
 * canvas or its metadata and is shared by playback, editing and export. */
export function projectRelationshipSlide<T extends RelationshipSlide>(slide: T, selection: RelationshipFrameSelection = 0): T {
  const regions = inspect(slide).regions;
  if (!regions.length) return slide;
  const owned = new Set(regions.flatMap((region) => region.elementIds));
  const visible = new Set(regions.flatMap((region) => region.frames[frameIndex(
    typeof selection === 'number' ? selection : selection[region.id] ?? 0, region.frames.length,
  )].elementIds));
  const elements = slide.elements.filter((element) => !owned.has(element.id) || visible.has(element.id));
  return elements.length === slide.elements.length ? slide : { ...slide, elements };
}

/** Remove stale references after a real native edit. A deleted semantic target
 * invalidates its region rather than inventing a replacement relationship.
 * Undo stores the original snapshot, including its complete presentation. */
export function reconcileRelationshipPresentation<T extends RelationshipSlide>(slide: T, previous?: RelationshipSlide): T {
  const presentation = slide.relationshipPresentation;
  if (!presentation || !Array.isArray(presentation.regions)) return slide;
  if (presentation.regions.some((region) => !region || !Array.isArray(region.elementIds) || !Array.isArray(region.frames)
    || !region.nodeElementIds || !region.edgeElementIds)) return slide;
  const existing = new Set(slide.elements.map((element) => element.id));
  let changed = false;
  const diagnostics = new Set(presentation.validation?.diagnostics ?? []);
  const before = new Map(previous?.elements.map((element) => [element.id, element]));
  const textContent = (element: Slide['elements'][number]) => JSON.stringify(['content', 'text', 'data'].map((key) => (element as unknown as Record<string, unknown>)[key]));
  const regions = presentation.regions.flatMap((region) => {
    const removed = region.elementIds.some((id) => !existing.has(id));
    const edited = previous && slide.elements.some((element) => region.elementIds.includes(element.id) && before.has(element.id)
      && textContent(before.get(element.id)!) !== textContent(element));
    if (edited) { changed = true; diagnostics.add(`关系区域“${region.id}”的原生内容已编辑，保留手动步骤，重新编排后恢复语音同步`); }
    if (!removed) return [region];
    changed = true;
    diagnostics.add(`关系区域“${region.id}”的元素已删除，保留剩余步骤供手动查看`);
    const elementIds = region.elementIds.filter((id) => existing.has(id));
    if (!elementIds.length) return [];
    const nodeElementIds = Object.fromEntries(Object.entries(region.nodeElementIds).map(([id, ids]) => [id, ids.filter((target) => existing.has(target))]));
    const edgeElementIds = Object.fromEntries(Object.entries(region.edgeElementIds).map(([id, ids]) => [id, ids.filter((target) => existing.has(target))]));
    const frames = region.frames.map((frame) => ({ ...frame, elementIds: frame.elementIds.filter((id) => existing.has(id)) }))
      .filter((frame) => frame.elementIds.length);
    return [{ ...region, elementIds, nodeElementIds, edgeElementIds, frames }];
  });
  return changed ? { ...slide, relationshipPresentation: { ...presentation, regions,
    validation: { status: 'needs-review' as const, diagnostics: [...diagnostics] } } } : slide;
}

export type RelationshipPresentationPlan = {
  slide?: Slide;
  speeches: SpeechAction[];
  points: Position[];
  frameCount: number;
  diagnostics: string[];
};

/** Exact anchors are a contract: a partially bound region remains manual. In
 * particular, a later valid anchor must not silently skip an unbound step. */
export function planRelationshipPresentation(scene: Pick<Scene, 'content' | 'actions'>): RelationshipPresentationPlan {
  const slide = scene.content.type === 'slide' ? scene.content.canvas : undefined;
  const speeches = (scene.actions ?? []).filter((action): action is SpeechAction => action.type === 'speech');
  if (!slide) return { speeches, points: [], frameCount: 1, diagnostics: [] };
  const { regions, diagnostics } = inspect(slide);
  const frameCount = Math.max(1, ...regions.map((region) => region.frames.length));
  if (frameCount < 2) return { slide, speeches, points: [], frameCount, diagnostics };
  if (slide.relationshipPresentation?.validation) return { slide, speeches, points: [], frameCount, diagnostics };
  const points: Position[] = [];
  for (let index = 0; index < frameCount; index++) {
    const candidates: Position[] = [];
    for (const region of regions.filter((region) => region.frames.length > 1)) {
      const frame = region.frames[frameIndex(index, region.frames.length)];
      const binding = frame.speechBinding;
      const speechIndex = speeches.findIndex((speech) => speech.id === binding?.speechId);
      const speech = speeches[speechIndex];
      const range = speech && binding && validBinding(binding) && findSpeechCueAnchorRange(speech.text, binding.speechAnchor);
      if (!binding || !range) return { slide, speeches, points: [], frameCount,
        diagnostics: [...diagnostics, `关系步骤“${frame.label ?? frame.id}”缺少有效讲稿锚点，可手动查看全部步骤`] };
      const spans = validTeachingAnimationAlignmentSpans(speech);
      const aligned = spans ? resolveAlignedSpeechCueAnchor(speech.text, spans, binding.speechAnchor) : null;
      candidates.push({ speechIndex, char: range.start, ...(aligned ? { ms: aligned.startMs } : {}) });
    }
    candidates.sort((a, b) => a.speechIndex - b.speechIndex || a.char - b.char);
    points.push(candidates.at(-1)!);
  }
  if (points.some((point, index) => index > 0 && (point.speechIndex < points[index - 1].speechIndex
    || point.speechIndex === points[index - 1].speechIndex && point.char <= points[index - 1].char))) {
    return { slide, speeches, points: [], frameCount, diagnostics: [...diagnostics, '关系步骤讲稿锚点顺序无效，可手动查看全部步骤'] };
  }
  return { slide, speeches, points, frameCount, diagnostics };
}

export function relationshipFrameAt(plan: RelationshipPresentationPlan, clock: {
  speechId: string; position: number; unit: 'media' | 'character';
}): { frameIndex: number; diagnostics: string[]; automatic: boolean } {
  if (!plan.points.length) return { frameIndex: 0, diagnostics: plan.diagnostics, automatic: false };
  const speechIndex = plan.speeches.findIndex((speech) => speech.id === clock.speechId);
  if (speechIndex < 0) return { frameIndex: 0, diagnostics: plan.diagnostics, automatic: false };
  const current = plan.points.filter((point) => point.speechIndex === speechIndex);
  if (clock.unit === 'media' && (current.some((point) => point.ms === undefined)
    || current.some((point, index) => index > 0 && point.ms! <= current[index - 1].ms!))) {
    return { frameIndex: 0, diagnostics: [...plan.diagnostics, '关系步骤缺少可区分的精确语音对齐，可手动查看全部步骤'], automatic: false };
  }
  const index = plan.points.findLastIndex((point) => point.speechIndex < speechIndex || point.speechIndex === speechIndex
    && (clock.unit === 'character' ? point.char <= clock.position : point.ms! <= clock.position));
  return { frameIndex: Math.max(0, index), diagnostics: plan.diagnostics, automatic: true };
}
