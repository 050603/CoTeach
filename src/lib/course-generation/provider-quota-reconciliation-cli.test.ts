// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ prepare: vi.fn(), execute: vi.fn(), close: vi.fn(), disconnect: vi.fn() }));
vi.mock('./provider-quota-reconciliation', () => ({ providerQuotaReconciliation: { prepare: mocks.prepare, execute: mocks.execute } }));
vi.mock('@/lib/db/client', () => ({ prisma: { $disconnect: mocks.disconnect } }));
vi.mock('@/lib/redis/client', () => ({ closeRedisClient: mocks.close }));
let directory: string;
const argv = process.argv;
let exitCode: typeof process.exitCode;
beforeEach(async () => {
  vi.resetModules(); vi.resetAllMocks(); exitCode = process.exitCode;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  directory = await mkdtemp(join(tmpdir(), 'quota-cli-test-'));
});
afterEach(async () => { process.argv = argv; process.exitCode = exitCode; vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });
async function invoke(args: string[]) {
  process.argv = ['node', 'reconcile-provider-quota-admissions.ts', ...args];
  await import('../../../scripts/reconcile-provider-quota-admissions');
  await vi.waitFor(() => expect(mocks.disconnect).toHaveBeenCalledOnce());
}
it('fails on an existing result path before any admission mutation', async () => {
  const plan = join(directory, 'plan.json'), output = join(directory, 'existing.json');
  await writeFile(plan, '{}'); await writeFile(output, 'keep me');
  await invoke(['--plan', plan, '--execute', '--confirm-stopped', 'Verified exact requests', '--out', output]);
  expect(mocks.execute).not.toHaveBeenCalled();
  expect(await readFile(output, 'utf8')).toBe('keep me');
});
it('reserves the output before execution and records interruption without leaking connection details', async () => {
  const plan = join(directory, 'plan.json'), output = join(directory, 'result.json'); await writeFile(plan, '{}');
  mocks.execute.mockImplementation(async () => {
    expect(JSON.parse(await readFile(output, 'utf8')).status).toBe('started');
    throw new Error('postgresql://private:secret@database/private');
  });
  await invoke(['--plan', plan, '--execute', '--confirm-stopped', 'Verified exact requests', '--out', output]);
  expect(JSON.parse(await readFile(output, 'utf8')).status).toBe('interrupted');
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('secret');
});
it('defaults to plan creation without executing a recovery or claiming provider work', async () => {
  const input = join(directory, 'receipts.json'), output = join(directory, 'plan.json'); await writeFile(input, '[]');
  mocks.prepare.mockResolvedValue({ schemaVersion: 1, targets: [] });
  await invoke(['--receipts', input, '--out', output]);
  expect(mocks.prepare).toHaveBeenCalledWith([]); expect(mocks.execute).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(output, 'utf8')).schemaVersion).toBe(1);
});
