import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyCourseGenerationWorkerRuntime } from './lib/course-generation-worker-artifact.mjs';
import { materializeCourseGenerationWorkerRuntime, traceCourseGenerationWorkerRuntime } from './lib/course-generation-worker-dependencies.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('tsx'))('esbuild');
await mkdir(path.join(root, 'workers'), { recursive: true });
const outfile = path.join(root, 'workers/course-generation-worker.mjs');
const result = await build({ absWorkingDir: root, entryPoints: ['src/lib/course-generation/worker-entry.ts'], outfile,
  bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', metafile: true,
  banner: { js: "import { createRequire as __workerCreateRequire } from 'node:module'; const require = __workerCreateRequire(import.meta.url);" },
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning', sourcemap: false,
  plugins: [{ name: 'server-only-node-runtime', setup(builder) {
    builder.onResolve({ filter: /^server-only$/ }, () => ({ path: require.resolve('next/dist/compiled/server-only/empty.js') }));
    // Only this small parser is needed by the HTML contract checker. Bundle it
    // explicitly instead of tracing the entire Next runtime into the worker.
    builder.onResolve({ filter: /^next\/dist\/compiled\/acorn\/acorn\.js$/ }, () => ({ path: require.resolve('next/dist/compiled/acorn/acorn.js') }));
  } }],
});
for (const input of Object.keys(result.metafile.inputs)) {
  assert.ok(!/(?:^|\/)src\/app\/.*\/route\.[cm]?[jt]sx?$|(?:^|\/)src\/instrumentation(?:-node)?\.[cm]?[jt]s$/.test(input), `Generation worker must not bundle HTTP/instrumentation: ${input}`);
}
const bytes = await readFile(outfile);
const manifest = { protocol: 1, file: 'course-generation-worker.mjs', target: 'node22', bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  externalImports: [...new Set(Object.values(result.metafile.outputs).flatMap(output => output.imports.filter(value => value.external).map(value => value.path)))].sort(),
  runtimeFiles: await traceCourseGenerationWorkerRuntime(root) };
await writeFile(path.join(root, 'workers/course-generation-worker-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
await verifyCourseGenerationWorkerRuntime(root);
const isolated = await mkdtemp(path.join(tmpdir(), 'openpbl-generation-worker-build-'));
try {
  await materializeCourseGenerationWorkerRuntime(root, isolated, manifest.runtimeFiles);
  await mkdir(path.join(isolated, 'workers'), { recursive: true });
  for (const file of ['course-generation-worker.mjs', 'course-generation-worker-manifest.json']) {
    await cp(path.join(root, 'workers', file), path.join(isolated, 'workers', file));
  }
  await verifyCourseGenerationWorkerRuntime(isolated, manifest);
} finally { await rm(isolated, { recursive: true, force: true }); }
console.log(`Course generation worker artifact verified: ${manifest.bytes} bytes (${manifest.sha256})`);
