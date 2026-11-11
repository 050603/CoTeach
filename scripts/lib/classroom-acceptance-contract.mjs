import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { readCapacityMigrationIdentity } from '../capacity-build-guard.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** Hash actual tracked and non-ignored new inputs, including uncommitted edits.
 * Reports contain paths/hashes only; ignored credentials and runtime data are excluded.
 */
export async function captureWorkspaceIdentity(root) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trimEnd();
  const names = [...new Set(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean))].sort();
  const files = [];
  for (let offset = 0; offset < names.length; offset += 32) {
    files.push(...await Promise.all(names.slice(offset, offset + 32).map(async name => {
      const absolute = path.resolve(root, name);
      assert.ok(absolute.startsWith(`${path.resolve(root)}${path.sep}`), 'Source path escaped the workspace');
      try {
        const before = await lstat(absolute);
        const bytes = before.isSymbolicLink() ? await readlink(absolute) : await readFile(absolute);
        const after = await lstat(absolute);
        assert.ok(before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, `Source changed while reading: ${name}`);
        return { path: name, sha256: sha256(bytes), kind: before.isSymbolicLink() ? 'symlink' : 'file', mode: before.mode & 0o777 };
      } catch (error) {
        if (error.code === 'ENOENT') return { path: name, missing: true };
        throw error;
      }
    })));
  }
  return {
    commit: git(['rev-parse', 'HEAD']), source: { sha256: sha256(JSON.stringify(files)), files },
    migrations: await readCapacityMigrationIdentity(path.join(root, 'prisma/migrations')),
  };
}

export function assertAcceptanceIdentityUnchanged(expected, actual) {
  assert.equal(actual.commit, expected.commit, 'Git commit changed during acceptance');
  assert.equal(actual.source.sha256, expected.source.sha256, 'Source inputs changed during acceptance');
  assert.equal(actual.migrations.sha256, expected.migrations.sha256, 'Migration inputs changed during acceptance');
}
