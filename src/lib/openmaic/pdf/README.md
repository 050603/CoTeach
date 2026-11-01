# 文档与 PDF 解析适配

本模块提供 PDF Provider 注册和解析实现。当前对外 PDF 接口为 [POST /api/openmaic/parse-pdf](../../../app/api/openmaic/parse-pdf/route.ts)，通过 [document](../document/index.ts) 的统一文档提取边界处理，再投影成兼容的 `ParsedPdfContent`。教材 DOCX/PDF 入库由 [textbook](../../textbook) 管理。

## Provider

| ID | 运行方式 | 配置 |
| --- | --- | --- |
| `unpdf` | 服务器本地 PDF 解析，提供文字、图片与元数据 | 无需密钥。 |
| `mineru` | 调用运营方部署的 MinerU 服务，读取 Markdown、图片、表格与公式等提取结果 | 必须配置服务 Base URL；按服务需要设置密钥。 |
| `mineru-cloud` | 创建上传批次、上传文件、轮询完成并读取结果 ZIP | 需要密钥；默认 API 根为 `https://mineru.net/api/v4`。 |

能力以 [constants.ts](constants.ts) 和具体返回结果为准，不能把 Provider 的声明等同于每份文件都有完整 OCR、页码或版面定位。

MinerU 自托管实现调用配置地址下的 `/file_parse`；Cloud 使用独立异步上传协议，二者的地址和返回格式不可互换。Cloud 解析器也被文档提取边界用于支持的 DOCX/PPTX 输入，当前 PDF 路由仍按 PDF 请求处理。

## 配置与调用

教师的“个人中心 → AI 服务”及服务器 Provider 配置管理地址与凭据。服务器托管的 Provider 忽略请求中自带的密钥和 Base URL；非托管地址在生产请求中进行 SSRF 校验。所有远程解析通过服务器出口发送，浏览器无需持有托管密钥。

兼容 PDF 路由接收 `multipart/form-data`，`pdf` 为文件，`providerId` 可选，缺省使用 `unpdf`。解析失败返回实际错误，配置完成后用实际文件核对提取结果。

```ts
import { extractDocument } from '@openmaic/lib/document';

const artifact = await extractDocument({
  buffer,
  fileName: 'material.pdf',
  fileSize: buffer.byteLength,
  mimeType: 'application/pdf',
  config: { providerId: 'unpdf' },
});
```

`DocumentArtifact` 保存 `metadata`、`blocks`、`assets`、可选引用及诊断；需要旧 PDF 结果时调用 `documentArtifactToParsedPdfContent`。图片标识、页码、原文块与真实图片映射用于生成来源绑定，不应把 Markdown 图片名当成已可访问的文件 URL。

## 故障与扩展

排查时分别核对实际 Provider、已保存配置、上传响应、解析任务状态和结果文件。Cloud 超时和下载失败是技术错误；图片缺失应核对原文引用与图片映射，不能靠更换页面短句掩盖来源问题。

新增提取器需同步 Provider 类型和注册表、MIME 能力、配置解析、文档结果投影及相关回归。测试按 [开发工作流](../../../../docs/agent-workflow.md)执行，实际服务连通性和解析质量另行报告。

## 教材 PDF 入库合同

教材上传使用 `/api/textbooks`，本地验证 PDF 为 200 MB、600 页以内，先保存原文件后交给持久化任务。可靠文字页本地提取；扫描、混合及复杂版面按连续页组交给服务器托管的 `mineru-cloud`，页组包含边界上下文，但只采用目标页。`DocumentArtifact` 保留逐块正文、表格 HTML、公式、图像与真实位置，原坐标转换为左上角原点的 0–1 区域；缺失位置或识别质量问题保留诊断，不伪造置信度。

MinerU 跨页合并后的 Content List 会在续页留下空块。匹配到明确的删除标记、前后页边界及唯一原始区域时，使用 middle/layout 的 `preproc_blocks` 恢复各物理页原文、表格及图片，撤回前页合并的重复内容并保留跨页来源关系。无法证实时保留待核对，不能把跨页占位直接当作漏识别，也不能让合并后的整段文字只引用第一页区域。带独立区域的表格图注保留为原文块，避免真实编号标题隐藏在表格元数据中。

页码、页眉页脚由服务结构分类并由平台过滤出正文阅读和生成证据，原始块仍保留供溯源；不能全局删除正文、表格中的数字。阅读、检索和知识解释共用逻辑块组装：仅在同章节、同类型、双向连续页区域唯一对应且内容可用时连接物理片段，各页仍有独立来源。完整表格复用服务已合并的 HTML 并验证覆盖全部片段，保留跨页续行与合并单元格；边界缺失、结果覆盖不完整或人工修订后保留各页表格结构，不自行猜接行列。已保存这类结构的版本升级直接复用已采用结果，不依赖下载链接仍然有效，也不重新调用 OCR。

章节层级结合编号作用域、书签和可核实的字体/版式证据，不直接采用统一的服务标题层级。父知识点可由真实后代正文证明有效，但缺少自身正文时仅引用自己的可信标题，不挪用下级正文伪造定义。结构升级创建新解析版本并复用已完成的外部任务，已有课程引用和人工校对继续保留。

`GenerationCheckpoint` 保存原文件 SHA、解析版本、页组、外部批次和已取得的结构化结果，包含在数据库备份中。原文件和已采用插图使用 `FileAsset` 的必要备份策略。租约通过任务 attempt、持续心跳和事务内检查防止旧执行器写回；指定页恢复复用其他页结果，并保留人工修订页面。

`needs_review` 内容保留供教师对照，但从检索、知识解释、整节上下文及课程证据中排除。没有可用正文时等待配置或校对；技术失败保留已提取结果并报告失败。校对与重新识别创建不可变候选版本，共用原文件；结构及检索索引就绪后切换当前版本，既有课程绑定不变。

原页通过 `/api/textbooks/{id}/revisions/{revisionId}/source` 按教师权限读取，支持 Range、HEAD 和私有缓存；详情的 `revisionId` 参数读取指定版本。`corrections` 和 `recognize` 子接口验证维护权限、同源请求及基准版本冲突。真实识别质量须使用实际服务和有权使用的样本单独验收。
