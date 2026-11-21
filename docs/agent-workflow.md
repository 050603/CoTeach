# 开发与验证工作流

## 从目标到交付

应用代码从 `src/app`、`src/components` 或 `src/lib` 定位，幻灯片契约、解析和渲染从 `packages/@openmaic` 定位。优先复用受影响入口的既有回归。布局、课件播放和部署更新还须在实际页面或运行版本上验收。

## 选择验证范围

从仓库根执行下表中与改动对应的检查。命令定义见 [package.json](../package.json)。根 Vitest 只运行 `src` 测试，根类型检查消费已构建的包类型。修改工作区包时显式验证包源码，应用联调前按依赖顺序重建相应产物。

| 改动 | 本地验证 |
| --- | --- |
| Markdown / 技能 | 检查链接、章节锚点和 `git diff --check`。技能另查 YAML 中的 `name`、`description` 及 `.agents/skills` 发现入口。 |
| 应用逻辑 | `pnpm exec vitest run <测试路径>`、`pnpm exec eslint <文件> --max-warnings 0`。涉及类型时执行 `pnpm typecheck`。 |
| DSL / 生成基础包 | 对受影响包执行 `pnpm --filter <包名> test` 和 `pnpm --filter <包名> typecheck`。包名为 `@openmaic/dsl` 或 `@openmaic/generation`。 |
| PPTX 导入器 | 按[导入器技能](../packages/@openmaic/importer/SKILL.md)选择用例并同步浏览器产物。包内类型检查用 `pnpm --dir packages/@openmaic/importer exec tsc --noEmit`。 |
| 幻灯片渲染器 | `pnpm --dir packages/@openmaic/renderer exec vitest run` 和 `pnpm --filter @openmaic/renderer typecheck`。 |
| UI / 交互 | 运行受影响的组件测试，并在[实际页面和相关屏幕尺寸](responsive-layout-checks.md#按改动选择检查)验证操作。端到端用例按 [Playwright 配置](../playwright.config.ts)设置环境，运行 `pnpm exec playwright test <测试路径>`。 |
| 数据库契约 | `pnpm exec prisma validate` 及相关持久化测试。迁移验证使用隔离数据库。 |
| 构建 / 依赖 / 跨包边界 | 构建变化包，执行 `pnpm typecheck`、相关测试和 `pnpm build`。依赖变更另跑 `pnpm audit:prod`。 |
| GitHub Actions | 用 actionlint（如已安装）检查工作流，核对触发条件、权限、共享 action、脚本路径与受影响命令。服务端结果以 GitHub 的实际运行为准。 |

生产构建与根类型检查在同一仓库的各工作树间共享任务锁，按顺序运行。资源边界和本机发布见[部署更新流程](../deploy/README.md#更新流程)。

幻灯片布局集成测试需要 Chromium 和当前源码的 `/internal/slide-layout-audit` 页面。`OPENPBL_LAYOUT_AUDIT_URL` 可指定完整 loopback URL，默认使用本机 `PORT`（缺省 3000）。CI 在独立端口预热实际审计页面并运行一次布局检查，日志在 `test-results/ci-layout-renderer.log`。

### 课程生成与恢复回归

- 修改生成质量或阶段恢复时，按[维护与验证](course-generation.md#维护与验证)运行相关回归。真实模型验收入口为 `pnpm test:course-generation-acceptance`，默认跳过供应商调用，具体开关见[验收用例](../tests/course-generation-acceptance)。单独报告真实调用、课程质量与结构检查结果。
- 修改进度持久化时，运行 `node scripts/verify-course-generation-progress.mjs`。该命令使用一次性 PostgreSQL 容器验证大请求、并发写入、取消、执行身份和锁等待，支持 `--image=<镜像>`。
- 修改教师恢复或正式课堂接口时，`pnpm verify:teacher-generation-db` 使用一次性 pgvector 数据库和隔离服务，覆盖真实登录、备课恢复、发布及开班流程，无供应商费用。`--browser` 增验三个尺寸的教师预览，`--keep` 保留环境供排查。

### PDF 教材浏览器回归

PDF 和 Markdown 教材用例都需要已迁移的专用 PostgreSQL 数据库、独立上传和构建目录，以及已启动的 loopback 验收服务。夹具生成器与对应服务使用相同的 `DATABASE_URL` 和 `JWT_SECRET`，凭据文件仅限本机用户读取。使用真实课堂库或生产运行目录会混入测试记录。

PDF 使用 `textbook_pdf_validation`。生成器创建测试教师并通过 HTTP 上传文字、扫描和混合 PDF，验收服务不配置 OCR 或向量服务，以覆盖扫描页等待和教师校对。PDF 生成器接受至少 32 字符的 JWT 密钥，生产模式验收服务要求至少 43 字符。

```bash
export OPENPBL_RESOURCE_E2E_BASE_URL=http://127.0.0.1:3008
export OPENPBL_TEXTBOOK_PDF_FIXTURE=.openpbl-runtime/textbook-pdf/fixtures/browser.json
pnpm exec tsx --env-file=.openpbl-runtime/textbook-pdf/.env e2e/fixtures/textbook-pdf-setup.ts
pnpm exec playwright test e2e/textbook-pdf.spec.ts --workers=1
```

仅生成合成 PDF 时，给生成器加上 `--generate-only`。它仍校验环境参数，但无需连接数据库或服务。

### Markdown 教材浏览器回归

使用本机 `textbook_markdown_validation` 数据库、至少 43 字符的 JWT 密钥和独立验收服务，关闭模型与向量供应商。用例覆盖上传、入库、检索、原文件、重复上传复用及三种尺寸下的阅读。

```bash
export OPENPBL_RESOURCE_E2E_BASE_URL=http://127.0.0.1:3011
export OPENPBL_TEXTBOOK_MARKDOWN_FIXTURE=.openpbl-runtime/textbook-markdown/fixture.json
pnpm exec tsx --env-file=.openpbl-runtime/textbook-markdown/.env e2e/fixtures/textbook-markdown-setup.ts
pnpm exec playwright test e2e/textbook-markdown.spec.ts --workers=1
```

## 版本管理与提交

### 文件纳入标准

按[版本管理范围](../README.md#版本管理范围)审查新增文件和写入已有文件的内容。主分支维护主系统。独立测试站、演示站和扩展在各自分支或工作区维护。

| 内容 | 保留依据 |
| --- | --- |
| 源码、脚本、依赖、锁文件与配置 | 产品、构建、部署、迁移或恢复实际使用，或提供可复用的维护入口。 |
| 测试与夹具 | 能验证具体行为或回归，包括测试源码、夹具生成器和必要的最小脱敏样例。 |
| 图片与其他素材 | 产品实际加载，或测试确需该样例，且来源与许可符合仓库要求。 |
| 文档、技能与提示词 | 描述现行契约、使用或运维方式，或由产品与开发工具实际加载。 |

模型输出、单次报告、录屏与截图等按实际用途处理。用户要求的交付件保存在约定位置，入库按同一标准判断。

### 替换与废弃清理

1. 核对调用方、动态路径、路由、构建复制规则、配置开关，以及存量课程的读取、迁移和恢复用途。保留必要兼容、迁移历史和第三方许可。
2. 验证新实现承接原有行为后，在同一改动删除已失去用途的实现、导出、素材、配置、依赖和脚本。历史版本通过 Git 查询。
3. 同步相关类型、夹具、测试与现行文档。检查失败时先查明回归或过时假设，保留有效覆盖与质量预算。

源码清理范围以外的正式课堂记录、前后测、学生交互与作品、审计事件、草稿、检查点和备份须保留。业务数据清理另按明确授权、归属和恢复条件处理。

### 本地过程文件清理

调试脚本用 `.cache/`，模型调用与重放产物用 `.openpbl-runtime/`，浏览器执行产物用 `test-results/` 或 `playwright-report/`。写入前用 `git check-ignore -- <路径>` 核实忽略规则。

收尾停止本次启动的临时服务，按具体路径清除本次已无用途的产物。交付、重放或恢复仍需要的文件说明位置、用途和清理条件。保留其他任务的文件及运行版本，禁止以全仓库 `git clean` 或清空忽略目录代替归属核对。

### 提交检查

- **每次收尾**检查 `git status --short`、工作区完整差异、暂存范围和 `git ls-files -ci --exclude-standard`。逐项核对新增、替换和删除的用途，清理本次临时文件。误跟踪且应留在本机的过程文件按具体路径取消跟踪，必要时修正忽略规则。
- **变更安装、依赖、生成资产或部署路径时**，在干净检出中验证锁定安装、必要生成步骤与生产构建，确认交付不依赖本机缓存或未跟踪文件。
- **获准提交时**，使用 `git add -- <已审查路径>`。提交前用 `git diff --cached --name-status`、`git diff --cached --check` 和 `git diff --cached` 核实完整内容，提交后复核文件清单与工作区状态。
- **获准推送时**，确认目标远端、分支与提交。触发 CI 后核对服务端最终结果。交付说明区分已通过的检查、本次回归、既有失败与环境限制。

## CI 与发布

[CI](../.github/workflows/ci.yml) 与[手动部署](../.github/workflows/deploy.yml)共用[验证 action](../.github/actions/validate/action.yml)。它在锁定安装前审计生产依赖，随后验证 Prisma、应用、OpenMAIC 子包及部署脚本。CI 另跑生产构建，部署在目标宿主按通过验证的 SHA 构建并重启。CI 保留完整检查，本地按改动选择验证。

[CodeQL](../.github/workflows/codeql.yml) 先运行[可用性策略及其回归](../scripts/check-codeql-availability.test.mjs)。明确未启用时跳过分析。首次分析的特殊 404 仅在 GitHub.com 经认证确认公开仓库身份后放行，其他鉴权或服务错误使检查失败。启用时执行分析并上传，上传失败仍保留已生成的 SARIF。[公开内容检查](../.github/workflows/public-content.yml)另行验证源码边界并扫描已获取的 Git 历史。
