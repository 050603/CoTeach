import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';

export const COMPACT_AUDIO_ENCODING_VERSION = 'mp3-64-v1';
export const classroomMediaFileIdentity = (stat: BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

export function compactAudioCacheLocation(filePath: string, identity: string) {
  const key = JSON.stringify([filePath, identity, COMPACT_AUDIO_ENCODING_VERSION]);
  const directory = path.join(path.dirname(filePath), '.playback-audio');
  return { key, directory, target: path.join(directory, `${createHash('sha256').update(key).digest('hex')}.mp3`) };
}

export function classroomMediaVersion(identity: string, compact: boolean): string {
  return createHash('sha256').update(JSON.stringify([identity, compact ? COMPACT_AUDIO_ENCODING_VERSION : 'original-v1'])).digest('base64url');
}
