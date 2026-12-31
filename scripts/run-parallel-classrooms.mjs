/** Run against a prepared production build, never against a running site.
 * Each run gets an isolated server, PostgreSQL, Redis and signing key. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, existsSync } from 'node:fs';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { provisionCourseReadRole } from './lib/course-read-role.mjs';
import { startPrelaunchProxy } from './lib/prelaunch-proxy.mjs';
import { resolvePreparedRuntimeBuild } from './lib/production-runtime-release.mjs';
import { assessParallelClassrooms, classroomProfiles } from './lib/parallel-classrooms.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const profile = process.argv[2] ?? 'routine';
assert.ok(Object.hasOwn(classroomProfiles, profile) && process.argv.length <= 3,
  'Usage: node scripts/run-parallel-classrooms.mjs [routine|burst|stress]');
const { rooms, students, rounds } = classroomProfiles[profile];
const buildId = (await readFile('.next-build/BUILD_ID', 'utf8')).trim();
const release = path.dirname(await resolvePreparedRuntimeBuild(root, buildId));
const marker = 'openpbl-parallel-' + randomUUID();
const output = path.join(root, 'test-results', 'capacity', marker);
const scratch = path.join(output, 'temporary');
await mkdir(output, { recursive: true, mode: 0o700 });
await mkdir(scratch, { mode: 0o700 });
console.log({ output, buildId, profile, rooms, students, rounds });
const env = {
  HOME: process.env.HOME, PATH: process.env.PATH, LANG: 'C.UTF-8', TZ: 'Asia/Shanghai', NO_PROXY: '*',
  NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NEXT_DIST_DIR: '.next-build', HOSTNAME: '127.0.0.1',
  OPENPBL_DEPLOYMENT_ID: 'isolated', OPENPBL_VERIFICATION_MARKER: marker,
  PROVIDER_ENCRYPTION_KEY: randomBytes(32).toString('base64'), JWT_SECRET: randomBytes(48).toString('hex'),
  INTERNAL_MONITOR_TOKEN: randomBytes(32).toString('hex'), TRUST_PROXY_HEADERS: 'true',
  ENABLE_WEBSOCKET: 'true', WEBSOCKET_HOST: '127.0.0.1',
  COURSE_GENERATION_BACKGROUND_ENABLED: 'false', KNOWLEDGE_EXPLANATION_WARMUP_ENABLED: 'false',
  DOCUMENT_AI_PROACTIVE_REVIEW_ENABLED: 'false', OPENPBL_COURSE_READ_WORKERS: '2',
  OPENPBL_COURSE_READ_CONNECTION_BUDGET: '57', OPENPBL_COURSE_READ_PER_WORKER_CONNECTIONS: '16',
  PROJECTION_CONTENTION_MODE: 'incremental', PROJECTION_CONTENTION_MODES: 'learning,draft',
  PROJECTION_CONTENTION_STUDENTS: String(students), PROJECTION_CONTENTION_ROUNDS: String(rounds),
  CAPACITY_TRANSPORT_MODE: 'isolated', PARALLEL_RESULT_DIR: output, OPENPBL_PARALLEL_PROFILE: profile,
};
const containers = new Set(), children = new Set();
let proxy, db;
const docker = (...args) => execFileSync('docker', args, { env, encoding: 'utf8', timeout: 60_000 }).trim();
function database(kind, port, ...args) {
  const name = marker + '-' + kind;
  docker('run', '--rm', '--detach', '--name', name, '--publish', '127.0.0.1::' + port, ...args);
  containers.add(name);
  const binding = docker('port', name, port + '/tcp');
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  return binding;
}
async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  return port;
}
async function start(name, args, extra = {}, ipc = false) {
  const log = await open(path.join(output, name + '.log'), 'wx', 0o600);
  const child = spawn(process.execPath, args, { env: { ...env, ...extra }, timeout: 480_000,
    stdio: ['ignore', log.fd, log.fd, ...(ipc ? ['ipc'] : [])] });
  children.add(child);
  const done = once(child, 'exit').then(([code]) => { children.delete(child); return code; });
  await log.close();
  return { child, done };
}
async function untilReady(child, test) {
  for (let i = 0; i < 150 && children.has(child); i++) {
    if (await test()) return;
    await delay(250);
  }
  throw new Error('Service failed to start, see logs in ' + output);
}
function stopAll() {
  for (const child of children) child.kill('SIGKILL');
  for (const name of containers) {
    try { docker('rm', '--force', name); } catch { console.error('Cleanup failed', name); process.exitCode = 1; }
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopAll(); process.exit(1); });
try {
  for (const key of ['UPLOAD_DIR', 'TTS_CACHE_DIR', 'CLASSROOM_DATA_DIR', 'AI_AUDIT_OUTBOX_DIR']) {
    env[key] = path.join(scratch, key);
    await mkdir(env[key]);
  }
  const pg = database('pg', 5432, '--tmpfs', '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'pgvector/pgvector:0.8.6-pg16');
  env.CAPACITY_DATABASE_URL = env.DATABASE_URL = 'postgresql://postgres@' + pg + '/postgres?schema=public&connection_limit=57';
  env.REDIS_URL = 'redis://' + database('redis', 6379, 'redis:7.4.5-alpine') + '/0';
  for (let i = 0; ; i++) {
    try { docker('exec', marker + '-pg', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); break; }
    catch (error) { if (i >= 60) throw error; await delay(250); }
  }
  const migrate = await start('migrate', ['node_modules/prisma/build/index.js', 'migrate', 'deploy',
    '--schema', path.join(release, 'release-migrations/prisma/schema.prisma')]);
  assert.equal(await migrate.done, 0);
  db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  await db.$executeRaw`CREATE TABLE "_OpenpblVerification" (marker TEXT PRIMARY KEY)`;
  await db.$executeRaw`INSERT INTO "_OpenpblVerification" VALUES (${marker})`;
  const role = await provisionCourseReadRole({ db, primaryDatabaseURL: env.DATABASE_URL,
    roleName: 'openpbl_course_read_' + randomBytes(9).toString('hex'), password: randomBytes(32).toString('base64url'),
    workers: 2, perWorkerConnections: 16 });
  env.OPENPBL_COURSE_READ_DATABASE_URL = role.readDatabaseURL;
  const appPort = await freePort(), websocketPort = await freePort();
  proxy = await startPrelaunchProxy({ port: 0, appPort, websocketPort });
  env.WEBSOCKET_PORT = String(websocketPort); env.PORT = String(appPort);
  env.CAPACITY_BASE_URL = env.PUBLIC_BASE_URL = 'http://127.0.0.1:' + proxy.port;
  const runtime = path.join(scratch, 'runtime');
  cpSync(release, runtime, { recursive: true, verbatimSymlinks: true });
  const app = await start('application', [path.join(runtime, 'server.js')]);
  await untilReady(app.child, () => fetch(env.PUBLIC_BASE_URL + '/api/health/live', { signal: AbortSignal.timeout(900) })
    .then(async response => { await response.body?.cancel(); return response.ok; }).catch(() => false));
  const prep = await start('preparation', ['--import', 'tsx', 'scripts/parallel-preparation-load.ts']);
  await untilReady(prep.child, () => existsSync(path.join(output, 'preparation-ready')));
  const peers = [], arrivals = new Map();
  for (let i = 0; i < rooms; i++) {
    const name = 'room-' + (i + 1);
    const directory = path.join(output, name);
    const peer = await start(name, ['--import', 'tsx', 'scripts/verify-projection-http-contention.mjs'],
      { PROJECTION_CONTENTION_OUTPUT_DIR: directory }, true);
    peers.push({ ...peer, directory });
    peer.child.on('message', ({ phase, instanceId }) => {
      arrivals.set(peer.child, { phase, instanceId });
      if (arrivals.size !== rooms) return;
      const group = [...arrivals];
      arrivals.clear();
      for (const [index, [child]] of group.entries()) {
        if (child.connected) child.send({ phase, other: group[(index + 1) % rooms][1].instanceId });
      }
      console.log('All classrooms ready', phase);
    });
  }
  const codes = await Promise.all(peers.map(peer => peer.done));
  await writeFile(path.join(output, 'preparation-stop'), '', { flag: 'wx' });
  assert.equal(await prep.done, 0, 'Preparation load failed');
  const read = async file => JSON.parse(await readFile(file, 'utf8'));
  const reports = await Promise.all(peers.map(peer => read(path.join(peer.directory, 'report.json'))));
  const preparation = await read(path.join(output, 'preparation.json'));
  const assessment = assessParallelClassrooms(profile, reports, preparation);
  assessment.checks.probes = reports.every((r, i) => codes[i] === (r.outcome === 'latency-failed' ? 1 : 0));
  assessment.passed &&= assessment.checks.probes;
  const summary = { buildId, ...assessment, preparation, rooms: reports.map((r, index) => ({
    probeExit: codes[index], probeOutcome: r.outcome, previousTargets: r.acceptance, metrics: r.metrics, byMode: r.byMode,
    receipts: r.progressReceipts, readbacks: r.progressReadbacks, errors: r.errors,
  })) };
  await writeFile(path.join(output, 'assessment.json'), JSON.stringify(summary, null, 2));
  console.log(assessment);
  if (!assessment.passed) process.exitCode = 1;
} finally {
  stopAll();
  await Promise.allSettled([proxy?.close(), db?.$disconnect()]);
  await rm(scratch, { recursive: true, force: true });
}
