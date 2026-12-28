import type { Action, SpeechAction } from '../types/action';
import { normalizeNarrationPunctuation } from '../generation/narration-punctuation';
import { resolveAlignedSpeechCueRange } from '../generation/speech-cue-boundaries';
import { validTeachingAnimationAlignmentSpans } from '../teaching-animation/timeline';
import { getSpeechPause, isActivityPauseAction } from '../utils/speech-pause';

type Alignment = Pick<NonNullable<SpeechAction['speechAlignment']>, 'status' | 'spans'>;

export type LectureCue = {
  actionIndex: number;
  text: string;
  alignment?: Alignment;
  audioDurationMs?: number;
};

export type SelectLectureSentence = (actionIndex: number, startRatio: number, startMs?: number, startChar?: number) => boolean;

/** Each learner-controlled wait separates independent stretches of narration.
 * A sentence seek must never jump over the quiz or exploration in between. */
export function lectureCuesForSection(actions: readonly Action[], activeActionIndex: number): LectureCue[] {
  const cues: LectureCue[] = [];
  for (const [actionIndex, action] of actions.entries()) {
    if (isActivityPauseAction(action)) {
      if (actionIndex > activeActionIndex) break;
      cues.length = 0;
    }
    if (action.type !== 'speech' || !action.text.trim() || getSpeechPause(action)) continue;
    cues.push({
      actionIndex, text: action.text, alignment: action.speechAlignment,
      audioDurationMs: action.audioDurationSec ? action.audioDurationSec * 1000 : undefined,
    });
  }
  return cues;
}

export type SubtitleLine = {
  actionIndex: number;
  cueIndex: number;
  text: string;
  start: number;
  startRatio: number;
  startMs?: number;
  endMs?: number;
  durationMs?: number;
};

function isCompleteSubtitleSentence(text: string): boolean {
  return /[。！？!?；;.](?:[”’"'）)】\]》」』]*)$/.test(text.trim());
}

function joinSubtitleFragments(left: string, right: string): string {
  const trimmedLeft = left.trimEnd();
  const trimmedRight = right.trimStart();
  const needsSpace = /[A-Za-z0-9]$/.test(trimmedLeft) && /^[A-Za-z0-9]/.test(trimmedRight);
  return `${trimmedLeft}${needsSpace ? ' ' : ''}${trimmedRight}`;
}

/** Split narration into readable, progress-addressable display units. */
export function splitSubtitleText(text: string): string[] {
  return splitSubtitleSegments(text).map((segment) => segment.text);
}

function splitSubtitleSegments(text: string): Array<{ text: string; start: number; end: number }> {
  const source = text.trim();
  if (!source) return [];
  const sourceOffset = text.indexOf(source);
  const sentences: Array<{ text: string; start: number; end: number }> = [];
  const closingMarks = new Set(['”', '’', '"', "'", '）', ')', '】', ']', '》', '」', '』']);
  let sentenceStart = 0;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    let punctuationEnd = index + 1;
    while (
      punctuationEnd < source.length &&
      ('。！？!?…；;'.includes(source[punctuationEnd]) ||
        source[punctuationEnd] === '.' ||
        closingMarks.has(source[punctuationEnd]))
    ) {
      punctuationEnd += 1;
    }
    const nextCharacter = source[punctuationEnd];
    const isStrongEnding = '。！？!?…；;'.includes(character);
    const isWesternPeriod = character === '.' && (!nextCharacter || /\s/.test(nextCharacter));
    const isParagraphBreak = character === '\n';
    if (!isStrongEnding && !isWesternPeriod && !isParagraphBreak) continue;

    const sentenceEnd = punctuationEnd;
    const rawSentence = source.slice(sentenceStart, sentenceEnd);
    const sentence = rawSentence.trim();
    if (sentence) {
      const leading = rawSentence.length - rawSentence.trimStart().length;
      sentences.push({
        text: normalizeNarrationPunctuation(sentence),
        start: sourceOffset + sentenceStart + leading,
        end: sourceOffset + sentenceStart + leading + sentence.length,
      });
    }
    sentenceStart = sentenceEnd;
    while (sentenceStart < source.length && /\s/.test(source[sentenceStart])) {
      sentenceStart += 1;
    }
    index = sentenceStart - 1;
  }

  const rawRemainder = source.slice(sentenceStart);
  const remainder = rawRemainder.trim();
  if (remainder) {
    const leading = rawRemainder.length - rawRemainder.trimStart().length;
    sentences.push({
      text: normalizeNarrationPunctuation(remainder),
      start: sourceOffset + sentenceStart + leading,
      end: sourceOffset + sentenceStart + leading + remainder.length,
    });
  }
  // Long complete sentences wrap inside one card. Never cut them at an
  // arbitrary character: doing so separates predicates and objects from the
  // clause the learner is actually hearing.
  return sentences;
}

type Segment = ReturnType<typeof splitSubtitleSegments>[number];

/** Offer a break inside a long run-on sentence only if both the text and the
 * recording support it. A line wrap or an ordinary comma is not a seek point. */
function splitAtSpokenPauses(text: string, segment: Segment, spans: Alignment['spans']): Segment[] {
  const words = spans.filter(span => span.endChar > segment.start && span.startChar < segment.end);
  if (words.length < 2 || words.at(-1)!.endMs - words[0].startMs < 12_000) return [segment];
  const parts: Segment[] = [];
  let start = segment.start;
  let startMs = words[0].startMs;
  for (let i = 1; i < words.length; i++) {
    const before = words[i - 1], after = words[i];
    if (after.startMs - before.endMs < 350 || before.endMs - startMs < 3000
      || words.at(-1)!.endMs - after.startMs < 3000) continue;
    const gap = text.slice(before.endChar - 1, after.startChar);
    if (!/[，,：:]\s*$/u.test(gap)) continue;
    const end = after.startChar;
    parts.push({ start, end, text: normalizeNarrationPunctuation(text.slice(start, end).trim()) });
    start = end;
    startMs = after.startMs;
  }
  if (!parts.length) return [segment];
  parts.push({ start, end: segment.end, text: normalizeNarrationPunctuation(text.slice(start, segment.end)) });
  return parts;
}

/** Keep seek coordinates local to each original audio file, even if one
 * displayed sentence straddles multiple short clips in a legacy lesson. */
export function buildSubtitleLines(cues: readonly LectureCue[]): SubtitleLine[] {
  const lines: SubtitleLine[] = [];
  for (const [cueIndex, cue] of cues.entries()) {
    const spans = validTeachingAnimationAlignmentSpans({ text: cue.text, speechAlignment: cue.alignment }) ?? [];
    const durationMs = Math.max(cue.audioDurationMs ?? 0, spans.at(-1)?.endMs ?? 0);
    const segments = splitSubtitleSegments(cue.text).flatMap(part => splitAtSpokenPauses(cue.text, part, spans));
    const timings = segments.map(({ start, end }) => resolveAlignedSpeechCueRange(cue.text, spans, start, end));
    // A coarse or incomplete mapping must not send two sentences to the same
    // timestamp, or mix incompatible boundaries for highlighting and seeking.
    const timed = durationMs > 0 && timings.every((range, index) => range && range.endMs > range.startMs
      && (!index || range.startMs >= timings[index - 1]!.endMs));
    for (const [index, segment] of segments.entries()) {
      const previous = lines.at(-1);
      const priorCue = cues[cueIndex - 1];
      if (index === 0 && previous && priorCue?.actionIndex === cue.actionIndex - 1
        && !isCompleteSubtitleSentence(previous.text)
        && priorCue.alignment?.status !== 'aligned' && cue.alignment?.status !== 'aligned') {
        previous.text = joinSubtitleFragments(previous.text, segment.text);
        continue;
      }
      const timing = timed ? timings[index] : null;
      lines.push({
        actionIndex: cue.actionIndex, cueIndex, text: segment.text, start: segment.start,
        startRatio: timing ? timing.startMs / durationMs : segment.start / cue.text.length,
        ...(timing ? { ...timing, durationMs } : {}),
      });
    }
  }
  return lines;
}

export function resolveActiveSubtitleLineIndex(
  lines: readonly SubtitleLine[],
  activeCueIndex: number,
  progress: number,
  mediaTimeMs?: number | null,
): number {
  // Silence between two sentences belongs to the preceding sentence.
  const index = lines.findLastIndex(line => line.cueIndex < activeCueIndex || (
    line.cueIndex === activeCueIndex && (line.startMs !== undefined && mediaTimeMs != null
      ? mediaTimeMs >= line.startMs
      : progress >= line.startRatio)
  ));
  // The first clip can start with silence. Do not hold the preceding clip's
  // last subtitle unless the new clip actually continues that same sentence.
  const next = lines[index + 1];
  if (next?.cueIndex === activeCueIndex && next.start === 0) return index + 1;
  return Math.max(0, index);
}

export function resolveActiveCueIndex(cues: readonly LectureCue[], activeActionIndex: number, currentText: string): number {
  const exactAction = cues.findIndex(cue => cue.actionIndex === activeActionIndex);
  if (exactAction >= 0) return exactAction;
  return Math.max(0, cues.findIndex(cue => cue.text.trim() === currentText.trim()));
}
