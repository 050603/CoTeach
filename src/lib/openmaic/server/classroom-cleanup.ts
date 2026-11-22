import { lstat, readFile, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';

export const CLASSROOM_ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

export type ClassroomCleanupResult = {
  deleted: string[];
  deletedBytes: number;
  failed: string[];
  missingReferences: string[];
};

type ReferenceIndex = {
  storedIds: Set<string>;
  ids: Set<string>;
  paths: Set<string>;
};

const MEDIA_ROUTE = /\/api\/openmaic\/classroom-media\/([a-zA-Z0-9_-]+)\/([^?#\s"'<>]+)/g;
const SAFE_ID = /^[a-zA-Z0-9_-]+$/;
const CLASSROOM_JSON = /^([a-zA-Z0-9_-]+)\.json$/;
const PROVIDER_RECOVERY_FILE = /^\.(?:resource-[a-f0-9]{64}(?:\.[a-z0-9-]+)*\.(?:json|started)|tts-[a-f0-9]{64}\.request(?:\.rejected-[a-f0-9]{64})?\.json|pending-image-[a-f0-9]{64}\.json)$/u;

function addStringReference(value: string, index: ReferenceIndex) {
  if (index.storedIds.has(value)) index.ids.add(value);
  for (const match of value.matchAll(MEDIA_ROUTE)) {
    let relativePath: string;
    try {
      relativePath = decodeURIComponent(match[2]);
    } catch {
      continue;
    }
    const parts = relativePath.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || /[\\\0]/u.test(part))) continue;
    index.ids.add(match[1]);
    index.paths.add(path.posix.join(match[1], ...parts));
  }
}

function addReferences(value: unknown, index: ReferenceIndex) {
  if (typeof value === 'string') {
    addStringReference(value, index);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => addReferences(item, index));
    return;
  }
  if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => addReferences(item, index));
  }
}

async function statOrNull(filePath: string) {
  try {
    return await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function listRegularFiles(rootDir: string, currentDir = rootDir): Promise<Array<{ absolute: string; relative: string; size: number; mtimeMs: number }>> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const files: Array<{ absolute: string; relative: string; size: number; mtimeMs: number }> = [];
  for (const entry of entries) {
    const absolute = path.join(currentDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      files.push(...await listRegularFiles(rootDir, absolute));
      continue;
    }
    if (!entry.isFile()) continue;
    const info = await statOrNull(absolute);
    if (!info?.isFile()) continue;
    files.push({ absolute, relative: path.relative(rootDir, absolute).split(path.sep).join('/'), size: info.size, mtimeMs: info.mtimeMs });
  }
  return files;
}

async function removeEmptyDirectories(rootDir: string, currentDir = rootDir): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    await removeEmptyDirectories(rootDir, path.join(currentDir, entry.name));
  }
  if (currentDir !== rootDir) await rmdir(currentDir).catch(() => undefined);
}

/**
 * Delete generated-classroom files only when they have no durable database
 * reference and have been untouched for the grace period. References from a
 * retained classroom's JSON file are included so a newer on-disk media update
 * is never removed merely because an older published snapshot lacks it.
 */
export async function cleanupClassroomStorage(input: {
  rootDir: string;
  durableReferences: Iterable<unknown> | AsyncIterable<unknown>;
  now?: number;
  graceMs?: number;
}): Promise<ClassroomCleanupResult> {
  const result: ClassroomCleanupResult = { deleted: [], deletedBytes: 0, failed: [], missingReferences: [] };
  const now = input.now ?? Date.now();
  const graceMs = input.graceMs ?? CLASSROOM_ORPHAN_GRACE_MS;
  let entries;
  try {
    entries = await readdir(input.rootDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result;
    throw error;
  }

  const rootSnapshots = new Map<string, string>();
  const storedIds = new Set<string>();
  for (const entry of entries) {
    const match = CLASSROOM_JSON.exec(entry.name);
    if (match && entry.isFile()) {
      rootSnapshots.set(match[1], entry.name);
      storedIds.add(match[1]);
    }
    if (entry.isDirectory() && SAFE_ID.test(entry.name)) storedIds.add(entry.name);
  }
  const index: ReferenceIndex = { storedIds, ids: new Set(), paths: new Set() };
  for await (const value of input.durableReferences) addReferences(value, index);

  const allFiles = await listRegularFiles(input.rootDir);
  const filesByClassroom = new Map<string, typeof allFiles>();
  for (const file of allFiles) {
    const [id, kind, filename, ...rest] = file.relative.split('/');
    if (kind) {
      const siblings = filesByClassroom.get(id) ?? [];
      siblings.push(file);
      filesByClassroom.set(id, siblings);
    }
    if ((kind !== 'audio' && kind !== 'media') || !filename || rest.length || !PROVIDER_RECOVERY_FILE.test(filename)) continue;
    // Providers can accept a request before the first page or classroom JSON
    // is published. The request fence and any saved artifact still belong to it.
    index.ids.add(id);
    index.paths.add(file.relative);
    if (!filename.endsWith('.ready.json')) continue;
    try {
      const receipt = JSON.parse(await readFile(file.absolute, 'utf8')) as { filename?: unknown };
      if (typeof receipt.filename !== 'string' || !receipt.filename || receipt.filename === '.'
        || receipt.filename === '..' || /[/\\\0]/u.test(receipt.filename)) throw new Error('Invalid media receipt filename');
      index.paths.add(path.posix.join(id, kind, receipt.filename));
    } catch {
      result.failed.push(file.relative);
    }
  }

  // Iterating the set follows references added while reading each classroom.
  // Finish this before testing any directory for orphaned storage.
  for (const id of index.ids) {
    const filename = rootSnapshots.get(id);
    if (!filename) continue;
    try {
      addReferences(JSON.parse(await readFile(path.join(input.rootDir, filename), 'utf8')), index);
    } catch {
      result.failed.push(filename);
    }
  }
  if (result.failed.length) return result;

  const graceProtectedDirectories = new Set<string>();
  const removedDirectories = new Set<string>();
  for (const [classroomId, filename] of rootSnapshots) {
    if (index.ids.has(classroomId)) continue;
    const jsonPath = path.join(input.rootDir, filename);
    const mediaDir = path.join(input.rootDir, classroomId);
    const jsonInfo = await statOrNull(jsonPath);
    if (!jsonInfo?.isFile()) continue;
    const mediaInfo = await statOrNull(mediaDir);
    const mediaFiles = filesByClassroom.get(classroomId) ?? [];
    const newestMtime = mediaFiles.reduce((latest, file) => Math.max(latest, file.mtimeMs), jsonInfo.mtimeMs);
    if (now - newestMtime >= graceMs) {
      try {
        await rm(jsonPath);
        result.deleted.push(filename);
        result.deletedBytes += jsonInfo.size;
        if (mediaInfo?.isDirectory()) {
          await rm(mediaDir, { recursive: true });
          removedDirectories.add(classroomId);
          result.deleted.push(`${classroomId}/`);
          result.deletedBytes += mediaFiles.reduce((sum, file) => sum + file.size, 0);
        }
      } catch {
        result.failed.push(classroomId);
      }
    } else {
      // A generator may create the JSON before its database transaction
      // commits. Preserve the whole fresh directory for the grace period.
      graceProtectedDirectories.add(classroomId);
    }
  }

  for (const file of allFiles) {
    const topDirectory = file.relative.split('/')[0];
    if (file.relative.endsWith('.json') || removedDirectories.has(topDirectory) || graceProtectedDirectories.has(topDirectory)
      || index.paths.has(file.relative) || now - file.mtimeMs < graceMs) continue;
    try {
      await rm(file.absolute);
      result.deleted.push(file.relative);
      result.deletedBytes += file.size;
    } catch {
      result.failed.push(file.relative);
    }
  }
  await removeEmptyDirectories(input.rootDir);

  for (const referencedPath of [...index.paths].sort()) {
    if (!await statOrNull(path.join(input.rootDir, ...referencedPath.split('/')))) {
      result.missingReferences.push(referencedPath);
    }
  }
  return result;
}
