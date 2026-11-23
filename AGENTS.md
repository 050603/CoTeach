# CoTeach

## 开发与验证

- 使用 Node.js 22 和根 [package.json](package.json) 锁定的 pnpm。缺依赖时运行 `pnpm install --frozen-lockfile`，保留 postinstall 以构建工作区包、同步浏览器解析器并生成 Prisma 客户端。
- 按[验证范围](docs/agent-workflow.md#选择验证范围)选择检查。根 Vitest 只覆盖 `src`，子包改动需运行包内检查。应用使用新包产物时先构建相应依赖。
- UI 遵循[设计系统](DESIGN-SYSTEM.md)。只保留有助于理解或操作的标签和说明。布局与交互改动在[受影响的实际页面和尺寸](docs/responsive-layout-checks.md#按改动选择检查)验收。
- 修改 PPTX 导入或 OOXML 解析时使用[导入器技能](packages/@openmaic/importer/SKILL.md)。

## 系统版本与发布

- 根 [package.json](package.json) 的 `version` 统一提供产品版本。按[系统版本号规则](docs/agent-workflow.md#系统版本号)，在每项任务的交付摘要或 PR 记录建议升版级别和理由。独立改动分支只记录建议。
- 发布负责人核对最新主分支和上次已发布版本，按本批变更的最高级别统一升一次。遇到并行发布或版本冲突时，按已发布基线和实际纳入的改动重新计算。验收时核对首页与健康接口回报的版本。

## 课程生成与恢复

- 修改蓝图、大纲、PPT、讲稿或检测时，按[原始资料与实际教学内容](docs/course-generation.md#原始资料与实际教学内容)和[容量计量](docs/course-generation.md#容量计量与局部排版修复)核对执行页面。PPT 与讲稿各自依据已采用原文，保留必教事实、真实关系、教学顺序和讲授深度。各份教材清单按原文编号层次分别核对。蓝图验收、大纲编译、教师确认、检查点复用及课堂交接使用同一套页面、讲稿与可见材料标准。
- 生成失败先核对失败阶段、已保存首稿、来源和请求身份。按[恢复合同](docs/course-generation.md#请求预算检查点与恢复)局部修复并复用有效检查点。候选修复须减少原问题且不引入新问题，才可替换已保存的首稿。质量意见没有自动修复路径时，保存真实诊断和可执行首稿并继续。空输出、不可执行、身份冲突和基础设施故障按[技术失败与终审规则](docs/course-generation.md#质量诊断教师终审与学生内容)处理。
- 生成链路改动运行受影响的质量与恢复回归，有失败快照时可[只读重放同一输入](docs/course-generation.md#维护与验证)。分别报告结构检查与真实模型结果。

## 收尾与本机验收

- 每次修改或测试结束时按[提交检查](docs/agent-workflow.md#提交检查)核对本次差异及临时文件。保留其他任务的改动、正式课堂数据、学生作品、草稿、检查点、备份和正在使用的运行版本。提交和推送各按用户授权执行。
- 本机页面、接口或生产产物变更通过相关检查后，执行 `pnpm build`。构建成功后按[更新流程](deploy/README.md#更新流程)让 Web 和课程生成 worker 使用本次构建，再重启两项用户服务。核对两个进程的运行目录与 `BUILD_ID`、worker 就绪状态及 `http://127.0.0.1:3000/api/health/live`。
- 代码运行器变更另需构建相关产物、重启 `openpbl-code-runner.service` 并验证 `http://127.0.0.1:3002/health`。服务模板或端口变更须同步已安装的服务、反向代理与健康检查。构建失败时保留当前服务，验收失败时说明具体步骤。纯文档、测试和未进入运行产物的工具改动无需重启。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
