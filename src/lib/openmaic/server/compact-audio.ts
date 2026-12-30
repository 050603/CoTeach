import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createClassroomMediaCache } from './classroom-media-cache';
import { compactAudioCacheLocation } from './classroom-media-identity';

const waiting: Array<() => void> = [];
let active = 0;

async function withEncoder<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (waiting.length >= 64) throw new Error('Playback encoder queue is full');
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); };
    const begin = () => { cleanup(); active++; resolve(); };
    const cancel = () => {
      cleanup();
      const index = waiting.indexOf(begin);
      if (index >= 0) waiting.splice(index, 1);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    if (signal.aborted) return cancel();
    if (active < 2) begin();
    else {
      waiting.push(begin);
      signal.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => {
        cleanup();
        const index = waiting.indexOf(begin);
        if (index >= 0) waiting.splice(index, 1);
        reject(new Error('Playback encoder queue wait exceeded'));
      }, 5_000);
    }
  });
  try { signal.throwIfAborted(); return await work(); }
  finally { active--; waiting.shift()?.(); }
}

/** Independent subprocess keeps native encoding off the HTTP event loop. */
export function encodeCompactAudio(wav: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
  return withEncoder(signal, () => new Promise((resolve, reject) => {
    const child = spawn(process.env.OPENPBL_AUDIO_PYTHON || 'python3',
      [path.join(process.cwd(), 'scripts', 'encode-classroom-audio.py')],
      { stdio: ['pipe', 'pipe', 'pipe'], signal });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let processError: Error | undefined;
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 16 * 1024 * 1024) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    // Drain stderr without retaining source text or paths in response payloads.
    child.stderr.resume();
    child.stdin.on('error', () => { /* Child error/exit owns settlement. */ });
    // Keep the encoder slot until its pipes/process have closed, including an
    // abort, so replacing a cancelled request cannot exceed the process bound.
    child.once('error', error => { processError = error; });
    child.once('close', code => {
      clearTimeout(timer);
      if (processError) reject(processError);
      else if (code !== 0 || !bytes || bytes > 16 * 1024 * 1024) reject(new Error('Compact classroom audio encoder unavailable'));
      else resolve(Buffer.concat(chunks));
    });
    child.stdin.end(wav);
  }));
}

/** Call only after current source authorization. Identity includes inode, size,
 * nanosecond mtime/ctime; a replacement source never reuses an older variant.
 * All students share one encoding, but their cancellation remains independent.
 */
type CompactAudioInput = {
  filePath: string; identity: string; signal: AbortSignal;
} & ({ wav: Uint8Array; sourceBytes?: never; loadWav?: never }
  | { wav?: never; sourceBytes: number; loadWav: (signal: AbortSignal) => Promise<Uint8Array> });

export function createCompactAudioCache(encode = encodeCompactAudio) {
  const bodies = createClassroomMediaCache({ maxBytes: 32 * 1024 * 1024, maxEntries: 256 });
  const failures = new Map<string, number>();
  const lastAccess = new Map<string, number>();
  // Memory hits do not update filesystem atime. Record at most one access
  // per hour per hot variant, off the response path and only on the copy.
  function recordAccess(target: string) {
    const now = Date.now();
    const interval = 60 * 60 * 1000;
    if (now - (lastAccess.get(target) ?? 0) < interval) return;
    lastAccess.delete(target);
    lastAccess.set(target, now);
    if (lastAccess.size > 512) lastAccess.delete(lastAccess.keys().next().value!);
    void fs.lstat(target).then(async stat => {
      if (stat.isFile() && now - stat.atimeMs >= interval) {
        await fs.lutimes(target, new Date(now), stat.mtime);
      }
    }).catch(() => { /* Eviction or read-only media must not interrupt playback. */ });
  }
  return async function read(input: CompactAudioInput): Promise<Uint8Array | undefined> {
    const { key, directory, target } = compactAudioCacheLocation(input.filePath, input.identity);
    const sourceBytes = input.wav !== undefined ? input.wav.byteLength : input.sourceBytes;
    if ((failures.get(key) ?? 0) > Date.now()) return undefined;
    try {
      const playback = await bodies.read(key, async signal => {
        try {
          const existing = await fs.readFile(target, { signal });
          if (existing.length && existing.length < sourceBytes) return existing;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        // Existing playback copies need only current source metadata. Load the
        // much larger WAV lazily, once per shared encoding, on a real miss.
        const wav = input.wav ?? await input.loadWav(signal);
        const bytes = await encode(wav, signal);
        signal.throwIfAborted();
        if (bytes.length >= wav.length) throw new Error('Compact audio is not smaller than its source');
        await fs.mkdir(directory, { recursive: true });
        const temporary = `${target}.${randomUUID()}.tmp`;
        try {
          await fs.writeFile(temporary, bytes, { signal, flag: 'wx' });
          await fs.rename(temporary, target);
        } finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
        return bytes;
      }, input.signal);
      recordAccess(target);
      return playback;
    } catch (error) {
      if (input.signal.aborted) throw error;
      failures.set(key, Date.now() + 60_000);
      while (failures.size > 256) failures.delete(failures.keys().next().value!);
      // Original WAV remains playable if an optional encoder is unavailable.
      return undefined;
    }
  };
}

export const readCompactAudio = createCompactAudioCache();
