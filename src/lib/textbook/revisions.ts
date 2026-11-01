import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { isActiveAdministrator } from "@/lib/platform/access";
import { TextbookError } from "./errors";
import { encodeTextbookDocument } from "./document-state";
import { record, TEXTBOOK_PARSE_VERSION, TEXTBOOK_EXTRACTION_VERSION } from "./service";
import { isTextbookBlockUsable } from "./quality";
import type { ParsedTextbookDocument, TextbookBlockType, TextbookSectionKind } from "./types";

export const CorrectionSchema = z.object({
  changes: z.array(z.object({
    blockId: z.string().uuid(), content: z.string().max(200_000).optional(),
    blockType: z.enum(["TITLE", "HEADING", "PARAGRAPH", "LIST_ITEM", "TABLE", "CAPTION", "FORMULA", "IMAGE"]).optional(),
    sectionId: z.string().uuid().nullable().optional(), headingLevel: z.number().int().min(0).max(8).optional(),
    reviewStatus: z.literal("corrected"),
  }).strict()).max(1000).default([]),
  figures: z.array(z.object({ figureId: z.string().uuid(), caption: z.string().max(10_000) }).strict()).max(1000).default([]),
}).strict().refine(body => body.changes.length + body.figures.length > 0, "没有需要保存的校对。");
export type TextbookCorrections = z.infer<typeof CorrectionSchema>;

function json(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value)); }

export async function requireTextbookMaintainer(textbookId: string, userId: string) {
  const textbook = await prisma.textbook.findUnique({ where: { id: textbookId }, include: { revisions: { orderBy: { revision: "desc" }, take: 1 } } });
  if (!textbook) throw new TextbookError("TEXTBOOK_NOT_FOUND", "教材不存在。", 404);
  if (textbook.maintainerId !== userId && !await isActiveAdministrator(userId)) throw new TextbookError("TEXTBOOK_FORBIDDEN", "只有上传者或管理员可以校对教材。", 403);
  return textbook;
}

export async function loadRevisionDocument(revisionId: string): Promise<ParsedTextbookDocument> {
  const revision = await prisma.textbookRevision.findUnique({ where: { id: revisionId }, include: {
    textbook: true, sections: { orderBy: { position: "asc" } }, sourceBlocks: { orderBy: { position: "asc" } },
    figures: { orderBy: { position: "asc" }, include: { fileAsset: true } },
  } });
  if (!revision) throw new TextbookError("TEXTBOOK_REVISION_NOT_FOUND", "教材版本不存在。", 404);
  return {
    title: revision.textbook.title, author: revision.textbook.author ?? "", warnings: [],
    sections: revision.sections.map(section => ({ key: section.id, parentKey: section.parentId, title: section.title, path: section.path, kind: section.kind as TextbookSectionKind, level: section.level, position: section.position })),
    blocks: revision.sourceBlocks.map(block => ({ key: block.blockKey, sectionKey: block.sectionId, type: block.blockType as TextbookBlockType, position: block.position, content: block.content, metadata: { ...record(block.metadata), previousBlockId: block.id } })),
    figures: revision.figures.map(figure => ({ key: figure.id, sectionKey: figure.sectionId,
      sourceBlockKey: revision.sourceBlocks.find(block => block.id === figure.sourceBlockId)?.blockKey ?? null,
      relationshipId: String(record(figure.metadata).relationshipId ?? figure.id), archivePath: String(record(figure.metadata).archivePath ?? ""),
      originalName: figure.fileAsset.originalName, mimeType: figure.fileAsset.mimeType, bytes: new Uint8Array(),
      fileAssetId: figure.fileAssetId, caption: figure.caption ?? "", position: figure.position, width: figure.width, height: figure.height, metadata: record(figure.metadata),
    })),
  };
}

/** Pure change application; the original source and its offsets remain recoverable. */
export function correctTextbookDocument(document: ParsedTextbookDocument, changes: TextbookCorrections): ParsedTextbookDocument {
  const result = structuredClone(document);
  if (new Set(changes.changes.map(change => change.blockId)).size !== changes.changes.length || new Set(changes.figures.map(figure => figure.figureId)).size !== changes.figures.length) throw new TextbookError("TEXTBOOK_CORRECTION_INVALID", "同一内容不能重复校对。", 400);
  const isHeading = (block: ParsedTextbookDocument["blocks"][number]) => block.type === "HEADING" || block.type === "TITLE";
  const orderedBlocks = [...result.blocks].sort((a, b) => a.position - b.position);
  const anchors = new Map(result.sections.filter(section => section.kind !== "FRONT_MATTER").flatMap(section => {
    const heading = orderedBlocks.find(block => block.sectionKey === section.key && isHeading(block) && isTextbookBlockUsable(block.metadata));
    return heading ? [[heading.key, section.key] as const] : [];
  }));
  const sectionKind = (level: number, sourceType: unknown): TextbookSectionKind => sourceType === "PDF"
    ? level <= 1 ? "CHAPTER" : level === 2 ? "SECTION" : "SUBSECTION"
    : level === 0 ? "CHAPTER" : level === 1 ? "SECTION" : "SUBSECTION";
  const unassignedSection = () => {
    let section = result.sections.find(section => section.kind === "FRONT_MATTER");
    if (!section) {
      section = { key: "corrected-unassigned", parentKey: null, title: "未归类内容", path: "未归类内容", kind: "FRONT_MATTER", level: 0, position: 0 };
      result.sections.push(section);
    }
    return section;
  };
  const orderById = new Map(orderedBlocks.map(block => [block.metadata.previousBlockId, block.position]));
  const originalSectionByBlock = new Map(document.blocks.map(block => [block.key, block.sectionKey]));
  const replacedSections = new Map<string, string>();
  const resolveSectionKey = (key: string): string => replacedSections.has(key) ? resolveSectionKey(replacedSections.get(key)!) : key;
  for (const change of [...changes.changes].sort((a, b) => (orderById.get(a.blockId) ?? 0) - (orderById.get(b.blockId) ?? 0))) {
    const block = result.blocks.find(item => item.metadata.previousBlockId === change.blockId);
    if (!block) throw new TextbookError("TEXTBOOK_BLOCK_NOT_FOUND", "原文块不属于当前版本。", 400);
    if (change.sectionId && !document.sections.some(section => section.key === change.sectionId)) throw new TextbookError("TEXTBOOK_SECTION_NOT_FOUND", "所选章节不属于当前版本。", 400);
    const sourceSectionKey = block.sectionKey;
    const anchoredSection = result.sections.find(section => section.key === anchors.get(block.key));
    if (change.content !== undefined) {
      if (!change.content.trim() && (change.blockType ?? block.type) !== "IMAGE") throw new TextbookError("TEXTBOOK_CORRECTION_INVALID", "校对后的正文不能为空。", 400);
      block.content = change.content;
    }
    if (change.blockType) block.type = change.blockType;
    block.metadata = { ...block.metadata, reviewStatus: "corrected", evidenceEligible: true, correctedFrom: block.metadata.rawText ?? document.blocks.find(item => item.key === block.key)?.content };
    // Do not continue displaying an obsolete structured representation after editing.
    if (change.content !== undefined) {
      delete block.metadata.tableHtml;
      delete block.metadata.tableDataJson;
      if (block.type === "TABLE" && /<table[\s>]/i.test(block.content)) {
        block.metadata.tableHtml = block.content;
        block.content = block.content.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
          .replace(/<\/(?:td|th)>/gi, "\t").replace(/<\/tr>/gi, "\n").replace(/<[^>]*>/g, "")
          .replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&").trim();
      }
      if (block.type === "FORMULA") { block.metadata.latex = block.content; block.metadata.formula = block.content; }
    }
    if (isHeading(block)) {
      const originalSection = result.sections.find(section => section.key === sourceSectionKey);
      const level = change.headingLevel ?? anchoredSection?.level
        ?? (typeof block.metadata.headingLevel === "number" ? block.metadata.headingLevel : originalSection?.level)
        ?? (block.metadata.sourceType === "PDF" ? 1 : 0);
      block.metadata.headingLevel = level;
      if (anchoredSection) {
        anchoredSection.title = block.content;
        if (anchoredSection.level !== level) anchoredSection.kind = sectionKind(level, block.metadata.sourceType);
        anchoredSection.level = level;
        block.sectionKey = anchoredSection.key;
      } else {
        const nextBlock = orderedBlocks.find(candidate => candidate.position > block.position
          && (candidate.sectionKey !== sourceSectionKey || (isHeading(candidate) && candidate.metadata.isDirectory !== true)));
        const nextSection = result.sections.filter(section => section.key !== sourceSectionKey && section.position > block.position)
          .sort((a, b) => a.position - b.position)[0];
        const end = Math.min(nextBlock?.position ?? Infinity, nextSection?.position ?? Infinity);
        const key = `corrected-section-${createHash("sha256").update(block.key).digest("hex").slice(0, 16)}`;
        const section = { key, parentKey: null, title: block.content, path: block.content,
          level, kind: sectionKind(level, block.metadata.sourceType), position: block.position };
        result.sections.push(section);
        const movedKeys = new Set<string>();
        for (const candidate of orderedBlocks) if (candidate.sectionKey === sourceSectionKey && candidate.position >= block.position && candidate.position < end) {
          candidate.sectionKey = key;
          movedKeys.add(candidate.key);
        }
        for (const figure of result.figures) if (figure.sourceBlockKey && movedKeys.has(figure.sourceBlockKey)) figure.sectionKey = key;
      }
    } else if (anchoredSection) {
      const previous = result.sections.filter(section => section.key !== anchoredSection.key && section.kind !== "FRONT_MATTER"
        && section.position < block.position).sort((a, b) => b.position - a.position)[0] ?? unassignedSection();
      for (const candidate of result.blocks) if (candidate.sectionKey === anchoredSection.key) candidate.sectionKey = previous.key;
      for (const figure of result.figures) if (figure.sectionKey === anchoredSection.key) figure.sectionKey = previous.key;
      replacedSections.set(anchoredSection.key, previous.key);
      result.sections = result.sections.filter(section => section.key !== anchoredSection.key);
      delete block.metadata.headingLevel;
    } else if (change.sectionId !== undefined && change.sectionId !== originalSectionByBlock.get(block.key)) {
      block.sectionKey = change.sectionId ? resolveSectionKey(change.sectionId) : unassignedSection().key;
      for (const figure of result.figures) if (figure.sourceBlockKey === block.key) figure.sectionKey = block.sectionKey;
    }
  }
  // Every section remains attached to actual content; title boundaries use the
  // immutable block order rather than the order in which edits were submitted.
  const owned = new Set([...result.blocks.map(block => block.sectionKey), ...result.figures.map(figure => figure.sectionKey)]);
  result.sections = result.sections.filter(section => owned.has(section.key));
  for (const section of result.sections) {
    const blocks = orderedBlocks.filter(block => block.sectionKey === section.key);
    const anchor = blocks.find(block => isHeading(block) && isTextbookBlockUsable(block.metadata));
    section.position = anchor?.position ?? blocks[0]?.position ?? section.position;
  }
  result.sections.sort((a, b) => a.position - b.position);
  const stack: typeof result.sections = [];
  const paths = new Set<string>();
  for (const section of result.sections) {
    if (section.kind !== "FRONT_MATTER") while (stack.length && stack.at(-1)!.level >= section.level) stack.pop();
    section.parentKey = section.kind === "FRONT_MATTER" ? null : stack.at(-1)?.key ?? null;
    const path = [...(section.kind === "FRONT_MATTER" ? [] : stack.map(parent => parent.title)), section.title].join(" / ");
    section.path = paths.has(path) ? `${path} · ${section.position}` : path;
    paths.add(section.path);
    if (section.kind !== "FRONT_MATTER") stack.push(section);
  }
  for (const edit of changes.figures) {
    const figure = result.figures.find(item => item.key === edit.figureId);
    if (!figure) throw new TextbookError("TEXTBOOK_FIGURE_NOT_FOUND", "插图不属于当前版本。", 400);
    figure.caption = edit.caption;
    figure.metadata = { ...figure.metadata, reviewStatus: "corrected" };
  }
  return result;
}

export async function createTextbookRevision(input: { textbookId: string; baseRevisionId: string; userId: string; corrections?: TextbookCorrections; pages?: number[]; rebuildStructure?: boolean }) {
  const textbook = await requireTextbookMaintainer(input.textbookId, input.userId);
  const base = await prisma.textbookRevision.findFirst({ where: { id: input.baseRevisionId, textbookId: input.textbookId } });
  if (!base) throw new TextbookError("TEXTBOOK_REVISION_NOT_FOUND", "教材版本不存在。", 404);
  if (textbook.currentRevisionId !== base.id && textbook.revisions[0]?.id !== base.id) throw new TextbookError("TEXTBOOK_VERSION_CONFLICT", "教材已有更新，请刷新后再提交校对。", 409);
  const metadata = record(base.metadata);
  if (input.rebuildStructure && (metadata.format !== 'PDF' || input.pages || input.corrections)) throw new TextbookError('TEXTBOOK_REBUILD_INVALID', '结构更新必须使用独立的 PDF 解析版本。', 400);
  if (input.pages && (metadata.format !== "PDF" || input.pages.some(page => !Number.isInteger(page) || page < 1 || page > Number(metadata.pageCount)))) throw new TextbookError("TEXTBOOK_PAGE_INVALID", "请选择本教材内的有效 PDF 页。", 400);
  let document = await loadRevisionDocument(base.id);
  if (!document.blocks.length && input.corrections) throw new TextbookError("TEXTBOOK_NOT_PARSED", "教材尚未解析出可校对内容。", 409);
  const before = input.corrections ? {
    blocks: document.blocks.filter(block => input.corrections!.changes.some(change => change.blockId === block.metadata.previousBlockId)),
    figures: document.figures.filter(figure => input.corrections!.figures.some(edit => edit.figureId === figure.key)).map(figure => ({ key: figure.key, caption: figure.caption, fileAssetId: figure.fileAssetId })),
  } : undefined;
  if (input.corrections) document = correctTextbookDocument(document, input.corrections);
  const fingerprint = createHash("sha256").update(JSON.stringify(encodeTextbookDocument(document))).digest("hex");
  const previousJob = await prisma.generationJob.findFirst({ where: { targetId: base.id, targetType: "TEXTBOOK_REVISION", jobType: "TEXTBOOK_INGEST" }, orderBy: { createdAt: "desc" } });
  const pdfCheckpoint = previousJob ? await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: previousJob.id, step: "pdf" } } }) : null;
  return prisma.$transaction(async tx => {
    // Serialize all candidate creations on this textbook, including simultaneous tabs.
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Textbook" WHERE "id" = ${textbook.id} FOR UPDATE`);
    const latest = await tx.textbookRevision.findFirst({ where: { textbookId: textbook.id }, orderBy: { revision: "desc" } });
    if (!latest || latest.id !== base.id) throw new TextbookError("TEXTBOOK_VERSION_CONFLICT", "教材已有新版本或待处理校对，请刷新后重试。", 409);
    const running = await tx.generationJob.findFirst({ where: { targetId: base.id, targetType: "TEXTBOOK_REVISION", status: { in: ["QUEUED", "RUNNING"] } } });
    if (running) throw new TextbookError("TEXTBOOK_JOB_BUSY", "教材正在处理，请完成后再校对。", 409);
    const revision = await tx.textbookRevision.create({ data: {
      textbookId: textbook.id, revision: latest.revision + 1, fileAssetId: base.fileAssetId, sha256: base.sha256,
      contentFingerprint: fingerprint, parseVersion: TEXTBOOK_PARSE_VERSION, extractionVersion: TEXTBOOK_EXTRACTION_VERSION,
      metadata: json({ ...metadata, baseRevisionId: base.id, expectedCurrentRevisionId: textbook.currentRevisionId,
        reRecognizePages: input.pages ? [...new Set(input.pages)] : input.rebuildStructure ? [] : null,
        rebuildStructure: input.rebuildStructure === true,
        correction: input.corrections ? { by: input.userId, at: new Date().toISOString(), changes: input.corrections, before } : null }),
    } });
    const job = await tx.generationJob.create({ data: {
      targetType: "TEXTBOOK_REVISION", targetId: revision.id, jobType: "TEXTBOOK_INGEST", status: "QUEUED", step: "validation",
      request: json({ textbookId: textbook.id, requestedBy: input.userId, baseRevisionId: base.id }),
    } });
    await tx.generationCheckpoint.create({ data: { jobId: job.id, step: "corrected-document", state: json(encodeTextbookDocument(document)) } });
    if (pdfCheckpoint) await tx.generationCheckpoint.create({ data: { jobId: job.id, step: "pdf", state: json({ ...record(pdfCheckpoint.state), forcedPagesApplied: !input.pages,
      // v4 already retains physical fragments, reciprocal continuation links
      // and the provider's merged content. Logical assembly needs no download
      // or recognition rerun, including when adopted result URLs have expired.
      ...(input.rebuildStructure ? { structureRefreshApplied: ["textbook-docx-pdf-v4", TEXTBOOK_PARSE_VERSION].includes(base.parseVersion) } : {}) }) } });
    return { revisionId: revision.id, job: { id: job.id, status: "queued", revisionId: revision.id } };
  }, { timeout: 30_000 });
}
