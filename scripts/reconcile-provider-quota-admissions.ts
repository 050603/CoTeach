/** No provider calls. Default is an exact-receipt dry run; mutation requires a
 * reviewed plan and an explicit assertion that those remote requests stopped. */
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { providerQuotaReconciliation, type ProviderQuotaRecoveryPlan } from '../src/lib/course-generation/provider-quota-reconciliation';
import type { ProviderQuotaLeaseReceipt } from '../src/lib/course-generation/shared-provider-quota';

async function replaceResult(file: string, value: unknown) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally { await unlink(temporary).catch(() => {}); }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('Dry run: --receipts exact-receipts.json --out reviewed-plan.json\nExecute: --plan reviewed-plan.json --execute --confirm-stopped "confirmed scope and reason" --out result.json\nUse the service DATABASE_URL and REDIS_URL environment. No provider credentials or generation endpoint is used.');
    return;
  }
  const values = new Map<string, string>();
  let execute = false;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]!;
    if (flag === '--execute' && !execute) { execute = true; continue; }
    if (!['--receipts', '--plan', '--out', '--confirm-stopped'].includes(flag)
      || values.has(flag) || !args[index + 1] || args[index + 1]!.startsWith('--')) throw new Error('Invalid arguments; use --help');
    values.set(flag, args[++index]!);
  }
  const output = values.get('--out');
  if (!output) throw new Error('--out is required to retain the reviewed plan/result');
  if (!execute && values.has('--receipts') && !values.has('--plan') && !values.has('--confirm-stopped')) {
    const receipts = JSON.parse(await readFile(values.get('--receipts')!, 'utf8')) as ProviderQuotaLeaseReceipt[];
    const plan = await providerQuotaReconciliation.prepare(receipts);
    await writeFile(output, JSON.stringify(plan, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ mode: 'dry-run', receipts: plan.targets.length, output, writes: 0, paidCalls: 0 }));
  } else if (execute && values.has('--plan') && !values.has('--receipts') && values.get('--confirm-stopped')?.trim()) {
    const plan = JSON.parse(await readFile(values.get('--plan')!, 'utf8')) as ProviderQuotaRecoveryPlan;
    // Reject existing/unwritable output before recording any certificate or
    // releasing occupancy. A failed run retains a truthful resumable receipt.
    await writeFile(output, JSON.stringify({ status: 'started', at: new Date().toISOString(), plan: values.get('--plan') }) + '\n', { mode: 0o600, flag: 'wx' });
    try {
      const result = await providerQuotaReconciliation.execute(plan, { confirmedStopped: true, reason: values.get('--confirm-stopped')! });
      await replaceResult(output, { status: 'completed', at: new Date().toISOString(), plan: values.get('--plan'), ...result });
      console.log(JSON.stringify({ mode: 'executed', receipts: result.released.length, output, paidCalls: 0 }));
    } catch (error) {
      await replaceResult(output, { status: 'interrupted', at: new Date().toISOString(), plan: values.get('--plan'),
        message: 'May have committed certificates or partially released exact receipts. Preserve evidence and rerun the same plan with a new output path.' }).catch(() => {});
      throw error;
    }
  } else throw new Error('Provide dry-run receipts or an explicit execute plan with stopped-request confirmation');
}

void main().catch(() => {
  // Never print a connection string, credential or database error detail.
  console.error('Quota reconciliation stopped; check arguments, reviewed authority and output receipt. Paid outcomes remain preserved.');
  process.exitCode = 1;
}).finally(async () => {
  const { prisma } = await import('../src/lib/db/client');
  const { closeRedisClient } = await import('../src/lib/redis/client');
  await closeRedisClient();
  await prisma.$disconnect();
});
