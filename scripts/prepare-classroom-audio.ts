/** Reusable, local-only prewarm. Originals and classroom JSON are never changed. */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizePlayableWav } from '../src/lib/openmaic/audio/wav-container';
import { readCompactAudio } from '../src/lib/openmaic/server/compact-audio';

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--root') throw new Error('Usage: pnpm exec tsx scripts/prepare-classroom-audio.ts --root <classroom-directory>');
  const root = path.resolve(args[1]);
  if (!(await stat(root)).isDirectory()) throw new Error('Classroom root must be a directory');
  const files: string[] = [];
  async function collect(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) await collect(target);
      else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.wav') files.push(target);
    }
  }
  await collect(root);
  const summary = { found: files.length, compact: 0, fallback: 0, originalBytes: 0, playbackBytes: 0 };
  const pending = [...files];
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (pending.length) {
      const filePath = pending.pop()!;
      try {
        const source = await stat(filePath, { bigint: true });
        if (source.size > BigInt(64 * 1024 * 1024)) throw new Error('Source exceeds encoder bounds');
        const identity = [source.dev, source.ino, source.size, source.mtimeNs, source.ctimeNs].join(':');
        const wav = normalizePlayableWav(await readFile(filePath));
        const compact = await readCompactAudio({ filePath, identity, wav, signal: AbortSignal.timeout(25_000) });
        const after = await stat(filePath, { bigint: true });
        if ([after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].join(':') !== identity) throw new Error('Source changed while preparing playback');
        summary.originalBytes += wav.byteLength;
        summary.playbackBytes += compact?.byteLength ?? wav.byteLength;
        if (compact) summary.compact++;
        else summary.fallback++;
      } catch {
        summary.fallback++;
        console.error(`Playback copy unavailable: ${path.relative(root, filePath)}`);
      }
    }
  }));
  console.log(JSON.stringify(summary));
  if (summary.fallback) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
