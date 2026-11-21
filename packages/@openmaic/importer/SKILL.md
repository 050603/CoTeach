---
name: maic-importer
description: 排查或修改 CoTeach 的 PPTX 导入器，包括 OOXML 解析、导入还原和可编辑幻灯片转换。纯界面或渲染器改动无需加载。
---

# PPTX 导入器维护

用失败样本或现有回归用例，对照源 OOXML、中间 JSON 和可编辑幻灯片，找到首次出现差异的一层。需要检查原始 XML 或导出中间 JSON 时，在包目录运行[诊断脚本](DESIGN.md#脚本)，将输出放入临时目录。

- 节点类型或几何错误查 `src/model/`。中间 JSON 的样式或数值错误查 `src/serializer/` 和 `RenderContext`。母版、版式装饰先于幻灯片内容绘制，层级问题须同时查看 `layoutElements` 和 `elements`。
- JSON 正确时，检查 `parsedToSlides` 输出的 DSL，再定位到 [import-pipeline](src/import-pipeline/index.ts) 或渲染器。中间 JSON 的几何单位是 pt，DSL 使用 CSS px。角度、颜色与透明值遵循[单位约定](DESIGN.md#单位约定)。
- 修改[对外 JSON 类型](src/adapter/types.ts)时保留字段名、类型和可选性。兼容扩展使用有明确语义的可选字段。任务要求破坏性变更时，同步调用方和迁移说明。复用现有单位换算并保留函数签名。

涉及组填充时，用[继承回归用例](test/shapeSerializer.grpFill.test.ts)核对有、无父组填充两种情况。前者继承父组填充，后者保持无填充，跳过主题的 `fillRef`。显式 `ln/noFill` 优先于 `lnRef`。组坐标改动要覆盖 `chOff/chExt` 与翻转、旋转的组合。修改共享 preset 时检查其调用方，裁剪改动要核对 `custGeom` 和 `prstGeom`。

在包目录运行 `pnpm exec vitest run test/<相关测试>.test.ts`，跨解析模块修改运行 `pnpm test`。应用内验证前，按[浏览器产物同步步骤](README.md#构建与浏览器产物)从仓库根构建导入器并同步到 `public/vendor/`。若 DSL 也有改动，先构建 DSL。交付时说明样本、差异所在层、验证结果和协议影响。
