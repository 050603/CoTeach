import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { ClassroomResourceAsset, ClassroomResourceManifest } from '@/lib/browser/classroom-resource-contract';
import { CLASSROOMS_DIR } from './classroom-storage';
import { selectStudentLearningScenes } from '@openmaic/lib/pbl/scene-routing';
import type { Scene } from '@openmaic/lib/types/stage';
import { readClassroomResponse, type ClassroomResponse } from './classroom-response-cache';
import { classroomMediaFileIdentity, classroomMediaVersion, compactAudioCacheLocation } from './classroom-media-identity';

const PREFIX = '/api/openmaic/classroom-media/';
const kinds: Record<string, ClassroomResourceAsset['kind']> = {
  '.wav': 'audio', '.mp3': 'audio', '.aac': 'audio', '.m4a': 'audio', '.flac': 'audio', '.ogg': 'audio', '.opus': 'audio',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image',
};
type Candidate = { url: string; classroomId: string; parts: string[]; kind: ClassroomResourceAsset['kind']; compact: boolean };
type PreparationResources = {
  assets: Candidate[];
  scenes: Array<{ sceneId: string; urls: string[] }>;
};
const candidates = new WeakMap<ClassroomResponse, PreparationResources>();
const pendingMetadata = new Map<string, Promise<BigIntStats>>();

/** Share concurrent filesystem work only. Settled values and permissions are
 * never retained, so the next manifest observes replacements immediately. */
function readMetadata(file: string): Promise<BigIntStats> {
  const pending = pendingMetadata.get(file);
  if (pending) return pending;
  if (pendingMetadata.size >= 2048) return stat(file, { bigint: true });
  const read = Promise.resolve().then(() => stat(file, { bigint: true }));
  pendingMetadata.set(file, read);
  const settled = () => { if (pendingMetadata.get(file) === read) pendingMetadata.delete(file); };
  void read.then(settled, settled);
  return read;
}

/** Same explicit media fields as classroom-media authorization; never infer
 * download permissions from narration text, links, audits or private receipts. */
export function preparationMediaCandidates(value: unknown): Candidate[] {
  const found = new Map<string, Candidate>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 32 || found.size >= 1024) return;
    if (Array.isArray(node)) { node.forEach(item => visit(item, depth + 1)); return; }
    for (const [key, item] of Object.entries(node)) {
      if ((key === 'audioUrl' || key === 'src' || key === 'poster') && typeof item === 'string' && item.startsWith(PREFIX)) {
        try {
          const url = new URL(item, 'http://classroom.local');
          const [classroomId, ...parts] = url.pathname.slice(PREFIX.length).split('/').map(decodeURIComponent);
          if (!/^[a-zA-Z0-9_-]+$/.test(classroomId) || !parts.length
            || parts.some(part => !part || part.startsWith('.') || /[/\\\0]/.test(part))) continue;
          const ext = path.extname(parts.at(-1)!).toLowerCase();
          const kind = kinds[ext];
          if (!kind) continue;
          const compact = ext === '.wav';
          if (compact) url.searchParams.set('audio', 'compact');
          url.hash = '';
          const canonical = url.pathname + url.search;
          found.set(canonical, { url: canonical, classroomId, parts, kind, compact });
        } catch { /* Malformed links are not prefetch capabilities. */ }
      }
      if (item && typeof item === 'object') visit(item, depth + 1);
    }
  };
  visit(value, 0);
  return [...found.values()];
}

/** Call after fresh student/course/classroom authorization. Foreign adopted
 * media additionally requires the existing server-proven source-owner rule. */
export async function readClassroomPreparation(input: {
  studentId: string; courseId: string; classroomId: string;
  canReadOrigin: (sourceClassroomId: string) => Promise<boolean>;
}): Promise<ClassroomResourceManifest | null> {
  const representation = await readClassroomResponse(input.classroomId);
  if (!representation) return null;
  let resources = candidates.get(representation);
  if (!resources) {
    const payload = JSON.parse(new TextDecoder().decode(representation.body)) as { classroom: { scenes: Scene[] } };
    const scenes = selectStudentLearningScenes(payload.classroom.scenes);
    const assets = preparationMediaCandidates(scenes);
    const declared = new Set(assets.map(asset => asset.url));
    resources = { assets, scenes: scenes.filter(scene => typeof scene.id === 'string' && scene.id.length > 0)
      .map(scene => ({ sceneId: scene.id,
        urls: preparationMediaCandidates(scene).map(asset => asset.url).filter(url => declared.has(url)) })) };
    candidates.set(representation, resources);
  }
  const permissions = new Map<string, Promise<boolean>>();
  const assets: Array<ClassroomResourceAsset | undefined> = new Array(resources.assets.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, resources.assets.length) }, async () => {
    while (cursor < resources.assets.length) {
      const index = cursor++;
      const resource = resources.assets[index];
      if (resource.classroomId !== input.classroomId) {
        let allowed = permissions.get(resource.classroomId);
        if (!allowed) { allowed = input.canReadOrigin(resource.classroomId); permissions.set(resource.classroomId, allowed); }
        if (!await allowed) continue;
      }
      const file = path.join(CLASSROOMS_DIR, resource.classroomId, ...resource.parts);
      try {
        const info = await readMetadata(file);
        if (!info.isFile()) continue;
        const identity = classroomMediaFileIdentity(info);
        let bytes: number | null = Number(info.size);
        if (resource.compact) {
          try { bytes = Number((await readMetadata(compactAudioCacheLocation(file, identity).target)).size); }
          catch { bytes = null; }
        }
        assets[index] = { url: resource.url, kind: resource.kind, bytes, version: classroomMediaVersion(identity, resource.compact) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        // Keep a missing declared asset visible to the preparation fallback;
        // never label a lesson fully cached by silently discarding a 404.
        assets[index] = { url: resource.url, kind: resource.kind, bytes: null, version: 'missing' };
      }
    }
  }));
  const available = assets.filter((asset): asset is ClassroomResourceAsset => !!asset);
  const allowed = new Set(available.map(asset => asset.url));
  const version = createHash('sha256').update(JSON.stringify([representation.etag,
    available.map(asset => [asset.url, asset.version])])).digest('base64url');
  return { protocol: 1, studentId: input.studentId, courseId: input.courseId, classroomId: input.classroomId, version,
    classroom: { url: `/api/openmaic/classroom?id=${encodeURIComponent(input.classroomId)}`, etag: representation.etag, bytes: representation.body.byteLength },
    assets: available, sceneResources: resources.scenes.map(scene => ({ ...scene, urls: scene.urls.filter(url => allowed.has(url)) })) };
}
