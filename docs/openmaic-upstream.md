# OpenMAIC 包来源与 CoTeach 适配

CoTeach 将 OpenMAIC 的契约、生成、导入和渲染包保存在工作区中，由 `pnpm` 工作区依赖连接应用。这里记录本仓库采用的来源与当前适配边界，不代表这些目录与上游原样一致，也不声称记录的标签是上游最新版本。

## 来源与版本

| 工作区包 | 本地版本 | 仓库记录的上游来源 |
| --- | --- | --- |
| `@openmaic/dsl` | `0.9.0` | `e15780835afbee2d96270fd37be868742308e0b9` |
| `@openmaic/generation` | `0.3.7` | `v1.0.3` / `e693e11a81644f84c258df73dbda378643520a62` |
| `@openmaic/importer` | `0.1.2` | `90f5f3942bca09df33a85a2d8aa025faf46679f6` |
| `@openmaic/renderer` | `0.0.2` | 工作区维护版本；未在本合同中另行声明固定提交 |

版本以各包 `package.json` 为准。生成来源、参考样式版本及提示词哈希保存在 [openmaic-baseline.ts](../src/lib/openmaic/generation/openmaic-baseline.ts)；其中同时区分上游与本地扩展后的动作提示词。该记录用于追溯和对应兼容测试，不将应用当前执行路径限定为旧版 classic 一键生成。

## 本次选择性同步

v74 对照了 OpenMAIC 的[深度交互规划](https://github.com/THU-MAIC/OpenMAIC/blob/97586b9c0f8fde1256f698d2703adb6f0a6dbc1b/skills/agent-runtime/deep-interactive/SKILL.md)、[模拟变量与预设](https://github.com/THU-MAIC/OpenMAIC/blob/97586b9c0f8fde1256f698d2703adb6f0a6dbc1b/skills/agent-runtime/stage-dsl/references/widget.md#L22-L29)和[连续控制示例](https://github.com/THU-MAIC/OpenMAIC/blob/97586b9c0f8fde1256f698d2703adb6f0a6dbc1b/lib/prompts/templates/interactive-outlines/system.md#L198-L220)。在 CoTeach 中，先确定学生能亲手改变的条件和可观察的后果，再选执行方式。预设可提供起点，学生可以继续修改。保留教师开启、教材约束、无互动配额和章节检测独立的约定。上游[分步图示](https://github.com/THU-MAIC/OpenMAIC/blob/97586b9c0f8fde1256f698d2703adb6f0a6dbc1b/packages/@openmaic/generation/templates/diagram-content/system.md#L88)可用于讲解，单纯翻步不单列为学生探索。

核对 [THU-MAIC/OpenMAIC 的 e381647 快照](https://github.com/THU-MAIC/OpenMAIC/tree/e381647b94f6cca53a8b7dafba4dc1537900df04)。上表保留各工作区包的原始来源，以下改动在 CoTeach 现有的课堂和生成合同中单独适配。

- [初始显示与画布重置](https://github.com/THU-MAIC/OpenMAIC/commit/2a703cc0c44770170b5808f7f3bc9f42034fdc47)、[动作共享作用域](https://github.com/THU-MAIC/OpenMAIC/commit/b941eb8a8eb2edb2747d58153fcdddf4fdeace7e)和[样式隔离](https://github.com/THU-MAIC/OpenMAIC/commit/eea56ba2f28e1faa6ac280b0d48634ed093e1389)进入 [互动生成规则](../packages/@openmaic/generation/src/interactive-exploration.ts)。适配保留教师开关、实际讲稿、原文、可用控件和课堂事件协议。
- 参考[页面创作](https://github.com/THU-MAIC/OpenMAIC/blob/e381647b94f6cca53a8b7dafba4dc1537900df04/lib/server/agent-runtime/page-authoring.ts)及[浏览器执行](https://github.com/THU-MAIC/OpenMAIC/blob/e381647b94f6cca53a8b7dafba4dc1537900df04/render-service/src/interactive-runtime.ts)，正常首稿零复审调用。CoTeach 使用本机隔离浏览器和已有的并发池，错误必须能定位再做局部修正。保留原传输拒绝预算和持久收单规则。
- 参考[表格结构校验](https://github.com/THU-MAIC/OpenMAIC/commit/d710d7219f5a60a845c15e6c291beb73565e8f4f)、[页面元素校验](https://github.com/THU-MAIC/OpenMAIC/blob/e381647b94f6cca53a8b7dafba4dc1537900df04/packages/@openmaic/generation/src/scene-generator.ts)和[动作校验](https://github.com/THU-MAIC/OpenMAIC/blob/e381647b94f6cca53a8b7dafba4dc1537900df04/lib/server/generation/steps/scene-actions.ts)。历史页隔离坏元素，生成时保留可执行性检查和首稿诊断，不能丢失必教表格、补造讲稿或改变教学事实。

## 包与应用的职责

| 所有者 | 职责 |
| --- | --- |
| `@openmaic/dsl` | 幻灯片、动作、测验等共享类型，结构校验及迁移 |
| `@openmaic/generation` | 无供应商依赖的生成原语、包内提示词、原生元素与局部组件编译 |
| `@openmaic/importer` | PPTX / OOXML 解析、导入及源码到 DSL 的还原 |
| `@openmaic/renderer` | 按 DSL 绘制课件元素及共享渲染样式 |
| `src/lib/course-design` | 教师资料与证据、知识结构、时间预算、小节页面和连续讲稿 |
| `src/lib/course-generation` | 后台任务、租约、阶段检查点、课堂关联、媒体与恢复 |
| `src/lib/openmaic` | 模型与提示词适配、课堂动作、教学工具、播放器及运行时 |

`AICallFn` 是生成包与模型调用方的边界。包不选择提供方、不读取应用密钥、不持有数据库任务；应用负责教师模型与思考配置、输出和执行预算、并发、响应留存及恢复身份。

## 当前生成适配

教师新版自动流程先组织知识与预算，再按小节直接依据采用原文联合创作页面计划和连续讲稿，编译为 schema 3 蓝图。当前知识讲授页默认进入 [restored-slide-authoring.ts](../src/lib/openmaic/generation/restored-slide-authoring.ts)，生成完整原生可编辑页面。名称中的 `restored` 表示采用仓库已有的整页构图设计合同，它是当前默认实现，不是一次自动回退。

生成包的原生模式支持富文本、形状、图表、表格、公式与素材，局部组件用于保留实际图示拓扑或完成文字度量。应用提供本页职责、原文、学情、课程位置和观察资源；画面精炼核心含义，连续讲稿独立保留定义、推理与必要条件。当前联合页面计划不要求不可变逐条文本槽、flow 模板或将完整讲稿投影到画布。

实际页面渲染用于计量与诊断。有严重几何问题时，每小节最多一次局部几何补丁，只改已有元素位置与尺寸。候选须改善原问题且不引入新问题；否则保留可执行首稿。普通讲稿固定后，视觉动作生成只返回锚点与目标，不能改写讲稿。完整生成、质量诊断、教师确认、测试小节和恢复合同见 [课程生成](course-generation.md)。

classic 一键大纲、flow、Workbench 与专用 PBL 生成原语仍可由明确调用方使用。包提供某项能力不等于教师当前产品入口执行该路径，离线比较也不能据此改写持久任务。已保存响应始终按原创作政策与编译身份恢复，不自动升级或重写历史课程。

## 提示词与同步

包内 `templates`、`snippets` 和 `prompts-pbl` 服务生成原语；应用 [prompts](../src/lib/openmaic/prompts/README.md) 同时服务课堂运行时和应用专用资源。部分名字重叠，修改前必须从实际调用方确认加载器与所有权。包模板、应用模板或 TypeScript 适配输入发生变化时，同步相应版本、指纹和回归；不能只改一份同名文件便假定全部生成入口已更新。

上游同步以明确标签或提交为参照，核对 schema、迁移、校验、运行时、导入逻辑、最小样例与包元数据。教学领域逻辑优先放应用层；共享编译或兼容契约确需本地扩展时，保留明确调用方和回归。工作区版本号不自动表示本地改动已经由上游发布。

保留仓库跨平台构建脚本和维护中的依赖替换。安全修复按现有实现择取；不得以较弱的通用实现覆盖应用已有的 DNS 固定 SSRF 防护。包变更按 [开发工作流](agent-workflow.md) 构建，并核对应用生产运行产物；导入器代码变更使用 [导入器技能](../packages/@openmaic/importer/SKILL.md)。

## 兼容字段与视觉来源

测验问题中的 `knowledgePointIds` 与教学 `format` 是可选扩展，DSL 迁移保留它们。已有课堂仍消费 `SpeechAction.audioUrl`；DSL 支持的 `audioId` 资产引用不表示所有历史课堂已完成迁移。`interactiveMode` 等旧类型字段仅供对应兼容调用，不能据其存在重新提供旧阶段开关；职业任务路径仍有 `taskEngineMode` 标记。

课件样式参考来自教师提供的 OpenMAIC 网页导出及仓库已有原生设计：深蓝标题、slate 正文、浅色画布和清晰层级。来源中的 Office 蓝主题元数据、截图页码、外层卡片和阴影不等于实际课件视觉身份。参考用于设计输入和测量，不证明采用同一资料时已有质量或学习效果优势。

容量和实际渲染计量复用播放字体、DOM 和公式资源；关系图辅助布局使用既有 `elkjs`，PPTX 封装继续使用工作区 `packages/pptxgenjs`。教师下载和课堂导出当前通过[图片版导出](../src/lib/openmaic/export/image-pptx.ts)逐页渲染后嵌入图片，保留讲稿备注；下载文件内的文字和图形不可单独编辑。原生可编辑元素仍用于系统内课件制作与编辑，不等同于导出结果可编辑。这些依赖与许可证随各包维护，不能把参考思想误称为移植了外部生成器或训练数据。
