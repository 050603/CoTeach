import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const filename = fileURLToPath(import.meta.url);
// Linked worktrees share a host and its RAM even though their staging differs.
export function productionLockFile(directory) {
  try {
    const git = args => execFileSync('git', ['-C', directory, 'rev-parse', '--path-format=absolute', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (git(['--show-toplevel']) === path.resolve(directory)) return path.join(git(['--git-common-dir']), 'openpbl-production-task.lock');
  } catch { /* Exported source archives have no Git metadata. */ }
  return path.join(directory, '.openpbl-runtime/production-task.lock');
}
const lockFile = productionLockFile(root);
export const hasProductionLock = () => process.env.OPENPBL_PRODUCTION_TASK_LOCK === lockFile;

export function buildMemoryBudget(meminfo, nodeOptions = '') {
  const available = /^MemAvailable:\s+(\d+)\s+kB\s*$/m.exec(meminfo)?.[1];
  if (!available) throw new Error('Cannot determine available host RAM; refusing an unbounded production build.');
  const availableMiB = Math.floor(Number(available) / 1024);
  // Reserve 2 GiB beyond the current serving workload. The cgroup includes
  // compiler children, native allocations and page cache, not only V8's heap.
  const memoryMiB = Math.min(8192, Math.floor((availableMiB - 2048) / 256) * 256);
  if (memoryMiB < 6144) throw new Error('Production build needs at least 8 GiB available RAM including its 2 GiB host reserve; retry after load falls or build on a separate host.');
  const heapMiB = Math.min(6144, memoryMiB - 1536);
  const explicit = [...nodeOptions.matchAll(/(?:^|[\s"'])--max[-_]old[-_]space[-_]size(?:=|\s+)(\d+)/gu)];
  if (explicit.some(match => Number(match[1]) > heapMiB)) throw new Error(`Explicit Node heap exceeds this build's ${heapMiB} MiB allowance; remove the override or wait for more available RAM.`);
  return { memoryMiB, heapMiB, nodeOptions: explicit.length ? nodeOptions : `${nodeOptions} --max-old-space-size=${heapMiB}`.trim() };
}

export async function runCommand(command, args, capture = false, scopeUnit) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: process.env, detached: true, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
    let stdout = '';
    if (capture) child.stdout.on('data', data => { stdout += data; });
    const forward = signal => {
      if (scopeUnit) {
        // Scope membership survives setsid()/detached compiler descendants.
        try { execFileSync('systemctl', ['--user', 'kill', '--kill-whom=all', `--signal=${signal}`, scopeUnit], { stdio: 'ignore' }); }
        catch { /* The scope may not have started, or may already be gone. */ }
      }
      // Stop descendant compilers as well: an orphan worker must not keep
      // writing staging after its parent releases the production lock.
      try { process.kill(-child.pid, signal); }
      catch (error) { if (error.code !== 'ESRCH') child.kill(signal); }
    };
    const interrupt = () => forward('SIGINT'), terminate = () => forward('SIGTERM');
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      process.off('SIGINT', interrupt); process.off('SIGTERM', terminate);
      resolve({ code: code ?? (signal ? 1 : 0), stdout });
    });
  });
}

export async function runProductionTask(args, capture = false) {
  await mkdir(path.dirname(lockFile), { recursive: true });
  const result = await runCommand('flock', ['--exclusive', '--nonblock', '--no-fork', '--conflict-exit-code', '75', lockFile, process.execPath, filename, '--held', ...args], capture);
  if (result.code === 75) console.error('Another production build, typecheck or prepare is in progress. No running release was changed; retry after it completes.');
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== '--held' && args[0] !== '--scoped') return (await runProductionTask(args)).code;
  process.env.OPENPBL_PRODUCTION_TASK_LOCK = lockFile;
  const [task, ...extra] = args.slice(1);
  const heavy = task === 'build' || task === 'typecheck' || task === 'next' && extra[0] === 'build';
  const userConfig = process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  const isServingHost = existsSync(path.join(userConfig, 'systemd/user/openpbl.service'));
  if (args[0] === '--held' && heavy && process.platform === 'linux' && isServingHost) {
    let systemd = false;
    try { execFileSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' }); systemd = true; }
    catch { /* CI/container builds may have no systemd user manager. */ }
    if (systemd) {
      const budget = buildMemoryBudget(readFileSync('/proc/meminfo', 'utf8'), process.env.NODE_OPTIONS);
      process.env.NODE_OPTIONS = budget.nodeOptions;
      const unit = `openpbl-build-${randomUUID()}.scope`;
      console.error(`Isolated ${task}: total memory ${budget.memoryMiB} MiB, Node heap allowance ${budget.heapMiB} MiB; host reserve 2048 MiB.`);
      return (await runCommand('systemd-run', ['--user', '--scope', '--quiet', `--unit=${unit}`,
        `--property=MemoryMax=${budget.memoryMiB}M`, '--property=MemorySwapMax=0',
        '--property=CPUWeight=10', '--property=IOWeight=10',
        process.execPath, filename, '--scoped', task, ...extra], false, unit)).code;
    }
    throw new Error('Production host has no usable systemd user manager; refusing to build without resource isolation.');
  }
  if (args[0] === '--scoped' && heavy) {
    // systemd 249 accepts OOMPolicy on services but rejects it on scopes.
    // Set the equivalent group-kill flag inside our delegated cgroup before
    // starting any compiler, keeping its descendants under the same limit.
    const group = /^0::([^\n]+)$/m.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1];
    if (!group || !/^openpbl-build-[0-9a-f-]+\.scope$/.test(path.basename(group))) {
      throw new Error('Production compiler did not enter its isolated build scope.');
    }
    const oomGroup = path.join('/sys/fs/cgroup', group, 'memory.oom.group');
    if (readFileSync(oomGroup, 'utf8').trim() !== '1') writeFileSync(oomGroup, '1');
    process.env.OPENPBL_SCOPED_BUILD = '1';
  }
  // The full Next.js type-check worker can exceed Node's default 4 GiB heap.
  // This applies only to build children; explicit operator limits still win.
  if (task === 'build' && !/(?:^|[\s"'])--max[-_]old[-_]space[-_]size(?:=|\s)/u.test(process.env.NODE_OPTIONS ?? '')) {
    process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim();
  }
  const node = script => [process.execPath, [script]];
  let commands;
  if (task === 'build') commands = [
    node('scripts/build-document-converter-worker.mjs'), node('scripts/build-course-read-worker.mjs'), ['pnpm', ['--filter', '@openmaic/generation', 'build']],
    node('scripts/sync-openmaic-interactive-assets.mjs'),
    node('scripts/build-course-generation-worker.mjs'), node('scripts/sync-maic-importer.mjs'),
    [process.execPath, ['scripts/run-next-production.mjs', 'build', '--webpack', ...extra]],
    node('scripts/check-generated-css.mjs'), node('scripts/check-runtime-build-isolation.mjs'),
    [process.execPath, ['scripts/run-next-production.mjs', 'prepare']],
  ];
  else if (task === 'typecheck') commands = [
    [process.execPath, ['scripts/run-next-production.mjs', 'typegen']],
    [process.execPath, [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '-p', 'tsconfig.check.json', '--noEmit', ...extra]],
  ];
  else if (task === 'next' && extra[0] !== 'start') commands = [[process.execPath, ['scripts/run-next-production.mjs', ...extra]]];
  else throw new Error('Usage: run-production-task.mjs <build|typecheck|next>');
  for (const [command, commandArgs] of commands) {
    const result = await runCommand(command, commandArgs);
    if (result.code) return result.code;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
