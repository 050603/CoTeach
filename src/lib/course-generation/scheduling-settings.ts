import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { defaultGenerationSchedulingConfig, generationSchedulingConfigSchema, validateGenerationSchedulingConfig, type GenerationSchedulingConfig } from './scheduling-config';

const selector = { ownerId: null, name: 'course-generation-scheduling', provider: 'scheduler' } as const;
const migrationSelector = { ...selector, name: 'course-generation-scheduling-binding-migration' };
const migrationSchema = z.object({ schemaVersion: z.literal(1), state: z.enum(['pending', 'active']),
  previous: z.string().regex(/^[a-f0-9]{64}$/u), next: z.string().regex(/^[a-f0-9]{64}$/u),
  token: z.string().min(1).max(120), revision: z.number().int().min(1) }).strict();
type MigrationReceipt = z.infer<typeof migrationSchema>;
export type GenerationSchedulingActivation = { state: 'active' | 'pending'; message?: string };
const pendingActivation: GenerationSchedulingActivation = { state: 'pending', message: '配置已保存，供应商账号绑定待激活；系统会安全重试，新绑定尚未开始派发。' };
export class SchedulingRevisionConflict extends Error {
  constructor() { super('调度配置已被其他管理员更新，请重新载入'); this.name = 'SchedulingRevisionConflict'; }
}
export class SchedulingBindingActivationPending extends Error {
  readonly code = 'SCHEDULING_BINDING_ACTIVATION_PENDING';
  constructor() { super('已保存的供应商账号绑定仍待激活，请稍后重试；当前配置和请求记录均已保留'); this.name = 'SchedulingBindingActivationPending'; }
}
async function lockSettings(tx: Prisma.TransactionClient) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'provider:course-generation-scheduling:scheduler'}, 0))::text`;
}
/** Both the pending receipt and the committed config are checked under the same
 * lock used by administrator saves. Redis cannot infer a migration from config. */
async function activatePending(tx: Prisma.TransactionClient, settings: GenerationSchedulingConfig): Promise<void> {
  const row = await tx.providerCredential.findFirst({ where: migrationSelector });
  if (!row) return;
  const receipt = migrationSchema.parse(row.config);
  if (receipt.state !== 'pending') return;
  const bindings = await import('./shared-provider-quota');
  if (receipt.revision > settings.revision || receipt.next !== bindings.schedulingAccountBindingFingerprint(settings)) {
    throw new SchedulingBindingActivationPending();
  }
  await bindings.activatePersistedProviderQuotaBindingMigration(receipt);
  await tx.providerCredential.update({ where: { id: row.id }, data: { config: { ...receipt, state: 'active' } as Prisma.InputJsonValue } });
}
async function reconcilePendingBinding(): Promise<void> {
  const { isDatabaseConfigured, prisma } = await import('@/lib/db/client');
  if (!isDatabaseConfigured()) return; // Read-only harnesses never write authority state.
  const receipt = await prisma.providerCredential.findFirst({ where: migrationSelector, select: { config: true } });
  if (!receipt || migrationSchema.parse(receipt.config).state !== 'pending') return;
  const { runMutationTransaction } = await import('@/lib/db/transaction-retry');
  await runMutationTransaction(async tx => {
    await lockSettings(tx);
    const current = await tx.providerCredential.findFirst({ where: selector });
    const settings = current?.config ? generationSchedulingConfigSchema.parse(current.config) : defaultGenerationSchedulingConfig();
    await activatePending(tx, settings);
  });
}

export async function getGenerationSchedulingSettings(): Promise<GenerationSchedulingConfig> {
  const db = await import('@/lib/db/client');
  const client = db.isDatabaseConfigured() ? db.prisma : db.isProviderDatabaseConfigured() ? db.providerPrisma : undefined;
  if (!client) return defaultGenerationSchedulingConfig();
  // A failed activation is a persisted pending state, not a failed config read.
  // Actual dispatch remains fenced by Redis until reconciliation succeeds.
  if (db.isDatabaseConfigured()) await reconcilePendingBinding().catch(() => {});
  const row = await client.providerCredential.findFirst({ where: selector, select: { config: true } });
  return row?.config ? generationSchedulingConfigSchema.parse(row.config) : defaultGenerationSchedulingConfig();
}
export async function getGenerationSchedulingActivationStatus(): Promise<GenerationSchedulingActivation> {
  const db = await import('@/lib/db/client');
  const client = db.isDatabaseConfigured() ? db.prisma : db.isProviderDatabaseConfigured() ? db.providerPrisma : undefined;
  if (!client) return { state: 'active' };
  const row = await client.providerCredential.findFirst({ where: migrationSelector, select: { config: true } });
  return row && migrationSchema.parse(row.config).state === 'pending' ? pendingActivation : { state: 'active' };
}

/** Revision CAS and the durable binding receipt commit together. Activation is
 * independently retryable after a lost Redis response or an expired gate. */
export async function saveGenerationSchedulingSettings(input: unknown, expectedRevision: number): Promise<GenerationSchedulingConfig> {
  const parsed = validateGenerationSchedulingConfig(input);
  const { isDatabaseConfigured } = await import('@/lib/db/client');
  if (!isDatabaseConfigured()) throw new Error('课程生成调度需要数据库配置');
  const { runMutationTransaction } = await import('@/lib/db/transaction-retry');
  const bindings = await import('./shared-provider-quota');
  let migration: Awaited<ReturnType<typeof bindings.beginProviderQuotaBindingMigration>> | undefined;
  let committed = false;
  try {
    const result = await runMutationTransaction(async tx => {
      await lockSettings(tx);
      const existing = await tx.providerCredential.findFirst({ where: selector });
      const previous = existing?.config ? generationSchedulingConfigSchema.parse(existing.config) : defaultGenerationSchedulingConfig();
      if (previous.revision !== expectedRevision || parsed.revision !== expectedRevision) throw new SchedulingRevisionConflict();
      const previousBinding = bindings.schedulingAccountBindingFingerprint(previous), nextBinding = bindings.schedulingAccountBindingFingerprint(parsed);
      const settings = { ...parsed, revision: previous.revision + 1 };
      if (previousBinding !== nextBinding) {
        try { await activatePending(tx, previous); } catch { throw new SchedulingBindingActivationPending(); }
        migration = await bindings.beginProviderQuotaBindingMigration(previousBinding, nextBinding);
        const receipt: MigrationReceipt = { schemaVersion: 1, state: 'pending', previous: previousBinding,
          next: nextBinding, token: migration.token, revision: settings.revision };
        const stored = await tx.providerCredential.findFirst({ where: migrationSelector });
        if (stored) await tx.providerCredential.update({ where: { id: stored.id }, data: { config: receipt as Prisma.InputJsonValue } });
        else await tx.providerCredential.create({ data: { ...migrationSelector, secret: '', config: receipt as Prisma.InputJsonValue } });
      }
      const config = settings as unknown as Prisma.InputJsonValue;
      if (existing) await tx.providerCredential.update({ where: { id: existing.id }, data: { config } });
      else await tx.providerCredential.create({ data: { ...selector, secret: '', config } });
      return settings;
    });
    committed = true;
    // The save succeeded even when Redis is unavailable. Keep the durable
    // pending receipt so the next main-DB refresh can safely activate it.
    await reconcilePendingBinding().catch(() => {});
    return result;
  } catch (error) {
    if (migration && !committed) await bindings.finishProviderQuotaBindingMigration(migration, false).catch(() => {});
    throw error;
  }
}
