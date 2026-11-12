import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertGithubRemote, parseOptions, runGithubSync } from './update-from-github.mjs';

const url = 'https://github.com/050603/CoTeach.git';

function fixture(t) {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'coteach-github-sync-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const source = path.join(temp, 'source');
  const root = path.join(temp, 'deployment');
  const bare = path.join(temp, 'upstream.git');
  const git = (cwd, ...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).trim();
  mkdirSync(source);
  git(source, 'init', '-b', 'master');
  git(source, 'config', 'user.name', 'Sync fixture');
  git(source, 'config', 'user.email', 'fixture@example.invalid');
  git(source, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(source, '.gitignore'), '.env.production.local\ndeploy/secrets/\n.cache/\n');
  writeFileSync(path.join(source, 'core.txt'), 'before\n');
  mkdirSync(path.join(source, 'deploy'));
  // Test only orchestration here; real deployment failure boundaries live in
  // tests/deploy/test_systemd_deploy.py. No service commands are executed.
  writeFileSync(path.join(source, 'deploy/deploy-systemd.sh'),
    'set -eu\ngit checkout --detach "$1"\nmkdir -p .cache\nprintf "%s\\n%s\\n" "$1" "$OPENPBL_DEPLOY_REMOTE" > .cache/deployed\n');
  git(source, 'add', '.');
  git(source, 'commit', '-m', 'initial fixture');
  git(temp, 'clone', '--bare', source, bare);
  git(temp, 'clone', bare, root);
  git(root, 'remote', 'set-url', 'origin', url);
  git(root, 'config', `url.${bare}.insteadOf`, url);
  git(root, 'config', 'user.name', 'Deployment fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  const current = git(root, 'rev-parse', 'HEAD');
  const advance = () => {
    writeFileSync(path.join(source, 'core.txt'), 'new feature\n');
    git(source, 'add', 'core.txt');
    git(source, 'commit', '-m', 'shared feature');
    git(source, 'push', bare, 'master');
    return git(source, 'rev-parse', 'HEAD');
  };
  mkdirSync(path.join(root, 'deploy/secrets'));
  writeFileSync(path.join(root, 'deploy/secrets/database_url.txt'), 'instance-only-fixture');
  writeFileSync(path.join(root, '.env.production.local'), 'PUBLIC_BASE_URL=https://public.example.invalid\n');
  const messages = [];
  const sync = (...args) => runGithubSync({ root, args, log: message => messages.push(message) });
  return { root, source, bare, git, sync, current, advance, messages };
}

test('configuration selects GitHub without switching branches or writing deployment files', t => {
  const f = fixture(t);
  const before = readFileSync(path.join(f.root, '.env.production.local'), 'utf8');
  f.sync('--configure', '--remote', 'origin');
  assert.equal(f.git(f.root, 'config', 'openpbl.updateRemote'), 'origin');
  assert.equal(f.git(f.root, 'config', 'openpbl.updateBranch'), 'master');
  assert.equal(f.git(f.root, 'config', 'remote.pushDefault'), 'origin');
  assert.equal(f.git(f.root, 'config', 'pull.ff'), 'only');
  assert.equal(f.git(f.root, 'config', 'branch.master.merge'), 'refs/heads/master');
  assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), f.current);
  assert.equal(readFileSync(path.join(f.root, '.env.production.local'), 'utf8'), before);
});

test('check fetches a shared feature while preserving staged edits and instance data', t => {
  const f = fixture(t);
  f.sync('--configure', '--remote', 'origin');
  const target = f.advance();
  writeFileSync(path.join(f.root, 'core.txt'), 'local draft\n');
  f.git(f.root, 'add', 'core.txt');
  const staged = f.git(f.root, 'diff', '--cached');
  const result = f.sync();
  assert.equal(result.revision, target);
  assert.match(result.blockers.join('\n'), /未提交修改/);
  assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), f.current);
  assert.equal(f.git(f.root, 'diff', '--cached'), staged);
  assert.equal(readFileSync(path.join(f.root, 'core.txt'), 'utf8'), 'local draft\n');
  assert.equal(readFileSync(path.join(f.root, 'deploy/secrets/database_url.txt'), 'utf8'), 'instance-only-fixture');
  assert.throws(() => f.sync('--apply'), /更新已停止/);
});

test('apply passes the fetched exact SHA and configured remote to the deployment entry', t => {
  const f = fixture(t);
  f.sync('--configure', '--remote', 'origin');
  const target = f.advance();
  const before = readFileSync(path.join(f.root, '.env.production.local'), 'utf8');
  const result = f.sync('--apply');
  assert.equal(result.deployed, true);
  assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), target);
  assert.equal(readFileSync(path.join(f.root, '.cache/deployed'), 'utf8'), `${target}\norigin\n`);
  assert.equal(readFileSync(path.join(f.root, '.env.production.local'), 'utf8'), before);
  assert.equal(readFileSync(path.join(f.root, 'deploy/secrets/database_url.txt'), 'utf8'), 'instance-only-fixture');
});

test('an unpublished local commit is never discarded or deployed', t => {
  const f = fixture(t);
  f.sync('--configure', '--remote', 'origin');
  writeFileSync(path.join(f.root, 'local.txt'), 'unpublished');
  f.git(f.root, 'add', 'local.txt');
  f.git(f.root, 'commit', '-m', 'unpublished local change');
  const local = f.git(f.root, 'rev-parse', 'HEAD');
  assert.throws(() => f.sync('--apply'), /更新已停止/);
  assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), local);
  assert.match(f.messages.join('\n'), /领先.*分叉/);
});

test('target commits cannot overwrite ignored instance secrets even when the checkout is clean', t => {
  const f = fixture(t);
  f.sync('--configure', '--remote', 'origin');
  mkdirSync(path.join(f.source, 'deploy/secrets'));
  writeFileSync(path.join(f.source, 'deploy/secrets/database_url.txt'), 'wrong-instance-fixture');
  f.git(f.source, 'add', '-f', 'deploy/secrets/database_url.txt');
  f.git(f.source, 'commit', '-m', 'accidental secret inclusion');
  f.git(f.source, 'push', f.bare, 'master');
  assert.match(f.sync().blockers.join('\n'), /可能覆盖实例配置或数据/);
  assert.throws(() => f.sync('--apply'), /更新已停止/);
  // The deployment script also uses Git's native guard for callers that bypass
  // this wrapper (for example the verified GitHub Actions SSH deployment).
  const target = f.git(f.source, 'rev-parse', 'HEAD');
  assert.throws(() => f.git(f.root, 'checkout', '--no-overwrite-ignore', '--detach', target));
  assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), f.current);
  assert.equal(readFileSync(path.join(f.root, 'deploy/secrets/database_url.txt'), 'utf8'), 'instance-only-fixture');
});

test('deployment uses the complete target script snapshot when checkout replaces that script', t => {
  const f = fixture(t);
  f.sync('--configure', '--remote', 'origin');
  writeFileSync(path.join(f.source, 'deploy/deploy-systemd.sh'),
    'set -eu\ngit checkout --detach "$1"\n' + '# newer deployment entry\n'.repeat(100) +
    'mkdir -p .cache\nprintf "target-snapshot-finished" > .cache/deployed\n');
  f.git(f.source, 'add', 'deploy/deploy-systemd.sh');
  f.git(f.source, 'commit', '-m', 'update deployment implementation');
  f.git(f.source, 'push', f.bare, 'master');
  f.sync('--apply');
  assert.equal(readFileSync(path.join(f.root, '.cache/deployed'), 'utf8'), 'target-snapshot-finished');
});

test('feature branches and tracked ignored files prevent deployment', t => {
  const f = fixture(t);
  f.sync('--configure', '--remote', 'origin');
  f.git(f.root, 'switch', '-c', 'codex/local-feature');
  assert.match(f.sync().blockers.join('\n'), /功能分支/);
  f.git(f.root, 'add', '-f', 'deploy/secrets/database_url.txt');
  assert.match(f.sync().blockers.join('\n'), /忽略文件/);
  assert.throws(() => f.sync('--apply'), /更新已停止/);
});

test('a Gitee origin cannot be configured as the shared code source', t => {
  const f = fixture(t);
  f.git(f.root, 'remote', 'set-url', 'origin', 'https://gitee.com/example/CoTeach.git');
  assert.throws(() => f.sync('--configure', '--remote', 'origin'), /GitHub/);
  assert.throws(() => f.git(f.root, 'config', 'openpbl.updateRemote'));
});

test('GitHub HTTPS and SSH aliases are accepted only for the intended repository', () => {
  assertGithubRemote(url, () => assert.fail('HTTPS does not resolve SSH'));
  assertGithubRemote('git@github.com:050603/CoTeach.git', host => host);
  assertGithubRemote('ssh://git@coteach-github/050603/CoTeach.git', () => 'ssh.github.com');
  for (const remote of [
    'git@another-host:050603/CoTeach.git',
    'https://github.com/other/CoTeach.git',
    'https://github.com/050603/CoTeach-OpenSource.git',
    'https://token@github.com/050603/CoTeach.git',
    'https://github.com/050603/CoTeach.git?token=fixture',
    'file:///tmp/CoTeach.git',
  ]) assert.throws(() => assertGithubRemote(remote, host => host));
});

test('invalid CLI arguments fail before any Git mutation', () => {
  for (const args of [
    ['--apply', '--check'], ['--remote'], ['--remote', 'origin', '--remote', 'other'],
    ['--port', '0'], ['--port', '65536'], ['--port', '3000;echo'], ['--force'],
  ]) assert.throws(() => parseOptions(args));
});
