import { lstat, readFile, readdir, realpath, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';

export const CLASSROOM_ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

// The budget is soft: recent writes and durable references always override it.
const DEFAULT_PLAYBACK_BYTES = 512 * 1024 * 1024;
const PLAYBACK_RETENTION_MS = 30 * CLASSROOM_ORPHAN_GRACE_MS;
const PLAYBACK_COPY = /^[a-zA-Z0-9_-]+\/(?:audio|media)\/\.playback-audio\/[a-f0-9]{64}\.mp3$/u;
const ORIGINAL_MEDIA = /^[a-zA-Z0-9_-]+\/(?:audio|media)\/[^./][^/]*\.(?:aac|flac|jpe?g|m4a|mp3|mp4|ogg|opus|png|wav|webm|webp)$/iu;

function mediaCounts() {
  return { files: 0, bytes: 0, candidates: 0, candidateBytes: 0, deleted: 0, deletedBytes: 0 };
}

export type ClassroomCleanupResult = {
  playback: ReturnType<typeof mediaCounts>;
  originalMedia: ReturnType<typeof mediaCounts>;
  deleted: string[];
  deletedBytes: number;
  failed: string[];
  missingReferences: string[];
};

export type CleanupCandidate = {
  relative: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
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

async function listRegularFiles(rootDir: string, currentDir = rootDir): Promise<Array<CleanupCandidate & { absolute: string; atimeMs: number }>> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const files: Array<CleanupCandidate & { absolute: string; atimeMs: number }> = [];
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
    files.push({ absolute, relative: path.relative(rootDir, absolute).split(path.sep).join('/'), size: info.size, atimeMs: info.atimeMs, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino });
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
  playbackBudgetBytes?: number;
  review?: (files: CleanupCandidate[], missing: string[]) => Promise<boolean>;
}): Promise<ClassroomCleanupResult> {
  const result: ClassroomCleanupResult = {
    deleted: [], deletedBytes: 0, failed: [], missingReferences: [],
    playback: mediaCounts(), originalMedia: mediaCounts(),
  };
  const mediaGroup = (name: string) => PLAYBACK_COPY.test(name)
    ? result.playback : ORIGINAL_MEDIA.test(name) ? result.originalMedia : undefined;
  const budget = input.playbackBudgetBytes ?? DEFAULT_PLAYBACK_BYTES;
  if (!Number.isSafeInteger(budget) || budget < 0) throw new Error('Invalid playback cache budget');
  const now = input.now ?? Date.now();
  const graceMs = input.graceMs ?? CLASSROOM_ORPHAN_GRACE_MS;
  if (!(await lstat(input.rootDir)).isDirectory()) throw new Error('Invalid classroom storage root');
  const physicalRoot = await realpath(input.rootDir);
  const entries = await readdir(input.rootDir, { withFileTypes: true });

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
    const group = mediaGroup(file.relative);
    if (group) { group.files++; group.bytes += file.size; }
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

  // Compute the full candidate list before any deletion. An unreferenced
  // directory can receive fresh work between scans, so never recursively rm it.
  const orphaned = new Set<string>();
  const protectedIds = new Set<string>();
  for (const [id, filename] of rootSnapshots) {
    if (index.ids.has(id)) continue;
    const snapshot = await statOrNull(path.join(input.rootDir, filename));
    if (!snapshot?.isFile() || now - snapshot.mtimeMs < graceMs ||
      filesByClassroom.get(id)?.some(file => now - file.mtimeMs < graceMs)) {
      protectedIds.add(id);
    } else {
      orphaned.add(id);
    }
  }

  const present = new Set(allFiles.map(file => file.relative));
  result.missingReferences = [...index.paths].filter(name => !present.has(name)).sort();
  const eligible = allFiles.filter(file => {
    const [top] = file.relative.split('/');
    if (now - file.mtimeMs < graceMs || protectedIds.has(top) || index.paths.has(file.relative)) return false;
    const snapshot = CLASSROOM_JSON.exec(file.relative);
    return snapshot ? orphaned.has(snapshot[1]) : orphaned.has(top) || !file.relative.endsWith('.json');
  });
  // Reserve space for protected variants first, then keep the hottest copies.
  // Do not count a variant as evidence that its source still exists.
  const copies = eligible.filter(file => PLAYBACK_COPY.test(file.relative));
  let remaining = budget - (result.playback.bytes - copies.reduce((sum, file) => sum + file.size, 0));
  const retained = new Set<string>();
  copies.sort((a, b) => b.atimeMs - a.atimeMs || a.relative.localeCompare(b.relative));
  for (const file of copies) {
    if (now - file.atimeMs > PLAYBACK_RETENTION_MS || file.size > remaining) continue;
    retained.add(file.relative);
    remaining -= file.size;
  }
  const candidates = eligible.filter(file => !retained.has(file.relative));
  for (const file of candidates) {
    const group = mediaGroup(file.relative);
    if (group) { group.candidates++; group.candidateBytes += file.size; }
  }
  if (input.review) {
    const plan = candidates.map(({ relative, size, mtimeMs, ctimeMs, ino }) => ({ relative, size, mtimeMs, ctimeMs, ino }));
    if (!await input.review(plan, result.missingReferences)) return result;
  }
  // Remove a snapshot last. A new or replaced file is never part of this plan.
  candidates.sort((a, b) => Number(CLASSROOM_JSON.test(a.relative)) - Number(CLASSROOM_JSON.test(b.relative)));
  for (const file of candidates) {
    try {
      const current = await statOrNull(file.absolute);
      if (!current) continue;
      // A playback read since the plan was checked makes this eviction stale.
      if (PLAYBACK_COPY.test(file.relative) && current.atimeMs !== file.atimeMs) continue;
      if (!current.isFile() || await realpath(file.absolute) !== path.join(physicalRoot, file.relative) ||
        current.ino !== file.ino || current.ctimeMs !== file.ctimeMs ||
        current.size !== file.size || current.mtimeMs !== file.mtimeMs) {
        result.failed.push(file.relative);
        continue;
      }
      await rm(file.absolute);
      result.deleted.push(file.relative);
      result.deletedBytes += file.size;
      const group = mediaGroup(file.relative);
      if (group) { group.deleted++; group.deletedBytes += file.size; }
    } catch {
      result.failed.push(file.relative);
    }
  }
  await removeEmptyDirectories(input.rootDir);
  for (const id of orphaned) {
    if (filesByClassroom.has(id) && !await statOrNull(path.join(input.rootDir, id))) result.deleted.push(`${id}/`);
  }
  return result;
}
