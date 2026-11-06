import { TextDecoder } from "node:util";
import { FAILSAFE_SCHEMA, load } from "js-yaml";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { splitTextbookHeading } from "./docx-parser";
import { TextbookError } from "./errors";
import type { ParsedTextbookBlock, ParsedTextbookDocument, ParsedTextbookSection, TextbookBlockType } from "./types";

export const TEXTBOOK_MARKDOWN_LIMITS = { bytes: 20 * 1024 * 1024 };

// Keep the traversal independent of optional mdast extensions. The parser, not
// handwritten regular expressions, determines Markdown's block/inline syntax.
type MarkdownNode = {
  type: string;
  children?: MarkdownNode[];
  value?: string;
  depth?: number;
  lang?: string | null;
  meta?: string | null;
  ordered?: boolean;
  start?: number | null;
  checked?: boolean | null;
  url?: string;
  alt?: string | null;
  title?: string | null;
  identifier?: string;
  align?: Array<string | null>;
  position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } };
};

type ImageReference = { url: string | null; alt: string; title: string | null; identifier: string | null };
type Context = { quoteDepth?: number; listDepth?: number; listItemKey?: string; numberingLevel?: number };

/** Parse a single UTF-8 Markdown source without fetching resources or running HTML. */
export function parseTextbookMarkdown(bytes: Buffer, originalName?: string): ParsedTextbookDocument {
  if (bytes.byteLength > TEXTBOOK_MARKDOWN_LIMITS.bytes) {
    throw new TextbookError("MARKDOWN_TOO_LARGE", "Markdown 教材不能超过 20 MiB。", 413);
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TextbookError("INVALID_TEXTBOOK_MARKDOWN", "Markdown 教材必须使用 UTF-8 编码，请转换编码后重新上传。", 422);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(source) || /^(?:%PDF-|GIF8[79]a|\{\\rtf)/u.test(source)) {
    throw new TextbookError("INVALID_TEXTBOOK_MARKDOWN", "Markdown 教材包含二进制内容或不支持的控制字符。", 422);
  }

  const warnings = new Set<string>();
  const sections: ParsedTextbookSection[] = [];
  const blocks: ParsedTextbookBlock[] = [];
  const sectionStack: ParsedTextbookSection[] = [];
  const sectionPaths = new Set<string>();
  let activeSection: ParsedTextbookSection | null = null;
  let frontMatterTitle = "";
  let author = "";
  let parseSource = source;
  let frontMatterNode: MarkdownNode | null = null;
  const frontMatter = source.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?=\r?\n|$)/u);
  if (frontMatter) {
    try {
      if (frontMatter[0].length > 64 * 1024) throw new Error("Front matter exceeds metadata limit");
      const metadata: unknown = load(frontMatter[1], { schema: FAILSAFE_SCHEMA });
      if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
        const record = metadata as Record<string, unknown>;
        if (typeof record.title === "string") frontMatterTitle = record.title.trim();
        if (typeof record.author === "string") author = record.author.trim();
      }
      frontMatterNode = { type: "frontMatter", value: frontMatter[0], position: {
        start: { line: 1, offset: 0 },
        end: { line: frontMatter[0].split(/\r?\n/u).length, offset: frontMatter[0].length },
      } };
      // Mask rather than remove metadata, preserving original offsets/lines.
      parseSource = frontMatter[0].replace(/[^\r\n]/g, " ") + source.slice(frontMatter[0].length);
    } catch {
      warnings.add("Markdown 前置信息无法解析，已按原文保留。");
    }
  }

  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(parseSource) as MarkdownNode;
  const definitions = new Map<string, MarkdownNode>();
  const definitionKey = (value: string) => value.replace(/\s+/gu, " ").toLowerCase();
  const collectDefinitions = (node: MarkdownNode): void => {
    if (node.type === "definition" && node.identifier && !definitions.has(definitionKey(node.identifier))) {
      definitions.set(definitionKey(node.identifier), node);
    }
    for (const child of node.children ?? []) collectDefinitions(child);
  };
  collectDefinitions(tree);

  const raw = (node: MarkdownNode): string => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start !== undefined && end !== undefined ? source.slice(start, end) : node.value ?? "";
  };
  const referencedDefinition = (node: MarkdownNode) => node.identifier ? definitions.get(definitionKey(node.identifier)) : undefined;
  const inlineText = (node: MarkdownNode): string => {
    if (node.type === "inlineMath") return raw(node);
    if (node.type === "image" || node.type === "imageReference") return raw(node);
    if (node.type === "break") return "\n";
    if (node.type === "link" || node.type === "linkReference") {
      const label = (node.children ?? []).map(inlineText).join("");
      const url = node.url ?? referencedDefinition(node)?.url;
      return url && url !== label ? `${label} (${url})` : label;
    }
    return node.value ?? (node.children ?? []).map(inlineText).join("");
  };
  const imageReferences = (node: MarkdownNode): ImageReference[] => {
    if (node.type === "image" || node.type === "imageReference") {
      const definition = referencedDefinition(node);
      return [{ url: node.url ?? definition?.url ?? null, alt: node.alt ?? "", title: node.title ?? definition?.title ?? null,
        identifier: node.identifier ?? null }];
    }
    return (node.children ?? []).flatMap(imageReferences);
  };
  const containsHtml = (node: MarkdownNode): boolean => node.type === "html" || (node.children ?? []).some(containsHtml);
  const uniquePath = (base: string, position: number): string => {
    let result = base;
    let suffix = position;
    while (sectionPaths.has(result)) result = `${base} · ${suffix++}`;
    sectionPaths.add(result);
    return result;
  };
  const ensureFrontMatter = (): ParsedTextbookSection => {
    const existing = sections.find((section) => section.key === "section-front-matter");
    if (existing) return existing;
    const section: ParsedTextbookSection = { key: "section-front-matter", parentKey: null, title: "前置内容",
      path: uniquePath("前置内容", blocks.length), kind: "FRONT_MATTER", level: 0, position: blocks.length };
    sections.push(section);
    return section;
  };
  const append = (node: MarkdownNode, type: TextbookBlockType, content: string, metadata: Record<string, unknown> = {}): void => {
    if (!content.trim()) return;
    activeSection ??= ensureFrontMatter();
    const images = imageReferences(node);
    if (images.length) warnings.add("Markdown 图片已保留引用和替代文本；单个 Markdown 文件不包含配套图片，未导入本地图片或下载外部图片。");
    if (containsHtml(node)) warnings.add("Markdown 内的 HTML 已按纯文本保留，未执行脚本或加载其中的资源。");
    blocks.push({ key: `block-${blocks.length}`, sectionKey: activeSection.key, type, position: blocks.length, content,
      metadata: { sourceType: "MARKDOWN", markdownType: node.type, startLine: node.position?.start.line ?? 1,
        endLine: node.position?.end.line ?? 1, rawMarkdown: raw(node), ...metadata,
        ...(images.length ? { imageReferences: images, imagesImported: false } : {}) } });
  };

  const visitList = (node: MarkdownNode, context: Context): void => {
    const listDepth = context.listDepth ?? 0;
    for (const item of node.children ?? []) {
      const marker = raw(item).match(/^(\d{1,9}[.)]|[-+*])(?:[ \t]+|$)/u)?.[1]
        ?? (node.ordered ? `${node.start ?? 1}.` : "-");
      const listItemKey = `list-item-${blocks.length}`;
      const itemContext = { ...context, listDepth, numberingLevel: listDepth, listItemKey };
      const metadata = { ...itemContext, ordered: Boolean(node.ordered), hasNumbering: Boolean(node.ordered), listMarker: marker,
        checked: item.checked ?? null };
      let itemStarted = false;
      for (const child of item.children ?? []) {
        if (child.type === "paragraph") {
          const prefix = itemStarted ? "" : `${marker} ${typeof item.checked === "boolean" ? `[${item.checked ? "x" : " "}] ` : ""}`;
          append(child, itemStarted ? "PARAGRAPH" : "LIST_ITEM", `${prefix}${inlineText(child)}`, {
            ...metadata, listContinuation: itemStarted, rawMarkdown: itemStarted ? raw(child) : raw(item),
            startLine: itemStarted ? child.position?.start.line : item.position?.start.line,
            endLine: itemStarted ? child.position?.end.line : item.position?.end.line,
          });
          itemStarted = true;
        } else {
          if (!itemStarted) {
            append(item, "LIST_ITEM", marker, metadata);
            itemStarted = true;
          }
          if (child.type === "list") visitList(child, { ...context, listDepth: listDepth + 1 });
          else visit(child, itemContext);
        }
      }
    }
  };
  const visit = (node: MarkdownNode, context: Context = {}): void => {
    switch (node.type) {
      case "heading": {
        const rawHeading = inlineText(node);
        const heading = splitTextbookHeading(rawHeading);
        const level = (node.depth ?? 1) - 1;
        if (!context.quoteDepth && context.listDepth === undefined && heading.title) {
          while (sectionStack.length && sectionStack[sectionStack.length - 1].level >= level) sectionStack.pop();
          const parent = sectionStack[sectionStack.length - 1] ?? null;
          const section: ParsedTextbookSection = { key: `section-${blocks.length}`, parentKey: parent?.key ?? null,
            title: heading.title, path: uniquePath(parent ? `${parent.path} / ${heading.title}` : heading.title, blocks.length),
            kind: level === 0 ? "CHAPTER" : level === 1 ? "SECTION" : "SUBSECTION", level, position: blocks.length };
          sections.push(section);
          sectionStack.push(section);
          activeSection = section;
          append(node, level === 0 ? "TITLE" : "HEADING", heading.title, {
            headingLevel: level, outlineLevel: level, markdownHeadingDepth: node.depth, headingMarker: heading.marker, rawHeading,
          });
        } else append(node, "PARAGRAPH", rawHeading, { ...context, markdownHeadingDepth: node.depth });
        break;
      }
      case "list": visitList(node, context); break;
      case "blockquote":
        for (const child of node.children ?? []) visit(child, { ...context, quoteDepth: (context.quoteDepth ?? 0) + 1 });
        break;
      case "paragraph": {
        const content = inlineText(node);
        const quotePrefix = "> ".repeat(context.quoteDepth ?? 0);
        const imageOnly = (node.children ?? []).every((child) => child.type === "image" || child.type === "imageReference"
          || (child.type === "text" && !child.value?.trim()));
        append(node, imageOnly ? "IMAGE" : "PARAGRAPH", quotePrefix ? content.replace(/^/gmu, quotePrefix) : content, context);
        break;
      }
      case "table":
        append(node, "TABLE", (node.children ?? []).map((row) => (row.children ?? []).map(inlineText).join("\t")).join("\n"),
          { ...context, alignment: node.align ?? [], headerRow: true });
        break;
      case "code": append(node, "PARAGRAPH", node.value ?? "", { ...context, language: node.lang ?? null, codeMeta: node.meta ?? null }); break;
      case "math": append(node, "FORMULA", node.value ?? "", context); break;
      case "thematicBreak": break;
      case "html": append(node, "PARAGRAPH", node.value ?? raw(node), { ...context, renderedAsPlainText: true }); break;
      case "definition": append(node, "PARAGRAPH", raw(node), context); break;
      default:
        if (node.children?.length) for (const child of node.children) visit(child, context);
        else append(node, "PARAGRAPH", node.value ?? raw(node), context);
    }
  };

  if (frontMatterNode) append(frontMatterNode, "PARAGRAPH", frontMatterNode.value ?? "", { evidenceEligible: false });
  for (const node of tree.children ?? []) visit(node);
  if (!blocks.length) throw new TextbookError("EMPTY_TEXTBOOK_MARKDOWN", "Markdown 教材没有可解析的正文内容。", 422);
  if (!sections.some((section) => section.kind !== "FRONT_MATTER")) warnings.add("正文没有可识别的大纲标题，内容已保留为前置内容。");
  const filenameTitle = originalName?.replace(/^.*[/\\]/u, "").replace(/\.(?:md|markdown)$/iu, "").trim();
  return { title: frontMatterTitle || blocks.find((block) => block.type === "TITLE")?.content
    || sections.find((section) => section.kind !== "FRONT_MATTER")?.title || filenameTitle || "未命名教材",
    author, sections, blocks, figures: [], warnings: [...warnings] };
}
