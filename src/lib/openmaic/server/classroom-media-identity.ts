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

const CLASSROOM_MEDIA_PREFIX = '/api/openmaic/classroom-media/';
// Keep legacy `:` filenames readable for recovery. New generated clips use
// content hashes and therefore stay within `[a-zA-Z0-9_.-]`.
const SAFE_PATH_PART = /^[a-zA-Z0-9_.:-]+$/;

/**
 * Resolve only same-origin classroom audio URLs. External/user-supplied audio
 * remains opaque and is never treated as a disposable generated asset.
 */
export function classroomAudioStoragePath(
  rootDir: string,
  audioUrl: string,
): string | null {
  const pathname = audioUrl.split(/[?#]/, 1)[0];
  if (!pathname.startsWith(CLASSROOM_MEDIA_PREFIX)) return null;
  const encodedParts = pathname.slice(CLASSROOM_MEDIA_PREFIX.length).split('/');
  let parts: string[];
  try {
    parts = encodedParts.map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (parts.length !== 3 || parts[1] !== 'audio'
    || parts.some((part) => part === '.' || part === '..' || !SAFE_PATH_PART.test(part))) {
    return null;
  }
  return path.join(rootDir, ...parts);
}
