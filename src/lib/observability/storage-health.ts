import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Gauge } from 'prom-client';
import { z } from 'zod';
import { getRedisClient } from '@/lib/redis/client';
import { getOrCreateRegisteredMetric, register } from './metrics';

const count = z.number().int().nonnegative();
const epoch = z.number().positive();
const cleanupSchema = z.object({
  checkedEpoch: epoch, enumerationFailed: z.boolean(), failed: count, newMissing: count,
  knownMissing: count, missing: count, changedSinceReview: z.boolean(),
}).refine(report => report.newMissing + report.knownMissing === report.missing);
const ratio = z.number().min(0).max(1);
const hostSchema = z.object({
  checkedEpoch: epoch, state: z.enum(['ok', 'alert']),
  backup: z.object({ snapshotSeconds: z.number().nonnegative().optional(),
    wal: z.array(z.object({ lagBytes: z.number().nonnegative().nullish() })).optional() }),
  host: z.object({ dataFreeRatio: ratio.optional(), backupFreeRatio: ratio.optional(),
    webRestarts: count.optional(), workerRestarts: count.optional(),
    certificateConfigured: z.boolean().optional(), certificateExpiring: z.boolean().optional() }).optional(),
});
const drillSchema = z.object({ completedEpoch: epoch, durationSeconds: z.number().nonnegative(), physicalWalRecovery: z.literal(true) });

async function status<T>(file: string, schema: z.ZodType<T>) {
  try { return schema.parse(JSON.parse(await readFile(file, 'utf8'))); }
  catch { return undefined; }
}

function sample(key: string, help: string, value?: number | boolean) {
  const name = 'openpbl_' + key;
  const metric = getOrCreateRegisteredMetric(register, name, () => new Gauge({ name, help }));
  metric.set(value === undefined ? Number.NaN : Number(value));
}

async function redisMemory() {
  if (!process.env.REDIS_URL) return undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      getRedisClient().then(client => client?.info('memory')),
      new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), 1500); }),
    ]);
    const used = Number(response?.match(/^used_memory:(\d+)\r?$/m)?.[1]);
    const max = Number(response?.match(/^maxmemory:(\d+)\r?$/m)?.[1]);
    if (Number.isFinite(used) && Number.isFinite(max)) return { used, max };
  } catch { /* The exporter must distinguish a failed read from no memory use. */ }
  finally { clearTimeout(timeout); }
}

/** Only aggregate host samples are exposed. File paths and identities stay private. */
export async function refreshStorageHealthMetrics() {
  if (process.env.OPENPBL_HOST_MONITORING !== '1') return;
  const data = path.resolve(process.env.UPLOAD_DIR || '.openpbl-data/uploads', '..');
  const backup = path.dirname(process.env.LOCAL_BACKUP_STATUS_FILE ||
    path.join(process.env.OPENPBL_LOCAL_BACKUP_DIR || path.join(data, 'local-backup'), 'status/last-success.json'));
  const cleanup = process.env.STORAGE_CLEANUP_STATUS_DIR || path.join(data, 'storage-cleanup');
  const [report, health, drill, memory] = await Promise.all([
    status(path.join(cleanup, 'status.json'), cleanupSchema),
    status(path.join(backup, 'health.json'), hostSchema),
    status(path.join(backup, 'last-drill.json'), drillSchema),
    redisMemory(),
  ]);
  const now = Date.now() / 1000;
  const fresh = (at: number | undefined, seconds: number) => at !== undefined && at <= now && now - at <= seconds;
  const current = fresh(health?.checkedEpoch, 300) ? health : undefined;
  const host = current?.host;
  sample('storage_cleanup_available', 'Valid daily storage inventory observed within 27 hours.', fresh(report?.checkedEpoch, 27 * 3600));
  sample('storage_cleanup_failed', 'Storage cleanup failures in the latest run.', report?.failed);
  sample('storage_cleanup_enumeration_failed', 'Media reference enumeration failed before deletion.', report?.enumerationFailed);
  sample('storage_cleanup_plan_changed', 'Storage references or candidate identity changed during review.', report?.changedSinceReview);
  sample('storage_media_new_missing', 'Newly missing media paths versus the preceding complete inventory.', report?.newMissing);
  sample('storage_media_known_missing', 'Previously missing media paths still absent.', report?.knownMissing);
  sample('local_backup_monitor_available', 'Valid backup and service monitor observed within five minutes.', Boolean(current));
  sample('local_backup_healthy', 'Local backup service, freshness and WAL receiver health.', current && current.state === 'ok');
  sample('local_backup_snapshot_seconds', 'Latest logical and file snapshot time through disk sync.', current?.backup.snapshotSeconds);
  sample('local_backup_wal_lag_bytes', 'WAL retained from the local backup replication slot restart LSN.', current?.backup.wal?.[0]?.lagBytes ?? undefined);
  sample('local_backup_drill_timestamp_seconds', 'Most recent successful physical and logical restore drill.', drill?.completedEpoch);
  sample('local_backup_drill_duration_seconds', 'Most recent successful local restore drill duration.', drill?.durationSeconds);
  sample('host_storage_sample_available', 'Both data and backup filesystem samples are current.',
    host?.dataFreeRatio !== undefined && host?.backupFreeRatio !== undefined);
  sample('data_disk_free_ratio', 'Free fraction on the application data filesystem.', host?.dataFreeRatio);
  sample('backup_disk_free_ratio', 'Free fraction on the local backup filesystem.', host?.backupFreeRatio);
  sample('host_web_restarts_total', 'Web service automatic restarts since last systemd reset.', host?.webRestarts);
  sample('host_worker_restarts_total', 'Generation service automatic restarts since last systemd reset.', host?.workerRestarts);
  sample('host_restart_sample_available', 'Web and worker service restart telemetry is current.',
    host?.webRestarts !== undefined && host?.workerRestarts !== undefined);
  sample('certificate_sample_available', 'Whether a configured public certificate could be checked.',
    host?.certificateConfigured ? host.certificateExpiring !== undefined : undefined);
  sample('certificate_expires_within_48h', 'Configured host TLS certificate expires within 48 hours.', host?.certificateExpiring);
  sample('host_redis_sample_available', 'Configured host Redis memory sample is available.', process.env.REDIS_URL ? !!memory : undefined);
  sample('host_redis_used_bytes', 'Memory used by the configured Redis server.', memory?.used);
  sample('host_redis_limit_bytes', 'Configured Redis memory limit, zero indicates no limit.', memory?.max);
}
