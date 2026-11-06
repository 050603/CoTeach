import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { resolveServingCourseWorkerRuntime } from './course-generation-worker-runtime.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'course-worker-pin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const release = path.join(root, '.openpbl-runtime/releases/serving');
  for (const dir of ['.next-build', 'workers', 'public/vendor/maic-importer', 'public/vendor/pdfjs']) await mkdir(path.join(release, dir), { recursive: true });
  await writeFile(path.join(release, '.release-ready'), 'serving\n');
  await writeFile(path.join(release, '.next-build/BUILD_ID'), 'serving\n');
  await writeFile(path.join(release, 'server.js'), '// server');
  await writeFile(path.join(release, 'workers/course-generation-worker.mjs'), '// worker');
  for (const name of ['maic-importer/index.js', 'maic-importer/index.runtime.js', 'pdfjs/pdf.legacy.min.mjs', 'pdfjs/pdf.worker.legacy.min.mjs']) await writeFile(path.join(release, 'public/vendor', name), '// browser');
  return { root, release };
}

test('worker follows the serving Web release and refuses a different explicit pin', async t => {
  const { root, release } = await fixture(t);
  const expected = path.join(release, 'workers/course-generation-worker.mjs');
  assert.equal(await resolveServingCourseWorkerRuntime(root, release), expected);
  assert.equal(await resolveServingCourseWorkerRuntime(root, release, 'serving'), expected);
  await assert.rejects(resolveServingCourseWorkerRuntime(root, release, 'newer'), /pins differ/);
  await assert.rejects(resolveServingCourseWorkerRuntime(root, release, ''), /pins differ/);
});

test('worker refuses source-tree Web processes and old releases without its artifact', async t => {
  const { root, release } = await fixture(t);
  await assert.rejects(resolveServingCourseWorkerRuntime(root, root), /immutable release/);
  await rm(path.join(release, 'workers/course-generation-worker.mjs'));
  await assert.rejects(resolveServingCourseWorkerRuntime(root, release), /ENOENT/);
});
