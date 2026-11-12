import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);

test('migrator COPY layout loads the teacher initializer without borrowing host source', async t => {
  const image = await mkdtemp(path.join(tmpdir(), 'coteach-migrator-test-'));
  t.after(() => rm(image, { recursive: true, force: true }));
  const app = path.join(image, 'app');
  await mkdir(app);
  // The migrator inherits installed dependencies from deps, but only the
  // source/configuration explicitly copied by its own stage is available.
  await symlink(path.join(root, 'node_modules'), path.join(app, 'node_modules'), 'dir');
  const dockerfile = await readFile(path.join(root, 'Dockerfile'), 'utf8');
  const stage = dockerfile.split(/^FROM deps AS migrator\s*$/m)[1]?.split(/^FROM /m)[0];
  assert.ok(stage, 'Dockerfile must retain an explicit migrator stage');
  for (const line of stage.split('\n').filter(line => line.startsWith('COPY '))) {
    const entries = line.trim().split(/\s+/).slice(1);
    assert.ok(entries.every(entry => !entry.startsWith('--')), 'Update the isolated COPY fixture for new Docker flags');
    const destination = entries.pop();
    const target = destination.startsWith('/')
      ? path.join(image, destination.slice(1))
      : path.resolve(app, destination);
    assert.ok(target.startsWith(`${image}${path.sep}`));
    for (const source of entries) {
      const file = destination.endsWith('/') ? path.join(target, path.basename(source)) : target;
      await mkdir(path.dirname(file), { recursive: true });
      await cp(path.join(root, source), file);
    }
  }
  const result = spawnSync(process.execPath, [require.resolve('tsx/cli'), 'scripts/init-teacher.ts'], {
    cwd: app,
    env: { ...process.env, TSX_TSCONFIG_PATH: path.join(app, 'tsconfig.json'),
      DATABASE_URL: 'postgresql://isolated:unused@127.0.0.1:1/not-connected',
      PROVIDER_CONFIG_DATABASE_URL: '', OPENPBL_COURSE_READ_WORKERS: '0',
      OPENPBL_INITIAL_TEACHER_PASSWORD: '' },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Usage: set OPENPBL_INITIAL_TEACHER_PASSWORD/m);
  assert.doesNotMatch(result.stderr, /MODULE_NOT_FOUND|Cannot find module|Can't reach database server/);
});
