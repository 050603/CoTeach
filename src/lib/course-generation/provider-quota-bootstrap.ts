import { recordGenerationTiming } from './performance';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ProviderQuotaLeaseReceipt } from './shared-provider-quota';
import { isProviderQuotaAdmissionReleased, providerQuotaAdmissionReleaseName } from './provider-quota-admission';

export const PROVIDER_QUOTA_EPOCH_KEY = 'openpbl:provider-quota:v1:epoch';
const selector = { ownerId: null, provider: 'scheduler', name: 'course-generation-quota-epoch' } as const;
const BATCH_SIZE = 500;
const MAX_RECOVERY_RECEIPTS = 5_000;
export type ProviderQuotaEpochMarker = { schemaVersion: 1; epoch: string; hasUntrackedCalls: boolean };
type RedisQuota = { eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown> };
type LockedStore = {
  marker(): Promise<ProviderQuotaEpochMarker | null>;
  save(marker: ProviderQuotaEpochMarker): Promise<void>;
  unsettled(after: string | undefined, limit: number): Promise<Array<{ id: string; receipt: ProviderQuotaLeaseReceipt; admissionRelease?: unknown }>>;
};
type EpochStore = { withLock<T>(work: (store: LockedStore) => Promise<T>): Promise<T> };
export class ProviderQuotaRecoveryRequired extends Error {
  readonly code = 'PROVIDER_QUOTA_RECOVERY_REQUIRED'; readonly isRetryable = false;
  constructor(message = '供应商额度状态丢失，存在无法从课程账本恢复的 Web 请求；已暂停新派发，请核实在途请求后恢复额度状态') {
    super(message); this.name = 'ProviderQuotaRecoveryRequired';
  }
}

export async function boundedQuotaEval(client: RedisQuota, script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([client.eval(script, options), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('共享供应商额度命令超时，暂停新派发'), { code: 'REDIS_COMMAND_TIMEOUT' })), 2_500);
      timer.unref?.();
    })]);
  } finally { if (timer) clearTimeout(timer); recordGenerationTiming('quota-store', performance.now() - started); }
}
const readEpoch = (client: RedisQuota) => boundedQuotaEval(client, "return redis.call('GET', KEYS[1])", { keys: [PROVIDER_QUOTA_EPOCH_KEY], arguments: [] });
const RESTORE_SCRIPT = `
for i = 1, #KEYS - 1, 3 do
  local argument = ((i - 1) / 3) * 2 + 1
  local id = ARGV[argument]
  redis.call('SADD', KEYS[#KEYS], ARGV[argument + 1])
  redis.call('ZADD', KEYS[i], 'NX', 0, id)
  redis.call('ZADD', KEYS[i + 1], 'NX', 0, id)
  redis.call('ZADD', KEYS[i + 2], 'NX', 0, id)
end
return 1
`;

/** One durable epoch fences Web and worker dispatch. Recovery locks the exact
 * checkpoint rows until Redis restoration finishes. Settlements persist their
 * outcome before releasing Redis, preventing a stale reserved-row resurrection. */
export function createProviderQuotaBootstrap(dependencies: { store: EpochStore; redis: () => Promise<RedisQuota>; uuid?: () => string }) {
  let cached: ProviderQuotaEpochMarker | undefined;
  let running: Promise<string> | undefined;
  return async function ensure(hasDurableLedger: boolean, force = false): Promise<string> {
    if (cached && !force && (hasDurableLedger || cached.hasUntrackedCalls)) return cached.epoch;
    if (running) { await running; return ensure(hasDurableLedger, force); }
    running = dependencies.store.withLock(async store => {
      const client = await dependencies.redis();
      const marker = await store.marker();
      const redisEpoch = await readEpoch(client);
      if (marker && redisEpoch !== marker.epoch && marker.hasUntrackedCalls) throw new ProviderQuotaRecoveryRequired();
      if (marker && redisEpoch && redisEpoch !== marker.epoch) throw new ProviderQuotaRecoveryRequired('Redis 与数据库供应商额度代际不一致，已暂停新派发，请核实连接身份');
      if (!marker && redisEpoch) throw new ProviderQuotaRecoveryRequired('Redis 中已有供应商额度代际，但数据库缺少对应身份；已暂停新派发，请核对额度服务与数据库配置');
      const next = marker ?? { schemaVersion: 1 as const, epoch: (dependencies.uuid ?? randomUUID)(), hasUntrackedCalls: false };
      if (redisEpoch !== next.epoch) {
        let after: string | undefined;
        let recovered = 0;
        for (;;) {
          const batch = await store.unsettled(after, BATCH_SIZE);
          const occupying = batch.filter(row => !isProviderQuotaAdmissionReleased(row.admissionRelease, row.receipt));
          recovered += occupying.length;
          if (recovered > MAX_RECOVERY_RECEIPTS) throw new ProviderQuotaRecoveryRequired('待恢复的供应商请求超过安全批量上限，已暂停新派发，请通过账本执行离线恢复');
          if (occupying.length) {
            const keys = occupying.flatMap(({ receipt }) => {
              const prefix = `openpbl:provider-quota:v1:{${receipt.account}}`;
              return [`${prefix}:active`, `${prefix}:${receipt.model}:active`, receipt.kind ? `${prefix}:kind:${receipt.kind}:active` : `${prefix}:active`];
            });
            await boundedQuotaEval(client, RESTORE_SCRIPT, { keys: [...keys, 'openpbl:provider-quota:v1:accounts'], arguments: occupying.flatMap(row => [row.receipt.leaseId, row.receipt.account]) });
          }
          if (batch.length < BATCH_SIZE) break;
          after = batch.at(-1)!.id;
        }
        // Publish only after every known in-flight/unknown receipt is present.
        await boundedQuotaEval(client, "redis.call('SET', KEYS[1], ARGV[1]); return 1", { keys: [PROVIDER_QUOTA_EPOCH_KEY], arguments: [next.epoch] });
      }
      if (!hasDurableLedger) next.hasUntrackedCalls = true;
      await store.save(next);
      return next;
    }).then(marker => { cached = marker; return marker.epoch; }).finally(() => { running = undefined; });
    return running;
  };
}

let redisModule: Promise<typeof import('@/lib/redis/client')> | undefined;
const productionBootstrap = createProviderQuotaBootstrap({
  redis: async () => {
    const { getRedisClient } = await (redisModule ??= import('@/lib/redis/client'));
    const client = await getRedisClient();
    if (!client) throw new Error('共享供应商额度服务不可用');
    return client as RedisQuota;
  },
  store: { async withLock(work) {
    const { isDatabaseConfigured } = await import('@/lib/db/client');
    if (!isDatabaseConfigured()) throw new ProviderQuotaRecoveryRequired('供应商共享额度需要数据库代际身份；数据库未配置，已暂停新派发');
    const { runMutationTransaction } = await import('@/lib/db/transaction-retry');
    return runMutationTransaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'provider:course-generation-quota-epoch:scheduler'}, 0))::text`;
      const existing = await tx.providerCredential.findFirst({ where: selector });
      return work({
        marker: async () => {
          if (!existing) return null;
          const value = existing.config as unknown as ProviderQuotaEpochMarker;
          if (value?.schemaVersion !== 1 || typeof value.epoch !== 'string' || typeof value.hasUntrackedCalls !== 'boolean') throw new ProviderQuotaRecoveryRequired('供应商额度数据库代际配置无效，已暂停新派发');
          return { ...value };
        },
        save: async marker => {
          const config = marker as unknown as Prisma.InputJsonValue;
          if (existing) await tx.providerCredential.update({ where: { id: existing.id }, data: { config } });
          else await tx.providerCredential.create({ data: { ...selector, secret: '', config } });
        },
        unsettled: async (after, limit) => {
          // A completed row cannot be read as its former reserved version. Its
          // subsequent settlement waits for this row lock and then releases it.
          const rows = await tx.$queryRaw<Array<{ id: string; state: Prisma.JsonValue }>>`
            SELECT id, state FROM "GenerationCheckpoint"
            WHERE step LIKE 'provider-quota:v1:%' AND state->>'outcome' IN ('reserved', 'unknown')
              AND (${after ?? null}::text IS NULL OR id > ${after ?? null}::text)
            ORDER BY id LIMIT ${limit} FOR UPDATE`;
          const restored = rows.map(row => {
            const state = row.state as Record<string, unknown>;
            const receipt = state.receipt as ProviderQuotaLeaseReceipt;
            if (receipt?.schemaVersion !== 1 || !/^[a-f0-9]{64}$/u.test(receipt.account)
              || !/^[a-f0-9]{64}$/u.test(receipt.model) || (receipt.kind !== undefined && !['llm', 'image', 'video', 'tts'].includes(receipt.kind)) || typeof receipt.leaseId !== 'string' || receipt.leaseId.length > 120) {
              throw new ProviderQuotaRecoveryRequired('供应商请求账本中有无法恢复的额度身份，已暂停新派发');
            }
            return { id: row.id, receipt };
          });
          const releases = await tx.providerCredential.findMany({ where: { ownerId: null, provider: 'scheduler',
            name: { in: restored.map(row => providerQuotaAdmissionReleaseName(row.receipt)) } }, select: { name: true, config: true } });
          const byName = new Map(releases.map(row => [row.name, row.config]));
          return restored.map(row => ({ ...row, admissionRelease: byName.get(providerQuotaAdmissionReleaseName(row.receipt)) }));
        },
      });
    });
  } },
});
/** Read-only integrations participate in the real authority only after it has
 * durably opted into untracked calls. They never initialize a separate pool. */
export async function readOnlyProviderQuotaEpoch(marker: ProviderQuotaEpochMarker | null, client: RedisQuota): Promise<string> {
  if (marker?.schemaVersion !== 1 || typeof marker.epoch !== 'string' || marker.hasUntrackedCalls !== true) {
    throw new ProviderQuotaRecoveryRequired('只读生成入口需要主服务先初始化并持久标记外部请求的共享额度身份；本入口不会写课堂数据库或创建独立额度池');
  }
  if ((await readEpoch(client)) !== marker.epoch) throw new ProviderQuotaRecoveryRequired('只读生成入口的 Redis 额度证据丢失或与数据库身份不一致，已暂停新派发');
  return marker.epoch;
}
let readOnlyMarker: { value: ProviderQuotaEpochMarker | null; at: number } | undefined;
export async function ensureProviderQuotaEpoch(hasDurableLedger: boolean, force = false) {
  const db = await import('@/lib/db/client');
  if (db.isDatabaseConfigured()) return productionBootstrap(hasDurableLedger, force);
  if (hasDurableLedger || !db.isProviderDatabaseConfigured()) throw new ProviderQuotaRecoveryRequired('供应商共享额度需要已配置的数据库身份；本入口无法初始化额度服务，已暂停新派发');
  if (force || !readOnlyMarker || Date.now() - readOnlyMarker.at > 10_000) {
    const row = await db.providerPrisma.providerCredential.findFirst({ where: selector, select: { config: true } });
    readOnlyMarker = { value: row?.config as unknown as ProviderQuotaEpochMarker | null, at: Date.now() };
  }
  const { getRedisClient } = await (redisModule ??= import('@/lib/redis/client'));
  const client = await getRedisClient();
  if (!client) throw new Error('共享供应商额度服务不可用');
  return readOnlyProviderQuotaEpoch(readOnlyMarker.value, client as RedisQuota);
}
