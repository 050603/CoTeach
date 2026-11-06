import assert from 'node:assert/strict';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolvePreparedRuntimeBuild } from './production-runtime-release.mjs';

/** Follow the serving web release, including a pin in its systemd drop-in.
 * A concurrent pnpm build must never make only the worker switch versions. */
export async function resolveServingCourseWorkerRuntime(projectRoot, webCwd, configuredPin) {
  const root = await realpath(projectRoot);
  const current = await realpath(webCwd);
  const releases = path.join(root, '.openpbl-runtime/releases');
  assert.equal(path.dirname(current), releases, 'Web process is not serving a prepared immutable release');
  const buildId = path.basename(current);
  if (configuredPin !== undefined) assert.equal(configuredPin, buildId, 'Worker and serving Web runtime pins differ');
  const server = await resolvePreparedRuntimeBuild(root, buildId);
  const worker = path.join(path.dirname(server), 'workers/course-generation-worker.mjs');
  assert.equal(await realpath(worker), worker, 'Course generation worker escapes serving release');
  assert.ok((await stat(worker)).isFile(), 'Serving Web build has no independent generation worker');
  return worker;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    assert.match(process.argv[3] ?? '', /^[1-9][0-9]*$/, 'Expected serving Web MainPID');
    console.log(await resolveServingCourseWorkerRuntime(process.argv[2], `/proc/${process.argv[3]}/cwd`, process.env.OPENPBL_RUNTIME_BUILD_ID));
  } catch (error) { console.error(`Cannot select course worker runtime: ${error.message}`); process.exitCode = 1; }
}
