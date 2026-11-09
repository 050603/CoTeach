/** Run the audio maintenance tool with the same ESM boundary as the worker. */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('tsx'))('esbuild');
const tools = path.join(root, '.openpbl-runtime', 'tools');
await mkdir(tools, { recursive: true });
const temporary = await mkdtemp(path.join(tools, 'course-audio-'));

try {
  const outfile = path.join(temporary, 'update.mjs');
  // Bundling local TS keeps import-only workspace packages in ESM. Do not add
  // --conditions=import globally: older CommonJS dependencies also see it.
  await build({
    absWorkingDir: root, entryPoints: ['scripts/update-course-audio.ts'], outfile,
    bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import { createRequire as __audioCreateRequire } from 'node:module'; const require = __audioCreateRequire(import.meta.url);" },
    logLevel: 'warning',
  });
  const child = spawn(process.execPath, [outfile, ...process.argv.slice(2)], {
    cwd: root, env: process.env, stdio: 'inherit', detached: true,
  });
  const stop = (signal) => {
    try { process.kill(-child.pid, signal); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const interrupt = () => stop('SIGINT');
  const terminate = () => stop('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 143)));
    });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
