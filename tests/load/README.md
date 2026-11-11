# 课堂容量与稳定性验收

本文列出验收工具的执行范围、环境要求与报告解释；实际通过结论必须来自对应源码和构建的本次报告。日常改动先按[开发工作流](../../docs/agent-workflow.md)选择受影响检查；真实 Provider 调用和部署环境写入遵守下述范围。

## 入口选择与兼容边界

| 目标 | 入口 | 环境与结果范围 |
| --- | --- | --- |
| 改动后的混合负载补测 | `PRELAUNCH_INCREMENTAL=1` 的隔离功能入口 | 独立 PostgreSQL、Redis、应用与 WebSocket；按实际专项报告 |
| 隔离功能与联动 | `pnpm verify:prelaunch` | 一次性业务环境；功能通过不等于容量通过 |
| 历史容量证据对账与恢复 | 只读核对工具及[恢复操作单](../../docs/operations/classroom-capacity-restore.md) | 保留原报告、备份与精确清理能力 |
| 数据约束与持久队列 | `scripts/verify-research-database.mjs` 的专项开关 | 标记隔离数据库；结构验证不等于真实模型质量 |

旧三堂 90 分钟整课驱动已退役：它依赖已停用的自动段落批注，无法按当前产品合同完成验收。目前没有等价的连续三堂入口；保留的功能和短时混合补测不能作为长时稳定性或校园容量通过依据。历史报告、失败结论与备份继续保留。

研究接口的七种导出类型见[研究数据导出](../../docs/database/research-export.md)，其持久化与分页验证见[研究留存验证入口](../../docs/database/research-integrity.md#验证入口)。

## 修改后增量补测

已有报告只能按实际通过的场景及其源码、依赖和配置证据沿用。先固定候选源码和构建，再用布局脚本的场景筛选、Playwright 文件/用例筛选及受影响单元测试补测；未修改且没有受共用依赖影响的页面无需重新跑矩阵。

保存、AI 和展示的混合补测复用隔离应用生命周期：

```bash
PRELAUNCH_INCREMENTAL=1 PRELAUNCH_WEBSOCKET=1 PRELAUNCH_REAL_PROVIDERS=1 \
PRELAUNCH_REUSE_BUILD=1 PRELAUNCH_DIST_DIR=.next-build \
PRELAUNCH_E2E_EXECUTABLE_PATH=/absolute/path/to/chrome \
PRELAUNCH_E2E_BROWSER_LABEL=google-chrome \
PRELAUNCH_CHROME_EXECUTABLE_PATH=/absolute/path/to/chrome \
PRELAUNCH_EDGE_EXECUTABLE_PATH=/absolute/path/to/msedge \
PRELAUNCH_OUTPUT_DIR=test-results/incremental/current/mixed \
pnpm exec tsx scripts/verify-prelaunch-functional.mjs
```

此模式强制一次性 PostgreSQL、Redis、独立应用和 WebSocket，仅读取已授权的供应商配置并复制到隔离库；业务数据写入隔离实例。默认 40 名学生（两品牌各 20）、2 名教师，5 分钟预热、20 分钟稳定负载、5 分钟恢复、5 分钟空闲观察；每 5 秒通过独立认证上下文保存和读取，稳定窗口执行两轮 30 人真实 AI 请求，并保留真实浏览器、原生保存恢复和投屏消息证据。周期协议负载与实际 UI 操作分别标记。`INCREMENTAL_SMOKE=1` 仅验证工具链，结果最多为 `partial`；同时设置 `INCREMENTAL_SHOWCASE_ONLY=1` 可只诊断归档、推荐改版、预览控制与隔离恢复，不能作为容量结果。

稳定负载期间，同一隔离应用另建两品牌代表参加的成果展示课程，执行真实归档、推荐改版、Word/PDF预览、投屏与控制权切换；主课程40人继续保存、读取和AI活动，分别核对课程归属与版本。采用独立课程是为了遵守制作阶段与展示阶段的现有权限约束，不把停载后执行的成果功能计作混合压力。重启后重放已完成AI请求并核对原回执、原任务和消息；这项证据不代表模型执行中途重启已通过。

`INCREMENTAL_SMOKE=1 INCREMENTAL_CALLERS_ONLY=1` 只执行受影响的代码AI、助教代表性真实后端调用及隔离恢复；两个入口分别使用自己的现有模型预算，结果不计作压力验收。工具判定回归可定向运行 `node --test scripts/lib/incremental-classroom-contract.test.mjs scripts/lib/incremental-showcase-acceptance.test.mjs scripts/projection-contention-config.test.mjs`。

已取得推荐证据、只需复验上传/预览修复时，可用 `INCREMENTAL_SMOKE=1 INCREMENTAL_SHOWCASE_ONLY=1 INCREMENTAL_VIEWERS_ONLY=1`，跳过推荐模型，仅验证真实Word/PDF、控制权和阶段结束；报告明确不包含推荐质量，正式40人模式禁止此开关。AI瞬态5xx且回执允许重试时，混合模式最多用原编号重试一次，保留首次失败与恢复结果；120秒门槛仍从首次请求开始计算。

仅补成果展示在保存负载下的失败场景时，在上述隔离入口增加 `INCREMENTAL_SHOWCASE_LOAD_ONLY=1`，保留 `INCREMENTAL_SMOKE=0`。此模式仍使用两品牌各20名学生、2名教师，每5秒保存和读取；在独立课堂由两品牌代表各完成初版和改版推荐、Word/PDF预览与投屏后立即收尾，逐人核对保存回执和重放。性能按42个客户端分别检查，避免学生快读掩盖教师慢读。它不重复两轮30人AI、导出备份或故障注入，结果只代表 `showcase-save-load-only` 专项，不代表35分钟或整课验收通过，且不能与其他局部模式同时启用。

`incremental-classroom.json` 保留各检查、原始失败、注入故障、分阶段/操作性能和源码指纹；原始请求、资源采样、AI 回执、导出、在线备份及最终停写恢复分别留证。普通读写继续使用 P95 1 秒/2 秒，投屏 HTTP 与最后接收者 P95 500 毫秒；AI 沿用各调用入口的既有预算：混合负载端到端完成门槛为120秒，同步文档讨论使用85秒操作期限，异步任务使用自身执行预算，代码执行期限为110秒，助教使用自身的 `TUTOR_EXECUTION_MS`。重试不重置首次请求的验收计时，端到端门槛不延长内部执行期限。短时补测不代替整课或连续三堂验收。故障或缺测不能改标为通过。

投屏竞争独立工具也支持 `PROJECTION_CONTENTION_MODE=incremental`，必须显式传入隔离 `CAPACITY_BASE_URL`、`CAPACITY_DATABASE_URL`、`JWT_SECRET`、`CLASSROOM_DATA_DIR`、`PROJECTION_CONTENTION_OUTPUT_DIR` 和数据库 `_OpenpblVerification` 表中已有的 `OPENPBL_VERIFICATION_MARKER`；缺项不读取正式凭据、不回退正式环境。原完整模式保持原入口行为。

## 历史容量证据、恢复与清理

历史宿主 40 人压测生成器及其浏览器续测已退役。历史报告和备份继续保留，删除工具不改变原有通过、失败或未验证结论。

历史报告通常位于 `.openpbl-data/capacity-evidence/<runId>/report.json`；仍存在的旧报告也可使用其原完整路径。文件和 AI 记录核对工具使用只读数据库连接：

```bash
capacity_report="${CAPACITY_REPORT:?设置本次报告的完整路径}"
node scripts/verify-capacity-files.mjs "$capacity_report"
node scripts/verify-capacity-ai-records.mjs "$capacity_report"
```

包含最终数据的本机恢复支持只读逐学生校验，见[恢复操作单](../../docs/operations/classroom-capacity-restore.md)。先留存报告、核对记录并恢复验证，再清理明确所属的测试样本：

```bash
node scripts/cleanup-capacity-run.mjs "$capacity_report"
node scripts/cleanup-capacity-run.mjs "$capacity_report" --execute
```

第一条命令仅预览，执行前须检查计划。失败或缩小运行需显式添加 `--abort-run=<完整runId>`；投屏短测须同时指定 `--kind=projection-contention`，见[精确清理规则](../../docs/operations/classroom-capacity-cleanup.md)。清理器校验 UUID、账号前缀及跨课程外键，只删除该运行的数据与文件，保留原报告和清理证据。已有研究记录按归属与外键限制清理，不能使用无作用域级联删除。

以下独立专项继续保留，各自结果只代表实际检查范围：

```bash
# 不接触正式库的真实 PostgreSQL 并发与事务恢复验证
OPENPBL_VERIFY_CONCURRENCY_ONLY=1 node scripts/verify-research-database.mjs

# 短测：100 次投屏、42 个实际 WebSocket；写入指定宿主环境，仅在维护窗口执行
CAPACITY_CONNECT_HOST=127.0.0.1 pnpm exec tsx scripts/verify-projection-http-contention.mjs

# 隔离数据库：历史批注回执、完整审计、幂等和事务失败回滚；不调用退役 HTTP 入口
OPENPBL_VERIFY_REVIEW_ONLY=1 node scripts/verify-research-database.mjs
```

投屏短测默认经 `127.0.0.1` 连接宿主反向代理，数据库配置读取本机 `deploy/secrets/database_url.txt`；可用 `CAPACITY_BASE_URL`、`CAPACITY_DATABASE_URL` 显式指定内网隔离环境。不要把凭据放进报告、命令参数或共享日志。协议负载不能代替现场师生终端至服务器的 Wi-Fi 验收。
