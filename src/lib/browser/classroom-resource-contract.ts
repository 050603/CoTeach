/** Only immutable teaching material belongs here. Progress, answers, receipts
 * and AI conversations always retain their existing server/outbox paths. */
export type ClassroomResourceAsset = {
  url: string;
  version: string;
  /** Exact current representation size when known; never an integrity check. */
  bytes: number | null;
  kind: 'audio' | 'image';
};

export type ClassroomResourceManifest = {
  protocol: 1;
  studentId: string;
  courseId: string;
  classroomId: string;
  version: string;
  classroom: { url: string; etag: string; bytes: number };
  assets: ClassroomResourceAsset[];
  /** Main student scenes in playback order; URLs must also occur in assets. */
  sceneResources?: Array<{ sceneId: string; urls: string[] }>;
};

export const CLASSROOM_ASSET_VERSION_HEADER = 'X-OpenPBL-Asset-Version';
export const CLASSROOM_RESOURCE_PREPARE_HEADER = 'X-OpenPBL-Prepare';
export const CLASSROOM_RESOURCE_CACHE_MAX_BYTES = 128 * 1024 * 1024;
export const CLASSROOM_RESOURCE_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
