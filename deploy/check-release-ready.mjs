import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';

// Keep credentials in memory, never in curl arguments, URLs, or diagnostics.
export async function checkReleaseReady({ appPort, runnerPort, token, database, request = fetch }) {
  const get = async (port, route, headers) => {
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('port');
    const response = await request(`http://127.0.0.1:${port}${route}`, {
      headers, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200) throw new Error('status');
    return response.json();
  };
  if (!token || (await get(appPort, '/api/health/ready', { authorization: `Bearer ${token}` })).status !== 'ready') {
    throw new Error('not ready');
  }
  if (runnerPort && (await get(runnerPort, '/health')).ok !== true) throw new Error('runner');
  // Mirrors COURSE_WORKER_LEADER_LOCK and heartbeatCourseWorkerLeader.
  const [row] = await database.$queryRaw`
    SELECT count(*)::int AS owners,
      count(*) FILTER (WHERE a.application_name = 'openpbl-course-worker-leader')::int AS leaders
    FROM pg_locks l LEFT JOIN pg_stat_activity a ON l.pid = a.pid
    WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
      AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND l.classid = 1936749164 AND l.objid = 1734702437 AND l.objsubid = 2`;
  if (row?.owners !== 1 || row.leaders !== 1) throw new Error('leader');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let database;
  try {
    const secret = async name => (await readFile(path.join(process.env.OPENPBL_SECRET_DIR || 'deploy/secrets', name), 'utf8')).trim();
    const url = new URL(await secret('database_url.txt'));
    if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw new Error('database');
    url.searchParams.set('connect_timeout', '3');
    url.searchParams.set('socket_timeout', '5');
    url.searchParams.set('connection_limit', '1');
    database = new PrismaClient({ datasourceUrl: url.href, log: [] });
    await checkReleaseReady({ appPort: process.argv[2], runnerPort: process.argv[3],
      token: await secret('monitor_token.txt'), database });
  } catch {
    console.error('应用就绪、运行器或课程生成领导锁未通过校验。');
    process.exitCode = 1;
  } finally {
    await database?.$disconnect();
  }
}
