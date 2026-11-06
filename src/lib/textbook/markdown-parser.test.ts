import { describe, expect, it } from "vitest";
import { extractTextbookKnowledge } from "./extraction";
import { TextbookError } from "./errors";
import { parseTextbookMarkdown, TEXTBOOK_MARKDOWN_LIMITS } from "./markdown-parser";
import { buildRetrievalChunks } from "./text";

const parse = (source: string, filename?: string) => parseTextbookMarkdown(Buffer.from(source, "utf8"), filename);

describe("textbook Markdown parsing", () => {
  it("preserves front matter, ATX/setext hierarchy, heading markers and distinct repeated paths", () => {
    const document = parse("\ufeff教材说明。\r\n\r\n# 第一章 学习\r\n\r\n## 一、观察\r\n正文内容。\r\n\r\n#### 细节\r\n细节说明。\r\n\r\n## 一、观察\r\n再次观察。\r\n\r\n第二章 实践\r\n============\r\n实践正文。\r\n");
    expect(document.title).toBe("学习");
    expect(document.sections.map((section) => [section.title, section.level, section.kind])).toEqual([
      ["前置内容", 0, "FRONT_MATTER"], ["学习", 0, "CHAPTER"], ["观察", 1, "SECTION"],
      ["细节", 3, "SUBSECTION"], ["观察", 1, "SECTION"], ["实践", 0, "CHAPTER"],
    ]);
    expect(document.sections[3].parentKey).toBe(document.sections[2].key);
    expect(new Set(document.sections.map((section) => section.path)).size).toBe(document.sections.length);
    expect(document.blocks.find((block) => block.content === "观察")).toMatchObject({
      metadata: { sourceType: "MARKDOWN", startLine: 5, endLine: 5, headingLevel: 1,
        headingMarker: "一、", rawHeading: "一、观察", rawMarkdown: "## 一、观察" },
    });
    expect(document.blocks.find((block) => block.content === "实践")).toMatchObject({
      metadata: { startLine: 14, endLine: 15, rawMarkdown: "第二章 实践\r\n============" },
    });
    expect(extractTextbookKnowledge(document).concepts.map((concept) => concept.name)).toContain("观察");
    expect(buildRetrievalChunks(document.blocks, document.sections).map((chunk) => chunk.content).join("\n")).toContain("再次观察。");
  });

  it("reads scalar YAML metadata safely without changing original source locations", () => {
    const source = '---\ntitle: "学习 📚"\nauthor: 教师\nextra: 保留原始信息\n---\n\n# 第一章 正文\n\n教材内容。';
    const document = parse(source);
    expect(document).toMatchObject({ title: "学习 📚", author: "教师" });
    expect(document.blocks[0].metadata.rawMarkdown).toBe(source.split("\n").slice(0, 5).join("\n"));
    expect(document.blocks[0].metadata.evidenceEligible).toBe(false);
    const retrieval = buildRetrievalChunks(document.blocks, document.sections).map((chunk) => chunk.content).join("\n");
    expect(retrieval).toContain("教材内容。");
    expect(retrieval).not.toContain("保留原始信息");
    expect(document.blocks.find((block) => block.type === "TITLE")).toMatchObject({
      content: "正文", metadata: { startLine: 7, endLine: 7, rawMarkdown: "# 第一章 正文" },
    });
    const unsupported = parse('---\ntitle: !unsafe "不执行"\n---\n\n# 正文\n保留内容。');
    expect(unsupported.warnings).toContain("Markdown 前置信息无法解析，已按原文保留。");
    expect(unsupported.blocks.map((block) => block.metadata.rawMarkdown).join("\n")).toContain("!unsafe");
  });

  it("keeps each authored list number, nested order, task state and later paragraphs", () => {
    const document = parse("# 操作\n\n3. 首先观察\n   - 嵌套证据\n\n     4) 深层步骤\n\n   返回外层说明。\n8. 其次记录\n\n- [x] 已核对\n- [ ] 待复核\n");
    expect(document.blocks.filter((block) => block.type !== "TITLE").map((block) => block.content)).toEqual([
      "3. 首先观察", "- 嵌套证据", "4) 深层步骤", "返回外层说明。", "8. 其次记录", "- [x] 已核对", "- [ ] 待复核",
    ]);
    expect(document.blocks.filter((block) => block.type === "LIST_ITEM").map((block) => block.metadata.numberingLevel)).toEqual([0, 1, 2, 0, 0, 0]);
    expect(document.blocks.find((block) => block.content === "返回外层说明。")).toMatchObject({
      metadata: { listContinuation: true, listMarker: "3.", listDepth: 0 },
    });
    expect(buildRetrievalChunks(document.blocks, document.sections).map((chunk) => chunk.content).join("\n")).toContain("8. 其次记录");
  });

  it("retains GFM table cells, inline formulas and quoted material without inventing sections", () => {
    const document = parse(String.raw`# 关系

| 名称 | 表达 |
| :--- | ---: |
| 管道 \| 符号 | $x_1 + \alpha$ |

> ## 引用中的标题
>
> 引用 **原文**，含 $a \ne b$。
`);
    expect(document.sections.map((section) => section.title)).toEqual(["关系"]);
    expect(document.blocks.find((block) => block.type === "TABLE")).toMatchObject({
      content: "名称\t表达\n管道 | 符号\t$x_1 + \\alpha$", metadata: { alignment: ["left", "right"], headerRow: true },
    });
    expect(document.blocks.find((block) => block.content.startsWith("> 引用"))).toMatchObject({
      content: "> 引用 原文，含 $a \\ne b$。", metadata: { quoteDepth: 1 },
    });
  });

  it("preserves fenced and indented code, mathematical whitespace and TeX exactly", () => {
    const source = ["# 公式与代码", "", "```python title=demo", "if x:", "    print(\"# 不是标题\")", "        # 缩进保留", "```", "",
      "    alpha", "        beta", "", "$$", "\\begin{aligned}", "  x &= \\frac{a}{b} \\\\", "  y &= x^2", "\\end{aligned}", "$$"].join("\n");
    const document = parse(source);
    expect(document.sections.map((section) => section.title)).toEqual(["公式与代码"]);
    expect(document.blocks.filter((block) => block.metadata.markdownType === "code")).toMatchObject([
      { content: 'if x:\n    print("# 不是标题")\n        # 缩进保留', metadata: { language: "python", codeMeta: "title=demo", startLine: 3, endLine: 7 } },
      { content: "alpha\n    beta", metadata: { language: null, rawMarkdown: "    alpha\n        beta" } },
    ]);
    expect(document.blocks.find((block) => block.type === "FORMULA")).toMatchObject({
      content: "\\begin{aligned}\n  x &= \\frac{a}{b} \\\\\n  y &= x^2\n\\end{aligned}",
      metadata: { rawMarkdown: source.slice(source.indexOf("$$")) },
    });
  });

  it("keeps local, remote and reference images as source references without claiming imported assets", () => {
    const document = parse('# 图示\n\n![本地图](./images/a.png "图一")\n\n文字 ![外链](https://example.com/a.png)\n\n![引用图][diagram]\n\n[diagram]: ../b.svg "原图"\n');
    expect(document.figures).toEqual([]);
    expect(document.blocks.find((block) => block.type === "IMAGE")).toMatchObject({
      content: '![本地图](./images/a.png "图一")', metadata: { imagesImported: false,
        imageReferences: [{ url: "./images/a.png", alt: "本地图", title: "图一", identifier: null }] },
    });
    expect(document.blocks.find((block) => block.content === "![引用图][diagram]")?.metadata.imageReferences).toEqual([
      { url: "../b.svg", alt: "引用图", title: "原图", identifier: "diagram" },
    ]);
    expect(document.warnings.filter((warning) => warning.includes("未导入本地图片或下载外部图片"))).toHaveLength(1);
  });

  it("treats HTML as source text and recognizes Markdown syntax inside code as code", () => {
    const document = parse('# 正文\n\n<script>globalThis.untrusted = true</script>\n\n内联 <img src="https://example.com/x.png" onerror="alert(1)"> 原文。\n\n```md\n# 样例标题\n```');
    expect(document.sections.map((section) => section.title)).toEqual(["正文"]);
    expect(document.blocks.find((block) => block.metadata.markdownType === "html")).toMatchObject({
      content: "<script>globalThis.untrusted = true</script>", metadata: { renderedAsPlainText: true },
    });
    expect(document.blocks.find((block) => block.content.startsWith("内联"))?.content).toContain('onerror="alert(1)"');
    expect(document.warnings.some((warning) => warning.includes("未执行脚本"))).toBe(true);
  });

  it("uses the filename for a headingless text source", () => {
    const document = parse("这是教材正文。\n\n第二段原文。", "课程资料.MD");
    expect(document.title).toBe("课程资料");
    expect(document.sections).toMatchObject([{ kind: "FRONT_MATTER" }]);
    expect(document.blocks).toHaveLength(2);
  });

  it.each(["", " \t\r\n", "---\n\n***\n"])('rejects empty material: %j', (source) => {
    expect(() => parse(source)).toThrow(expect.objectContaining({ code: "EMPTY_TEXTBOOK_MARKDOWN", status: 422 }));
  });

  it.each([Buffer.from([0xc3, 0x28]), Buffer.from("# 标题\n\0二进制"), Buffer.from("%PDF-1.7\nPDF content")])("rejects invalid UTF-8 and binary uploads", (bytes) => {
    expect(() => parseTextbookMarkdown(bytes)).toThrow(expect.objectContaining({ code: "INVALID_TEXTBOOK_MARKDOWN", status: 422 }));
  });

  it("enforces the byte limit before decoding or parsing", () => {
    expect(() => parseTextbookMarkdown(Buffer.alloc(TEXTBOOK_MARKDOWN_LIMITS.bytes + 1))).toThrow(TextbookError);
    expect(() => parseTextbookMarkdown(Buffer.alloc(TEXTBOOK_MARKDOWN_LIMITS.bytes + 1))).toThrow(expect.objectContaining({ code: "MARKDOWN_TOO_LARGE", status: 413 }));
  });
});
