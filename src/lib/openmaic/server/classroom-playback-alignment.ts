import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { mapWithConcurrency } from '../utils/concurrency';
import { classroomAudioStoragePath, classroomMediaFileIdentity } from './classroom-media-identity';
import type { ClassroomResponse } from './classroom-response-cache';
import type { PersistedClassroomData } from './classroom-storage';
import { resolveSpeechAlignmentCacheDir, SPEECH_ALIGNMENT_VERSION } from './speech-alignment-config';

const offset = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const indexSchema = z.object({
  version: z.literal(SPEECH_ALIGNMENT_VERSION),
  sourceEtag: z.string(),
  clips: z.array(z.object({
    scene: offset, action: offset, identity: z.string(), textHash: digest, audioHash: digest,
    language: z.string().max(32), durationMs: offset,
    spans: z.array(z.tuple([offset, offset, offset, offset])).min(1),
  })).min(1),
});
export type PlaybackAlignmentIndex = z.infer<typeof indexSchema>;

/** Derived data lives outside the published classroom and its downloadable media. */
export function playbackIndexPath(id: string) {
  return path.join(resolveSpeechAlignmentCacheDir(), 'playback-v1', createHash('sha256').update(id).digest('hex') + '.json');
}

type Overlay = {
  identity: string;
  response: ClassroomResponse;
  audio: Map<string, string>;
};

/** The original authorized response owns the derived bytes. Concurrent readers
 * share metadata work, but a later request rechecks the index and audio files. */
export function createPlaybackAlignmentReader(serialize: (source: PersistedClassroomData) => ClassroomResponse) {
  const overlays = new WeakMap<ClassroomResponse, Overlay>();
  const pending = new WeakMap<ClassroomResponse, Promise<ClassroomResponse>>();

  async function resolve(id: string, source: ClassroomResponse, directory: string) {
    const file = playbackIndexPath(id);
    const info = await stat(file, { bigint: true });
    if (!info.isFile() || info.size > 8 * 1024 * 1024) return source;
    const identity = classroomMediaFileIdentity(info);
    let cached = overlays.get(source);
    if (!cached || cached.identity !== identity) {
      const index = indexSchema.parse(JSON.parse(await readFile(file, 'utf8')));
      if (index.sourceEtag !== source.etag) return source;
      // Apply only to a fresh HTTP representation. Progress, chat reference
      // fingerprints and teacher edits must continue to see the original.
      const { classroom } = JSON.parse(new TextDecoder().decode(source.body)) as { classroom: PersistedClassroomData };
      if (classroom.id !== id || classroom.assetGeneration?.status === 'running') return source;
      const audio = new Map<string, string>();
      for (const clip of index.clips) {
        const speech = classroom.scenes[clip.scene]?.actions?.[clip.action];
        if (speech?.type !== 'speech' || speech.speechAlignment?.status === 'aligned'
          || speech.audioInvalidated || !speech.audioUrl
          || createHash('sha256').update(speech.text).digest('hex') !== clip.textHash) return source;
        const audioFile = classroomAudioStoragePath(directory, speech.audioUrl);
        if (!audioFile) return source;
        audio.set(audioFile, clip.identity);
        let previousChar = 0;
        let previousMs = 0;
        const spans = [];
        for (const [startChar, endChar, startMs, endMs] of clip.spans) {
          if (startChar < previousChar || endChar <= startChar || endChar > speech.text.length
            || startMs < previousMs || endMs < startMs || endMs > clip.durationMs + 1000) return source;
          spans.push({ startChar, endChar, startMs, endMs, text: speech.text.slice(startChar, endChar) });
          previousChar = endChar;
          previousMs = endMs;
        }
        speech.speechAlignment = { status: 'aligned', version: index.version, language: clip.language,
          audioHash: clip.audioHash, textHash: clip.textHash, spans };
      }
      cached = { identity, response: serialize(classroom), audio };
      overlays.set(source, cached);
    }
    const matches = await mapWithConcurrency([...cached.audio], 4, async ([audioFile, expected]) =>
      classroomMediaFileIdentity(await stat(audioFile, { bigint: true })) === expected);
    return matches.every(Boolean) ? cached.response : source;
  }

  return (id: string, source: ClassroomResponse, directory: string) => {
    const active = pending.get(source);
    if (active) return active;
    // Alignment is optional. A missing, stale or damaged sidecar must never
    // block the original lesson, or start model work in a student's request.
    const read = resolve(id, source, directory).catch(() => source).finally(() => pending.delete(source));
    pending.set(source, read);
    return read;
  };
}
