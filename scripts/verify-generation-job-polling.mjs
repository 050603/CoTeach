// Standalone disposable PostgreSQL validation; never reads deployment credentials.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { createClient } from 'redis';
const root = process.cwd();
const marker = `openpbl-research-check-${randomUUID()}`;
const temporary = await mkdtemp(path.join(tmpdir(), 'openpbl-job-polling-'));
const sharedQuota = process.argv.includes('--shared-quota');
const redisContainer = `${marker}-redis`;
function command(bin, args, options = {}) { const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 180000, ...options }); assert.equal(r.status, 0, `${r.error ?? ''}\n${r.stderr}\n${r.stdout}`); return r.stdout.trim(); }
let db;
try {
  command('docker', ['run', '--detach', '--rm', '--name', marker, '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'pgvector/pgvector:0.8.6-pg16']);
  for (let i = 0; i < 60; i++) { if (spawnSync('docker', ['exec', marker, 'pg_isready', '-U', 'postgres']).status === 0) break; await new Promise(resolve => setTimeout(resolve, 500)); }
  const binding = command('docker', ['port', marker, '5432/tcp']); assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const url = `postgresql://postgres@${binding}/postgres?schema=public&connection_limit=12&pool_timeout=30`;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, NODE_ENV: 'test',
    DATABASE_URL: url, PROVIDER_CONFIG_DATABASE_URL: url, OPENPBL_VERIFICATION_MARKER: marker, NODE_OPTIONS: '--conditions=import' };
  command('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { env });
  db = new PrismaClient({ datasourceUrl: url });
  await db.$executeRaw`CREATE TABLE "_OpenpblVerification" (marker text PRIMARY KEY)`;
  await db.$executeRaw`INSERT INTO "_OpenpblVerification" VALUES (${marker})`;
  const options = JSON.parse(await readFile('tsconfig.json', 'utf8')).compilerOptions;
  const config = path.join(temporary, 'tsconfig.json');
  await writeFile(config, JSON.stringify({ extends: path.join(root, 'tsconfig.json'), compilerOptions: { paths: { ...Object.fromEntries(Object.entries(options.paths).map(([key, values]) => [key, values.map(value => path.resolve(root, value))])), 'server-only': [path.join(root, 'node_modules/next/dist/compiled/server-only/empty.js')] } } }));
  if (sharedQuota) {
    command('docker', ['run', '--detach', '--rm', '--name', redisContainer, '--publish', '127.0.0.1::6379',
      'redis:7.4.5-alpine', 'redis-server', '--save', '', '--appendonly', 'no']);
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      const ping = spawnSync('docker', ['exec', redisContainer, 'redis-cli', 'ping'], { encoding: 'utf8', timeout: 3000 });
      if (ping.status === 0 && ping.stdout.trim() === 'PONG') { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(ready, 'Disposable Redis must become ready');
    const endpoint = command('docker', ['port', redisContainer, '6379/tcp']);
    assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
    env.REDIS_URL = `redis://${endpoint}`;
    const client = createClient({ url: env.REDIS_URL, socket: { connectTimeout: 3000, reconnectStrategy: false } });
    client.on('error', () => undefined);
    await client.connect();
    try { assert.equal(await client.set('openpbl:verification:marker', marker, { NX: true }), 'OK'); }
    finally { await client.quit(); }
  }
  if (sharedQuota) {
    // Match the production worker's ESM boundary. Forcing import conditions
    // for every dependency also changes the CommonJS PDF converter's imports.
    const require = createRequire(import.meta.url);
    const { build } = createRequire(require.resolve('tsx'))('esbuild');
    const outfile = path.join(temporary, 'verify-course-quota-handoff.mjs');
    await symlink(path.join(root, 'node_modules'), path.join(temporary, 'node_modules'), 'dir');
    await build({ absWorkingDir: root, entryPoints: ['scripts/verify-course-quota-handoff.ts'], outfile,
      bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
      banner: { js: "import { createRequire as __verificationRequire } from 'node:module'; const require = __verificationRequire(import.meta.url);" },
      plugins: [{ name: 'server-only-fixture', setup(builder) {
        builder.onResolve({ filter: /^server-only$/ }, () => ({ path: require.resolve('next/dist/compiled/server-only/empty.js') }));
      } }],
    });
    const timing = process.argv.includes('--real-time') ? ['--real-time'] : [];
    console.log(command(process.execPath, [outfile, ...timing], { env: { ...env, NODE_OPTIONS: '' }, timeout: 240000 }));
  } else {
    console.log(command('pnpm', ['exec', 'tsx', '--tsconfig', config, 'scripts/verify-generation-job-polling-worker.ts'], { env, timeout: 240000 }));
  }
} finally {
  await db?.$disconnect();
  if (sharedQuota) spawnSync('docker', ['stop', redisContainer], { stdio: 'ignore', timeout: 30000 });
  spawnSync('docker', ['stop', marker], { stdio: 'ignore', timeout: 30000 });
  await rm(temporary, { recursive: true, force: true });
}
