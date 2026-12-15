// Isolated PostgreSQL acceptance for the production recovery/storage modules.
// No live environment, database URL, provider configuration or credential is loaded.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { workerCheckpointBarriers } from './lib/course-worker-checkpoint-barriers.mjs';

const resourceRepair = process.argv.includes('--resource-repair');
const workerCrash = process.argv.includes('--worker-crash');
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('tsx'))('esbuild');
const container = `openpbl-recovery-acceptance-${randomUUID()}`;
await mkdir(path.join(root, '.cache/course-recovery-acceptance'), { recursive: true });
const temporary = await mkdtemp(path.join(root, '.cache/course-recovery-acceptance/run-'));
let created = false;
let redisCreated = false;
const redisContainer = container + '-redis';
let activeChild;
const environment = { PATH: process.env.PATH, LANG: 'C.UTF-8', NODE_ENV: 'test',
  OPENPBL_PROCESS_ROLE: 'web', COURSE_GENERATION_BACKGROUND_ENABLED: 'false' };
function command(executable, args, options = {}) {
  const result = spawnSync(executable, args, { cwd: temporary, env: environment, encoding: 'utf8', timeout: 60_000, ...options });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${executable} failed: ${result.stderr}`);
  return result.stdout.trim();
}
async function run(args, env) {
  const child = spawn(process.execPath, args, { cwd: temporary, env, stdio: 'inherit' });
  activeChild = child;
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Recovery acceptance child exited ${code}`)));
  });
  activeChild = undefined;
}
const interrupt = () => {
  activeChild?.kill('SIGTERM');
  if (created) spawnSync('docker', ['rm', '--force', container], { env: environment, stdio: 'ignore', timeout: 30_000 });
  if (redisCreated) spawnSync('docker', ['rm', '--force', redisContainer], { env: environment, stdio: 'ignore', timeout: 30_000 });
  process.exit(1);
};
process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
try {
  command('docker', ['run', '--detach', '--rm', '--name', container,
    '--label', 'openpbl.verification=course-recovery', '--publish', '127.0.0.1::5432',
    '--tmpfs', '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust',
    '--env', 'POSTGRES_DB=test_course_recovery', 'pgvector/pgvector:0.8.6-pg16']);
  created = true;
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'test_course_recovery'],
      { env: environment, stdio: 'ignore', timeout: 5_000 }).status === 0) { ready = true; break; }
    await delay(500);
  }
  assert.ok(ready, 'Disposable recovery PostgreSQL did not become ready');
  const binding = command('docker', ['port', container, '5432/tcp']);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const url = `postgresql://postgres@${binding}/test_course_recovery?schema=public&connection_limit=12`;
  let redisUrl;
  if (workerCrash) {
    command('docker', ['run', '--detach', '--rm', '--name', redisContainer,
      '--label', 'openpbl.verification=course-recovery', '--publish', '127.0.0.1::6379', 'redis:7.4.5-alpine']);
    redisCreated = true;
    const binding = command('docker', ['port', redisContainer, '6379/tcp']);
    assert.match(binding, /^127\.0\.0\.1:\d+$/);
    redisUrl = `redis://${binding}`;
  }
  // Prisma's CLI normally looks for .env beside the schema. Copy only public
  // schema/migrations to the isolated cwd so it cannot read checkout secrets.
  await mkdir(path.join(temporary, 'prisma'));
  await cp(path.join(root, 'prisma/schema.prisma'), path.join(temporary, 'prisma/schema.prisma'));
  await cp(path.join(root, 'prisma/migrations'), path.join(temporary, 'prisma/migrations'), { recursive: true });
  await run([path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(temporary, 'prisma/schema.prisma')],
    { ...environment, DATABASE_URL: url });
  const artifact = path.join(temporary, 'verify.mjs');
  const buildOptions = { absWorkingDir: root,
    bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
    banner: { js: "import { createRequire as __acceptanceCreateRequire } from 'node:module'; const require = __acceptanceCreateRequire(import.meta.url);" },
    plugins: [{ name: 'isolated-server-only', setup(builder) {
      builder.onResolve({ filter: /^server-only$/ }, () => ({ path: require.resolve('next/dist/compiled/server-only/empty.js') }));
    } }],
  };
  await build({ ...buildOptions, entryPoints: [workerCrash ? 'scripts/verify-course-worker-crashes.ts'
    : resourceRepair ? 'scripts/verify-course-resource-repair.ts' : 'scripts/verify-course-recovery.ts'], outfile: artifact });
  const env = { ...environment, OPENPBL_RECOVERY_ACCEPTANCE_DATABASE_URL: url,
    OPENPBL_RECOVERY_ACCEPTANCE_STATE_FILE: path.join(temporary, 'receipt.json') };
  if (resourceRepair) { env.OPENPBL_WORKER_ACCEPTANCE_DATABASE_URL = url; env.CLASSROOM_DATA_DIR = path.join(temporary, 'classrooms'); }
  if (workerCrash) {
    env.REDIS_URL = redisUrl;
    env.CLASSROOM_DATA_DIR = path.join(temporary, 'classrooms');
    env.OPENPBL_CRASH_WORKER_FILE = path.join(temporary, 'actual-worker.mjs');
    await build({ ...buildOptions, entryPoints: ['src/lib/course-generation/worker-entry.ts'], outfile: env.OPENPBL_CRASH_WORKER_FILE,
      banner: { js: buildOptions.banner.js + " process.once('disconnect', () => process.exit(1));" },
      plugins: [...buildOptions.plugins, workerCheckpointBarriers(root)] });
    await mkdir(path.join(temporary, 'src/lib/openmaic/prompts'), { recursive: true });
    await cp(path.join(root, 'src/lib/openmaic/prompts'), path.join(temporary, 'src/lib/openmaic/prompts'), { recursive: true });
  }
  await run([artifact, 'exercise'], env);
  // A genuinely new process must recover solely from PostgreSQL receipts.
  if (!resourceRepair && !workerCrash) await run([artifact, 'restart'], env);
} finally {
  process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
  if (created) command('docker', ['rm', '--force', container]);
  if (redisCreated) command('docker', ['rm', '--force', redisContainer]);
  await rm(temporary, { recursive: true, force: true });
}
