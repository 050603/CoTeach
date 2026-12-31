# 课堂容量与稳定性验收

本文列出验收工具的执行范围、环境要求与报告解释；实际通过结论必须来自对应源码和构建的本次报告。日常改动先按[开发工作流](../../docs/agent-workflow.md)选择受影响检查；真实 Provider 调用和部署环境写入遵守下述范围。

## 入口选择与兼容边界

| 目标 | 入口 | 环境与结果范围 |
| --- | --- | --- |
| 多班授课与同时备课 | [多班验收](#多班验收) | 两个 40 人班、每班两位教师、另两位教师连续备课，外部模型模拟 |
| 改动后的混合负载补测 | `PRELAUNCH_INCREMENTAL=1` 的隔离功能入口 | 独立 PostgreSQL、Redis、应用与 WebSocket；按实际专项报告 |
| 隔离功能与联动 | `pnpm verify:prelaunch` | 一次性业务环境；功能通过不等于容量通过 |
| 历史容量证据对账与恢复 | 只读核对工具及[恢复操作单](../../docs/operations/classroom-capacity-restore.md) | 保留原报告、备份与精确清理能力 |
| 数据约束与持久队列 | `scripts/verify-research-database.mjs` 的专项开关 | 标记隔离数据库；结构验证不等于真实模型质量 |

旧三堂 90 分钟整课驱动已退役：它依赖已停用的自动段落批注，无法按当前产品合同完成验收。目前没有等价的连续三堂入口；保留的功能和短时混合补测不能作为长时稳定性或校园容量通过依据。历史报告、失败结论与备份继续保留。

研究接口的七种导出类型见[研究数据导出](../../docs/database/research-export.md)，其持久化与分页验证见[研究留存验证入口](../../docs/database/research-integrity.md#验证入口)。

## 多班验收

以**两个班各 40 人同时上课，另有教师并行备课**为常态目标。日常改动先做相关回归。发布影响课堂并发、缓存或生成调度的改动时，分别核对常态和集中提交。第三个班用于测量余量，独立报告其首个瓶颈，不能据此承诺更多班级。班级、讲授和实践分别判定，按最慢班级报告，保留首轮和所有错误。

在仓库根目录用 Node.js 22 和 Docker 运行。先完成 `pnpm build`，再依次执行，避免多轮压测相互干扰。

| 入口 | 负载与判定范围 |
| --- | --- |
| `node scripts/run-parallel-classrooms.mjs routine` | 2 班，讲授、实践各 20 轮。每名学生每 5 秒发起一组并行操作，全班前 4 秒均匀发起，单轮不得超过 5 秒。 |
| `node scripts/run-parallel-classrooms.mjs burst` | 2 班，两个阶段各 10 轮。班内同时提交，上一轮完成后再发下一轮。 |
| `node scripts/run-parallel-classrooms.mjs stress` | 3 班各 40 人，使用相同的突发目标，单独记录超限和恢复情况。 |

每轮都包含全员状态读取、心跳和教师投屏。讲授另读投屏、更新学习进度，实践另存个人文档。每班 42 个独立 WebSocket 接收者。各班在进入、讲授和实践前分别同步起步。两位备课教师在学生入场前启动，直到所有班级读回完成后停止补充任务。备课经过数据库排号、课程互斥、资源池、Redis 账号与型号限额、调用结算。模拟模型有两种型号，其中一种同时只能处理一个请求。

### 判定规则

1. **数据和隔离必须全部正确。** 检查学生只读到自己的课堂，跨班状态和投屏请求被拒绝，投屏不漏发、重发或串班。逐人核对进度回执数与每次草稿版本，结束时按学生重新读取课堂、本人身份和完成页。未完成、数据错误、HTTP 错误、样本缺失、教师任务重复执行、超额或未归还资源均失败。
2. **响应时间按操作确定。** 沿用常态读 1 秒、写 2 秒的 P95 目标。集中提交允许额外 1 秒排队，给重连和下一轮操作保留时间。讲授和实践按各自的端到端样本计算，报告 P95、P99、最大值和样本数。10 轮投屏的 P95 按最近秩取最大值。时间均从客户端发起到读完响应或收到消息计算。
3. **峰值后仍能继续使用。** 最后一轮结束后等待 1 秒再同时读回全部学生的课堂。每位备课教师都须从开课前持续获得服务至结束，检查等待与连续服务间隔，停止补充后核对已完成任务、回执和空闲额度。
4. **有可执行任务时验证并行度。** 两门课同时进行，共有 4 个页面请求和最多 1 个草稿请求可同时执行。模拟环境至少提供 2 个名额，实际峰值须达到账号并发上限和 5 两者中的较小值。草稿型号同时只允许 1 个请求。这个检查用于发现意外串行，不能据此推算长期利用率。

| 检查项 | 常态 P95 | 集中及压力 P95 | 单次上限 |
| --- | ---: | ---: | ---: |
| 首次进入课堂 | 2 秒 | 2 秒 | 5 秒 |
| 课堂状态、投屏状态读取 | 1 秒 | 2 秒 | 5 秒 |
| 学习进度、实践草稿保存 | 2 秒 | 3 秒 | 5 秒 |
| 心跳确认 | 5 秒 | 5 秒 | 5 秒 |
| 投屏提交与最后一名接收者，分别计算 | 500 毫秒 | 500 毫秒 | 1 秒 |
| 结束后全员重新读取 | 1 秒 | 1 秒 | 5 秒 |
| 模拟备课请求等待、同一教师连续获服务的间隔 | — | — | 5 秒 |

执行器使用准备好的生产构建副本、临时 PostgreSQL 与 Redis、独立签名密钥、仅回环监听的 HTTP 和 WebSocket，退出后移除临时实例。报告保存在 `test-results/capacity/openpbl-parallel-*/assessment.json`。每个班的原始 `report.json` 保留旧版固定时延目标和结论，汇总中的 `probeOutcome`、`previousTargets` 可用于同口径对照。任何档位失败都应报告具体项，禁止用另一档的结果覆盖。比较版本要固定负载、机器、并发设置和构建，避免与构建、备份同时运行。

以上是本机短时协议层验收。真实校园网络、浏览器渲染、缓存弱网恢复、长时间整课、真实模型的首字速度、成课质量与费用分别取证。页面投屏见[浏览器同步验收](../../docs/projection-sync-validation.md)，真实备课见[课程排位与并发验收](../../docs/course-generation.md#课程排位与并发验收)。真实课堂使用前仍须核对本站配置和目标网络。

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
