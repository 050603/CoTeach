import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { verifyCourseGenerationWorkerDependencies } from './course-generation-worker-dependencies.mjs';

/** Run the copied immutable artifact itself, with no source loader or DB URL.
 * Its dependency imports must resolve from that release's node_modules. */
export async function verifyCourseGenerationWorkerRuntime(runtimeRoot, expectedManifest) {
  const root = await realpath(runtimeRoot);
  const file = path.join(root, 'workers/course-generation-worker.mjs');
  assert.equal(await realpath(file), file, 'Course generation worker escapes runtime');
  const manifestFile = path.join(root, 'workers/course-generation-worker-manifest.json');
  assert.equal(await realpath(manifestFile), manifestFile, 'Course generation worker manifest escapes runtime');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  const bytes = await readFile(file);
  assert.equal(manifest.protocol, 1); assert.equal(manifest.target, 'node22');
  assert.equal(manifest.file, path.basename(file)); assert.equal(manifest.bytes, bytes.length);
  assert.equal(manifest.sha256, createHash('sha256').update(bytes).digest('hex'));
  if (expectedManifest) assert.deepEqual(manifest, expectedManifest, 'Generation worker differs from pinned build');
  if (manifest.runtimeFiles) await verifyCourseGenerationWorkerDependencies(root, manifest.runtimeFiles);
  const proof = spawnSync(process.execPath, [file, '--self-check'], {
    cwd: root, env: { NODE_ENV: 'production', TZ: 'UTC', NODE_PATH: '', DATABASE_URL: '', PROVIDER_CONFIG_DATABASE_URL: '' },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(proof.error, undefined, `Generation worker self-check failed: ${proof.error?.message}`);
  assert.equal(proof.status, 0, `Generation worker cannot boot from immutable runtime: ${proof.stderr}`);
  assert.equal(JSON.parse(proof.stdout.trim().split('\n').at(-1)).role, 'course-generation-worker');
  return manifest;
}
