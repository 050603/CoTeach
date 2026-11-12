import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const repository = '050603/CoTeach';

export function parseOptions(args) {
  const options = { mode: 'check', remote: undefined, branch: undefined, port: '3000' };
  let selectedMode = false;
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (['--check', '--configure', '--apply'].includes(arg)) {
      if (selectedMode) throw new Error('只允许选择 --check、--configure 或 --apply 中的一项');
      selectedMode = true;
      options.mode = arg.slice(2);
    } else if (['--remote', '--branch', '--port'].includes(arg)) {
      if (seen.has(arg) || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${arg} 参数缺失或重复`);
      seen.add(arg);
      options[arg.slice(2)] = args[++i];
    } else throw new Error(`未知参数：${arg}`);
  }
  if (!/^\d{1,5}$/.test(options.port) || Number(options.port) < 1 || Number(options.port) > 65535) {
    throw new Error('应用端口必须介于 1 和 65535');
  }
  return options;
}

// SSH aliases are allowed only when their effective hostname is GitHub. This
// prevents an existing "origin" pointing to Gitee from becoming the update source.
export function assertGithubRemote(value, resolveSshHost) {
  let hostname, repoPath, ssh = false;
  const scp = /^(?:git@)([^/:]+):(.+)$/.exec(value);
  if (scp) {
    [, hostname, repoPath] = scp;
    ssh = true;
  } else {
    let url;
    try { url = new URL(value); } catch { throw new Error('更新 remote 必须指向 GitHub CoTeach 仓库'); }
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) {
      hostname = url.hostname;
    } else if (url.protocol === 'ssh:' && url.username === 'git' && !url.password) {
      hostname = url.hostname;
      ssh = true;
    } else throw new Error('更新 remote 必须使用 GitHub HTTPS 或 git SSH 地址');
    if (url.search || url.hash) throw new Error('仓库地址不能包含查询参数');
    repoPath = url.pathname.replace(/^\//, '');
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(hostname)) throw new Error('无效的 Git SSH 主机名');
  if (ssh) hostname = resolveSshHost(hostname);
  if (!['github.com', 'ssh.github.com'].includes(hostname.toLowerCase()) || repoPath.replace(/\.git$/, '') !== repository) {
    throw new Error(`更新来源必须为 GitHub ${repository}，请检查 remote 配置`);
  }
}

export function runGithubSync({ root = defaultRoot, args = [], log = console.log } = {}) {
  root = realpathSync(root);
  const options = parseOptions(args);
  const execute = (command, commandArgs, extra = {}) => execFileSync(command, commandArgs, {
    cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...extra,
  });
  const git = (...commandArgs) => execute('git', commandArgs).trim();
  const config = key => {
    try { return git('config', '--get', key); }
    catch (error) { if (error.status === 1) return ''; throw error; }
  };
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== root) throw new Error('只能在项目 Git 根目录更新');
  const remote = options.remote ?? config('openpbl.updateRemote');
  const branch = options.branch ?? (config('openpbl.updateBranch') || 'master');
  if (!remote || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(remote)) {
    throw new Error('请先运行 --configure --remote <GitHub remote 名>，明确指定同步来源');
  }
  if (!branch || branch.startsWith('-')) throw new Error('无效的更新分支');
  git('check-ref-format', `refs/heads/${branch}`);
  assertGithubRemote(config(`remote.${remote}.url`), host => {
    const output = execute('ssh', ['-G', host], { stdio: ['ignore', 'pipe', 'pipe'] });
    return /^hostname\s+(\S+)$/mi.exec(output)?.[1] ?? '';
  });

  if (options.mode === 'configure') {
    for (const [key, value] of Object.entries({
      'openpbl.updateRemote': remote,
      'openpbl.updateBranch': branch,
      'remote.pushDefault': remote,
      'push.default': 'simple',
      'pull.ff': 'only',
      [`branch.${branch}.remote`]: remote,
      [`branch.${branch}.merge`]: `refs/heads/${branch}`,
      [`branch.${branch}.pushRemote`]: remote,
    })) git('config', '--local', key, value);
    log(`已配置 GitHub ${repository}：${remote}/${branch}；仅修改本仓库 Git 配置。`);
    return { configured: true, remote, branch };
  }

  // Fetch an exact branch, then pass the resolved SHA to the deployment script.
  // The running application, checkout, environment and data stay untouched by check.
  log(`[GitHub] 正在获取 ${repository} 的 ${branch} 分支（${remote}）`);
  const ref = `refs/remotes/${remote}/${branch}`;
  execute('git', ['fetch', '--no-tags', remote, `refs/heads/${branch}:${ref}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const revision = git('rev-parse', `${ref}^{commit}`);
  const current = git('rev-parse', 'HEAD');
  const dirty = Boolean(git('status', '--porcelain'));
  const trackedIgnored = git('ls-files', '-ci', '--exclude-standard');
  const targetPaths = execute('git', ['ls-tree', '-rz', '--name-only', revision]);
  let targetIgnored = '';
  try {
    targetIgnored = execute('git', ['check-ignore', '--no-index', '-z', '--stdin'], { input: targetPaths });
  } catch (error) { if (error.status !== 1) throw error; }
  const currentBranch = git('branch', '--show-current');
  let fastForward = false;
  try { git('merge-base', '--is-ancestor', current, revision); fastForward = true; }
  catch (error) { if (error.status !== 1) throw error; }
  const blockers = [];
  if (dirty) blockers.push('工作区有未提交修改；请先审查并提交，不会自动暂存、覆盖或清理');
  if (trackedIgnored) blockers.push('存在被 Git 跟踪的忽略文件；请先处理配置或运行数据的误收录');
  if (targetIgnored) blockers.push(`目标提交含本机应忽略的文件，可能覆盖实例配置或数据：${targetIgnored.split('\0').filter(Boolean).slice(0, 5).join('、')}`);
  if (!fastForward) blockers.push('本地提交领先于更新分支或已经分叉；请先通过 GitHub 合并功能提交');
  if (currentBranch && currentBranch !== branch) blockers.push(`当前位于功能分支 ${currentBranch}；部署请使用 ${branch} 或专用 detached checkout`);
  log(`  本地源码  ${current.slice(0, 8)}\n  GitHub    ${revision.slice(0, 8)}`);
  for (const blocker of blockers) log(`  - ${blocker}`);
  if (options.mode === 'check') {
    log(blockers.length ? '检查完成，当前条件不允许更新。' : '检查通过。执行 pnpm sync:update 即可部署。');
    return { revision, current, remote, branch, blockers };
  }
  if (blockers.length) throw new Error('更新已停止，当前源码和运行服务保持不变');
  // Checkout can replace the deployment script itself. Feed a complete snapshot
  // from the selected commit to Bash instead of executing a changing disk file.
  const deploymentScript = execute('git', ['show', `${revision}:deploy/deploy-systemd.sh`]);
  execute('bash', ['-s', '--', revision, root, options.port], {
    input: deploymentScript, stdio: ['pipe', 'inherit', 'inherit'],
    env: { ...process.env, OPENPBL_DEPLOY_REMOTE: remote },
  });
  return { revision, current, remote, branch, deployed: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = runGithubSync({ args: process.argv.slice(2) });
    if (result.blockers?.length) process.exitCode = 2;
  } catch (error) {
    console.error(`GitHub 同步失败：${error.message}`);
    process.exitCode = 1;
  }
}
