import type { Scene } from '@openmaic/lib/types/stage';
import { getTimelinePauseDurationMs } from '@openmaic/lib/utils/speech-pause';

export const PLAYBACK_COMPLETION_PERCENT = 80;
// Fixed-point page positions keep independently saved clip boundaries identical.
const PAGE = 1_000_000;
const MAX_RANGES = 128;
export type PlaybackRange = [number, number];
export type PlaybackCoverage = Record<string, PlaybackRange[]>;
export type RecordSpeechRange = (sceneId: string, actionIndex: number, from: number, to: number) => void;

export function estimatedSpeechMediaDurationMs(text: string): number {
  const cjkCount = (
    text.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]/g) || []
  ).length;
  return cjkCount > text.length * 0.3
    ? Math.max(2000, text.length * 150)
    : Math.max(2000, text.split(/\s+/).filter(Boolean).length * 240);
}

/** Only narrated slides use the threshold. Activities retain their own gates. */
export function narrationTimeline(scene: Pick<Scene, 'actions' | 'type'>) {
  const clips = new Map<number, PlaybackRange>();
  if (scene.type !== 'slide') return clips;
  let total = 0;
  for (const [index, action] of (scene.actions ?? []).entries()) {
    if (action.type !== 'speech') continue;
    const pause = action as { activityPauseSec?: number; timelinePauseSec?: number; timelinePausePurpose?: string };
    if (Number(pause.activityPauseSec) > 0) return new Map<number, PlaybackRange>();
    if (!action.text.trim() || getTimelinePauseDurationMs(pause.timelinePauseSec, pause.timelinePausePurpose)) continue;
    const duration = Number(action.audioDurationSec) * 1000;
    const start = total;
    total += Number.isFinite(duration) && duration > 0 ? duration : estimatedSpeechMediaDurationMs(action.text);
    clips.set(index, [start, total]);
  }
  for (const [index, [start, end]] of clips) clips.set(index, [start / total, end / total]);
  return clips;
}

export function pageRange(clip: PlaybackRange, from: number, to: number): PlaybackRange {
  const position = (ratio: number) => Math.round((clip[0] + (clip[1] - clip[0]) * ratio) * PAGE);
  return [position(from), position(to)];
}

export function mergePlaybackRanges(previous: PlaybackRange[] = [], next: unknown = []): PlaybackRange[] {
  if (!Array.isArray(next) || next.length > MAX_RANGES) return previous;
  const ranges = next.filter((item): item is PlaybackRange => Array.isArray(item) && item.length === 2
    && Number.isSafeInteger(item[0]) && Number.isSafeInteger(item[1])
    && item[0] >= 0 && item[0] < item[1] && item[1] <= PAGE);
  const merged: PlaybackRange[] = [];
  for (const [start, end] of [...previous, ...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  // Bound fragmented input without ever filling an unplayed gap.
  if (merged.length > MAX_RANGES) {
    merged.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
    merged.length = MAX_RANGES;
    merged.sort((a, b) => a[0] - b[0]);
  }
  return merged;
}

export function playbackPercent(ranges: PlaybackRange[] = []) {
  return Math.floor(ranges.reduce((sum, [start, end]) => sum + end - start, 0) / (PAGE / 100));
}

export function coversPlayback(sent: PlaybackCoverage | undefined, receipt?: PlaybackCoverage) {
  return Object.entries(sent ?? {}).every(([id, ranges]) => {
    const saved = mergePlaybackRanges([], receipt?.[id]);
    return ranges.every(([from, to]) => saved.some(([a, b]) => a <= from && b >= to));
  });
}

export function mergePlaybackCoverage(previous: PlaybackCoverage | undefined, next: unknown,
  allowedIds: ReadonlySet<string>): PlaybackCoverage {
  const result = new Map<string, PlaybackRange[]>();
  for (const source of [previous, next]) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [id, ranges] of Object.entries(source)) {
      if (!allowedIds.has(id)) continue;
      const merged = mergePlaybackRanges(result.get(id), ranges);
      if (merged.length) result.set(id, merged);
    }
  }
  return Object.fromEntries(result);
}

/** One tracker per hydrated student/classroom. Only changed pages enter the outbox. */
export class PlaybackTracker {
  private readonly timelines = new Map<string, ReturnType<typeof narrationTimeline>>();
  private readonly dirty = new Set<string>();
  private coverage: PlaybackCoverage = {};

  constructor(scenes: readonly Scene[], saved?: PlaybackCoverage) {
    for (const scene of scenes) {
      const clips = narrationTimeline(scene);
      if (clips.size) this.timelines.set(scene.id, clips);
    }
    this.restore(saved);
  }

  restore(saved?: PlaybackCoverage) {
    if (saved) this.coverage = mergePlaybackCoverage(this.coverage, saved, new Set(this.timelines.keys()));
  }

  recoverDraft(draft: unknown) {
    const recovered = mergePlaybackCoverage(undefined, draft, new Set(this.timelines.keys()));
    for (const [id, ranges] of Object.entries(recovered)) {
      if (!coversPlayback({ [id]: ranges }, this.coverage)) this.dirty.add(id);
    }
    this.restore(recovered);
  }

  hasCoverage(id: string) { return Object.hasOwn(this.coverage, id); }
  tracks(id: string) { return this.timelines.has(id); }
  get hasChanges() { return this.dirty.size > 0; }

  record(id: string, index: number, from: number, to: number) {
    const clip = this.timelines.get(id)?.get(index);
    if (!clip || !(from >= 0 && to <= 1 && from < to)) return;
    const range = pageRange(clip, from, to);
    const previous = Object.hasOwn(this.coverage, id) ? this.coverage[id] : [];
    if (range[0] === range[1] || previous.some(([a, b]) => a <= range[0] && b >= range[1])) return;
    const ranges = mergePlaybackRanges(previous, [range]);
    this.coverage[id] = ranges;
    this.dirty.add(id);
    return playbackPercent(ranges);
  }

  percentages(completed: ReadonlySet<string>) {
    const result = new Map<string, number>();
    for (const id of this.timelines.keys()) {
      const percent = Object.hasOwn(this.coverage, id) ? playbackPercent(this.coverage[id]) : 0;
      if (!completed.has(id) || percent >= PLAYBACK_COMPLETION_PERCENT) result.set(id, percent);
    }
    return result;
  }

  changes() {
    return Object.fromEntries([...this.dirty].map(id => [id, this.coverage[id]]));
  }

  markQueued() { this.dirty.clear(); }
}
