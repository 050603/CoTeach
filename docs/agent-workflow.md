# 开发与验证工作流

本文按任务选用，不要求每个改动执行所有步骤。项目入口见 [AGENTS.md](../AGENTS.md)，当前合同见[文档导航](README.md)，命令定义以 [package.json](../package.json) 为准。

## 从目标到交付

定位受影响入口、调用方和已有测试，完成最小但完整的改动，再验证实际行为。复杂任务可保留简短计划；长任务恢复时记录已完成工作、剩余问题与证据，避免重新全量调查。用户补充要求时合并到当前目标中。

仅加载相关技能和参考章节。独立搜索可并行；子代理是否可用由当前运行环境决定，适合委派的是边界清楚的调查或独立实现，共享构建目录和文件编辑避免并发。

## 选择验证范围

以下命令从仓库根执行，路径参数替换为实际受影响文件。

| 改动 | 验证 |
| --- | --- |
| Markdown / 技能 | 检查链接、frontmatter、技能发现路径和 `git diff --check`；不触发应用全量测试 |
| 应用逻辑 | `pnpm exec vitest run <测试路径>`；相关 ESLint；类型影响时 `pnpm typecheck` |
| DSL | `pnpm --filter @openmaic/dsl test`；`pnpm --filter @openmaic/dsl typecheck` |
| 生成基础包 | `pnpm --filter @openmaic/generation test`；`pnpm --filter @openmaic/generation typecheck`；涉及分发资产时构建并核对应用调用 |
| 导入器 | `pnpm --filter @openmaic/importer test`；应用内验证前按导入器技能构建并同步浏览器产物 |
| 渲染器 | `pnpm --dir packages/@openmaic/renderer exec vitest run`；`pnpm --filter @openmaic/renderer typecheck` |
| UI / 交互 | 受影响组件测试与实际页面验证；需要端到端覆盖时选 `pnpm exec playwright test <测试路径>`，先读 `playwright.config.ts` 的环境要求 |
| 数据库契约 | `pnpm exec prisma validate`，相关持久化测试；需要迁移时使用隔离的测试数据库，生产操作遵循当前授权及部署文档 |
| 构建 / 依赖 / 跨包边界 | 按依赖顺序构建变化包，执行 `pnpm typecheck`、相关测试及 `pnpm build`；依赖变更增加 `pnpm audit:prod` |
| GitHub Actions | 检查 YAML、表达式、工作区路径及变更命令；具备 actionlint 时使用它，服务端执行结果另行确认 |

根 `pnpm test:ci` 只运行 `src` 测试，根 `pnpm typecheck` 检查应用并消费已构建的包类型；它们不等于全工作区源码验证。子包测试需显式执行。安装的 postinstall 会构建本地包，修改源码后的定向验证不能依赖旧 dist。

生产构建通过共享任务锁串行执行。构建子进程默认使用 8 GiB Node 堆上限，避免完整 Next.js 类型检查超过默认堆限制；`NODE_OPTIONS` 中显式设置的 `--max-old-space-size` 优先，其他 Node 选项保留。该默认值只用于构建，不修改线上服务的运行内存配置。

幻灯片布局集成测试使用实际 Chromium 和 `/internal/slide-layout-audit` 页面。运行这些测试时需提供当前源码的页面服务，通过 `OPENPBL_LAYOUT_AUDIT_URL` 指定 loopback 地址（缺省本机 3000 端口）；纯浏览器文字测量通过不能代替渲染页面已就绪。共享 CI action 安装锁定版本的 Chromium，启动无数据库、独立端口和构建目录的页面服务，预热实际审计入口，并在测试步骤退出时终止自有服务；启动日志留在 `test-results`。

### PDF 教材浏览器回归

`e2e/textbook-pdf.spec.ts` 使用真实上传与后台任务。先准备已应用迁移的独立 PostgreSQL 数据库 `textbook_pdf_validation`，用独立 `UPLOAD_DIR`、构建目录和本机端口启动验收服务。服务与夹具生成器必须使用相同的 `DATABASE_URL` 和至少 32 字符的 `JWT_SECRET`；默认场景不配置 OCR 或向量服务，以覆盖扫描页等待配置和教师校对。不得指向课堂数据库或复用生产运行目录。

将上述服务环境存入仅本机可读的已忽略文件后，可重复生成合成文字版、扫描版和混合 PDF。生成器只直接创建测试教师，教材通过 HTTP 上传；等待原文块持久化后写出浏览器夹具，认证信息不打印到终端。

```bash
export OPENPBL_RESOURCE_E2E_BASE_URL=http://127.0.0.1:3008
export OPENPBL_TEXTBOOK_PDF_FIXTURE=.openpbl-runtime/textbook-pdf/fixtures/browser.json
pnpm exec tsx --env-file=.openpbl-runtime/textbook-pdf/.env e2e/fixtures/textbook-pdf-setup.ts
pnpm exec playwright test e2e/textbook-pdf.spec.ts --workers=1
```

仅检查环境约束并生成 PDF 时，在生成器命令后加 `--generate-only`，该模式不连接数据库或服务。生成的 PDF、含令牌的 JSON、截图和跟踪文件均保留在忽略目录，不纳入提交。

### Markdown 教材浏览器回归

`e2e/textbook-markdown.spec.ts` 验证真实上传、后台结构入库、关键词检索、原文件读取、重复上传复用，以及桌面、低高度和手机阅读。使用已迁移的本机独立 PostgreSQL 数据库 `textbook_markdown_validation`、独立 `UPLOAD_DIR` 和验收服务端口；服务不配置模型或向量供应商，不使用课堂数据库。将匹配服务的 `DATABASE_URL`、至少 43 字符的 `JWT_SECRET` 保存在本机只读、已忽略的环境文件中后，生成仅用于认证的夹具：

```bash
export OPENPBL_RESOURCE_E2E_BASE_URL=http://127.0.0.1:3011
export OPENPBL_TEXTBOOK_MARKDOWN_FIXTURE=.openpbl-runtime/textbook-markdown/fixture.json
pnpm exec tsx --env-file=.openpbl-runtime/textbook-markdown/.env e2e/fixtures/textbook-markdown-setup.ts
pnpm exec playwright test e2e/textbook-markdown.spec.ts --workers=1
```

## 版本管理与提交

每次实现或测试都在当前任务收尾时检查提交范围；有提交授权时，在提交前完成以下步骤。范围以本次差异为准，保留工作区中其他任务的改动。版本管理边界见 [README](../README.md#版本管理范围)。

### 文件纳入标准

在创建文件和审阅差异时，按用途判断是否纳入。新增文件应能指出当前调用方、维护入口或要防止的具体回归；无法说明长期用途的本次辅助内容放入已忽略目录。无需为每个文件另建用途报告。

| 内容 | 纳入条件 | 本地保留的过程内容 |
| --- | --- | --- |
| 源码、脚本与依赖 | 当前功能实际调用；构建、部署或恢复需要；有明确用途的可复用维护入口 | 一次性探针、临时对照实现、未接线的调试工具、仅服务本次任务的采集或汇总脚本 |
| 测试与夹具 | 可重复验证实际行为或回归风险的源码、夹具生成器及必要的最小脱敏输入 | 某次运行生成的 PDF、JSON、CSV、数据库快照、模型请求与响应、浏览器状态、trace、录屏、截图和测试报告 |
| 图片、文档等静态资源 | 产品实际加载的素材，或被测试明确引用且无法用更小输入替代的必要样例；来源和许可符合仓库要求 | 页面验收截图、临时导出件、演示采集副本及未被使用的素材 |
| Markdown 与说明 | 当前接口、设计、使用、运维和恢复规则；实际加载的提示词、技能与许可 | 任务计划、排查笔记、某次验收结果、构建编号、机器状态、聊天摘录和重复的历史方案 |

测试文件本身不等于测试过程产物，脱敏数据也不自动成为必要夹具。截图、PDF 等文件同样按实际用途判断，不按扩展名批量删除。已有可复用运维或验证入口继续维护，不因暂时没有产品调用方而移除；长期规则合并到现有主要文档，不为单次任务建立新的报告或历史副本。用户明确要求交付的文件按约定位置提供，是否进入源码仓库仍须结合其用途与用户指令判断。

### 提交检查

1. 开始生成测试或调试产物前选定忽略目录：运行诊断和模型调用产物使用 `.openpbl-runtime/`，临时脚本和对照文件使用 `.cache/`，测试与浏览器报告使用 `test-results/`、`playwright-report/` 等已有忽略路径。用 `git check-ignore -- <拟写入路径>` 确认新产物路径已被覆盖；未覆盖时先调整路径或补充精确的 `.gitignore` 规则。不得为消除状态提示而忽略源码目录或全部测试、文档。备份、凭据和真实课堂数据保留在相应本地运行目录。
2. 按上表核对本次新增和修改文件的用途与调用方，连同写入已有文件的内容一起审查。移除本次引入的一次性实验脚本、重复旧实现、闲置调试代码和过程记录；不得通过改名、转成 Markdown、嵌入测试字符串或搬进源码目录绕过边界。长期规则更新现有契约或运维文档，任务经过与实际验证结果写在交付说明中。
3. 检查工作区差异和已跟踪的忽略文件：

   ```bash
   git status --short
   git diff --stat
   git ls-files -ci --exclude-standard
   ```

   `.gitignore` 不会自动移除已经跟踪的文件，空输出也不证明新增文件都有必要。共享 CI / 部署验证会拒绝仍被 Git 跟踪的忽略文件；文件是否有长期用途仍须按上述标准审阅。检查命令有输出时，核对归属并修复本次误收录，保留需要的本地数据；已误跟踪且应保留在本机的过程文件，按明确路径使用 `git rm --cached -- <文件路径>` 取消跟踪并补充忽略规则。不要清理其他任务的文件、运行版本、业务数据或备份，也不要使用全仓库 `git clean` 代替范围审查。文件扩展名和新增行数不能代替用途判断，也不能据此删减必要功能与回归覆盖。
4. 按已审查的文件路径执行 `git add -- <文件路径>`，避免用 `git add .`、`git add -A` 或 `git add -f` 收入未审阅内容。然后核对暂存区的文件清单和完整内容，逐项检查新增文件、二进制、数据样例和文档正文，确保每一项都服务于当前任务：

   ```bash
   git diff --cached --name-status
   git diff --cached --stat
   git diff --cached --check
   git diff --cached
   ```

5. 完成“选择验证范围”要求的相关验证后再提交。提交后核对 `git status --short` 和本次提交的文件清单，确认过程产物未进入提交，其他任务的改动仍被保留。提交说明记录实际行为、检查结果及已有失败或环境限制，不附带另存的过程档案。未获提交授权时完成相同范围检查，交付本次必要差异和验证结果。

## CI 与发布

[共享验证 action](../.github/actions/validate/action.yml) 供 CI 和部署 verify 使用，集中维护环境、安装、Prisma、应用类型、lint、应用及 OpenMAIC 子包的测试/类型检查、部署脚本隔离测试与依赖审计。CI 额外构建应用；部署在目标宿主机按已验证 SHA 构建并重启 systemd 服务。保持安装后的包构建与后续检查顺序，避免生成物竞争。

共享 action 显式验证 DSL、导入器、渲染器和生成基础包的测试与类型检查；真实模型课程、故障恢复和容量验收仍需通过各自入口单独执行，不能由 CI 已通过推断其已覆盖。

CI 保留完整检查，不用路径跳过掩盖依赖影响；本地验证按上表缩小范围。修复一个失败后只重跑必要检查。发布前核对实际部署入口、环境与当前提交，完整要求见 [部署说明](../deploy/README.md)。

[CodeQL 工作流](../.github/workflows/codeql.yml)先通过只读 API 确认功能可用性。GitHub 明确返回功能未启用的 `403` 时，摘要标记“不适用”，整个分析 job 跳过，不初始化或运行 CodeQL；不能通过关闭上传绕过私有仓库的许可条件。GitHub.com 首次分析前的精确 `404`／`no analysis found` 响应，仅在另一项带认证的仓库 API 成功核实仓库身份及公开可见性后才允许启动。私有仓库和其他 GitHub Enterprise 端点不能据此获得授权；鉴权失败、普通 `403`／`404`、元数据异常或网络故障仍使适用性检查失败。功能可用时正常执行分析和 Security 页面上传，另保留已生成的 SARIF artifact（7 天），上传失败也不丢弃该产物。分析或上传失败不被忽略，SARIF 保存成功也不等于没有漏洞。其他 CI、依赖审计与公开内容检查独立运行。此流程不启用付费功能或修改仓库设置；使用条件见 [CodeQL Action 许可说明](https://github.com/github/codeql-action#license)及 [GitHub 功能说明](https://docs.github.com/en/code-security/reference/code-scanning/troubleshoot-analysis-errors/advanced-security-must-be-enabled)。

交付说明实现结果、执行过的检查和仍存在的阻塞。不要用结构校验通过代替真实 CI、页面或生产验证。

正式生成的真实模型验收保留在 `tests/course-generation-acceptance`，入口为 `pnpm test:course-generation-acceptance`，类型由 `pnpm typecheck` 检查。默认跳过供应商调用；各测试的显式环境开关见测试入口。执行产物写入已忽略的 `.openpbl-runtime`，不能把未执行的真实模型验收记为通过。

课程生成进度持久化修改另运行 `node scripts/verify-course-generation-progress.mjs`（需要 Docker，可用 `--image=<PostgreSQL 镜像>` 指定镜像）。它调用实际保存入口，在一次性数据库中验证大请求保留、并发版本与用量、取消及执行身份守护，以及超过交互事务期限的真实锁等待；不读取部署凭据，不调用模型，也不代表课程质量或生产容量验收。

教师持久化恢复与正式课堂接口的无付费回归使用 `pnpm verify:teacher-generation-db`。该命令需要 Docker，自动迁移一次性 pgvector 数据库，以独立源码目录、动态端口和存储启动 Next；不读取调用方的数据库、`.env` 或供应商凭据。它使用最小合成的已保存首稿，验证真实登录、资料上传、备课确认、设计和内容恢复的幂等与策略上限、编辑冲突、教师终审发布、开班入课、阶段切换、教师评价和导出，以及局部候选的权限与失效保护。`--browser` 另验真实浏览器登录与三个尺寸的教师预览；这不代替真实模型课程质量或并发容量验收。默认结束后清理数据库和临时服务；仅 `--keep` 保留隔离环境，连接信息写入忽略目录中权限为 0600 的文件。
