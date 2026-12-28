import type { SpeechAction } from '../types/action';
import type { Scene } from '../types/stage';
import type { AnimationBinding, TeachingAnimationCursor, TeachingAnimationResource } from './types';
import { animationManuscriptFingerprint, parseTeachingAnimationResource } from './resource';
import { findSpeechCueAnchorRange, resolveAlignedSpeechCueAnchor } from '../generation/speech-cue-boundaries';

type Position = { speechIndex: number; char: number; ms?: number };
export type PlannedTeachingAnimation = { resource: TeachingAnimationResource; beats: Position[]; ends?: (Position | undefined)[]; exit: Position };
export type TeachingAnimationPlan = { resources: PlannedTeachingAnimation[]; speeches: SpeechAction[]; diagnostics: string[];
  teachingSurface?: Scene['teachingSurface'] };
export type TeachingAnimationClock = { speechId: string; position: number; unit: 'media' | 'character' };
const compare = (a: Position, b: Position) => a.speechIndex - b.speechIndex || a.char - b.char;
const fraction = (value: number) => Math.max(0, Math.min(1, value));

/** Persisted alignment is an external boundary. Share the same validity rule
 * with the speech engine; a broken audio mapping must not break narration or
 * turn a later exact text anchor into an earlier media event. */
export function validTeachingAnimationAlignmentSpans(speech: {
  text: string;
  speechAlignment?: Pick<NonNullable<SpeechAction['speechAlignment']>, 'status' | 'spans'>;
}): NonNullable<SpeechAction['speechAlignment']>['spans'] | null {
  const alignment = speech.speechAlignment;
  if (alignment?.status !== 'aligned' || !Array.isArray(alignment.spans)) return null;
  let previousChar = 0, previousMs = 0;
  for (const span of alignment.spans) {
    if (!span || !Number.isFinite(span.startChar) || !Number.isFinite(span.endChar)
      || !Number.isFinite(span.startMs) || !Number.isFinite(span.endMs)
      || span.startChar < previousChar || span.endChar <= span.startChar
      || span.startMs < previousMs || span.endMs < span.startMs || span.endChar > speech.text.length) return null;
    previousChar = span.endChar; previousMs = span.endMs;
  }
  return alignment.spans.length ? alignment.spans : null;
}

function hasUnorderedMediaAnchors(entry: PlannedTeachingAnimation, speechIndex: number): boolean {
  const starts = [...entry.beats, entry.exit].filter((point) => point.speechIndex === speechIndex);
  if (starts.some((point, index) => index > 0 && point.ms! <= starts[index - 1].ms!)) return true;
  return entry.beats.some((point, index) => {
    const end = entry.ends?.[index], next = entry.beats[index + 1] ?? entry.exit;
    return point.speechIndex === speechIndex && end && (end.ms! <= point.ms!
      || next.speechIndex === speechIndex && end.ms! > next.ms!);
  });
}

/** A v4 author may name the same conclusion as both the final teaching end
 * and the return cue. That cue must finish before returning, rather than
 * comparing the conclusion's end against its own beginning. Use only the
 * existing exact phrase boundary; other overlaps remain authoring errors. */
export function teachingAnimationExitAtPhraseEnd(resource: TeachingAnimationResource,
  speeches: readonly Pick<SpeechAction, 'id' | 'text'>[]): boolean {
  if (resource.version !== 2 || resource.actionPolicy !== 'authored-v1'
    || resource.visualDesign?.version !== 'visual-evidence-v1') return false;
  const last = resource.beats.at(-1);
  if (!last?.endSpeechAnchor || last.speechId !== resource.exit.speechId) return false;
  const speech = speeches.find((speech) => speech.id === resource.exit.speechId);
  if (!speech) return false;
  const start = findSpeechCueAnchorRange(speech.text, last.speechAnchor);
  const finish = findSpeechCueAnchorRange(speech.text, last.endSpeechAnchor);
  const exit = findSpeechCueAnchorRange(speech.text, resource.exit.speechAnchor);
  return Boolean(start && finish && exit && start.start < finish.end && start.end <= exit.end
    && exit.start <= finish.start && finish.end <= exit.end && exit.start < finish.end);
}

/** Bind a resource to the exact saved manuscript. Missing alignment never
 * becomes a guessed media time; browser voices can use real text boundaries. */
export function planTeachingAnimations(scene: Pick<Scene, 'actions' | 'teachingSurface'> & { teachingAnimations?: TeachingAnimationResource[] }): TeachingAnimationPlan {
  const speeches = (scene.actions ?? []).filter((action): action is SpeechAction => action.type === 'speech');
  const fingerprint = animationManuscriptFingerprint(speeches);
  const diagnostics: string[] = [];
  if (scene.teachingAnimations !== undefined && !Array.isArray(scene.teachingAnimations)) {
    return { resources: [], speeches, diagnostics: ['教学动画资源列表无效，继续播放当前PPT与讲稿'] };
  }
  const resolve = (binding: AnimationBinding, ending = false): Position | undefined => {
    const speechIndex = speeches.findIndex((speech) => speech.id === binding.speechId);
    const speech = speeches[speechIndex];
    const range = speech && findSpeechCueAnchorRange(speech.text, binding.speechAnchor);
    if (!speech || !range) return;
    const spans = validTeachingAnimationAlignmentSpans(speech);
    const aligned = spans ? resolveAlignedSpeechCueAnchor(speech.text, spans, binding.speechAnchor) : null;
    return { speechIndex, char: ending ? range.end : range.start,
      ...(aligned ? { ms: ending ? aligned.endMs : aligned.startMs } : {}) };
  };
  const resources: PlannedTeachingAnimation[] = [];
  for (const raw of scene.teachingAnimations ?? []) {
    const resource = parseTeachingAnimationResource(raw);
    if (!resource) { diagnostics.push('教学动画资源契约无效，继续播放当前PPT与讲稿'); continue; }
    if (resource.manuscriptFingerprint !== fingerprint) {
      diagnostics.push(`教学动画“${resource.title}”的讲稿指纹已过期，继续播放当前PPT与讲稿`); continue;
    }
    const beats = resource.beats.map((beat) => resolve(beat));
    const exit = resolve(resource.exit, teachingAnimationExitAtPhraseEnd(resource, speeches));
    if (!beats.length || beats.some((beat) => !beat) || !exit) {
      diagnostics.push(`教学动画“${resource.title}”存在无效讲稿锚点，继续播放当前PPT与讲稿`); continue;
    }
    const positions = beats as Position[];
    if (positions.some((beat, index) => index > 0 && compare(beat, positions[index - 1]) <= 0)
      || compare(exit, positions.at(-1)!) <= 0) {
      diagnostics.push(`教学动画“${resource.title}”的步骤或返回PPT时刻顺序无效`); continue;
    }
    const ends = resource.beats.map((beat) => resource.version === 2 && beat.endSpeechAnchor
      ? resolve({ speechId: beat.speechId, speechAnchor: beat.endSpeechAnchor }, true) : undefined);
    if (resource.version === 2 && resource.beats.some((beat, index) => {
      if (!beat.endSpeechAnchor) return false;
      const end = ends[index], start = positions[index], next = positions[index + 1] ?? exit;
      return !end || end.speechIndex !== start.speechIndex || compare(end, start) <= 0 || compare(end, next) > 0;
    })) {
      diagnostics.push(`教学动画“${resource.title}”存在无效或越过下一步骤的讲解结束锚点，保留原讲稿与PPT`); continue;
    }
    resources.push({ resource, beats: positions, ...(resource.version === 2 ? { ends } : {}), exit });
  }
  resources.sort((a, b) => compare(a.beats[0], b.beats[0]));
  const accepted: PlannedTeachingAnimation[] = [];
  for (const entry of resources) {
    if (accepted.length && compare(entry.beats[0], accepted.at(-1)!.exit) < 0) {
      diagnostics.push(`教学动画“${entry.resource.title}”与上一资源重叠，继续播放原讲稿`); continue;
    }
    accepted.push(entry);
  }
  return { resources: accepted, speeches, diagnostics,
    ...(scene.teachingSurface === 'animation' ? { teachingSurface: 'animation' } : {}) };
}

/** A preview frame is not taught history and must not reveal a later beat. */
export function initialTeachingAnimationFrame(plan: TeachingAnimationPlan): TeachingAnimationCursor | null {
  const first = plan.resources[0];
  return first ? { resource: first.resource, beatIndex: 0, progress: 0 } : null;
}

/** Pure random-access evaluation: history contains only content reached at the
 * target cursor. Every render, pause and seek uses this same media position. */
export function teachingAnimationAt(plan: TeachingAnimationPlan, clock: TeachingAnimationClock): {
  cursor: TeachingAnimationCursor | null; history: TeachingAnimationCursor[]; diagnostics: string[];
} {
  const speechIndex = plan.speeches.findIndex((speech) => speech.id === clock.speechId);
  if (speechIndex < 0) return { cursor: null, history: [], diagnostics: [] };
  const diagnostics: string[] = [];
  const reached = (point: Position) => point.speechIndex < speechIndex || point.speechIndex === speechIndex
    && (clock.unit === 'character' ? point.char <= clock.position : point.ms !== undefined && point.ms <= clock.position);
  const history: TeachingAnimationCursor[] = [];
  let cursor: TeachingAnimationCursor | null = null;
  for (const entry of plan.resources) {
    if (clock.unit === 'media' && [...entry.beats, ...(entry.ends ?? []).filter((end): end is Position => end !== undefined), entry.exit]
      .some((point) => point.speechIndex === speechIndex && point.ms === undefined)) {
      diagnostics.push(`教学动画“${entry.resource.title}”缺少当前语音的精确对齐，保留PPT讲解`); continue;
    }
    if (clock.unit === 'media' && hasUnorderedMediaAnchors(entry, speechIndex)) {
      diagnostics.push(`教学动画“${entry.resource.title}”的语音对齐无法区分步骤先后，保留PPT讲解`); continue;
    }
    if (!reached(entry.beats[0])) continue;
    let beatIndex = entry.beats.findLastIndex(reached);
    const completed = reached(entry.exit);
    if (completed) beatIndex = entry.beats.length - 1;
    const beat = entry.beats[beatIndex];
    const next = entry.beats[beatIndex + 1] ?? entry.exit;
    const end = entry.ends?.[beatIndex];
    let progress = 1;
    let eventDurationMs: number | undefined;
    if (entry.resource.actionPolicy === 'authored-v1' && beat.ms !== undefined) {
      const speech = plan.speeches[beat.speechIndex];
      const duration = (speech.audioDurationSec ?? 0) * 1000 || speech.speechAlignment?.spans.at(-1)?.endMs;
      const boundary = end?.ms ?? (next.speechIndex === beat.speechIndex ? next.ms : duration);
      if (boundary !== undefined && boundary > beat.ms) eventDurationMs = boundary - beat.ms;
    }
    if (!completed && beat.speechIndex === speechIndex) {
      if (clock.unit === 'media') {
        const speech = plan.speeches[speechIndex];
        const duration = (speech.audioDurationSec ?? 0) * 1000 || speech.speechAlignment?.spans.at(-1)?.endMs || Infinity;
        const boundary = end?.ms ?? (next.speechIndex === speechIndex ? next.ms! : duration);
        const available = Math.max(0, boundary - beat.ms!);
        // HTML scenes follow the actual narrated event interval. An authored
        // short duration must not run a long explanation to its result early.
        // Previously generated v1 courses retain their original motion timing.
        const interval = entry.resource.version === 2 ? available : Math.min(entry.resource.beats[beatIndex].durationMs, available);
        progress = interval > 0 ? fraction((clock.position - beat.ms!) / interval) : 1;
      } else {
        const boundary = end?.char ?? (next.speechIndex === speechIndex ? next.char : plan.speeches[speechIndex].text.length);
        progress = boundary > beat.char ? fraction((clock.position - beat.char) / (boundary - beat.char)) : 1;
      }
    }
    const frame = { resource: entry.resource, beatIndex, progress, ...(eventDurationMs !== undefined ? { eventDurationMs } : {}) };
    history.push(frame);
    if (!completed) cursor = frame;
  }
  // A full-animation slide's underlying canvas contains its final export
  // poster. Keep actual animation frames on screen before the first anchor
  // and between resources instead of exposing that later conclusion.
  if (!cursor && plan.teachingSurface === 'animation') cursor = history.at(-1) ?? initialTeachingAnimationFrame(plan);
  return { cursor, history, diagnostics };
}
