// Disposable PostgreSQL regression for the actual progress writer. No .env,
// deployment credentials, production database or paid provider is used.
// node scripts/verify-course-generation-progress.mjs [--image=postgres-image]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const marker = `openpbl-generation-progress-${randomUUID()}`;
const directory = await mkdtemp(path.join(tmpdir(), 'openpbl-generation-progress-'));
const image = process.argv.find(value => value.startsWith('--image='))?.slice('--image='.length)
  ?? 'postgres:16-alpine';
let db, started = false;
function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, { cwd: root, encoding: 'utf8', timeout: 90000, ...options });
  assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stderr}\n${result.stdout}`);
  return result.stdout.trim();
}
try {
  run('docker', ['run', '--detach', '--rm', '--name', marker, '--publish', '127.0.0.1::5432',
    '--tmpfs', '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', image]);
  started = true;
  let ready = false;
  for (let index = 0; index < 60; index++) {
    if (spawnSync('docker', ['exec', marker, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
      { stdio: 'ignore', timeout: 3000 }).status === 0) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, 'Disposable PostgreSQL must become ready');
  const binding = run('docker', ['port', marker, '5432/tcp']);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const databaseUrl = `postgresql://postgres@${binding}/postgres?connection_limit=8&pool_timeout=20`;
  db = new PrismaClient({ datasourceUrl: databaseUrl });
  await db.$executeRaw`CREATE TABLE "_OpenpblVerification" (marker text PRIMARY KEY)`;
  await db.$executeRaw`INSERT INTO "_OpenpblVerification" VALUES (${marker})`;
  // These are the actual GenerationJob scalar columns. Relations and unrelated
  // application tables are intentionally absent from this persistence test.
  await db.$executeRaw`CREATE TABLE "GenerationQueueTicket" (id serial PRIMARY KEY, "submittedAt" timestamp(3) NOT NULL DEFAULT now(), "startedAt" timestamp(3))`;
  await db.$executeRaw`CREATE TABLE "GenerationJob" (
    "queueTicketId" integer REFERENCES "GenerationQueueTicket"(id),
    id text PRIMARY KEY, "targetType" text NOT NULL, "targetId" text NOT NULL,
    "jobType" text NOT NULL, status text NOT NULL DEFAULT 'PENDING', step text,
    progress integer NOT NULL DEFAULT 0, request jsonb, result jsonb, trace jsonb,
    "qualityReport" jsonb, error text, attempt integer NOT NULL DEFAULT 0,
    "startedAt" timestamp(3), "completedAt" timestamp(3), "heartbeatAt" timestamp(3),
    "retryAt" timestamp(3), "createdAt" timestamp(3) NOT NULL DEFAULT now(),
    "updatedAt" timestamp(3) NOT NULL DEFAULT now()
  )`;
  const paths = JSON.parse(await readFile(path.join(root, 'tsconfig.json'), 'utf8')).compilerOptions.paths;
  const config = path.join(directory, 'tsconfig.json');
  await writeFile(config, JSON.stringify({ extends: path.join(root, 'tsconfig.json'), compilerOptions: {
    paths: {
      ...Object.fromEntries(Object.entries(paths).map(([key, values]) => [key, values.map(value => path.resolve(root, value))])),
      'server-only': [path.join(root, 'node_modules/next/dist/compiled/server-only/empty.js')],
    },
  } }));
  // An allowlist prevents caller database/read-worker/provider settings and
  // NODE_OPTIONS from entering the process that imports application modules.
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG,
    NODE_ENV: 'test', DATABASE_URL: databaseUrl, PROVIDER_CONFIG_DATABASE_URL: databaseUrl,
    OPENPBL_COURSE_READ_WORKERS: '0', OPENPBL_VERIFICATION_MARKER: marker,
    TSX_TSCONFIG_PATH: config, NODE_OPTIONS: '--conditions=import',
  };
  console.log(run(process.execPath, ['--import', 'tsx', 'scripts/verify-course-generation-progress-worker.ts'], { env }));
} finally {
  await db?.$disconnect();
  if (started) run('docker', ['rm', '--force', marker]);
  await rm(directory, { recursive: true, force: true });
}
