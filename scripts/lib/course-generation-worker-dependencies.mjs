import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, realpath, rm, stat, symlink } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (root, file) => file === root || file.startsWith(root + path.sep);
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');

const privateWorkspaceSegment = /^(?:src|source|tests?|__tests__|node_modules|coverage|classroom-data|\..*)$/;

/** Retain only a workspace package's explicit publish contract. Walking the
 * repository package itself would also ship source, tests and runtime data. */
export async function collectWorkspacePackageRuntimeFiles(directory) {
  const root = await realpath(directory);
  const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(metadata.files) && metadata.files.length > 0,
    `Worker workspace package requires explicit published files: ${metadata.name}`);
  const files = new Set([path.join(root, 'package.json')]), walked = new Set();
  const validate = file => {
    assert.ok(typeof file === 'string' && file.length > 0 && !path.isAbsolute(file)
      && !/[\\*?\[\]{}!]/.test(file)
      && file.split('/').every(segment => segment && !privateWorkspaceSegment.test(segment)),
    `Unsafe worker workspace published path: ${file}`);
    const target = path.resolve(root, file);
    assert.ok(inside(root, target) && target !== root, `Worker published path escapes package: ${file}`);
    return target;
  };
  const visit = async file => {
    const info = await lstat(file), resolved = await realpath(file);
    assert.ok(inside(root, resolved) && resolved !== root, `Worker published asset escapes package: ${file}`);
    validate(relative(root, resolved));
    const resolvedInfo = await stat(resolved);
    if (info.isSymbolicLink() || resolvedInfo.isFile()) files.add(file);
    if (resolvedInfo.isDirectory() && !walked.has(resolved)) {
      walked.add(resolved);
      for (const item of await readdir(resolved)) await visit(path.join(resolved, item));
    }
  };
  for (const file of metadata.files) await visit(validate(file));
  return [...files].sort();
}

/** Trace the executable module, rather than treating it as a Next asset. Full
 * traced packages retain lazy ESM exports/assets; runtime data is never globbed. */
export async function traceCourseGenerationWorkerRuntime(sourceRoot, entry = 'workers/course-generation-worker.mjs') {
  const root = await realpath(sourceRoot), require = createRequire(path.join(root, 'package.json'));
  const { nodeFileTrace } = require('next/dist/compiled/@vercel/nft');
  const trace = await nodeFileTrace([path.join(root, entry)], { base: root, processCwd: root, mixedModules: true,
    analysis: { emitGlobs: false, computeFileReferences: true, evaluatePureExpressions: true },
    ignore: value => {
      const file = path.isAbsolute(value) ? relative(root, value) : value;
      return !(file === entry || file.startsWith('node_modules/') || file.startsWith('packages/'));
    },
  });
  const records = new Map(), walked = new Set();
  const add = async file => {
    const source = path.resolve(root, file);
    assert.ok(inside(root, source), `Worker dependency escapes repository: ${file}`);
    const info = await lstat(source), resolved = await realpath(source);
    assert.ok(inside(root, resolved), `Worker dependency link escapes repository: ${file}`);
    if (info.isSymbolicLink()) records.set(relative(root, source), { path: relative(root, source), target: relative(root, resolved) });
    const resolvedInfo = await stat(resolved);
    if (resolvedInfo.isFile()) {
      const bytes = await readFile(resolved);
      records.set(relative(root, resolved), { path: relative(root, resolved), bytes: bytes.length, sha256: digest(bytes) });
    }
    return { resolved, info: resolvedInfo };
  };
  const walk = async directory => {
    const { resolved, info } = await add(directory);
    if (!info.isDirectory() || walked.has(resolved)) return;
    walked.add(resolved);
    for (const item of await readdir(resolved)) await walk(path.join(resolved, item));
  };
  for (const file of trace.fileList) if (file !== entry) await add(file);
  // Static tracing deliberately avoids unbounded fs globs. A published package
  // may load sibling files lazily, so retain its complete installed contents.
  const packageRoots = [...records.values()].filter(record => (record.path.startsWith('node_modules/') || record.path.startsWith('packages/'))
    && record.path.endsWith('/package.json')).map(record => path.dirname(path.join(root, record.path)));
  const packageQueue = [...packageRoots], packages = new Set();
  const walkPackage = async directory => {
    const { resolved } = await add(directory);
    if (relative(root, resolved).startsWith('packages/')) {
      for (const file of await collectWorkspacePackageRuntimeFiles(resolved)) await add(file);
    } else await walk(directory);
    packageQueue.push(resolved);
  };
  // Dependency declarations cover lazy requires that static tracing cannot
  // evaluate (including PDF/native loaders). Optional absent platforms stay out.
  for (let index = 0; index < packageQueue.length; index++) {
    const directory = await realpath(packageQueue[index]);
    if (packages.has(directory)) continue;
    packages.add(directory); await walkPackage(directory);
    const packageFile = path.join(directory, 'package.json');
    const metadata = JSON.parse(await readFile(packageFile, 'utf8'));
    const packageRequire = createRequire(packageFile);
    const dependencies = { ...metadata.dependencies, ...metadata.optionalDependencies };
    for (const name of Object.keys(dependencies)) {
      if (isBuiltin(name)) continue;
      let found = false;
      for (const search of packageRequire.resolve.paths(name) ?? []) {
        const dependency = path.join(search, name);
        try {
          await stat(path.join(dependency, 'package.json'));
          assert.ok(inside(root, await realpath(dependency)), `Worker package dependency escapes repository: ${name}`);
          await walkPackage(dependency); found = true; break;
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      assert.ok(found || Object.hasOwn(metadata.optionalDependencies ?? {}, name), `Worker dependency is not installed: ${name}`);
    }
  }
  // Sharp's platform selection and Prisma's generated native engine are dynamic.
  for (const directory of ['node_modules/@img', 'node_modules/.prisma/client']) {
    try { await walk(path.join(root, directory)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const clientRequire = createRequire(require.resolve('@prisma/client'));
  await walk(path.dirname(clientRequire.resolve('.prisma/client/default')));
  // The app loader reads these templates/snippets by cwd on its first real job.
  await walk(path.join(root, 'src/lib/openmaic/prompts/templates'));
  await walk(path.join(root, 'src/lib/openmaic/prompts/snippets'));
  // Browser audits and slide measurement read assets via cwd, without a JS
  // import. A standalone worker must work even without Next's route traces.
  for (const [name, directories] of [
    ['three', ['build', 'examples/jsm']], ['monaco-editor', ['min/vs']],
    ['codemirror', ['.']], ['pyodide', ['.']], ['katex', ['dist']],
  ]) {
    const { resolved } = await add(path.join(root, 'node_modules', name));
    for (const directory of directories) await walk(path.join(resolved, directory));
  }
  // Retain just the two measured weights and every format their CSS reads.
  const font = await add(path.join(root, 'node_modules/@fontsource/noto-sans-sc'));
  for (const weight of [400, 700]) {
    const css = await add(path.join(font.resolved, `${weight}.css`));
    const urls = [...(await readFile(css.resolved, 'utf8')).matchAll(/url\(['"]?\.\/(files\/[\w.-]+\.woff2?)['"]?\)/g)];
    assert.ok(urls.length, `Missing slide measurement fonts for weight ${weight}`);
    for (const [, file] of urls) await add(path.join(font.resolved, file));
  }
  return [...records.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export async function verifyCourseGenerationWorkerDependencies(runtimeRoot, records) {
  const root = await realpath(runtimeRoot);
  assert.ok(Array.isArray(records) && records.length > 0, 'Generation worker dependency manifest missing');
  for (const record of records) {
    const file = path.resolve(root, record.path);
    assert.ok(inside(root, file) && file !== root, 'Invalid worker dependency path');
    const resolved = await realpath(file);
    assert.ok(inside(root, resolved), `Generation worker dependency escapes runtime: ${record.path}`);
    if (record.target) {
      assert.ok((await lstat(file)).isSymbolicLink(), `Worker dependency link replaced: ${record.path}`);
      assert.equal(resolved, path.resolve(root, record.target), `Worker dependency link changed: ${record.path}`);
    } else {
      const bytes = await readFile(file);
      assert.equal(bytes.length, record.bytes, `Worker dependency size changed: ${record.path}`);
      assert.equal(digest(bytes), record.sha256, `Worker dependency changed: ${record.path}`);
    }
  }
}

/** Build-only materialization. Existing Next flat directories are merged into
 * their canonical package before installing internal pnpm links. */
export async function materializeCourseGenerationWorkerRuntime(sourceRoot, runtimeRoot, records) {
  const source = await realpath(sourceRoot), root = await realpath(runtimeRoot);
  await verifyCourseGenerationWorkerDependencies(source, records);
  for (const record of records.filter(value => !value.target)) {
    const destination = path.resolve(root, record.path);
    assert.ok(inside(root, destination), 'Invalid worker destination');
    await mkdir(path.dirname(destination), { recursive: true });
    assert.ok(inside(root, await realpath(path.dirname(destination))), 'Worker dependency parent escapes runtime');
    try { const info = await lstat(destination); if (info.isSymbolicLink()) await rm(destination); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await cp(path.join(source, record.path), destination, { force: true });
  }
  for (const record of records.filter(value => value.target).sort((a, b) => a.path.length - b.path.length)) {
    const destination = path.resolve(root, record.path), target = path.resolve(root, record.target);
    assert.ok(inside(root, destination) && inside(root, target), 'Invalid worker dependency link');
    await mkdir(path.dirname(destination), { recursive: true });
    assert.ok(inside(root, await realpath(path.dirname(destination))), 'Worker link parent escapes runtime');
    try {
      const existing = await lstat(destination);
      if (existing.isSymbolicLink()) {
        const resolved = await realpath(destination).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (resolved === target) continue;
        // Removing an owned link never follows its stale/dangling target.
      } else if (existing.isDirectory()) {
        await mkdir(target, { recursive: true });
        await cp(destination, target, { recursive: true, force: false, errorOnExist: false, verbatimSymlinks: true });
      }
      await rm(destination, { recursive: true, force: true });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await symlink(path.relative(path.dirname(destination), target), destination);
  }
  await verifyCourseGenerationWorkerDependencies(root, records);
}
