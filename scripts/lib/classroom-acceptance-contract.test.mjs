import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { captureWorkspaceIdentity, assertAcceptanceIdentityUnchanged } from './classroom-acceptance-contract.mjs';

test('source identity captures uncommitted and new source; ignored reports do not invalidate it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'classroom-identity-test-'));
  const git = args => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  try {
    git(['init', '-q']); git(['config', 'user.email', 'fixture@example.invalid']); git(['config', 'user.name', 'Fixture']);
    await mkdir(path.join(root, 'prisma/migrations/initial'), { recursive: true });
    await writeFile(path.join(root, '.gitignore'), 'reports/\n');
    await writeFile(path.join(root, 'source.mjs'), 'export const value = 1;');
    await writeFile(path.join(root, 'prisma/migrations/migration_lock.toml'), 'provider = "postgresql"');
    await writeFile(path.join(root, 'prisma/migrations/initial/migration.sql'), 'SELECT 1;');
    git(['add', '.']); git(['commit', '-qm', 'fixture']);
    const first = await captureWorkspaceIdentity(root);
    await mkdir(path.join(root, 'reports')); await writeFile(path.join(root, 'reports/report.json'), '{}');
    assertAcceptanceIdentityUnchanged(first, await captureWorkspaceIdentity(root));
    await writeFile(path.join(root, 'new.mjs'), 'export const added = true;');
    assert.throws(() => assertAcceptanceIdentityUnchanged(first, { ...first, source: { sha256: 'changed' } }), /Source/);
    assert.notEqual((await captureWorkspaceIdentity(root)).source.sha256, first.source.sha256);
    await writeFile(path.join(root, 'source.mjs'), 'export const value = 2;');
    assert.notEqual((await captureWorkspaceIdentity(root)).source.sha256, first.source.sha256);
    await writeFile(path.join(root, 'prisma/migrations/initial/migration.sql'), 'SELECT 2;');
    assert.notEqual((await captureWorkspaceIdentity(root)).migrations.sha256, first.migrations.sha256);
  } finally { await rm(root, { recursive: true, force: true }); }
});
