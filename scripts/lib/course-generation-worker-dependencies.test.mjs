import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectWorkspacePackageRuntimeFiles, materializeCourseGenerationWorkerRuntime, verifyCourseGenerationWorkerDependencies } from './course-generation-worker-dependencies.mjs';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'openpbl-generation-closure-'));
  const source = path.join(root, 'source'), runtime = path.join(root, 'runtime');
  const packageRoot = 'node_modules/.pnpm/demo@1/node_modules/demo';
  const files = { [`${packageRoot}/package.json`]: JSON.stringify({ name: 'demo', type: 'module', exports: './dist/main.mjs' }),
    [`${packageRoot}/dist/main.mjs`]: "import {readFileSync} from 'node:fs'; export const asset=readFileSync(new URL('./lazy.txt',import.meta.url),'utf8')",
    [`${packageRoot}/dist/lazy.txt`]: 'real lazy asset' };
  const records = [];
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(source, file)), { recursive: true }); await writeFile(path.join(source, file), text);
    records.push({ path: file, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
  }
  await symlink('.pnpm/demo@1/node_modules/demo', path.join(source, 'node_modules/demo'));
  records.push({ path: 'node_modules/demo', target: packageRoot });
  await mkdir(path.join(runtime, 'node_modules/demo/dist'), { recursive: true });
  await writeFile(path.join(runtime, 'node_modules/demo/dist/font.woff2'), 'next traced asset');
  return { root, source, runtime, records, packageRoot };
}

test('materializes ESM metadata, lazy assets and internal links while preserving Next assets', async () => {
  const f = await fixture();
  try {
    await materializeCourseGenerationWorkerRuntime(f.source, f.runtime, f.records);
    await verifyCourseGenerationWorkerDependencies(f.runtime, f.records);
    assert.equal(await realpath(path.join(f.runtime, 'node_modules/demo')), path.join(f.runtime, f.packageRoot));
    assert.equal(await readFile(path.join(f.runtime, 'node_modules/demo/dist/font.woff2'), 'utf8'), 'next traced asset');
    await writeFile(path.join(f.runtime, 'worker.mjs'), "import {asset} from 'demo'; console.log(asset)");
    assert.equal(execFileSync(process.execPath, [path.join(f.runtime, 'worker.mjs')], { cwd: f.runtime, env: { NODE_PATH: '' }, encoding: 'utf8' }).trim(), 'real lazy asset');
    // Repeated finalization is safe and still validates the exact pinned files.
    await materializeCourseGenerationWorkerRuntime(f.source, f.runtime, f.records);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('rejects a missing package export or changed lazy dependency', async () => {
  const f = await fixture();
  try {
    await materializeCourseGenerationWorkerRuntime(f.source, f.runtime, f.records);
    await rm(path.join(f.runtime, f.packageRoot, 'package.json'));
    await assert.rejects(verifyCourseGenerationWorkerDependencies(f.runtime, f.records), /ENOENT/);
    await materializeCourseGenerationWorkerRuntime(f.source, f.runtime, f.records);
    await writeFile(path.join(f.runtime, f.packageRoot, 'dist/lazy.txt'), 'altered');
    await assert.rejects(verifyCourseGenerationWorkerDependencies(f.runtime, f.records), /changed/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('repairs a stale dangling Next package link without following its target', async () => {
  const f = await fixture();
  try {
    await rm(path.join(f.runtime, 'node_modules/demo'), { recursive: true });
    await symlink('.pnpm/old-missing-version/node_modules/demo', path.join(f.runtime, 'node_modules/demo'));
    await materializeCourseGenerationWorkerRuntime(f.source, f.runtime, f.records);
    await verifyCourseGenerationWorkerDependencies(f.runtime, f.records);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('refuses source or release dependency links escaping the owned runtime', async () => {
  const f = await fixture();
  try {
    await rm(path.join(f.source, 'node_modules/demo')); await symlink(f.runtime, path.join(f.source, 'node_modules/demo'));
    await assert.rejects(materializeCourseGenerationWorkerRuntime(f.source, f.runtime, f.records), /escapes runtime/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('includes explicitly published workspace templates and snippets without source, tests or runtime data', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'openpbl-workspace-published-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'published', files: ['dist', 'templates', 'snippets', 'prompts-pbl', 'LICENSE'] }));
  const files = ['dist/index.js', 'templates/slide-content/system.md', 'snippets/output.md', 'prompts-pbl/start.md',
    'LICENSE', 'src/private.ts', 'test/example.test.ts', '.openpbl-runtime/response.json'];
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), file);
  }
  assert.deepEqual((await collectWorkspacePackageRuntimeFiles(root)).map(file => path.relative(root, file)),
    ['LICENSE', 'dist/index.js', 'package.json', 'prompts-pbl/start.md', 'snippets/output.md', 'templates/slide-content/system.md']);
});

test('rejects broad, private, missing and escaping workspace publish assets', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'openpbl-workspace-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const files of [undefined, [], ['.'], ['../outside'], ['/tmp/outside'], ['**/*'], ['src'], ['test'], ['.env']]) {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'unsafe', files }));
    await assert.rejects(collectWorkspacePackageRuntimeFiles(root), /explicit published files|Unsafe|escapes/);
  }
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'missing', files: ['templates'] }));
  await assert.rejects(collectWorkspacePackageRuntimeFiles(root), /ENOENT/);
  await symlink(tmpdir(), path.join(root, 'templates'));
  await assert.rejects(collectWorkspacePackageRuntimeFiles(root), /escapes package/);
});

test('an isolated real worker rejects missing package prompts despite intact app prompts', { timeout: 240_000 }, async t => {
  const source = fileURLToPath(new URL('../../', import.meta.url));
  // Build the actual entry/closure, rather than a second implementation of its
  // self-check. This runs only local stub generation and never loads credentials.
  execFileSync(process.execPath, [path.join(source, 'scripts/build-course-generation-worker.mjs')], {
    cwd: source, env: { ...process.env, DATABASE_URL: '', PROVIDER_CONFIG_DATABASE_URL: '' },
    timeout: 180_000, maxBuffer: 4 * 1024 * 1024,
  });
  const root = await mkdtemp(path.join(tmpdir(), 'openpbl-worker-prompt-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile(path.join(source, 'workers/course-generation-worker-manifest.json'), 'utf8'));
  assert.ok(manifest.runtimeFiles.some(file => file.path === 'packages/@openmaic/generation/templates/slide-content/system.md'));
  assert.ok(manifest.runtimeFiles.some(file => file.path === 'packages/@openmaic/generation/snippets/json-output-rules.md'));
  assert.ok(!manifest.runtimeFiles.some(file => /^packages\/[^/]+\/[^/]+\/(?:src|test|tests|\.openpbl-runtime)\//.test(file.path)));
  await materializeCourseGenerationWorkerRuntime(source, root, manifest.runtimeFiles);
  for (const weight of [400, 700]) {
    const fonts = path.join(root, 'node_modules/@fontsource/noto-sans-sc');
    const css = await readFile(path.join(fonts, `${weight}.css`), 'utf8');
    const files = [...css.matchAll(/url\(['"]?([^)'"\s]+)['"]?\)/g)];
    assert.ok(files.length);
    for (const [, file] of files) assert.ok((await readFile(path.join(fonts, file))).length);
  }
  for (const file of ['katex/dist/katex.min.css', 'three/build/three.module.js', 'three/examples/jsm/controls/OrbitControls.js',
    'monaco-editor/min/vs/loader.js', 'codemirror/lib/codemirror.js', 'pyodide/pyodide.js']) {
    assert.ok((await readFile(path.join(root, 'node_modules', file))).length, file);
  }
  await mkdir(path.join(root, 'workers'), { recursive: true });
  await cp(path.join(source, 'workers/course-generation-worker.mjs'), path.join(root, 'workers/course-generation-worker.mjs'));
  const check = () => spawnSync(process.execPath, [path.join(root, 'workers/course-generation-worker.mjs'), '--self-check'], {
    cwd: root, env: { NODE_ENV: 'production', NODE_PATH: '', DATABASE_URL: '', PROVIDER_CONFIG_DATABASE_URL: '' },
    timeout: 30_000, encoding: 'utf8',
  });
  const success = check();
  assert.equal(success.error, undefined);
  assert.equal(success.status, 0, success.stderr);
  const proof = JSON.parse(success.stdout.trim().split('\n').at(-1));
  assert.equal(proof.packagePrompts, 3);
  assert.equal(proof.packageSlide, true);
  for (const directory of ['templates', 'snippets']) {
    const asset = path.join(root, 'packages/@openmaic/generation', directory);
    await rename(asset, asset + '-withheld');
    try {
      const failure = check();
      assert.equal(failure.error, undefined);
      assert.equal(failure.status, 1, `Worker incorrectly passed without packaged ${directory}`);
      assert.match(failure.stderr, /Generation worker packaged prompt asset missing/);
    } finally { await rename(asset + '-withheld', asset); }
  }
});
