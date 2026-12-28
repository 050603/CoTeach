/**
 * Rebuild disposable playback indexes from existing classroom audio only.
 * CLASSROOM_DATA_DIR="$PWD/.openpbl-data/classrooms" corepack pnpm exec tsx --conditions=import scripts/backfill-lecture-alignment.ts <classroomId> [...]
 * Uses the local forced aligner and its validated cache. Never invokes TTS,
 * edits published lessons, changes page weights or writes database records.
 */
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { selectStudentLearningScenes } from '../src/lib/openmaic/pbl/scene-routing';
import { classroomAudioStoragePath, classroomMediaFileIdentity } from '../src/lib/openmaic/server/classroom-media-identity';
import { playbackIndexPath, type PlaybackAlignmentIndex } from '../src/lib/openmaic/server/classroom-playback-alignment';
import { serializeClassroomResponse } from '../src/lib/openmaic/server/classroom-response-cache';
import { CLASSROOMS_DIR, isValidClassroomId, readClassroom } from '../src/lib/openmaic/server/classroom-storage';
import { alignSpeechFile, SPEECH_ALIGNMENT_VERSION } from '../src/lib/openmaic/server/speech-alignment';
import { getSpeechPause } from '../src/lib/openmaic/utils/speech-pause';

async function backfill(id: string) {
  const classroom = await readClassroom(id);
  if (!classroom || classroom.id !== id || classroom.assetGeneration?.status === 'running') {
    throw new Error('课堂不存在、身份不匹配或仍在生成。');
  }
  const sourceEtag = serializeClassroomResponse(classroom).etag;
  const index: PlaybackAlignmentIndex = { sourceEtag, version: SPEECH_ALIGNMENT_VERSION, clips: [] };
  const selected = new Set(selectStudentLearningScenes(classroom.scenes));
  for (const [scene, page] of classroom.scenes.entries()) {
    if (page.type !== 'slide' || !selected.has(page)) continue;
    for (const [action, speech] of (page.actions ?? []).entries()) {
      if (speech.type !== 'speech' || !speech.text.trim() || !speech.audioUrl || speech.audioInvalidated
        || speech.speechAlignment?.status === 'aligned' || getSpeechPause(speech)) continue;
      const audioPath = classroomAudioStoragePath(CLASSROOMS_DIR, speech.audioUrl);
      if (!audioPath) continue;
      const identity = classroomMediaFileIdentity(await stat(audioPath, { bigint: true }));
      const aligned = await alignSpeechFile({ audioPath, text: speech.text,
        language: page.timingPlan?.language, initialismPronunciation: speech.initialismPronunciation });
      if (identity !== classroomMediaFileIdentity(await stat(audioPath, { bigint: true }))) {
        throw new Error('语音文件已变更，请重新执行。');
      }
      index.clips.push({ scene, action, identity, textHash: aligned.textHash, audioHash: aligned.audioHash,
        language: aligned.language, durationMs: aligned.durationMs,
        spans: aligned.spans.map(span => [span.startChar, span.endChar, span.startMs, span.endMs]) });
    }
  }
  if (index.clips.length) {
    const current = await readClassroom(id);
    if (!current || serializeClassroomResponse(current).etag !== sourceEtag) throw new Error('课件已变更，请重新执行。');
    const target = playbackIndexPath(id);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(index), { mode: 0o600 });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return index.clips.length;
}

async function main() {
  const ids = [...new Set(process.argv.slice(2))];
  if (!ids.length || ids.some(id => !isValidClassroomId(id))) throw new Error('请指定需要补齐的课堂资源 ID。');
  for (const [i, id] of ids.entries()) {
    const clips = await backfill(id);
    console.log('已处理课堂资源', i + 1, '/', ids.length, '补齐录音', clips);
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : '无法补齐录音时间。'); process.exitCode = 1; });
