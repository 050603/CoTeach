// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCompactAudioCache } from './compact-audio';
import { compactAudioCacheLocation } from './classroom-media-identity';

let directory: string;
const signal = () => new AbortController().signal;
const wav = new Uint8Array(100);
const mp3 = new Uint8Array([255, 243, 1, 2]);
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'classroom-compact-')); });
afterEach(async () => { vi.useRealTimers(); await rm(directory, { recursive: true, force: true }); });
const input = (identity = 'v1') => ({ filePath: path.join(directory, 'voice.wav'), identity, wav, signal: signal() });

describe('compact classroom playback copies', () => {
  it('loads the source once on a cold miss and skips WAV reads for memory and persisted hits', async () => {
    const encode = vi.fn(async () => mp3);
    const loadWav = vi.fn(async () => wav);
    const lazy = { filePath: input().filePath, identity: 'v1', sourceBytes: wav.byteLength, loadWav, signal: signal() };
    const read = createCompactAudioCache(encode);
    const results = await Promise.all(Array.from({ length: 30 }, () => read(lazy)));
    expect(results.every(bytes => bytes === mp3)).toBe(true);
    expect(loadWav).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(1);
    await read(lazy);
    const restarted = createCompactAudioCache(encode);
    expect(new Uint8Array((await restarted(lazy))!)).toEqual(mp3);
    expect(loadWav).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(await restarted({ ...lazy, identity: 'v2' })).toEqual(mp3);
    expect(loadWav).toHaveBeenCalledTimes(2);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('coalesces 30 first plays, persists the variant and reuses it after a process restart', async () => {
    const encode = vi.fn(async () => mp3);
    const read = createCompactAudioCache(encode);
    const results = await Promise.all(Array.from({ length: 30 }, () => read(input())));
    expect(encode).toHaveBeenCalledTimes(1);
    expect(results.every(bytes => bytes === mp3)).toBe(true);
    expect(await readdir(path.join(directory, '.playback-audio'))).toHaveLength(1);
    const restarted = createCompactAudioCache(encode);
    expect(new Uint8Array((await restarted(input()))!)).toEqual(mp3);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(await read(input('v2'))).toEqual(mp3);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('does not let one leaving student cancel another student encoding the same clip', async () => {
    let finish!: (bytes: Uint8Array) => void;
    const encode = vi.fn((_wav: Uint8Array, _signal: AbortSignal) => new Promise<Uint8Array>(resolve => { finish = resolve; }));
    const read = createCompactAudioCache(encode);
    const leaving = new AbortController();
    const first = read({ ...input(), signal: leaving.signal });
    const second = read(input());
    await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(1));
    leaving.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(encode.mock.calls[0][1].aborted).toBe(false);
    finish(mp3);
    expect(await second).toEqual(mp3);
  });

  it('keeps a shared lazy source read alive after its first student leaves', async () => {
    let finish!: (bytes: Uint8Array) => void;
    const loadWav = vi.fn((_signal: AbortSignal) => new Promise<Uint8Array>(resolve => { finish = resolve; }));
    const read = createCompactAudioCache(async () => mp3);
    const leaving = new AbortController();
    const lazy = { filePath: input().filePath, identity: 'v1', sourceBytes: wav.byteLength, loadWav };
    const first = read({ ...lazy, signal: leaving.signal });
    const second = read({ ...lazy, signal: signal() });
    await vi.waitFor(() => expect(loadWav).toHaveBeenCalledTimes(1));
    leaving.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(loadWav.mock.calls[0][0].aborted).toBe(false);
    finish(wav);
    expect(await second).toEqual(mp3);
  });

  it('cancels abandoned work without poisoning the next play', async () => {
    const encode = vi.fn((_wav: Uint8Array, workSignal: AbortSignal) => new Promise<Uint8Array>((_resolve, reject) => {
      workSignal.addEventListener('abort', () => reject(workSignal.reason), { once: true });
    }));
    const read = createCompactAudioCache(encode);
    const leaving = new AbortController();
    const pending = read({ ...input(), signal: leaving.signal });
    await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(1));
    leaving.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(encode.mock.calls[0][1].aborted).toBe(true);
    encode.mockResolvedValueOnce(mp3);
    expect(await read(input())).toEqual(mp3);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('falls back on encoder failure and retries after a bounded cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const encode = vi.fn().mockRejectedValueOnce(new Error('encoder missing')).mockResolvedValue(mp3);
    const read = createCompactAudioCache(encode);
    expect(await read(input())).toBeUndefined();
    expect(await read(input())).toBeUndefined();
    expect(encode).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 60_001);
    expect(await read(input())).toEqual(mp3);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('rejects larger variants without replacing the source or persisting a bad copy', async () => {
    const encode = vi.fn(async () => new Uint8Array(101));
    const read = createCompactAudioCache(encode);
    expect(await read(input())).toBeUndefined();
    expect(await readdir(directory)).toEqual([]);
  });
});

it('refreshes a hot memory hit on disk without touching its source or repeating work', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const encode = vi.fn(async () => mp3);
  const read = createCompactAudioCache(encode);
  const { filePath, identity } = input();
  await writeFile(filePath, wav);
  const source = await stat(filePath);
  const { target } = compactAudioCacheLocation(filePath, identity);
  await read(input());
  const stale = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  await utimes(target, stale, stale);
  const accessTime = Date.now() + 2 * 60 * 60 * 1000;
  vi.setSystemTime(accessTime);
  expect(await read(input())).toBe(mp3);
  await vi.waitFor(async () => expect((await stat(target)).atimeMs).toBeGreaterThanOrEqual(accessTime - 1));
  expect((await stat(target)).mtimeMs).toBeCloseTo(stale.getTime(), -1);
  expect((await stat(filePath)).ctimeMs).toBe(source.ctimeMs);
  expect(encode).toHaveBeenCalledOnce();
});
