// Disposable PostgreSQL acceptance; never reads live database configuration.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const container = `openpbl-worker-acceptance-${randomUUID()}`;
let created = false;
let activeChild;
const interrupt = () => {
  activeChild?.kill('SIGTERM');
  if (created) spawnSync('docker', ['rm', '--force', container], { stdio: 'ignore', timeout: 30_000 });
  process.exit(1);
};
process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
function command(executable, args, options = {}) {
  const result = spawnSync(executable, args, { cwd: root, encoding: 'utf8', timeout: 60_000, ...options });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${executable} failed: ${result.stderr}`);
  return result.stdout.trim();
}
async function run(args, env) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  activeChild = child;
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Acceptance child exited ${code}`))); });
}
try {
  command('docker', ['run', '--detach', '--rm', '--name', container,
    '--label', 'openpbl.verification=course-worker-capacity', '--publish', '127.0.0.1::5432',
    '--tmpfs', '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust',
    '--env', 'POSTGRES_DB=test_worker_acceptance', 'pgvector/pgvector:0.8.6-pg16']);
  created = true;
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'test_worker_acceptance'], { stdio: 'ignore', timeout: 5_000 }).status === 0) { ready = true; break; }
    await delay(500);
  }
  assert.ok(ready, 'Disposable worker PostgreSQL did not become ready');
  const binding = command('docker', ['port', container, '5432/tcp']); assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const url = `postgresql://postgres@${binding}/test_worker_acceptance?schema=public&connection_limit=12`;
  await run(['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], { ...process.env, DATABASE_URL: url });
  const env = { ...process.env, OPENPBL_WORKER_ACCEPTANCE_DATABASE_URL: url };
  delete env.DATABASE_URL; delete env.PROVIDER_CONFIG_DATABASE_URL;
  await run(['node_modules/tsx/dist/cli.mjs', 'scripts/verify-course-worker-capacity.ts'], env);
} finally {
  process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
  if (created) command('docker', ['rm', '--force', container]);
}
