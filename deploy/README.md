# CoTeach 生产部署与服务维护

仓库提供的宿主部署方案由 systemd 用户服务托管 Next.js 应用、代码运行器、本地问卷分词、语音强制对齐和出站代理；Docker Compose 管理 PostgreSQL、Redis、Nginx、可选迁移容器、监控与手动备份。系统能力和本地开发见 [README](../README.md)，日常恢复见[备份说明](backup/README.md)。本文以仓库模板为准，已安装服务可能有环境覆盖，操作前核对 `systemctl --user cat <服务名>` 和实际 Compose 组合。

常用入口：[服务与端口](#服务与端口) · [首次部署](#首次部署) · [两套独立系统同步代码](#两套独立系统同步代码) · [更新流程](#更新流程) · [固定运行版本](#固定运行版本) · [后台任务与健康检查](#后台任务与健康检查) · [基础设施](#基础设施) · [GitHub Actions](#github-actions)。

## 服务与端口

| 服务 | 仓库宿主模板 | 检查入口 |
| --- | --- | --- |
| `openpbl.service` | 应用 `127.0.0.1:3000`，WebSocket `127.0.0.1:3001` | `/api/health/live`；受令牌保护的 `/api/health/ready` |
| `openpbl-code-runner.service` | `127.0.0.1:3002` | `/health` |
| `openpbl-survey-nlp.service` | `127.0.0.1:3003` | `/health/live` |
| `openpbl-speech-alignment.service` | `127.0.0.1:3004` | `/health/live` |
| `openpbl-outbound-proxy.service` | `127.0.0.1:19999` | `/health/ready` |
| PostgreSQL / Redis | 宿主网络覆盖配置使用 `15432` / `16379` | 数据库就绪 / Redis ping |
| Nginx | `80/443`，内部检查 `127.0.0.1:18082` | 网关及受权依赖检查 |

systemd 用户服务模板使用 `%h/OpenPBL/openPBL`，其中 `%h` 由 systemd 展开为服务用户的家目录；其他仓库位置应在安装前替换为实际绝对路径。端口和网络出口按目标环境调整，站点地址必须显式配置。课堂实时同步使用现有 WebSocket 服务。尚未接入客户端的 tldraw 同步原型及其受生产许可限制的依赖已移除；旧配置应移除 `ENABLE_TLDRAW_SYNC=true`，历史白板快照数据继续保留。

校园网络的师生可能共用一个出口 IP。应用与 Nginx 的单 IP WebSocket 连接上限统一使用 `OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP`，默认及模板配置均为 `1000`；应用每身份最多 3 个连接、每 IP 与身份每分钟最多 20 次建连的限制继续保留。自定义时须同时更新应用的 `site.env` 和 Compose 的 `deploy/.deploy.env`，重启应用并重新创建 Nginx 容器以加载新环境，不能只修改其中一层。上限是连接保护配置，不代表已经验证可承载同等人数。

单连接待发送字节超过 1 MiB 时，服务停止订阅并以 `1013 SLOW_CONSUMER` 关闭；无法完成关闭握手的连接在 5 秒后终止。浏览器按原逻辑重连并从持久事件游标补读，不缓存无限增长的发送队列。课堂事件游标读取使用 `(classroomInstanceId, createdAt, id)` 索引；增量迁移会复用已存在的有效等价完整索引。

## 首次部署

1. 准备 Linux、Node.js 22、pnpm 10.4.1、Python 3.13（含 `venv` 和 `pip`）、Docker Compose、Git、curl、rsync 和 util-linux（提供 `flock`、`prlimit`）。完整宿主部署的语音对齐依赖锁要求 Python 3.13；本文及自动部署入口调用的 `python3` 应解析到该版本。将仓库放在固定目录，使用实际服务用户运行 `pnpm install --frozen-lockfile`，保留 postinstall 的工作区构建、解析器同步与 Prisma 生成。
2. 按 [Secret 配置](secrets.example/README.md)准备 `deploy/secrets/` 和 `deploy/.deploy.env`，选择公开域名及 HTTPS 证书。区分宿主数据库端口与容器网络地址，先核对合并 Compose 配置，再按[基础设施](#基础设施)准备 PostgreSQL、Redis 和网关。
3. 检查 [数据库迁移](../docs/database.md#迁移与验证)，确认目标是新库或已审查的增量升级。准备本地辅助模型和 Playwright Chromium，按下文对应章节选择服务与出站方式。
4. 按下节配置站点地址，将 [systemd 模板](systemd/)中的仓库路径、网络出口和端口调整到目标环境，再安装到该用户的 `~/.config/systemd/user/`。模板包含适用于 IPv6 出站宿主的 NAT64 代理，原生 IPv4/双栈环境按[模型出站](#ipv6-主机的模型出站)调整。需要开机后持续运行时，核对用户 linger 和服务启用状态；不要只依赖当前 SSH 会话的环境变量。
5. 按[更新流程](#更新流程)构建、启动并检查实际运行版本。按根 README 的管理员初始化步骤创建或提升管理员账号；完成登录、加入教学班和关键功能冒烟。
6. 按[备份说明](backup/README.md)启用所需保护并完成隔离恢复或云端回读。应用健康、备份成功和恢复验证分别记录，不以安装成功替代恢复证据。

安装服务前，以实际服务用户检查 `node --version`、`pnpm --version`、`python3 --version` 和 `python3 -m pip --version`。当前 launcher 与代理 unit 固定使用 `/usr/bin/node`，维护入口固定使用 `/usr/local/bin/pnpm`；还需分别检查 `/usr/bin/node --version` 与 `/usr/local/bin/pnpm --version`，确保它们为 Node.js 22 和 pnpm 10.4.1。仅在交互 shell 中可用的 nvm 或用户级 Corepack 命令不能证明 systemd 使用相同工具链；按目标主机安装并核对这些路径。

宿主功能还需以下工具：

| 功能 | 依赖与验收 |
| --- | --- |
| Python / C 代码运行 | bubblewrap（默认 `/usr/bin/bwrap`）、`/usr/bin/python3`、`/usr/bin/gcc`、`/usr/bin/prlimit`；沙箱绑定 `/usr`、`/bin`、`/lib`、`/lib64`，宿主须允许服务用户创建隔离 user namespace。运行器 `/health` 只证明进程存活，部署后分别运行带标准输入的 Python 与 C 项目。 |
| 音频时长与紧凑播放 | FFmpeg 提供的 `ffprobe` 用于读取讲解音频时长；Python 3 和系统 `libmp3lame.so.0` 用于紧凑播放转码。缺少转码库时回退原 WAV，不能据此认为紧凑播放已生效。 |
| 页面容量和渲染检查 | Playwright Chromium 及其系统库，按[课程计量与预览](#课程计量与预览)安装并验证。 |
| 上传文件 Office 预览 | Linux 上安装 LibreOffice Impress、Writer、/usr/bin/python3（含标准库）、poppler-utils（pdfinfo、pdftocairo）、bubblewrap 和 util-linux，确保 worker 用户能运行隔离命名空间。建议安装 Noto CJK、文鼎楷体、Carlito 与 Caladea。作业 PPT、PPTX 和汇报 PPTX 在各自的后台队列中逐页生成长边 2560 像素的纯图片 PDF，Word 保留文本 PDF。仅预览使用转换结果，单件下载与整班导出使用原件。 |
| 可选 PPTX 自动转 PDF | 课程资料上传在配置了 `OPENPBL_ASSIGNMENT_OFFICE_ROOT` 时自动启用，也可用 `OPENPBL_PPTX_CLASSROOM_CONVERSION_ENABLED=true` 启用宿主 Office 或设为 `false` 关闭。此开关不影响作业、汇报、启动课件替换和资源包。 |

上传 PPTX 的兼容处理在无网络沙箱内读取单份原件，只改临时副本。确保运行目录包含 `scripts/prepare-pptx-preview.py`。作业、项目汇报、课堂资料、启动课件和预览恢复使用同一转换器。用含中文嵌入字体、行内换行、跨页边界的居中标题、紧邻表格的文本框和多页背景图的样本验收。对照源文件核查首次导出的 PDF 和最终预览，检查标题的居中位置、可见范围和行数，并确认原件校验值不变。

默认使用宿主的 LibreOffice。若旧版不能使用 PPTX 内嵌字体，可在 Web 和课程生成 worker 的服务环境配置 `OPENPBL_ASSIGNMENT_OFFICE_ROOT` 指向只读的独立安装根目录，供各入口的 PPT/PPTX 共享。校园环境验证过 Ubuntu 22.04 的 LibreOffice 26.2.5.2 backports。用同一来源和版本的 Impress、Draw、Math、core、common、uiconfig、URE 和 UNO 依赖解包至独立目录，保留 `usr/lib/libreoffice`、`usr/share/libreoffice`、`etc/libreoffice`，将 `usr/lib/libreoffice/share/.registry/main.xcd` 复制到 `etc/libreoffice/registry/main.xcd`。可在同一根目录的 `usr/share/fonts/truetype/crosextra` 部署 Carlito 和 Caladea。迁移时重新安装并验证，或取消该变量使用宿主版。字体仅供本次转换使用，不从学生文件向系统安装字体。

### 从源码克隆与迁移现有站点

干净克隆提供源码、实际使用的静态资源、依赖锁与补丁、数据库迁移及构建/部署入口。工作区包 `dist`、浏览器解析器、worker、Next 构建与不可变 release 由安装和 `pnpm build` 重建；不要从旧机复制 `node_modules`、构建目录或 Python venv 代替安装。本地辅助模型由各自安装脚本按固定版本下载并验证；离线迁移需另准备对应模型与可用依赖来源。

保留现有教学记录时，另按[完整备份恢复](backup/README.md#本机课堂恢复点)迁移同一恢复点的 PostgreSQL 数据库、uploads/classrooms/whiteboards 文件及 AI 审计待补写队列，并保留原 JWT、Provider 加密密钥及所需私有配置。正式课堂的过程、前后测和交互记录均属于业务数据，不能由 Git 克隆或研究包中的文件引用重建。Redis 的共享供应商额度与未知请求账本须保留；迁移前确认任务状态与持久卷，不能当作普通缓存清空。配置中的域名、仓库路径、数据库地址、只读角色和代理须按新环境核对，私有配置与业务文件继续留在 Git 之外。

旧机的 `OPENPBL_RUNTIME_BUILD_ID` 指向旧机已有 release，不能把该 pin 原样复制到只有源码的新服务器。迁移 `site.env`、unit 或 drop-in 时先核对并移除旧 pin；在新机完成构建和验证后，若需固定版本，只能使用新机实际存在且通过完整性校验的 `BUILD_ID`。切换入口前完成数据库与文件恢复校验、实际运行版本、登录及关键课堂功能验证，保留原服务器和恢复点。

### 站点地址与现有配置

`openpbl.service` 可读取服务用户的 `~/.config/openpbl/site.env`。创建目录后，将实际入口写入该文件；已有文件应合并设置，保留其他配置：

```bash
install -d -m 0700 "$HOME/.config/openpbl"
```

```dotenv
# ~/.config/openpbl/site.env；替换为自己的公开入口
OPENPBL_PUBLIC_BASE_URL=https://coteach.example.com
```

文件权限设为 `0600`。也可通过现有服务环境显式设置 `PUBLIC_BASE_URL`；两者同时存在时，`OPENPBL_PUBLIC_BASE_URL` 优先。模板将环境文件标为可选，以兼容已有服务配置，但应用不再提供默认站点域名：两项都为空时，在读取凭据、连接数据库和执行迁移之前退出。环境文件由 systemd 读取，直接在终端运行启动脚本时需另外传入相应变量。

更新已安装服务前，先核对实际站点地址、`systemctl --user cat openpbl.service` 及现有 drop-in；保留数据库、只读线程、代理、日志和 `OPENPBL_RUNTIME_BUILD_ID` 等环境设置。单纯替换模板不会迁移旧模板内的站点地址，须先保存到 `site.env` 或既有配置中，再按更新流程重新加载服务。该文件随本机完整备份保存，恢复说明见[备份与恢复](backup/README.md)。

### 独立站点与域名切换

同一顶级域名下的校园站点与公网独立系统必须分别配置 `PUBLIC_HOST`、站点地址和 `OPENPBL_DEPLOYMENT_ID`（例如 `campus` 与 `public`）。部署标识会隔离 JWT audience 和登录、密码重置 Cookie；HTTPS 生产部署使用 `__Host-` Cookie，保持 `Secure`、`Path=/` 且不设置父域 `Domain`。Web、课程生成 worker 与只读线程使用相同标识。各系统继续使用独立数据库、Redis、文件目录及密钥，不复制校园业务数据或配置作为公网空站点。未设置部署标识的既有部署保留原认证合同。

切换前先配置新域名 DNS 和有效证书，检查存量资源中的绝对地址，保留恢复点，再同步网关及 Web/worker 的站点环境和运行版本。网关只接受配置的 Host；HTTPS 同时核对 SNI，错误域名返回 `421`，HTTP 重定向固定到本站域名。应用的生产浏览器来源也仅允许配置的站点地址，不能用旧域名跳转、跨域放行或共享 Cookie 连接两套独立系统。网关健康检查须携带配置的 Host，同机其他独立站点按各自虚拟主机维护。

浏览器存储按 origin 隔离，改域名后需要重新登录；旧域名下尚未上传的本地草稿不会自动迁移，也不要批量删除。将旧域名交给新系统前，应先确认旧客户端的待提交记录已经处理；新系统使用独立账号与课程标识，避免将历史浏览器记录当作新系统待提交数据。内网站点通常需要 DNS-01 申请证书；手动 DNS 验证的证书不会自动续期，续期须再次验证或配置 DNS 提供商的自动化插件。

生产投屏探针 `scripts/verify-projection-http-contention.mjs` 的 full 模式需显式传入与 `OPENPBL_PUBLIC_BASE_URL`（或 `PUBLIC_BASE_URL`）一致的 `CAPACITY_BASE_URL`，并加载本站部署标识；目标不一致时在读取本机密钥前退出，所有探针请求禁止跨站重定向。历史只读核对与精确清理工具中的旧域名属于历史工件合同，不随站点切换批量替换。

在带有匹配校验标记的临时数据库、独立密钥和回环地址上，可按探针文件头提供隔离参数，并设置 `PROJECTION_CONTENTION_MODE=incremental PROJECTION_CONTENTION_MODES=learning PROJECTION_CONTENTION_STUDENTS=30 PROJECTION_CONTENTION_ROUNDS=10`。每个进程建立一个隔离班级和两个教师连接，多班共用同一测试服务，各进程需使用独立报告目录。默认每轮同时读取状态和投屏、发送心跳并保存进度，核对全员投屏送达、学生回读和每人每轮回执。验收包含首轮，另列首轮以后的耗时。该测试不计入真实校园网络和音视频分发。

## 两套独立系统同步代码

校园和公网共用私有仓库 `https://github.com/050603/CoTeach` 的 `master`。日常功能在 `codex/<功能名>` 分支完成相关检查，经 GitHub 合并到 `master` 后，两端按需更新。不要用长期的 `campus`、`public` 源码分支保存域名差异，否则核心功能会逐渐分叉。仓库已有 push/PR 的 CI；代码提交与服务器发布分别执行，push 不自动重启课堂。

| 内容 | 同步规则 |
| --- | --- |
| 应用、组件、数据库迁移、依赖锁、静态素材与部署工具 | 通过 GitHub 同步 |
| 域名、站点入口、部署标识、供应商与网络配置 | 各机维护 `~/.config/openpbl/site.env`、忽略的 `.env.production.local`、`deploy/.deploy.env` 和已安装的 unit/drop-in |
| 数据库、Redis、教材、课堂、上传文件、账号、备份及密钥 | 各机独立保存，不通过 Git 同步 |

例如校园使用 `OPENPBL_PUBLIC_BASE_URL=https://campus.coteach.cn`、`OPENPBL_DEPLOYMENT_ID=campus`；公网使用自己的规范入口（如 `https://www.coteach.cn`）、`OPENPBL_DEPLOYMENT_ID=public`。JWT、Provider 加密密钥、数据库和存储继续独立，不能将校园配置直接复制到公网。公网首页的校园版入口和公告由共享组件渲染。

### 校园开发端

只配置当前仓库，不修改全局 Git 设置。`coteach` 是本机指向 GitHub 的 remote 名；其他机器用自己的 GitHub remote 名：

```bash
node scripts/update-from-github.mjs --configure --remote coteach
```

此命令设置默认推送源、目标分支、`push.default=simple` 和 `pull.ff=only`，并校验来源确为 `050603/CoTeach`。保留既有其他 remote。提交前审查具体源码与暂存区，按[提交范围检查](../docs/agent-workflow.md#提交检查)排除配置、数据和其他任务改动；功能分支合并后再发布。开发工作区有未提交修改时仍可检查远端版本，更新入口会报告阻塞并保留修改。

### 公网端一次性配置

公网服务器使用独立的只读 GitHub Deploy Key；不要复制校园开发端的 GitHub 写入凭据。已有可拉取 `050603/CoTeach` 的只读 key 可以继续使用。

在公网服务用户的 `~/.config/openpbl/site.env` 中配置公网部署标识和实际校园版地址。

```dotenv
OPENPBL_DEPLOYMENT_ID=public
NEXT_PUBLIC_CAMPUS_ENTRY_URL=https://campus.coteach.cn
```

同一服务用户从任意工作树执行 `pnpm build` 时，构建都会从这个文件读取校园版地址，并优先于工作树 `.env*` 和终端里的同名变量。公网部署要求该地址为无凭据的 HTTPS URL；校园站点可省略此项。修改地址后须重新构建。

先在公网项目目录审查 `git status --short`。若首页入口、公告等还有未提交改动，先将它们整理成共享源码变更并合入 GitHub；不要执行 `reset --hard`、`clean` 或用同名文件直接覆盖。待这些改动已同步、工作区干净且本地提交未分叉后，首次取得本更新工具：

```bash
cd /home/lkj/coteach
git remote -v
git pull --ff-only origin master
node scripts/update-from-github.mjs --configure --remote origin
node scripts/update-from-github.mjs --check
```

这里的 `origin` 必须指向 GitHub CoTeach；公网的源名称若不同，替换为实际名称。工具会拒绝 Gitee、其他仓库、本地未发布提交、功能分支、未提交修改和目标提交误收录的忽略文件，不自动 stash、rebase 或清理。检查仅更新 Git 远端引用，不改变源码、实例配置或运行服务。私有配置和数据已被 `.gitignore` 排除，检查不要求删除这些文件；真正 checkout 时也用 `--no-overwrite-ignore` 防止覆盖本机文件。

### 日常更新

先检查，再在适合重启的时间执行更新；有数据库迁移时先完成本站备份并审查兼容性：

```bash
pnpm sync:check
pnpm sync:update
# 非 3000 端口：pnpm sync:update --port 3100
```

更新解析 GitHub 分支的完整 SHA，调用 `deploy/deploy-systemd.sh`。脚本保留本机配置，以干净 checkout 切换到该 SHA，安装锁定依赖并构建不可变 release。配置了校园版地址时，构建准备和发布都会检查待运行版本的首页 HTML，确认存在文字为「校园版入口」、地址与配置一致的链接。缺少链接或目标地址不符会在写入运行版本配置、重启服务前终止。校验通过后，脚本分别写入 Web 和 worker 的 `90-openpbl-release.conf`，验证有效配置，再切换两服务。原有其他 drop-in、`site.env`、Nginx、证书、数据库和文件不被覆盖；旧的 `40-runtime-build.conf` 可以保留，专用新 pin 具有后续排序。若 `EnvironmentFile` 等仍强制其他 pin，脚本在重启前拒绝并恢复本次 pin 写入。

必需服务为 Web 和课程生成 worker；只重启部署前已运行且属于本项目的辅助服务，避免将校园 NAT64 和本地模型要求强加给公网主机。相应活跃服务才参与辅助健康检查。首次安装辅助服务或依赖发生变化时，仍按[首次部署](#首次部署)安装，更新工具不替代环境安装。

部署验收检查两个 MainPID 实际目录和构建编号、存活与带令牌的就绪探针、PDF.js 资源、当前 worker 的 PID 和 systemd InvocationID 对应的就绪日志，并核对本站 PostgreSQL 中唯一的课程生成领导锁及持锁连接名称。已启用且属于本站的代码运行器还须通过 `/health`。更新用户需要能读取自己的用户服务日志。探针默认读取项目的 `deploy/secrets`，代码运行器默认使用 3002 端口，站点覆盖时在执行更新命令的环境同步设置 `OPENPBL_SECRET_DIR`、`OPENPBL_CODE_RUNNER_PORT`。探针从文件读取令牌，不将其放入参数或日志。之后还应从本站域名验收登录及受影响功能。构建失败不会重启当前服务，但源码 checkout 已指向目标 SHA；排查完成前不要另行重启依赖源码的辅助服务。迁移使用本站数据库执行 `migrate deploy`，不清库；切旧代码不能撤销已执行的数据库迁移，失败不会自动宣称回滚成功。

### 运行目录留存预览

运行 `python3 deploy/preview-release-retention.py` 只输出本项目的候选清单和估计字节数。默认保留最近 30 天、最新 3 个有完成标记的构建、当前 staging、同用户进程工作目录和打开文件所用版本、用户服务与站点配置里的显式固定版本。不完整或无法辨认的目录也保留。用 `--days 60` 延长保留期，用多个 `--keep BUILD_ID` 指定外部站点、手工回滚点和静态资源仍在使用的构建。

估计值只计单链接普通文件占用的磁盘块。共享块、快照、压缩和挂载点会影响实际回收量。应用外的代理、动态环境文件、其他用户以及仍在旧页面的浏览器需要另行核对。报告没有删除命令，不能用它直接批准清理。回收前先核对全部站点、历史 PDF.js 模块及 worker 的完整配对、回滚演练和备份回读。

## 更新流程

1. 备份 PostgreSQL、上传文件、课堂数据和 `deploy/.deploy.env`。保留原 `PROVIDER_ENCRYPTION_KEY` 与 `JWT_SECRET`。
2. 首次安装或辅助模型依赖变化时，运行 `python3 scripts/setup-survey-nlp.py` 和 `python3 scripts/setup-speech-alignment.py`。应用更新运行 `pnpm install --frozen-lockfile`，完成相关检查后执行 `pnpm build`。
3. 构建成功后运行 `node scripts/run-next-production.mjs prepare`，生成不可变运行目录。核对待执行迁移；新版本将 Prisma CLI、平台对应的 schema engine、schema、迁移目录与锁文件一起封存到 `release-migrations/` 并校验摘要。systemd 只执行所选不可变版本内的迁移。历史版本没有迁移包时跳过迁移，要求对应 schema 已存在。工作区的 `pnpm db:migrate:prod` 是独立管理命令，不能用于重启历史版本。
4. 安装或更新 `deploy/systemd/` 下的应用、代码运行器、`openpbl-survey-nlp.service`、`openpbl-speech-alignment.service` 和 `openpbl-outbound-proxy.service`，执行 `systemctl --user daemon-reload` 后重启服务。
5. 检查上表服务健康、应用实际运行版本，再完成教师登录、学生加入与相关课堂功能冒烟。代码运行器变化时同时重启并验证其独立服务。

已安装服务的应用更新命令：

```bash
pnpm build
node scripts/run-next-production.mjs prepare
systemctl --user restart openpbl.service openpbl-course-generation.service
curl --fail http://127.0.0.1:3000/api/health/live
```

逐步执行，前一步失败时停止后续切换。构建或准备失败保留当前运行版本；健康检查失败不能宣称页面已更新。纯文档和不进入运行产物的工具修改无需重启。

上述手动命令适用于 Web 和课程生成 worker 均未固定运行版本的实例。有任一服务设置了 `OPENPBL_RUNTIME_BUILD_ID` 时，使用上节的 `sync:update`，或按[固定运行版本](#固定运行版本)把两项服务切到同一构建后重启。验收时同时核对两个服务的 MainPID 工作目录、网页健康及生成 worker 的就绪日志。

学生草稿在发送前保留按账号与课堂隔离的本机待确认请求，刷新后先验证身份，再以原请求编号和原内容取得回执。退出或切课不会删除未确认请求，返回原账号与课堂后继续恢复；不要通过清空整站浏览器存储处理保存异常。真实版本冲突保留本机与服务器两份内容，页面提供对比、选择和下载入口。浏览器存储不可用时明确显示未保存状态，须保留页面并导出当前内容，不能将另一项操作的成功视作全部草稿已确认。

`pnpm build` 在全部检查通过后自动准备 `.openpbl-runtime/releases/<BUILD_ID>` 不可变运行目录，再退出成功；`prepare` 可以重复执行。`pnpm start` 也会先在锁内准备版本，只把完成的运行路径交给服务进程，不在服务运行期间持有构建锁。健康检查通过后，还应核对实际运行目录的 `BUILD_ID` 与本次准备的版本一致。

生产构建、类型检查和发布准备共用 Git 公共目录中的 `openpbl-production-task.lock`。源码包使用 `.openpbl-runtime/production-task.lock`。并发操作在写入前以退出码 75 结束，锁随进程退出释放。Linux 宿主需要 `flock`（util-linux），构建镜像已安装。

已安装 `openpbl.service` 的 Linux 宿主把构建和类型检查放进 systemd scope，按 `MemAvailable` 为线上业务额外保留 2 GiB。进程组最多分配 8 GiB，Node 堆最多 6 GiB。可用内存不足 8 GiB、用户管理器不可用或显式堆设置超出预算时，构建在切换服务前结束。生产 Webpack 使用冷构建，避免展开大型磁盘缓存造成短时内存峰值。

构建会同步被 Git 忽略的文档解析器和 PDF.js，在 `.next-build/public` 保存本次公共资源快照，并对公共文件、浏览器 chunk 和三个后台 worker 记录 SHA-256 清单。`prepare` 只复制本次快照，完成文件和依赖检查后才写 `.release-ready`；后续工作区清理不能改变已构建版本。启动时优先选择校验通过的完整运行目录，不把暂存目录里刚出现的 `server.js` 当成构建完成。不能仅凭 `/api/health/live` 成功判定 PPT/PDF 预览可用，还需检查模块 MIME 和实际课件加载。

PDF.js 主模块与 worker 使用 `src/lib/browser/pdf-runtime-version.json` 固定的同一版本目录；升级依赖时同步更新该文件，版本不一致会使同步失败。宿主发布会从保留的完整运行版本携带旧的 PDF 版本目录，避免长驻课堂在升级后混用主模块与 worker；旧固定 URL 继续供已有页面使用。成功加载的模块共用，明确的网络加载失败最多重试一次，失败不会永久缓存。

### 固定运行版本

需要人工恢复明确的上一可用构建时，`openpbl.service` 支持 `OPENPBL_RUNTIME_BUILD_ID`。它只选择现有 `.openpbl-runtime/releases/<BUILD_ID>`，校验非空安全字符、真实目录与可读 `server.js`，以及 `.release-ready` 和内嵌 `.next-build/BUILD_ID` 都与指定编号一致；新版本同时核对资源清单，旧版本至少检查文档解析入口与 PDF.js 主模块、worker。缺资源或坏 pin 会在读取密钥、连接依赖或执行迁移前失败，不会悄悄选择别的构建。它不要求旧版本具备新的 Monaco 清单，不创建构建、不自动回滚。未设置时选择已完成且校验通过的运行目录；显式空值会拒绝。CI 部署在重启前核对显式 pin 与本次构建是否一致，不一致时保留运行服务并明确报错。

先确认目标代码与当前数据库迁移、已接收后台任务的格式兼容，并保留配套备份。已部署独立生成 worker 的实例应先核对两个服务现有的 drop-in 与环境文件，保存原配置，再同步设置同一个构建编号。正式更新使用 `sync:update` 自带的有效配置检查。以下从仓库根只读核验已准备构建及其 worker 产物。

```bash
runtime_server=$(node scripts/lib/production-runtime-release.mjs "$PWD" "${OPENPBL_RUNTIME_BUILD_ID:?设置要校验的 BUILD_ID}") &&
test -s "${runtime_server%/*}/workers/course-generation-worker.mjs"
```

校验通过后，手动切换时更新两个服务各自生效的版本配置。常规部署管理的是两个 `90-openpbl-release.conf`。执行 `systemctl --user daemon-reload`，核实两项服务的有效版本相同，再执行 `systemctl --user restart openpbl.service openpbl-course-generation.service`。检查网页健康、worker 就绪和两个进程的运行目录，完成任务恢复检查。服务继续通过原 launcher 加载配置、等待依赖，并按所选版本的迁移包启动。

解除固定版本前先验收待运行构建。同步恢复两项服务的原版本配置，再重新加载、重启并核对运行目录和健康。保留原有的其他 drop-in。隔离回归入口为 `node --test scripts/lib/production-runtime-release.test.mjs scripts/lib/course-generation-worker-runtime.test.mjs`。

### 静态资源与流式代理

校园内网课堂应让学生终端的 DNS 将证书对应域名解析到服务器内网地址，并统一通过该 HTTPS 域名进入；同一 Wi-Fi 不等于相同出口 IP，也不代表每台设备独享无线带宽。不要用公网测速结果推断终端到课堂服务器的吞吐量。普通 HTTP 内网入口缺少 CacheStorage 等能力时，课堂仍走原有 HTTP 媒体和学习记录上传；缓存不能成为入课前提。浏览器的 `navigator.onLine` 只是网络提示，不能代替校园服务器的实际可达性；必要的身份、课堂和学习记录请求保留有界恢复，不因外网检测失败永久停止。

同源课堂资源无需绕行公网；当前讲解优先，后台仅有界准备当前及下一页，学习记录使用独立待确认队列。Nginx 的同 IP 上限覆盖整班并发，应用仍按身份检查权限和写入速率；`/ws` 必须显式转发 Host、真实来源 IP 和协议，因为 location 内的升级头会覆盖上层头配置的继承。

隔离并发验收可设置 `PRELAUNCH_STAGE2_NETWORK=1 PRELAUNCH_WEBSOCKET=1 PRELAUNCH_REAL_PROVIDERS=0 STAGE2_NETWORK_INGRESS=nginx STAGE2_NETWORK_PROFILE=campus STAGE2_NETWORK_STUDENTS=40` 运行 `pnpm exec tsx scripts/verify-prelaunch-functional.mjs`。`campus` 默认模拟全班共享 100 Mbps、10 ms RTT，可用 `STAGE2_NETWORK_MEGABITS` 和 `STAGE2_NETWORK_RTT_MS` 填入现场测量值；这些参数是模拟输入，不是实际 Wi-Fi 验收。保留原 `shared` 的 10 Mbps/100 ms 弱网基线及所有延迟门槛；实际 AP 的干扰、漫游和设备分布仍须现场验证。

新页面通过 `/_next/static/openpbl-runtime/monaco/http-v2/<版本>/<完整 SHA>/vs` 加载 Monaco。版本化前缀使浏览器重新获取带正确压缩标头的资源。旧页面原有的静态地址和 API 地址继续读取同一份文件，构建和 `prepare` 都会核验清单与文件内容。升级锁定依赖时需同时审查 [资源清单](../src/lib/browser/monaco-runtime-manifest.json)，生成文件不纳入源码。生产编辑器入口使用 [独立 bundle 清单](../src/lib/browser/monaco-browser-bundle-manifest.json) 固定的 104 个具名 AMD 模块，按静态依赖顺序连接；模块列表、原资源树与派生文件分别校验 SHA。入口使用 bundle 的 SHA 地址，CSS、语言、加载器及 worker 保留原资源树地址；原 151 个资源和旧 API 仍可用。依赖升级后若清单未同步，发布会明确失败。

身份、gzip 和 Brotli 表示中的小文件共用现有公共资源正文缓存（最多 8 MiB、256 项、单项 512 KiB），每次先核对文件元数据，同资源并发读取合并；大文件与入口 bundle 独立流式传输，取消一个响应不影响其他客户端，HEAD／304 不读取正文。Nginx 的 `/_next/static/` 规则优先于扩展名规则，并保留 Next 对成功文件和缺失文件分别给出的缓存头。公开缓存只用于这些固定公共资源，私有教材和成果仍按各自权限读取。

AI 课堂右侧编辑接口 `/api/openmaic/agent/edit` 使用 SSE。所有 Nginx 模板须将其纳入流式路由，关闭代理缓冲与 gzip，并使用 300 秒读取超时；接口在模型或工具尚无新输出时每 15 秒发送注释心跳，并返回 `X-Accel-Buffering: no`。不能将工具等待期间的无输出视为请求已完成，也不能通过自动重放整次编辑来恢复断线，以免重复应用已完成的修改。

## 后台任务与健康检查

学生文档的自动段落批注已停用，`DOCUMENT_AI_PROACTIVE_REVIEW_ENABLED` 不再控制或恢复该功能。旧自动批注和恢复接口返回 HTTP 410 与 `DOCUMENT_AUTOMATIC_REVIEW_RETIRED`；共享执行器启动时将遗留待执行文档审阅标为取消，保留原输入、历史批注与审计。学生主动发起的文稿检查、讨论和辅助任务继续可用，编程工作区不受影响。共享后台执行器的故障保留在就绪检查的 `documentReview` 诊断中，但不单独导致就绪失败。

Web 服务可单独设置 `OPENPBL_STUDENT_AI_PROVIDER=openai`，将学生随课答疑、题后个性化追问及项目组员请求交给站点中已启用并指定默认模型的该供应商。未设置时沿用原路由。只使用服务端配置，保留组织边界，缺少指定配置时不回退到其他供应商。教师预览、统一讲题、评分和课程生成继续使用原配置。变更前核实代码后台队列无待恢复任务，确认供应商代理可用，重启 Web 后用合成问题分别核对两类请求。独立运行的课程生成 worker 无需设置此变量。

代码主动审阅和代码任务建议由应用进程内的共享持久执行器处理，HTTP 202 表示任务已接收，最终完成以持久回执为准。默认合计最多8个后台执行，另有80个等待位置，每名学生串行，交互模型请求优先。等待与执行占位分别检查，不能在空闲时将执行位置当成额外等待位置；租约恢复或降低并发配置时保留全部已接收任务，暂时超出等待上限则停止接收新任务。输入、执行租约和准备结果保存在 `AiTask`，应用重启后接管未完成任务；准备结果已保存时只恢复数据库提交。真实模型执行最多自动恢复三轮，每轮保留原有模型与结构修复预算；仍失败时页面保留输入和明确重试入口。本地容量等待不消耗模型失败预算。

代码后台请求在发送前持久保存客户端编号与完整载荷；服务端用 `AiTaskRequestAlias` 保留每个编号、原始载荷及其任务映射，继续按原模型输入去重。丢失202后先查原编号，不用新编号猜测旧请求是否提交。同编号异体在所有动作的副作用前拒绝。明确重试使用独立命令编号指向原任务，命令重放不能再次重置失败预算；原输入和准备结果不改。身份或阶段换代后，旧未完成任务保留原终态与编号，新请求可在当前授权代际创建稳定派生任务；同代际继续去重，已完成的相同模型输入继续复用。浏览器只将匹配当前身份、课堂及代码／运行版本的结果应用到界面，完成通知仅提示查询真实回执。

任务失败后记录审计、安排恢复的过渡期仍保留租约和执行占位，查询继续返回处理中并附真实诊断；清除租约后才成为终态失败。取消保留原输入和准备结果，并阻止旧执行者继续提交或恢复该任务。最老任务年龄包含这些尚未结束的保留任务，等待数量将已过期或缺失租约的执行任务计入恢复等待。

当前模型准入计数属于同一应用进程，运行时与后台执行器共享容量池。不要直接拆出第二个 AI 进程或并行启动多个生产应用实例来增加执行器；增加实例前须先实现跨进程统一准入。`/api/health/ready` 检查已启用的关键工作器，`/api/health/live` 只证明进程存活。审阅排队、租约接管、准备结果提交恢复、外部内存及各路由的操作延迟由受令牌保护的 `/api/metrics` 暴露；采样缺失保留未知状态。

就绪响应中的 `dependencies.llm.okScope=configuration` 明确说明该项 `ok` 沿用供应商配置检查。独立的 `networkReachability` 为 `reachable`、`unreachable` 或 `unknown`；所有 HEAD 共用两秒预算，未配置探测地址或预算用尽时保留未知。HEAD 收到响应只证明网络可达，`modelExecution=not_checked` 表示没有执行模型；供应商调用是否成功仍应检查真实任务回执、错误指标和相关功能验收。

### 全机进程 I/O 历史

需要区分应用、PostgreSQL 和系统进程的读盘时，安装发行版 `sysstat` 包，然后运行 `sudo ./deploy/install-process-history.sh <日志读取用户>`。该入口安装独立的系统级 `openpbl-process-history.service`，每 30 秒记录所有进程的 CPU、RSS、缺页与物理读写速率；不依赖应用或 SSH 会话存活，不采集完整命令行和环境变量。用户级 `pidstat`/`atop` 无权读取其他账号的 `/proc/<pid>/io`，缺失数据不能按零读盘解释。

日志写入 `/var/lib/openpbl-process-history/pidstat_*.log`，目录为 root 与指定用户主组所有、0750，文件为 0640；每轮最长一天，启动下一轮时清理超过七天的本服务日志。用 `systemctl status openpbl-process-history.service` 检查运行状态，等待首个 30 秒样本后核对 PostgreSQL 和 root PID 的 `kB_rd/s`、`kB_wr/s`；与 `sar -r -B -b -q`、云盘曲线使用同一时间窗口关联。采样间隔内退出的短进程可能遗漏，这些日志不能重建启用前的进程归因。

### 可选的课程只读线程

`OPENPBL_COURSE_READ_WORKERS` 默认 `0`，可显式设置为 `1` 或 `2`。启用后把课程列表、课程状态、事件游标和投屏状态四类 GET 交给同一应用进程内的 Worker threads；每次执行仍重新核验会话版本与当前访问权限，主进程保留 HTTP 认证边界、响应与指标。主进程继续处理所有写入、模型调用和持久审阅，后台 AI 的8个执行位置和80个等待位置不增加。它不启动第二个 Next 进程或新端口，不能把线程配置本身称作课堂性能验收通过。

每个读取线程最多同时处理 16 个请求，总等待队列上限 256，单个课堂最多占 240 个等待位。排队时优先安排在途读取较少的课堂，同等条件下优先投屏。最早等待的请求最多被越过三次。超出容量时返回 HTTP 503 和 `Retry-After: 1`，客户端取消已发往线程的请求后，实际执行结束才归还名额。班级标识只用于调度，访问校验仍由每次读取独立完成。

启用必须同时指定 `OPENPBL_COURSE_READ_CONNECTION_BUDGET`、`OPENPBL_COURSE_READ_PER_WORKER_CONNECTIONS` 和 `OPENPBL_COURSE_READ_DATABASE_URL`。只读URL须使用专用身份，主机、端口、数据库及 `public` schema 与主URL一致。运行时保留原 `DATABASE_URL`，仅给主 Prisma 客户端计算剩余连接数。例如总预算57、每线程16时，关闭为主57，两个线程为主25＋只读2×16；对照验收还须让两臂的原主URL均显式带 `connection_limit=57`，不能比较两个不同总池预算。

使用受权的数据库管理员连接运行下面的运维入口。它不会安装 drop-in、重启服务或运行迁移；正常应用启动仍执行原迁移与依赖检查。把路径替换为该宿主的实际绝对路径，私有文件放在不可变 release 目录之外：

```bash
node scripts/provision-course-read-role.mjs \
  --database-url-file "$PWD/deploy/secrets/database_url.txt" \
  --environment-file "$HOME/.config/openpbl/course-read.env" \
  --workers 2 --connection-budget 57 --per-worker-connections 16
```

该入口生成专用 `openpbl_course_reader` LOGIN 角色，授予目标库 CONNECT、`public` USAGE及表 SELECT，并为当前迁移拥有者设置后续表的 SELECT 默认权限；迁移由其他拥有者创建表时需重新授权并复验。角色没有超级用户、创建数据库/角色、复制、绕过RLS、角色成员、对象所有权和永久CREATE或表列DML/序列写权限，默认事务为只读。PUBLIC 的 TEMP 权限可以保留，不能声称任意SQL下连临时对象也无法创建。若现有PUBLIC等权限仍让角色获得永久CREATE或写权限，工具拒绝启用，不修改其他用户的PUBLIC权限。

初次生成的密码先写入0600私有文件并保持线程关闭，角色和实际登录验证通过后才写入启用值；失败时不要重启服务，修复后以同一路径重跑。后续执行保留同一密码，不覆盖未标记的既有角色，不输出数据库URL或密码。私有文件须由服务用户拥有，目录不能让其他用户写入；不要将其提交、复制进构建或放进公开日志。

验证成功后，按本机的发布流程准备构建，再创建独立的 systemd drop-in：

```ini
# ~/.config/systemd/user/openpbl.service.d/50-course-read.conf
[Service]
EnvironmentFile=%h/.config/openpbl/course-read.env
```

随后按原更新流程 daemon-reload、重启并核对构建、readiness及实际只读线程状态，再验收保存与读取。关闭时只移除本次的 `50-course-read.conf`，保留其他 drop-in，重新 daemon-reload和重启；若另有配置仍设置该组变量须一并核对。保留私有文件和专用角色可供回退后复用，不直接删除数据库角色。

课程备份会包含只读角色的授权ACL。隔离恢复验收在同一独立PG实例中恢复到 `acceptance_restore`，重新授权并生成指向恢复库的只读URL，不复用源库URL；完整模型数据对账仍须通过。恢复到另一PG实例时，先按审核的角色恢复步骤建立相同角色，再恢复带ACL备份并重新授权验证，不能用忽略ACL错误或指回源数据库代替恢复。工具回归入口为 `node --test scripts/lib/course-read-role.test.mjs scripts/lib/classroom-acceptance-restored-app.test.mjs`。

## IPv6 主机的模型出站

服务模板针对 IPv6 出站宿主配置 NAT64 出口，这是可选部署方式。`openpbl-outbound-proxy.service` 是仅监听 `127.0.0.1:19999` 的 HTTPS CONNECT 代理：它通过多组 DNS64 节点解析并并行选择可用 NAT64 路径，连接内容仍由目标站点 TLS 端到端加密。采用此模板时，应用服务显式依赖该代理，并在启动、部署和运行健康检查中验证到 `api.deepseek.com:443` 的 TLS 链路；出口由服务配置管理，不依赖 SSH 或桌面会话的临时端口。

能够原生访问模型服务的 IPv4/双栈宿主不必部署 NAT64。安装前从应用 unit 的 `Wants`、`After` 中移除代理服务项，移除对应的 `ExecStartPre` 探测及 `OPENPBL_OUTBOUND_PROXY`、`OPENPBL_DEEPSEEK_PROXY`、`OPENPBL_NAT64_PREFIXES` 配置，并核对已安装 drop-in、Provider 配置和部署检查是否仍引用旧代理。其余辅助服务依赖保留；切换后按真实模型、媒体和向量入口验证直连。当前 `deploy/deploy-systemd.sh` 的服务清单和健康检查也包含此代理，使用该自动部署入口前须同步适配服务清单，不能直接套用默认流程。已有 IPv6 部署继续保留原代理及前缀，不应随模板更新自动移除。

默认 DNS64 节点可用 `OPENPBL_NAT64_DNS_SERVERS`（逗号分隔 IPv6 地址）替换为运营方自建节点；允许的 HTTPS 目标可用 `OPENPBL_NAT64_ALLOWED_HOSTS` 收窄为逗号分隔的域名或域名后缀。生产环境优先使用有可用性承诺的自建或运营商 NAT64，切换时无需修改应用代码。

若宿主机已能原生访问特定服务，可在该代理的 systemd drop-in 中配置 `OPENPBL_NAT64_NATIVE_IPV4_HOSTS=api.deepseek.com`，仅为列出的完整域名优先尝试 IPv4，连接失败后仍回退 NAT64。默认不启用，不改变其他服务商的出口；代理仍绑定环回地址、遵守原有目标白名单，并保留目标域名的端到端 TLS 校验。更新配置后重新加载 systemd、重启代理并通过 `/health/ready` 验证实际链路。

经显式代理发送的模型请求使用独立 CONNECT 隧道，接收完整流式响应后关闭，避免后续页面复用已老化的上游连接。不要改回默认长连接复用而只增加生成重试次数。代理为每条隧道记录关闭来源、持续时间、上游地址、传输字节数和错误码；用 `journalctl --user -u openpbl-outbound-proxy.service` 对照应用错误时间排查 `connect-error`、`upstream-error`、`upstream-end` 或 `client-end`。日志不包含请求正文或密钥。`/health/ready` 只证明当前能建立 TLS 链路，不代表完整长课程生成已通过验证。

教师与学生共用的文本模型、TTS/ASR、图片/视频、PDF 和教材向量请求统一使用服务器托管出口；本机地址与 `NO_PROXY` 排除项保持直连。应用服务清除会话继承的 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`，生产出口使用 `OPENPBL_OUTBOUND_PROXY` 或服务商显式代理配置。DNS64 查询默认有 2 秒上限（`OPENPBL_NAT64_DNS_TIMEOUT_MS`），相同域名的并发查询合并，失败不会进入缓存。

需要单独控制 OpenAI 出口时，可将托管语言供应商 `openai` 的 `proxy` 指向独立的本机 HTTP CONNECT 代理。官方 `api.openai.com` 的 HTTP 请求（含 Speech API）和 Realtime TTS WebSocket 共用该配置，优先于默认部署出口；其他供应商及本机、`NO_PROXY` 地址保留原有路由。代理关闭时 OpenAI 请求直接报连接失败，不回退默认出口或自动开启代理。Mihomo 应仅监听回环地址，关闭 TUN、系统路由与 DNS 接管，并按需手动启停；不要为接通 OpenAI 修改全局代理变量。

浏览器媒体下载保留独立 SSRF 校验与 DNS 地址绑定，使用 `OPENPBL_NAT64_PREFIXES` 配置运营者信任的 NAT64 `/96` 前缀，将已经校验的公网 IPv4 合成为固定 IPv6；TLS 仍校验原始媒体域名。服务模板列出的前缀属于当前公网 NAT64 出口，迁移到原生双栈服务器时可移除，切换自有 NAT64 时应同步替换。不能用普通代理转发替代此接口的地址安全校验。

脱离 SSH 运行需确保用户已启用 linger（`loginctl show-user "$USER" -p Linger`），`openpbl.service` 已启用开机启动，依赖端口由 systemd 服务托管；本地 Ollama 也应由系统服务托管。AI 设置不应引用电脑上的端口或 SSH 临时转发。验收除健康检查外还应包含文本流式回答、语音合成/识别、媒体下载和教材向量调用；认证失败应修正相应服务商的 API Key 与 Base URL，不能靠增加重试修复。

## 主系统 AI 设置

主系统以自身 `DATABASE_URL` 中的全局 `ProviderCredential` 为 AI 设置来源。语言、语音、图像、视频等 Provider 的密钥、默认模型、音色和启用状态由教师端的「个人中心 → AI 服务」统一管理。迁移现有站点时恢复这份数据库，并保留原 `PROVIDER_ENCRYPTION_KEY`，确保已保存凭据可以解密；首次安装按 [Secret 配置](secrets.example/README.md)生成密钥，再配置所需 Provider。

## 课程计量与预览

课件容量与实际渲染检查使用 Playwright Chromium、播放器同源 Noto Sans SC、渲染器 CSS 与 KaTeX。首次宿主安装运行 `pnpm exec playwright install chromium`；已有系统 Chromium 可通过 `OPENPBL_CHROMIUM_EXECUTABLE_PATH` 指定。Docker 镜像已安装 Alpine Chromium 并设置该路径。浏览器不可用、容量过载与教学质量差异分别记录诊断，不能将辅助估计当成实际渲染通过。

PPT 图片版导出复用同一 Chromium 启动配置，访问本机 `/internal/slide-export`，使用播放器组件逐页原生截图；该页面默认不载入课程，由隔离浏览器在内存中提供单页数据，不启动讲课或写入课堂状态。默认连接 `127.0.0.1:$PORT`（缺省 3000）；特殊本机入口可设置 `OPENPBL_SLIDE_EXPORT_URL`，仅接受 loopback 地址。截图浏览器不携带用户 Cookie，媒体由已授权客户端内联，字体与页面静态资源从本机构建加载；导出失败保留明确错误，不使用另一套渲染结果替代。

当前正式生成按知识小节联合产出页面与连续讲稿，再执行原生页面编译；通用分区空间规划与 ELK 候选布局用于对应适配路径。局部修复、原稿选择和恢复遵循[生成合同](../docs/course-generation.md)，来源与计量职责见[空间设计参考](../docs/slide-spatial-sources.md)。

课程预览默认显示“未检查”；教师可主动检查，也可在权限、版本与资源完整性满足时直接确认发布。打开预览、生成完成和资源更新均不自动安排质量审核或重新生成。

课堂 PCM WAV 播放默认请求 `?audio=compact`，服务端以 Python 3 和系统 `libmp3lame.so.0` 生成 64 kbps MP3 副本，保留原音频、讲稿和时间线；Docker 运行镜像包含 `python3`、`lame-libs`，宿主需安装对应系统包。副本位于原音频旁的 `.playback-audio`，以源文件身份及编码版本区分，不能直接从媒体接口访问；每次播放仍先校验课堂权限，并支持私有缓存、强 ETag 和 Range。转码最多同时运行两个独立进程，队列等待最多 5 秒、单次编码最多 15 秒；不可用时返回可播放的原 WAV。可在上课前运行 `pnpm exec tsx scripts/prepare-classroom-audio.ts --root <CLASSROOM_DATA_DIR>` 预热，避免首次访问等待编码；命令仅生成缓存，不修改课程与原媒体。此有损播放副本减少共享出口流量，原始音频仍可用于编辑、质量审核与重新处理。

学生入课确认和课堂等待期间可在后台准备已授权的阶段二课件 JSON、图片及音频，学习不等待整课下载完成。准备清单按学生主课堂页面分组，默认只下载开头两页，播放器随后把窗口移到当前页和下一页；跳页取消旧窗口的在飞请求，已完成缓存保留供回看，未知自适应页面不扩大到整课预取。首次参加课堂必须先完成原有入课确认，准备接口不创建参与记录或绕过前测。浏览器 CacheStorage 按学生、课程、课堂及内容版本隔离，进入播放器时重新确认权限和版本；进度、答题、AI 对话和待同步记录继续走原接口与 outbox，不进入资源缓存。后台使用单队列、64 KiB Range、小流量及随机错峰，当前播放优先；清单和资源的暂态失败自动退避重试，资源保留已下载块继续传输，重试间隔最长 15 秒；隐藏或离线时暂停，权限拒绝停止自动重试。存储不可用、资源改变或准备失败均回退正常 HTTP。每课资源最多 128 MiB，六小时过期，整课结束或退出登录时释放该资源缓存；刷新、阶段切换和阶段二提前完成保留缓存，避免重复下载。此策略降低重复媒体请求，不能代替校园网实际连通性及冷启动容量验收。

## 问卷词云分析

教师可在个人中心的问卷主题云设置中切换「本地高频词」和「AI 主题聚合」。选择按教师账号保存至数据库，默认保持本地高频词；更改只影响当前教师查看问卷时的分析方式。

本地模式使用 HanLP `COARSE_ELECTRA_SMALL_ZH:20220616` 上下文分词模型，不加载自定义领域词典。普通虚词、问卷套话和泛化表达在展示阶段过滤，题干中的词降权，不改变模型分词边界。结果优先选择由多名学生提及的原词，再用信息量较高的单次词补足；它不合并同义表达。

AI 模式复用 AI 服务设置中的默认语言模型及连接配置。第一步为每份回答提取最多三个可在原文中验证的原子核心词，并拆开可独立统计的并列或复合表达；程序还会按并列位置去除“教育、课程、技术、领域”等语境后缀，但不会处理独立出现的完整概念。第二步在整道题内只归并严格同义、缩写或同一概念的措辞变体，相关概念、上下位概念和正反评价不得合并。同一回答中已经分别提取的不同证据不会被合成一个虚假主题。主题云不设十二词展示上限，主题名称必须选自第一步的原文证据，不能由模型创造或拼接。只发送题目、回答文本和匿名编号，不附带学生姓名或账号；程序校验证据映射并按学生去重计算频次，模型不生成统计数字。首次分析在后台完成，每批最多 8 份回答，每个应用进程最多 2 个并发请求，与本地推理队列分开；提词服务失败会显示不可用并延迟重试，语义归并返回局部格式异常时逐项清洗，完全不可用时继续用已验证的 AI 原词生成精确聚合词云，并在短期缓存后自动重试，不会切换到本地模式或隐藏整张主题云。

安装脚本建立 `.openpbl-runtime/nlp-venv`，复用宿主 Python 的已安装依赖，并按 `deploy/survey-nlp-requirements.txt` 安装缺失版本。需要 Python 3.10 或以上；首次安装会下载并校验模型及分词资源，之后资源位于 `.openpbl-runtime/nlp-models`。受限网络可在运行安装脚本时设置 `HTTPS_PROXY`。运行服务完全离线，缺少模型资源会启动失败，不会自动联网下载。

模型常驻 CPU，使用两线程，暖机后仅监听回环地址 3003；Nginx 不开放该端口。应用默认通过该地址访问，可通过 `OPENPBL_NLP_URL` 指定其他本机回环入口。两种模式的逐回答结果按题目、内容和模型配置缓存至 Redis（7 天）；AI 整题主题快照额外按全部回答摘要和提示词版本缓存。新增回答时可继续显示上一版主题，编辑或删除回答后不会复用不匹配的旧映射。普通请求最多等待本地推理 500 毫秒，大批量任务继续后台处理并保留已有主题云。长文本分片有重叠，频次仍按不同学生去重统计。

主题云展示全部经过排序和验证的词条，并围绕中心紧凑排布；不同学生的提及人数决定字号，同频词保持相同字号。常规数量使用碰撞布局，词数过多导致字号低于可读阈值时直接改为可滚动的完整词条并跳过碰撞计算，避免高密度场景拖慢页面。词云上方不显示状态或说明提示；看板默认显示全部原回答，点击 AI 归并后的原词主题时按已验证的学生映射筛选，题目右上角的“全部回答”按钮可清除筛选。

## 朗读时间对齐

`scripts/setup-speech-alignment.py` 要求 Python 3.13，并在创建环境或安装依赖前拒绝其他版本；已有 venv 也先核对解释器版本，不自动覆盖不兼容环境。它建立独立的 `.openpbl-runtime/speech-alignment-venv`，安装 `deploy/speech-alignment-requirements.txt` 固定的运行版本，并下载固定提交的 `Qwen3-ForcedAligner-0.6B` 到 `.openpbl-runtime/speech-alignment-models`。服务启动后完全离线，只监听 `127.0.0.1:3004`，不经 Nginx 暴露；输入限制为本机音频绝对路径、原讲稿和模型支持的语言，音频统一解码为 16 kHz 单声道且不得超过五分钟。

当前生产服务模板设置 `OPENPBL_ALIGNMENT_FORCE_CPU=1`、隐藏 CUDA 设备并限制 CPU 推理为八线程，使用固定模型、普通 attention 和 FP32 精度。CPU 模式在设备选择阶段不探测 CUDA。切换 GPU 前核对宿主驱动、实际模型兼容性和资源，再调整环境并执行真实对齐验收；服务健康不能替代触发时间误差验证。

服务启动时只检查本地模型文件并打开 HTTP 端口。首个有效对齐请求在独立子进程中加载模型，连续请求复用同一进程。最后一次对齐结束后默认空闲 300 秒，子进程退出并归还模型及原生推理内存。可通过服务环境的 `OPENPBL_ALIGNMENT_IDLE_SECONDS` 设置正整数秒数。加载和推理期间保留子进程，下一次冷请求在原有请求时限内等待加载。`/health/live` 在模型未加载时返回 `device: null`，轮询健康接口不会唤醒模型或重置空闲计时。

可选的 TITAN Xp GPU 路径使用 PyTorch CUDA 11.8 wheel 中与 `sm_61` 二进制兼容的 Pascal `sm_60` 内核。安装校验会执行真实 FP32 CUDA 运算并加载固定模型；可抛出的 CUDA 异常、wheel 不支持当前架构或模型加载失败时自动改用 CPU。推理严格单并发，应用侧按音频内容、讲稿、语言和对齐版本写入 `.openpbl-data/speech-alignment-cache`。可用 `OPENPBL_SPEECH_ALIGNMENT_CACHE_DIR` 更换缓存目录。同一应用进程按服务地址串行准入不同页面的对齐请求，排队支持取消且不消耗该片段的执行超时；跨进程遇到明确 `503/SERVICE_BUSY` 时，按 `Retry-After` 或有界延迟等待，并受既有总超时约束，不消耗技术故障的三次请求额度。其他可重试技术故障仍最多请求三次，请求、响应读取和退避共用总超时。组装阶段的对齐服务繁忙或不可达沿保存检查点继续，保留模型、语音及已验证的时间线，不授权重发结果未知的模型或 TTS 请求；同步修复仅处理未完成或指纹失效的语音。

真实课程验收使用 `pnpm exec tsx scripts/evaluate-speech-alignment.ts <人工标注.json> --no-cache`。JSON 包含 `audioPath`、原始 `text`、可选 `language`，以及至少 20 个 `{ "quote", "occurrence", "expectedStartMs" }` 人工听音标注。命令输出每个触发误差、P95、推理耗时和实时率；P95 超过 300 毫秒时以失败状态退出。

## 基础设施

当前宿主网络与域名 HTTPS 配置使用：

```bash
docker compose --env-file deploy/.deploy.env \
  -f docker-compose.prod.yml -f docker-compose.ip.yml \
  up -d postgres redis nginx
```

首次准备 [Secret 文件](secrets.example/README.md)、`deploy/.deploy.env` 和 HTTPS 证书。Compose 中有必需变量插值，包括迁移镜像标识、域名和精简备份目标；按实际启用服务准备其配置。证书初始化入口见 [bootstrap-certificate.sh](bootstrap-certificate.sh)。

Nginx 将整个 `deploy/nginx/` 目录只读挂载到 `/etc/nginx/openpbl-templates/`，避免 Git checkout 或编辑器原子替换文件后，单文件 bind 仍引用旧 inode。启动入口 [render-config.sh](nginx/render-config.sh) 只选择 `OPENPBL_NGINX_TEMPLATE` 指定的一份模板（默认 HTTPS，另支持 HTTP 和证书 bootstrap），通过镜像自带 envsubst 生成 `conf.d/default.conf`；不会把目录里的多个模板全部加载，也不会覆盖其他站点或 edge 日志 include。

HTTPS 监听使用 `reuseport`，由内核把学生的长连接分散到 Nginx worker，避免 HTTP/2 集中加载时单个 worker 的上游连接耗尽。更改监听参数后仍须按下文完整候选配置检查、reload 和实际共享网络并发验收；每 IP 的应用与 WebSocket 限额保持独立。

从旧单文件挂载迁移时，先核对实际 Compose 组合，保存容器内另外维护的 `conf.d/*.conf` 和已有挂载；检查 `docker compose ... config --quiet` 后，仅重建 Nginx：`docker compose ... up -d --no-deps --no-build --pull never --force-recreate nginx`。新增挂载必须重建容器，单独 reload 或 restart 不会应用 Compose 的挂载变更。及时恢复额外站点配置并执行 `nginx -t`，再 reload 和检查其入口；不能用重建整个服务栈代替。其他项目若把站点配置直接写入容器层，需要单独保留并按其维护流程恢复，不能将其误认为持久 bind。

目录挂载生效后，模板更新仍需明确渲染、检查并重新加载。渲染器先验证包含其他站点的完整候选配置，通过后才原子替换 `default.conf`，语法错误会保留旧文件。依次执行下列命令，任一步失败即停止；操作前仍应备份 `default.conf`，用于后续加载失败时恢复。六小时维护循环只 reload 已生成配置，不会自动发布尚未检查的模板修改：

```bash
docker compose --env-file deploy/.deploy.env -f docker-compose.prod.yml -f docker-compose.ip.yml \
  exec -T nginx /bin/sh /etc/nginx/openpbl-templates/render-config.sh
docker compose --env-file deploy/.deploy.env -f docker-compose.prod.yml -f docker-compose.ip.yml \
  exec -T nginx nginx -t
docker compose --env-file deploy/.deploy.env -f docker-compose.prod.yml -f docker-compose.ip.yml \
  exec -T nginx nginx -s reload
```

按实际配置追加已有覆盖文件。核对宿主和容器中所选模板的 `sha256sum` 相同，并从公网验证现有哈希资源、`/vendor/` 资源及缺失资源的状态和缓存头；应用健康接口不能代替代理资源验收。隔离回归入口为 `node --test scripts/lib/nginx-static-cache.test.mjs scripts/lib/nginx-template-render.test.mjs`，涉及真实 Nginx 的测试仅使用已缓存镜像，不拉取镜像或操作生产代理。

当前宿主启用监控时，在上述两个 Compose 文件之后追加 [宿主覆盖](monitoring/docker-compose.host.yml)，仅启动 Prometheus。它使用本机缓存的固定镜像，以监控令牌文件的属主运行，保留令牌 `0600` 权限；采集现有 `127.0.0.1:18082` 内部入口，面板仅监听 `127.0.0.1:9090`。先确认该端口空闲，当前操作用户与令牌文件属主一致，再逐步执行；前一步失败时停止：

```bash
export OPENPBL_MONITOR_UID="$(stat -c %u deploy/secrets/monitor_token.txt)"
export OPENPBL_MONITOR_GID="$(stat -c %g deploy/secrets/monitor_token.txt)"
install -d -m 0700 .openpbl-data/prometheus
docker compose --env-file deploy/.deploy.env \
  -f docker-compose.prod.yml -f docker-compose.ip.yml -f deploy/monitoring/docker-compose.host.yml \
  --profile observability config --quiet
docker compose --env-file deploy/.deploy.env \
  -f docker-compose.prod.yml -f docker-compose.ip.yml -f deploy/monitoring/docker-compose.host.yml \
  --profile observability up -d --no-deps --no-build --pull never prometheus
```

启动后检查实际采集目标健康、至少两轮 `up{job="openpbl"}=1`、正数采集样本及规则评估健康；面板存活不能代替采集成功。宿主配置只列已启用的应用采集，未部署 exporter 的指标仍是未知。当前没有外部通知目的地，规则状态可在本机面板/API 查看，不能称作外部通知已经送达。停止时使用相同三个 Compose 文件，仅执行 `stop prometheus`，保留数据目录。

systemd Web 默认启用 `OPENPBL_HOST_MONITORING=1`。本机备份的每分钟监测写出业务及备份卷可用比例、Web 与生成 worker 的重启次数，Web 读取本地状态并采集 Redis 内存。启用 TLS 时可在 `openpbl-local-backup-health.service` 的服务环境设置可读的 `OPENPBL_MONITORED_CERTIFICATE_FILE` 指向公开证书链文件，不要指定私钥。未配置的证书指标未知，已配置但无法读出的证书会触发缺采告警。挂载路径、作业身份、媒体文件名和凭据都不会进入指标标签。没有安装本机定时任务的站点可在 Web 环境设置 `OPENPBL_HOST_MONITORING=0`，并独立接入相应监测。

日常存储扫描先记录候选，再重新枚举数据库与文件身份。发现新增缺失、候选变化、枚举不完整或删除失败时返回非零，并暂停后续清理。首次运行没有历史基线，会将当时的缺失全部报为新增。此后按路径摘要区分新增缺失与持续缺失，观察两项指标后再判断是否恢复。运行 `scripts/openpbl-production-service.sh cleanup-data --preview` 只扫描并更新仅属主可读的候选清单，不删除、不执行上传清理、不修改日常基线或运行状态。状态默认位于 `.openpbl-data/storage-cleanup/`，自定义 `STORAGE_CLEANUP_STATUS_DIR` 时需对 Web 和清理服务设置同一目录。验收可在 `deploy/monitoring/` 中运行 `promtool test rules *.rules.test.yml`，检查模拟故障触发与恢复。接通外部通知仍需独立配置和验证。

完整 bridge 网络的 observability profile 仍使用 [原采集配置](monitoring/prometheus.yml)。不要在当前宿主直接启动整个 profile：Grafana 默认映射 `127.0.0.1:3002`，与代码运行器冲突，其余 exporter 也需适配实际端口后才能启用。异地支持绑定正式教学班的单次课堂研究备份，并保留旧账号与首课问卷手动入口，范围和有限调度见[备份说明](backup/README.md)。Nginx 的应用、WebSocket 和内部检查端口须与已安装服务一致。

可选的 [Nginx edge 日志覆盖](monitoring/docker-compose.nginx-edge.yml) 将固定课堂 API 的 Nginx 首字节到响应完成时长汇总给现有应用 `/api/metrics`。它能测到 Node 解析 HTTP 之前的等待，也包含客户端上传/响应发送时间；不能测浏览器发请求前排队、渲染或绕过 Nginx 的3000直连。后者保持未知。GET/HEAD普通读、已确定的进度/学习事件写按1秒/2秒观测；混合AI POST单独标记，不把202当审阅成功。不配置时只有监控未知，应用 readiness 不受影响。

启用前必须先完成真实隔离 Nginx 的读取权限、轮转及协议验证。不要把 Docker stdout 的50MiB×5策略当作 bind日志的轮转。该覆盖只复用已有 Nginx 容器和 reload循环，不增加监控服务：

1. 用宿主应用实际主组ID设置 `OPENPBL_EDGE_LOG_GID`；预先创建专用 `.openpbl-data/nginx-edge` 目录。覆盖启动时以容器master用户把**此目录**设为 `nginx:<应用组>`、2750，current文件0640。nginx worker能写、宿主应用通过组只读；不要让应用读取 Docker socket，也不要用0777解决权限。验证实际 UID/GID/文件新建方式，不假定已有named volume宿主可读。
2. 在现有 prod、ip、monitoring host Compose文件之后追加 `-f deploy/monitoring/docker-compose.nginx-edge.yml`；先检查合成配置和 `nginx -t`，再按现发布流程更新这一 Nginx 实例。专用http-context include仅在启用此覆盖时挂载；服务器/端点未改变。actions location另挂一个仅含edge access_log的include，保留原专用日志并避免丢继承或重复edge计数；未启用时glob为空，原行为保留。
3. 在 `openpbl.service` 的 systemd 用户服务 drop-in 中设置 `Environment=OPENPBL_NGINX_EDGE_LOG=%h/OpenPBL/openPBL/.openpbl-data/nginx-edge/current.ndjson`（路径随实际仓库调整），再按完整构建/同步流程daemon-reload及重启。`%h` 适用于此 unit 配置；若通过普通环境文件或 shell 设置，使用展开后的实际绝对路径。应用启动前读取现EOF作为这次计数生命周期起点，不能临时只在终端export后声称服务已配置。可选文件初始化和每次metrics刷新最多等待500毫秒，超时标未知且保留同一个实际I/O；迟到打开的FD在关闭后释放，不重复并发打开。这个计时器也会受到JS调度影响，不是硬实时保证。
4. 维护循环每30秒检查当前文件，达到50MiB后rename/reopen，保留5份旧文件并回收最老文件，同时保留原每6小时nginx reload。文件在检查间隔内可能超过50MiB，这不是文件系统硬配额；`maintenance.json` 超过90秒、reopen失败、采集积压或权限失效另报未知。可通过同一Compose组合 `exec -T nginx /bin/sh /usr/local/bin/openpbl-nginx-edge-maintenance once` 执行一次检查，不手动copytruncate。磁盘容量仍需正常监控。
5. collector每次最多读取256KiB/单行4KiB，重叠采集合并。轮转先读出已知旧文件字节，再从新文件头接续；没有Nginx写者关闭确认协议，因此**轮转后5分钟保守标不完整**，不宣称无损。损坏/丢代、截断、读失败也如此；已读到的慢样本仍保留并能告警，未知不会压掉已知故障。维护/collector健康且没有流量只表示日志可读，延迟仍无样本/未知。计数随应用重启，旧日志不重放为新流量。固定成功SLO路由在首次创建直方图时初始化空计数，不伪造0秒样本；通常以一分钟内至少20个真实计数增量、无重置及两次抓取判定。采集生命周期开始不足60秒时，可按本生命周期的真实绝对bucket/计数识别第一次抓取前已完成的突发；scope缺失、未知、过期及不足20个样本均不启用这条补线。

启用或退出必须同步Nginx覆盖、服务环境及指标来源；撤销时不删除旧日志证据。原Node/handler指标保留，面板须标明来源和边界，不能把本可选日志的“已读样本”当全部终端coverage。规则测试使用 `monitoring/edge-ingress.rules.test.yml`；正式30人门槛仍由相同构建完整验收判断。

不要运行 `docker compose down -v`，因为 `-v` 会删除持久化数据卷。备份与恢复演练说明位于 `deploy/backup/`。

## GitHub Actions

手动触发 [.github/workflows/deploy.yml](../.github/workflows/deploy.yml)，先执行共享验证，再通过 SSH 在服务器的专用 Git checkout 中部署本次 workflow 对应的完整提交 SHA。服务器构建应用，由已安装的 systemd 用户服务运行。

每个 GitHub environment 配置 `DEPLOY_HOST`、`DEPLOY_USER`、`DEPLOY_SSH_KEY`、`DEPLOY_HOST_KEY` secrets，以及绝对路径变量 `DEPLOY_PATH`。服务器需具备 Node.js 22、pnpm 10.4.1、Python 3.13（含 venv/pip）、Git、flock、curl 和[首次部署](#首次部署)列出的宿主工具，能够从配置的 GitHub remote 拉取提交，并已安装指向该路径的用户服务及所需 secrets。来源优先级为 `OPENPBL_DEPLOY_REMOTE`、本仓库 Git 配置 `openpbl.updateRemote`、默认 `origin`；两套系统按上节分别配置。不配置 GitHub 到服务器的 SSH 发布凭据时，保留服务器端手动更新即可；GitHub 托管 runner 不能直接连接校园私网地址。不同环境使用独立用户或主机，不能共用同一组生产服务。

首次安装服务时，核对 `deploy/systemd/` 模板中的路径与端口，按[站点地址](#站点地址与现有配置)显式配置本部署入口，再安装到用户 systemd 目录。CI 更新不覆盖这些环境配置。默认健康检查访问 3000 端口；非默认端口通过 GitHub environment 变量 `DEPLOY_PORT` 设置，并与服务配置一致。

部署 checkout 必须干净（凭据和运行数据应保持忽略），并允许切换到 detached HEAD。执行前完成上文要求的备份。脚本以 Git 锁防止同一 checkout 同时更新；构建失败不会重启当前服务。应用服务启动时执行已提交迁移，健康检查失败会明确退出；数据库迁移后不自动回滚旧代码，需根据迁移兼容性恢复。实际入口为 `bash deploy/deploy-systemd.sh <完整提交SHA> <项目绝对路径> [应用端口]`。

HTTP 上游默认保留最多 256 个空闲连接，代理空闲期限为 60 秒，仓库提供的 Next 生产启动入口空闲期限为 65 秒；Nginx、systemd、Docker 和隔离课堂验收使用相同默认值。`KEEP_ALIVE_TIMEOUT` 仍可由部署环境显式覆盖，变更时同时核对代理的空闲期限。模型执行、业务 HTTP 期限和活动请求并发沿用现有配置；空闲连接上限不充当活动任务并发上限。

变更连接策略后分别核验冷进入与复用流量、正常及取消响应、服务重启及原保存回执，并以实际浏览器的原 P95 门槛复验。上游响应中的 `Keep-Alive` 提示只说明该连接的空闲期限，不等同于模型期限或课堂已通过。

### 独立课程生成 worker

生产 Web 进程只受理设计／课程内容任务并查询状态。将 `deploy/systemd/openpbl-course-generation.service` 与 Web 服务一起安装到用户 systemd 后执行 `daemon-reload`；`openpbl.service` 的 `Wants`、worker 的 `PartOf` 使启动与版本切换同步。两个服务使用同一 `site.env`、数据目录和供应商配置。worker 读取 Web 的实际 MainPID 工作目录以跟随当前服务版本；显式 worker pin 与 Web 不同会拒绝启动。worker 从 Web 同一不可变版本启动，构建与 prepare 均校验 bundle、SHA 和脱离源码的启动检查。旧版本没有 worker 产物时拒绝启动；回滚旧版本须显式设置 Web `COURSE_GENERATION_WORKER_MODE=embedded` 并停止独立 worker。

worker 构建将模块入口交给独立依赖追踪，保留 ESM 导出元数据、已安装运行依赖、原生引擎与惰性提示文件；依赖清单逐文件校验大小、SHA 和内部链接。Next 的静态资产包含规则不能代替模块依赖追踪。构建结束先补齐 standalone，再做不可变版本复制；自检在仓库外的临时目录启动真实产物，并读取课件、互动、测验模板和片段、执行原生图片操作，不连接数据库或供应商。

默认 20 门课程可参与持久调度，同一教师的不同课程分别排位；资料准备与重图内容节点初始 4，模型初始／已验证上限 4，统一浏览器初始 1／上限 2，图片、视频初始 1，TTS 初始 2，下载初始 4。等待某类资源不占其他资源许可。管理员从“个人中心 → 课程生成”（`/teacher/settings?section=generation`）配置固定／自动模式、池范围、核心预留、共享账号组、模型子额度与压力阈值，保存采用版本 CAS；worker 每 10 秒刷新并报告实际目标、在途、等待和调整原因。`COURSE_GENERATION_ACTIVE_COURSES` 提供 worker 启动时的课程数默认值，持久调度配置载入后由其中的参与课程数覆盖；各池 `COURSE_GENERATION_<KIND>_VERIFIED_MAX_CONCURRENCY` 提供部署保护上限，资源并发另受代码最大值 64、参与课程数受代码最大值 20 约束。页面分别显示可编辑调度值、各实例实际目标与只读部署上限，并标注环境变量／系统默认来源；Web 与 worker 上限不一致时，页面按已报告的较低上限校验并提示同步。修改环境上限需重启两个服务，不能靠保存页面突破；未知供应商额度不自动扩容。不得通过把环境上限直接改为 20 代替压测。CPU、可用内存、事件循环和数据库等待共同控制新派发；供应商 429 遵守 Retry-After，缺省退让 30 秒，503 单独有界退让；指标缺失不升额。

宿主压力降额后，连续两次健康采样且存在就绪积压时，资源池每次增加当前额度的四分之一，向下取整且至少增加一位，最高回到降额前的运行基线。外部课程队列的就绪积压也计入回升判断。派发仍受共享账号、型号和冷却时间约束。设计与内容仍共用单个数据库 leader，租约与请求账本不变。

可通过本机 `COURSE_GENERATION_PROVIDER_SHORT_WINDOWS` 为经验证的供应商模型配置短窗额度。值为 JSON 数组，每条配置使用实际外发的 `modelId`，同时填写 `kind` 和 `windowMs`。可设置窗口请求数 `requests`、文本模型令牌预算 `tokens` 与 `outputTokensPerSecond`，或同时在途上限 `maxInFlight`。在途上限按账号和模型跨进程计算。已断线且结果未知的请求继续占用硬配额并保留回执。Web 和 worker 使用同一配置。估算超过文本短窗时，调度器在教师轮转到该请求时等出同模型的空窗，使用完整输入独占该模型的短窗派发。同账号其他模型仍可在共享配额内派发。短窗依据仍有执行者的请求和近期用量，账号、模型并发与 RPM/TPM 继续分别检查。

共享供应商许可需要 `REDIS_URL`，Redis 不可用时暂停新派发并保存在途结果，不能回退进程私有额度。Compose 的 Redis 使用持久 `/data`、`appendonly yes`、`appendfsync always` 与 `maxmemory-policy noeviction`。已有匿名卷升级前通过 `docker inspect` 确认 `/data` 卷，设置 `OPENPBL_REDIS_VOLUME` 为该卷实际名称后再重建容器，避免切到空卷；迁移与维护须保留在途账本，不能 `FLUSHDB`。可先在线启用 AOF、always fsync 与 noeviction，不中断已有模型请求，再核对 AOF write/rewrite 状态。账号实际共享关系通过管理员额度组明确配置，不能根据模型名猜测。有在途或排队请求持有名额时禁止迁移账号绑定身份；空闲迁移使用 Redis 栅栏与配置 CAS，旧缓存不能在新命名空间重复领取额度。普通额度、速率及压力更新仍可热保存。

Redis 额度代际与 PostgreSQL 标记共同核对。额度状态遗失时，从请求许可账本恢复仍持有名额的 reserved/unknown 项，有退还凭据或已明确结束的项释放。存在未被持久账本覆盖的 Web 请求历史时暂停并要求对账。供应商明确 finish（包括 length 截断）证明执行已结束，内容能否采用仍由生成流程校验。

排队等待本地资源池与共享名额合计默认最多 5 分钟，可用 `COURSE_GENERATION_PROVIDER_ADMISSION_TIMEOUT_MS` 配置。超时结束本次等待，使用已保存检查点响应下一次主动恢复。拿到派发许可后使用独立的输出空闲与总执行时限。归档或删除课程会在数据库中撤销队列任务的执行身份，仍在运行的进程按秒批量核对并中止对应任务。独立 worker 启动时补撤销旧版本遗留的归档任务。发送前的临时 Redis 预留在 45 秒内未获得正式派发许可即可回收，过期持有者无法继续发送。

独立 worker 每 30 秒核对仍占名额且无本机执行者的凭据。确认响应、明确拒绝或未发送后归还并发。归档或删除在同一事务记录活动执行及未结算请求所属执行的撤销时间。课程请求收到取消信号后停止续租，并最多等待 5 秒收尾。若远端结果仍未知，精确匹配账本并确认 Redis 中无执行者后，从该次撤销起满 90 秒即可回收平台共享槽位。恢复归档和延迟返回的未知结果沿用原撤销时点。旧版本在仍归档或已删除课程上留下的占用可用课程状态更新时间补算。

其他课程未知请求沿用默认 3 小时观察期。部署的模型最大执行时限超过 2 小时时，观察期至少为该时限加 1 小时。回收凭据保留远端结果、计费和原请求次数的记录。供应商仍可按自身容量拒绝新请求，平台继续应用原有退让与速率限制。没有课程账本的请求由操作员单独对账。

已由操作员确认停止的孤儿请求可独立归还并发，未知付费账目、原响应、创作次数与禁止自动重购的约束不变。使用服务的 `DATABASE_URL`、`REDIS_URL`，将明确授权的完整 receipt 数组写入忽略目录；不要用运行时所有 active 项作为清理范围。先运行 `pnpm exec tsx scripts/reconcile-provider-quota-admissions.ts --receipts <exact-receipts.json> --out <plan.json>`，默认只读取并生成计划；核对后执行 `pnpm exec tsx scripts/reconcile-provider-quota-admissions.ts --plan <plan.json> --execute --confirm-stopped "停止确认依据与授权范围" --out <result.json>`。工具核对完整 account/model/lease/epoch/kind、原检查点与任务执行身份、当前额度代际和调度配置，不清理仍处于 RUNNING 的所属任务；配置或检查点变化须重新干跑。

退还凭据保存在内部 `ProviderCredential`（`provider=scheduler`、`status=INTERNAL`、`name=course-generation-quota-admission-release:<leaseId>`）的独立不可变 JSON 证书中，分别记录操作员确认停止或课程执行已失活。证书先持久提交，再在与 Redis 重建相同的数据库额度锁下逐项归还并发。中断后可重试，重建和任务对账使用同一完整身份跳过已退还项。原请求账本依旧用于付费对账和恢复时核对历史调用次数。

管理员可用 `llmCoreReserved` 设置正文、讲稿和检测的模型预留，默认 1，设为 0 关闭。该值在本地派发与共享账号／模型额度同时生效，并随额度缩到最多“当前额度减 1”，单额度不会因预留死锁；纯动画阶段可能留一个槽空闲。请求按宿主提供的首段创作合同分类，来源正文中的标记不会改变类别。课程按原票入场。本地派发和共享队列优先处理在途请求少的教师，并在数量相同的教师间轮转。同一教师的多门课共享机会，按原票顺序选择就绪工作。共享队列只保存教师身份散列。此保护覆盖接入共享许可的课程请求，尚未接入的历史前台模型客户端不能据此声称具备完整账号保护。

失败任务状态不等于请求已经结束。明确响应、拒绝或未发送的许可按账本释放；未知请求保留原响应与已消耗次数。运维在核对真实在途、请求来源与恢复机制后，可按明确清理授权定点解除孤儿容量并记录依据；不得把未知结果改成成功、删除请求预算或通过清空全部 Redis 释放占用。解除容量本身不授权重新购买原请求。

TPM 采用保守预留：模型已配置完整上下文容量且输出上限已知时，暂按完整上下文容量计入每分钟额度，不能把正文估计或默认图片 token 数当作供应商计费上界。任一容量未知且配置了 TPM 时，在发送前明确阻断；未配置 TPM 的调用不受影响。此策略可能降低吞吐，后续只有经供应商规则核实的 tokenizer／图片计费上界才可收紧预留；不得为适配 TPM 下调实际模型输出预算。

worker 独立使用 `COURSE_GENERATION_DATABASE_CONNECTION_LIMIT` 指定的 PostgreSQL 连接池，默认 10（包含一条 leader 连接，最小 2）；它不启用 Web 的课程只读线程和相应连接池。共享供应商配置沿用主池，独立供应商数据库最多使用 2 条连接。部署时将这些连接与 Web、只读线程及其他服务一起计入数据库总预算，不能让每个进程重复领取完整 Web 连接额度。

验收先运行 `pnpm exec vitest run src/lib/course-generation/worker-scheduler.test.ts src/lib/course-generation/llm-concurrency.test.ts`。自动创建并清理独立 PostgreSQL 容器的 20 任务验收入口是 `node scripts/run-course-worker-capacity.mjs`。使用已有隔离数据库时， `OPENPBL_WORKER_ACCEPTANCE_DATABASE_URL` 指定名称含 `test` 或 `acceptance` 的专用数据库，再运行 `pnpm exec tsx scripts/verify-course-worker-capacity.ts`；它使用真实持久队列和模拟供应商，清理本次任务。该检查不代表 20 门真实模型课程的质量、供应商吞吐或浏览器验收通过。部署后检查 worker 日志中 ready、Web 健康、两个服务的相同版本及任务实际开始推进；仅 `is-active` 不证明 worker 已取得 leader lock。

`node scripts/verify-generation-job-polling.mjs --shared-quota` 使用一次性 PostgreSQL、Redis 和环回 HTTP，检验归档或删除后同账号单槽接续、未知账本和 Redis 重建。附加 `--real-time` 可实测 worker 从退场到自动扫描回收的整段等待。

真实 Redis 跨进程原子额度验收入口为 [verify-shared-provider-quota.ts](../scripts/verify-shared-provider-quota.ts)：显式指定 `OPENPBL_PROVIDER_QUOTA_ACCEPTANCE_REDIS_URL=redis://127.0.0.1:16379 pnpm exec tsx scripts/verify-shared-provider-quota.ts`（地址按实际部署调整）。脚本使用三个独立子进程和真实生产 Lua，验证账号／模型子额度、降额保留在途、429 共享退让及未知请求不按时间回收；所有键使用本次随机隔离命名空间，结束仅精确删除自有键，不读取或改写正式额度身份、不连接数据库或调用供应商。输出可重定向至 `.cache/` 留存；此检查不代替 PostgreSQL 恢复、真实供应商吞吐或课程质量验收。

真实供应商的教师上线矩阵为 `tests/course-generation-acceptance/teacher-launch-matrix-acceptance.test.ts`：显式设置 `OPENPBL_RUN_TEACHER_LAUNCH_MATRIX=1`，用 `OPENPBL_TEACHER_MATRIX_DIR` 指定 `.openpbl-runtime` 内的持久目录，再通过课程生成验收配置单独运行该文件。默认四类各五个完整四分钟原始资料微课，正常与保存后中断恢复两轮，沿用当前模型、思考配置与生产输出预算，固定四门课程／四个模型槽。`OPENPBL_LAYOUT_AUDIT_URL` 指向当前源码审查服务；供应商目录连接强制只读，课堂与检查点写入独立目录。相同目录续跑复用完整响应及检查点，结果未知或被截断的付费请求不会自动重发；`OPENPBL_TEACHER_MATRIX_CASES`、`OPENPBL_TEACHER_MATRIX_ROUNDS` 可选择有范围的核验。此矩阵禁用外部图片、视频与 TTS，覆盖设计、页面、讲稿、题目、动画与 Chromium 检查；完成、技术通过和语义质量审阅分别记录，不能用任务完成替代质量结论。

矩阵 `run.json` 固定实际小节创作策略，历史首稿续跑保留原合同；不会把旧策略响应冒称为新提示已实测。故障轮只复用正常轮中请求身份完全一致的完整付费原响应，不复制编译后的阶段或页面，重新执行编译、检查点中断和恢复，分别报告真实供应商生成与故障原响应重放；当前编译几何确实改变请求身份、没有对应完整响应时才调用供应商，按资源持久保留最多两次新增请求及原因，另报实际用量，不把它们计作原响应复用。源图和互动配置修复单独保存原响应、每种方法的付费请求身份与采用结果，同一失败源资源及其目标页面内容阶段共用持久化的两次内容调用上限，升级入口仍计入历史已发送请求。源图使用生产关系保全校验；分组或缺边含糊时回到完整原资料澄清，不由几何位置推断。互动完整保留任务与选项，只更新拥有该错误的准备大纲字段，健康页面继续复用。运行中可在持久目录写入 `drain-and-stop.json`（内容 `{}`），已加载此控制能力的验收进程将停止领取新课程并等待活动课程安全保存后退出；删除该控制文件后可续跑。不要用进程强杀代替有界排空，也不要自动重新购买仅记录已发送但结果未知的请求。完整课程已有结果时仍按当前审查版本生成独立的 `current-render-review.json`，保留历史诊断，不把重新渲染当成语义质量已通过。
