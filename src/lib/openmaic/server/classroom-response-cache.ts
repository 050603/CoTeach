import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { classroomPreviewStatus } from '@/lib/course-generation/classroom-preview-status';
import { CLASSROOMS_DIR, readClassroom, type PersistedClassroomData } from './classroom-storage';
import { createPlaybackAlignmentReader } from './classroom-playback-alignment';

export type ClassroomResponse = { body: Uint8Array<ArrayBuffer>; etag: string };

function freezeJson(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeJson(child);
  Object.freeze(value);
}

export function serializeClassroomResponse(classroom: PersistedClassroomData): ClassroomResponse {
  const body = new TextEncoder().encode(JSON.stringify({ success: true, classroom: {
    ...classroom,
    generationPreview: 'generationPreview' in classroom
      ? classroom.generationPreview : classroomPreviewStatus(classroom),
  } }));
  return { body, etag: `W/"${createHash('sha256').update(body).digest('hex')}"` };
}

/** Atomic replacement, same-size edits and deletion all invalidate retained bytes. */
export async function classroomFileIdentity(filePath: string): Promise<string | null> {
  try {
    const info = await stat(/* turbopackIgnore: true */ filePath, { bigint: true });
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Content only: every HTTP caller must authorize before looking up these bytes.
 * Fresh metadata is checked on every request. Live generation previews must not
 * use this cache because their readiness also depends on mutable job state.
 */
export function createClassroomResponseCache(dependencies: {
  identify: (id: string) => Promise<string | null>;
  load: (id: string) => Promise<PersistedClassroomData | null>;
}, limits = { maxEntries: 64, maxBytes: 32 * 1024 * 1024 }) {
  const entries = new Map<string, ClassroomResponse & { identity: string }>();
  const pending = new Map<string, Promise<ClassroomResponse | null>>();
  const readonlyClassrooms = new WeakMap<ClassroomResponse, Readonly<PersistedClassroomData>>();
  let bytes = 0;
  const remove = (id: string) => {
    const entry = entries.get(id);
    if (entry) { bytes -= entry.body.byteLength; entries.delete(id); }
  };
  const cache = {
    snapshot: () => ({ entries: entries.size, pending: pending.size, bytes }),
    /** Shared frozen content only; callers still authorize each access. The
     * weak key follows serialized-cache eviction and exact file replacement. */
    async readReadonly(id: string): Promise<Readonly<PersistedClassroomData> | null> {
      const response = await cache.read(id);
      if (!response) return null;
      let classroom = readonlyClassrooms.get(response);
      if (!classroom) {
        classroom = (JSON.parse(new TextDecoder().decode(response.body)) as { classroom: PersistedClassroomData }).classroom;
        freezeJson(classroom);
        readonlyClassrooms.set(response, classroom);
      }
      return classroom;
    },
    async read(id: string): Promise<ClassroomResponse | null> {
      const identity = await dependencies.identify(id);
      const cached = entries.get(id);
      if (identity && cached?.identity === identity) {
        entries.delete(id); entries.set(id, cached);
        return cached;
      }
      if (cached) remove(id);
      if (!identity) return null;
      const key = `${id}:${identity}`;
      const existing = pending.get(key);
      if (existing) return existing;
      const load = async () => {
        const classroom = await dependencies.load(id);
        if (!classroom) return null;
        const response = { ...serializeClassroomResponse(classroom), identity };
        // A worker may have replaced the file during this read. The response
        // still describes the bytes read, but cannot populate a newer identity.
        if (response.body.byteLength <= limits.maxBytes && limits.maxEntries > 0
          && await dependencies.identify(id) === identity) {
          remove(id);
          while (entries.size && (entries.size >= limits.maxEntries || bytes + response.body.byteLength > limits.maxBytes)) {
            remove(entries.keys().next().value!);
          }
          entries.set(id, response); bytes += response.body.byteLength;
        }
        return response;
      };
      // Bound retained pending keys even if unrelated filesystem reads stall.
      if (pending.size >= limits.maxEntries) return load();
      const request = Promise.resolve().then(load);
      pending.set(key, request);
      const settled = () => { if (pending.get(key) === request) pending.delete(key); };
      void request.then(settled, settled);
      return request;
    },
  };
  return cache;
}

const cache = createClassroomResponseCache({
  identify: id => classroomFileIdentity(path.join(CLASSROOMS_DIR, `${id}.json`)),
  load: readClassroom,
});

const withPlaybackAlignment = createPlaybackAlignmentReader(serializeClassroomResponse);

/** The classroom API and its prefetch manifest must agree on the same bytes
 * and ETag. Internal progress and Q&A readers use the unchanged source. */
export async function readClassroomResponse(id: string): Promise<ClassroomResponse | null> {
  const source = await cache.read(id);
  return source ? withPlaybackAlignment(id, source, CLASSROOMS_DIR) : null;
}

export const readReadonlyClassroom = cache.readReadonly;
