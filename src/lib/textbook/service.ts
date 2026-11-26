import { isActiveAdministrator } from "@/lib/platform/access";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import type { TextbookRecommendation, TextbookRecommendations } from "@/app/teacher/textbooks/textbook-view-types";
import { prisma } from "@/lib/db/client";
import { TextbookError } from "./errors";
import { embedTextbookTexts, TextbookEmbeddingUnavailableError, vectorSqlLiteral } from "./embedding";
import { parseTextbookDocx, TEXTBOOK_DOCX_LIMITS } from "./docx-parser";
import { validateTextbookPdf, TEXTBOOK_PDF_LIMITS } from "./pdf-parser";
import { parseTextbookMarkdown, TEXTBOOK_MARKDOWN_LIMITS } from "./markdown-parser";
import { chineseSearchTokens, preparationTextbookQueryTerms, relevantPreparationTextbookHits } from "./text";
import type { TextbookEvidenceSearchHit, TextbookEvidenceSearchResult, TextbookJobSnapshot } from "./types";

export const TEXTBOOK_PARSE_VERSION = "textbook-docx-pdf-markdown-v7";
export const TEXTBOOK_EXTRACTION_VERSION = "deterministic-headings-v1";
export const textbookDataDir = () => process.env.UPLOAD_DIR?.trim() || path.resolve(".openpbl-data", "uploads");

type UploadedTextbookInput = {
  bytes: Buffer;
  originalName: string;
  mimeType?: string;
  title?: string;
  author?: string;
  maintainerId: string;
};

const detailInclude = {
  maintainer: { select: { id: true, displayName: true, username: true } },
  currentRevision: true,
  revisions: { orderBy: { revision: "desc" as const } },
} satisfies Prisma.TextbookInclude;

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value));
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function jobPageProgress(value: unknown) {
  const data = record(value);
  return Object.fromEntries(["pageCount", "processedPages", "needsReviewCount"].flatMap(key => typeof data[key] === "number" ? [[key, data[key]]] : []));
}

function jobSnapshot(job: {
  id: string; status: string; step: string | null; progress: number; error: string | null; attempt: number; createdAt: Date; updatedAt: Date; targetId?: string; result?: unknown;
} | null): TextbookJobSnapshot | null {
  return job ? {
    id: job.id,
    revisionId: job.targetId,
    ...jobPageProgress(job.result),
    status: job.status.toLowerCase(),
    step: job.step,
    progress: job.progress,
    error: job.error,
    attempt: job.attempt,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  } : null;
}

async function latestJob(revisionId: string) {
  return prisma.generationJob.findFirst({
    where: { targetType: "TEXTBOOK_REVISION", targetId: revisionId, jobType: "TEXTBOOK_INGEST" },
    orderBy: { createdAt: "desc" },
    select: { id: true, targetId: true, status: true, step: true, progress: true, error: true, attempt: true, createdAt: true, updatedAt: true, result: true },
  });
}

function revisionSummary(revision: { id: string; revision: number; status: string; error: string | null; readyAt: Date | null; createdAt: Date; updatedAt: Date; metadata?: unknown }) {
  return {
    id: revision.id,
    version: revision.revision,
    metadata: record(revision.metadata),
    format: typeof record(revision.metadata).format === "string" ? String(record(revision.metadata).format) : "DOCX",
    ...jobPageProgress(revision.metadata),
    status: revision.status,
    error: revision.error,
    readyAt: revision.readyAt?.toISOString() ?? null,
    createdAt: revision.createdAt.toISOString(),
    updatedAt: revision.updatedAt.toISOString(),
  };
}

function textbookSummary(textbook: Prisma.TextbookGetPayload<{ include: typeof detailInclude }>) {
  const current = textbook.currentRevision ?? textbook.revisions[0] ?? null;
  return {
    id: textbook.id,
    title: textbook.title,
    author: textbook.author,
    description: textbook.description,
    maintainerId: textbook.maintainerId,
    ownerId: textbook.maintainerId,
    owner: textbook.maintainer,
    status: textbook.status,
    archivedAt: textbook.archivedAt?.toISOString() ?? null,
    currentRevision: current ? revisionSummary(current) : null,
    createdAt: textbook.createdAt.toISOString(),
    updatedAt: textbook.updatedAt.toISOString(),
  };
}

export async function listTextbooks(input: { query?: string; includeArchived?: boolean; revisionStatus?: string; maintainerId?: string } = {}) {
  const query = input.query?.normalize("NFC").trim().slice(0, 200);
  const textbooks = await prisma.textbook.findMany({
    where: {
      ...(input.maintainerId ? { maintainerId: input.maintainerId } : {}),
      ...(input.includeArchived ? {} : { status: { not: "ARCHIVED" } }),
      ...(input.revisionStatus ? { currentRevision: { is: { status: input.revisionStatus === "USABLE"
        ? { in: ["READY", "WAITING_EMBEDDING"] } : input.revisionStatus } } } : {}),
      ...(query ? { OR: [{ title: { contains: query, mode: "insensitive" } }, { author: { contains: query, mode: "insensitive" } }] } : {}),
    },
    include: { ...detailInclude, revisions: { ...detailInclude.revisions, take: 1 } },
    orderBy: { updatedAt: "desc" },
    take: 200,
  });
  const revisionIds = textbooks.flatMap((textbook) => {
    const current = textbook.currentRevision ?? textbook.revisions[0];
    return current ? [current.id] : [];
  });
  const jobs = revisionIds.length ? await prisma.generationJob.findMany({
    where: { targetType: "TEXTBOOK_REVISION", targetId: { in: revisionIds }, jobType: "TEXTBOOK_INGEST" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { targetId: true, progress: true },
  }) : [];
  const progressByRevision = new Map<string, number>();
  for (const job of jobs) if (!progressByRevision.has(job.targetId)) progressByRevision.set(job.targetId, job.progress);
  return { textbooks: textbooks.map((textbook) => {
    const summary = textbookSummary(textbook);
    const progress = summary.currentRevision ? progressByRevision.get(summary.currentRevision.id) : undefined;
    return { ...summary, currentRevision: summary.currentRevision ? { ...summary.currentRevision, progress: progress ?? null } : null };
  }), total: textbooks.length };
}

/** Shelf cards never display page diagnostics or historical revision payloads. */
export async function listTextbookCards(input: Parameters<typeof listTextbooks>[0]) {
  const { textbooks, total } = await listTextbooks(input);
  return { total, textbooks: textbooks.map(({ currentRevision, ...book }) => ({
    ...book,
    currentRevision: currentRevision && {
      ...currentRevision,
      metadata: { ...jobPageProgress(currentRevision.metadata), waitingForOcr: currentRevision.metadata.waitingForOcr === true },
    },
  })) };
}

export async function listTextbookRecommendations(query: string, signal?: AbortSignal): Promise<TextbookRecommendations> {
  const queryTerms = preparationTextbookQueryTerms(query);
  const matchedSections = new Map<string, string | null>();
  if (queryTerms.size) {
    const searchContext = createTextbookSearchContext({ query, signal });
    const { hits } = await searchLibraryTextbookEvidence({ query, lexicalQuery: [...queryTerms].join(" "), limit: 30, lexicalOnly: true, searchContext })
      .finally(() => searchContext.dispose());
    for (const hit of relevantPreparationTextbookHits(hits, query, queryTerms)) {
      if (!matchedSections.has(hit.revisionId)) matchedSections.set(hit.revisionId, hit.sectionId);
    }
  }

  const usableRevision = { status: { in: ["READY", "WAITING_EMBEDDING"] } };
  const sectionIds = [...matchedSections.values()].filter((id): id is string => id !== null);
  const select = {
    id: true, title: true, author: true,
    currentRevision: { select: { id: true, revision: true, status: true, metadata: true,
      sections: { where: { id: { in: sectionIds } }, select: { id: true, title: true } },
    } },
  } satisfies Prisma.TextbookSelect;
  type BookRow = Prisma.TextbookGetPayload<{ select: typeof select }>;
  const toCard = ({ id, title, author, currentRevision }: BookRow): TextbookRecommendation => {
    if (!currentRevision) return { book: { id, title, author } };
    const format = record(currentRevision.metadata).format;
    const section = currentRevision.sections.find((item) => item.id === matchedSections.get(currentRevision.id));
    return { book: { id, title, author, currentRevision: { id: currentRevision.id, version: currentRevision.revision,
      status: currentRevision.status, format: typeof format === "string" ? format : "DOCX" } }, section };
  };

  if (matchedSections.size) {
    const books = await prisma.textbook.findMany({ where: { status: { not: "ARCHIVED" }, currentRevision: { is: {
      ...usableRevision, id: { in: [...matchedSections.keys()] },
    } } }, select });
    const byRevision = new Map(books.flatMap((book) => book.currentRevision ? [[book.currentRevision.id, book] as const] : []));
    const items = [...matchedSections.keys()].flatMap((id) => {
      const book = byRevision.get(id);
      return book ? [toCard(book)] : [];
    }).slice(0, 4);
    if (items.length) return { items, related: true };
  }
  const recent = await prisma.textbook.findMany({ where: { status: { not: "ARCHIVED" }, currentRevision: { is: usableRevision } },
    select, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 4 });
  return { items: recent.map(toCard), related: false };
}

export async function createTextbookFromUpload(input: UploadedTextbookInput) {
  const isPdf = /\.pdf$/i.test(input.originalName);
  const isMarkdown = /\.(?:md|markdown)$/i.test(input.originalName);
  if (!isPdf && !isMarkdown && !/\.docx$/i.test(input.originalName)) throw new TextbookError("TEXTBOOK_FORMAT_UNSUPPORTED", "请选择 DOCX、PDF 或 Markdown 教材。", 415);
  const limit = isPdf ? TEXTBOOK_PDF_LIMITS.bytes : isMarkdown ? TEXTBOOK_MARKDOWN_LIMITS.bytes : TEXTBOOK_DOCX_LIMITS.compressedBytes;
  if (!input.bytes.length || input.bytes.length > limit) {
    throw new TextbookError("TEXTBOOK_FILE_SIZE_INVALID", isPdf ? "PDF 必须大于 0 且不能超过 200 MB。" : isMarkdown ? "Markdown 必须大于 0 且不能超过 20 MiB。" : "Word 必须大于 0 且不能超过 80 MiB。", 413);
  }
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const existing = await prisma.textbookRevision.findUnique({ where: { uploadKey: sha256 }, include: { textbook: { include: detailInclude } } });
  if (existing) return {
    textbook: textbookSummary(existing.textbook),
    revision: revisionSummary(existing),
    job: jobSnapshot(await latestJob(existing.id)),
    deduplicated: true,
  };
  const validation = isPdf ? await validateTextbookPdf(input.bytes) : null;
  const parsed = isPdf ? { title: input.originalName.replace(/\.pdf$/i, ""), author: "", warnings: [] as string[] }
    : isMarkdown ? parseTextbookMarkdown(input.bytes, input.originalName) : parseTextbookDocx(input.bytes);

  const assetId = randomUUID();
  const textbookId = randomUUID();
  const revisionId = randomUUID();
  const storageKey = `${assetId}.${isPdf ? "pdf" : isMarkdown ? "md" : "docx"}`;
  const targetPath = path.join(textbookDataDir(), storageKey);
  await mkdir(/* turbopackIgnore: true */ textbookDataDir(), { recursive: true });
  await writeFile(/* turbopackIgnore: true */ targetPath, input.bytes, { flag: "wx", mode: 0o600 });
  await chmod(/* turbopackIgnore: true */ targetPath, 0o644);
  try {
    const created = await prisma.$transaction(async (tx) => {
      await tx.fileAsset.create({ data: {
        id: assetId,
        storageKey,
        originalName: input.originalName.normalize("NFC").slice(0, 500),
        mimeType: isPdf ? "application/pdf" : isMarkdown ? "text/markdown" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        size: BigInt(input.bytes.length),
        sha256,
        assetRole: "SOURCE",
        backupPolicy: "REQUIRED",
        uploadedById: input.maintainerId,
        regenerationRecipe: json({ schemaVersion: 1, operation: "textbook-source-upload" }),
      } });
      const textbook = await tx.textbook.create({ data: {
        id: textbookId,
        title: input.title?.trim().slice(0, 300) || parsed.title,
        author: input.author?.trim().slice(0, 300) || parsed.author || null,
        maintainerId: input.maintainerId,
      } });
      const revision = await tx.textbookRevision.create({ data: {
        id: revisionId,
        textbookId,
        revision: 1,
        fileAssetId: assetId,
        sha256,
        uploadKey: sha256,
        status: "PENDING",
        parseVersion: TEXTBOOK_PARSE_VERSION,
        extractionVersion: TEXTBOOK_EXTRACTION_VERSION,
        metadata: json({ titleProvided: Boolean(input.title?.trim()), authorProvided: Boolean(input.author?.trim()), warnings: parsed.warnings, format: isPdf ? "PDF" : isMarkdown ? "MARKDOWN" : "DOCX", ...(validation ? { pageCount: validation.pageCount } : {}) }),
      } });
      const job = await tx.generationJob.create({ data: {
        targetType: "TEXTBOOK_REVISION",
        targetId: revisionId,
        jobType: "TEXTBOOK_INGEST",
        status: "QUEUED",
        step: "validation",
        progress: 0,
        request: json({ requestedBy: input.maintainerId, textbookId, revisionId }),
      } });
      return { textbook, revision, job };
    });
    return {
      textbook: { ...created.textbook, ownerId: created.textbook.maintainerId, currentRevision: null, createdAt: created.textbook.createdAt.toISOString(), updatedAt: created.textbook.updatedAt.toISOString(), archivedAt: null },
      revision: revisionSummary(created.revision),
      job: jobSnapshot(created.job),
      deduplicated: false,
    };
  } catch (error) {
    await unlink(/* turbopackIgnore: true */ targetPath).catch(() => undefined);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const duplicate = await prisma.textbookRevision.findUnique({ where: { uploadKey: sha256 }, include: { textbook: { include: detailInclude } } });
      if (duplicate) return {
        textbook: textbookSummary(duplicate.textbook), revision: revisionSummary(duplicate), job: jobSnapshot(await latestJob(duplicate.id)), deduplicated: true,
      };
    }
    throw error;
  }
}

async function lookupTextbookRevision(id: string, requestedRevisionId?: string) {
  const textbook = await prisma.textbook.findUnique({ where: { id }, include: detailInclude });
  if (!textbook) throw new TextbookError("TEXTBOOK_NOT_FOUND", "教材不存在。", 404);
  const revision = requestedRevisionId ? textbook.revisions.find(item => item.id === requestedRevisionId) : textbook.currentRevision ?? textbook.revisions[0] ?? null;
  if (requestedRevisionId && !revision) throw new TextbookError("TEXTBOOK_REVISION_NOT_FOUND", "教材版本不存在。", 404);
  return { textbook, revision };
}

type ReaderScope = { sectionId?: string; conceptId?: string; graph?: boolean };

/** A missing scope is the full legacy export, also used by the PDF correction workspace. */
async function readTextbookContent(revisionId: string, scope?: ReaderScope) {
  const sectionId = scope?.sectionId;
  const conceptId = scope?.conceptId;
  const conceptFilter = { concepts: { some: { conceptId } } };
  const blockFilters: Prisma.TextbookSourceBlockWhereInput[] = [];
  const figureFilters: Prisma.TextbookFigureWhereInput[] = [];
  if (sectionId) {
    if (sectionId !== "unassigned") blockFilters.push({ sectionId });
    figureFilters.push({ sectionId: sectionId === "unassigned" ? null : sectionId });
  }
  if (conceptId) {
    blockFilters.push({ conceptEvidence: { some: { conceptId } } });
    figureFilters.push(conceptFilter);
  }
  const [sourceBlocks, concepts, relations, examples, figures] = await Promise.all([
    !scope || blockFilters.length ? prisma.textbookSourceBlock.findMany({
      where: { revisionId, ...(scope ? { OR: blockFilters } : {}) }, orderBy: { position: "asc" },
      omit: { normalizedContent: !!scope },
    }) : [],
    !scope || conceptId ? prisma.textbookConcept.findMany({
      where: { revisionId, status: "ACTIVE", ...(conceptId ? { id: conceptId } : {}) },
      include: { evidence: { include: { sourceBlock: { select: { content: true } } } }, examples: true, figures: true }, orderBy: { createdAt: "asc" },
    }) : [],
    !scope || scope.graph || conceptId ? prisma.textbookConceptRelation.findMany({
      where: { revisionId, ...(conceptId && !scope?.graph ? { OR: [{ sourceConceptId: conceptId }, { targetConceptId: conceptId }] } : {}) },
      orderBy: { createdAt: "asc" },
    }) : [],
    !scope || conceptId ? prisma.textbookExample.findMany({
      where: { revisionId, ...(conceptId ? conceptFilter : {}) }, include: { concepts: true }, orderBy: { createdAt: "asc" },
    }) : [],
    !scope || figureFilters.length ? prisma.textbookFigure.findMany({
      where: { revisionId, ...(scope ? { OR: figureFilters } : {}) }, include: { concepts: true }, orderBy: { position: "asc" },
    }) : [],
  ]);
  return {
    sourceBlocks: sourceBlocks.map((block) => ({ ...block, createdAt: block.createdAt.toISOString() })),
    concepts: concepts.map((concept) => {
      const evidence = concept.evidence.map((item) => ({
        sourceBlockId: item.sourceBlockId,
        quoteStart: item.quoteStart,
        quoteEnd: item.quoteEnd,
        quote: item.sourceBlock.content.slice(item.quoteStart, item.quoteEnd),
      }));
      return {
        id: concept.id, sectionId: concept.sectionId, name: concept.name, normalizedName: concept.normalizedName,
        aliases: concept.aliases, kind: concept.kind, explanation: concept.explanation, status: concept.status, origin: concept.origin,
        metadata: concept.metadata, sourceBlockIds: evidence.map((item) => item.sourceBlockId), sourceExcerpt: evidence[0]?.quote ?? "", evidence,
        exampleIds: concept.examples.map((item) => item.exampleId), figureIds: concept.figures.map((item) => item.figureId),
        createdAt: concept.createdAt.toISOString(), updatedAt: concept.updatedAt.toISOString(),
      };
    }),
    relations,
    examples: examples.map((example) => ({ ...example, conceptIds: example.concepts.map((item) => item.conceptId), createdAt: example.createdAt.toISOString(), updatedAt: example.updatedAt.toISOString() })),
    figures: figures.map((figure) => ({ ...figure, assetId: figure.fileAssetId, url: `/api/uploads/${figure.fileAssetId}`, conceptIds: figure.concepts.map((item) => item.conceptId), createdAt: figure.createdAt.toISOString() })),
  };
}

export async function getTextbookReaderContent(id: string, revisionId: string, scope: ReaderScope) {
  const revision = await prisma.textbookRevision.findFirst({ where: { id: revisionId, textbookId: id }, select: { id: true } });
  if (!revision) throw new TextbookError("TEXTBOOK_REVISION_NOT_FOUND", "教材版本不存在。", 404);
  return readTextbookContent(revision.id, scope);
}

async function textbookHeader({ textbook, revision }: Awaited<ReturnType<typeof lookupTextbookRevision>>, viewerId?: string, compact = false) {
  function summarize(row: NonNullable<typeof revision>) {
    const summary = revisionSummary(row);
    if (compact) {
      const { pages, ...metadata } = summary.metadata;
      void pages;
      return { ...summary, metadata };
    }
    return summary;
  }
  const [job, canMaintain] = await Promise.all([
    revision ? latestJob(textbook.revisions[0]?.id ?? revision.id) : null,
    viewerId && (viewerId === textbook.maintainerId || isActiveAdministrator(viewerId)),
  ]);
  const current = textbook.currentRevision ?? textbook.revisions[0];
  return {
    textbook: { ...textbookSummary(textbook), currentRevision: current ? summarize(current) : null, revisions: textbook.revisions.map(summarize) },
    revision: revision ? summarize(revision) : null,
    canMaintain: Boolean(canMaintain),
    source: revision ? { url: `/api/textbooks/${textbook.id}/revisions/${revision.id}/source`, format: revisionSummary(revision).format, pageCount: typeof record(revision.metadata).pageCount === "number" ? Number(record(revision.metadata).pageCount) : undefined } : null,
    job: jobSnapshot(job),
  };
}

export async function getTextbookOverview(id: string, viewerId?: string, requestedRevisionId?: string) {
  const book = await lookupTextbookRevision(id, requestedRevisionId);
  const revisionId = book.revision?.id;
  const reviewWhere = { revisionId, metadata: { path: ["reviewStatus"], equals: "needs_review" } };
  const [header, sections, concepts, anchors, figureCount, reviewCount, firstReviewBlock] = await Promise.all([
    textbookHeader(book, viewerId, true),
    revisionId ? prisma.textbookSection.findMany({ where: { revisionId }, select: { id: true, parentId: true, title: true, level: true, position: true }, orderBy: { position: "asc" } }) : [],
    revisionId ? prisma.textbookConcept.findMany({ where: { revisionId, status: "ACTIVE" }, select: { id: true, sectionId: true, name: true, kind: true, aliases: true, origin: true }, orderBy: { createdAt: "asc" } }) : [],
    revisionId ? prisma.textbookSourceBlock.findMany({ where: { revisionId }, select: { id: true, sectionId: true } }) : [],
    revisionId ? prisma.textbookFigure.count({ where: { revisionId } }) : 0,
    revisionId ? prisma.textbookSourceBlock.count({ where: reviewWhere }) : 0,
    revisionId ? prisma.textbookSourceBlock.findFirst({ where: reviewWhere, select: { id: true, sectionId: true, blockKey: true, metadata: true }, orderBy: { position: "asc" } }) : null,
  ]);
  return { ...header, sections, concepts, reader: { figureCount, reviewCount, firstReviewBlock: firstReviewBlock && { ...firstReviewBlock, metadata: record(firstReviewBlock.metadata) }, blockSections: Object.fromEntries(anchors.map(block => [block.id, block.sectionId])) } };
}

export async function getTextbookDetails(id: string, viewerId?: string, requestedRevisionId?: string) {
  const book = await lookupTextbookRevision(id, requestedRevisionId);
  const revision = book.revision;
  const [header, sections, content] = await Promise.all([
    textbookHeader(book, viewerId),
    revision ? prisma.textbookSection.findMany({ where: { revisionId: revision.id }, orderBy: { position: "asc" } }) : [],
    revision ? readTextbookContent(revision.id) : { sourceBlocks: [], concepts: [], relations: [], examples: [], figures: [] },
  ]);
  return {
    ...header, ...content,
    pages: Array.isArray(record(revision?.metadata).pages) ? record(revision?.metadata).pages : [],
    sections: sections.map(section => ({ ...section, createdAt: section.createdAt.toISOString() })),
  };
}

export async function getTextbookSections(textbookId: string, revisionId: string) {
  const revision = await prisma.textbookRevision.findFirst({
    where: { id: revisionId, textbookId, textbook: { status: { not: "ARCHIVED" } } },
    select: { sections: {
      orderBy: { position: "asc" },
      select: { id: true, title: true, level: true, parentId: true },
    } },
  });
  if (!revision) throw new TextbookError("TEXTBOOK_REVISION_NOT_FOUND", "教材版本不存在。", 404);
  return revision;
}

export async function getTextbookSectionPreview(textbookId: string, revisionId: string, sectionId: string) {
  const section = await prisma.textbookSection.findFirst({
    where: {
      id: sectionId,
      revisionId,
      revision: { textbookId, status: { in: ["READY", "WAITING_EMBEDDING"] }, textbook: { status: { not: "ARCHIVED" } } },
    },
    select: { id: true },
  });
  if (!section) throw new TextbookError("TEXTBOOK_SECTION_NOT_FOUND", "未找到这个教材版本的章节。", 404);

  const excerptLength = 260;
  const excerpts = await prisma.$queryRaw<{ id: string; sectionId: string; sectionTitle: string; text: string; truncated: boolean }[]>(Prisma.sql`
    WITH RECURSIVE scope AS (
      SELECT "id", "title" FROM "TextbookSection" WHERE "id" = ${section.id}
      UNION
      SELECT child."id", child."title" FROM "TextbookSection" child
      JOIN scope parent ON child."parentId" = parent."id"
      WHERE child."revisionId" = ${revisionId}
    )
    SELECT block."id", block."sectionId", scope."title" AS "sectionTitle",
      LEFT(block."content", ${excerptLength}::int) AS "text", char_length(block."content") > ${excerptLength} AS "truncated"
    FROM "TextbookSourceBlock" block JOIN scope ON block."sectionId" = scope."id"
    WHERE block."revisionId" = ${revisionId}
      AND block."blockType" NOT IN ('TITLE', 'HEADING', 'IMAGE')
      AND btrim(block."content") <> ''
      AND COALESCE(block."metadata"->>'reviewStatus', '') NOT IN ('needs_review', 'NEEDS_REVIEW')
      AND block."metadata"->>'evidenceEligible' IS DISTINCT FROM 'false'
      AND block."metadata"->>'isHeaderFooter' IS DISTINCT FROM 'true'
      AND block."metadata"->>'isDirectory' IS DISTINCT FROM 'true'
    ORDER BY block."position" ASC
    LIMIT 3
  `);
  return { excerpts };
}

export async function updateTextbook(id: string, maintainerId: string, patch: { title?: string; author?: string | null; archived?: boolean }) {
  const textbook = await prisma.textbook.findUnique({ where: { id }, select: { maintainerId: true } });
  if (!textbook) throw new TextbookError("TEXTBOOK_NOT_FOUND", "教材不存在。", 404);
  if (textbook.maintainerId !== maintainerId && !await isActiveAdministrator(maintainerId)) throw new TextbookError("TEXTBOOK_FORBIDDEN", "只有上传者可以维护这本教材。", 403);
  const updated = await prisma.textbook.update({
    where: { id },
    data: {
      ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 300) } : {}),
      ...(patch.author !== undefined ? { author: patch.author?.trim().slice(0, 300) || null } : {}),
      ...(patch.archived !== undefined ? { status: patch.archived ? "ARCHIVED" : "ACTIVE", archivedAt: patch.archived ? new Date() : null } : {}),
    },
    include: detailInclude,
  });
  return textbookSummary(updated);
}

export async function getTextbookJob(id: string) {
  const textbook = await prisma.textbook.findUnique({ where: { id }, select: { currentRevisionId: true, revisions: { select: { id: true }, orderBy: { revision: "desc" }, take: 1 } } });
  if (!textbook) throw new TextbookError("TEXTBOOK_NOT_FOUND", "教材不存在。", 404);
  const revision = textbook.revisions[0] ?? (textbook.currentRevisionId ? { id: textbook.currentRevisionId } : null);
  return revision ? jobSnapshot(await latestJob(revision.id)) : null;
}

export async function retryTextbookIngest(id: string, maintainerId: string) {
  const textbook = await prisma.textbook.findUnique({ where: { id }, include: detailInclude });
  if (!textbook) throw new TextbookError("TEXTBOOK_NOT_FOUND", "教材不存在。", 404);
  if (textbook.maintainerId !== maintainerId && !await isActiveAdministrator(maintainerId)) throw new TextbookError("TEXTBOOK_FORBIDDEN", "只有上传者可以重试教材解析。", 403);
  const revision = textbook.revisions[0] ?? textbook.currentRevision;
  if (!revision) throw new TextbookError("TEXTBOOK_REVISION_NOT_FOUND", "教材没有可重试的版本。", 404);
  const current = await latestJob(revision.id);
  if (current && ["QUEUED", "RUNNING"].includes(current.status)) throw new TextbookError("TEXTBOOK_JOB_BUSY", "教材正在处理中。", 409);
  const hasParsedStructure = await prisma.textbookSection.count({ where: { revisionId: revision.id } }) > 0;
  const retryFailedEmbedding = hasParsedStructure && revision.status === "WAITING_EMBEDDING" && current?.status === "FAILED" && current.step === "embedding";
  if (!retryFailedEmbedding && textbook.currentRevisionId === revision.id && record(revision.metadata).format === 'PDF' && revision.parseVersion !== TEXTBOOK_PARSE_VERSION) {
    const { createTextbookRevision } = await import('./revisions');
    return createTextbookRevision({ textbookId: id, baseRevisionId: revision.id, userId: maintainerId, rebuildStructure: true });
  }
  if (!retryFailedEmbedding && textbook.currentRevisionId === revision.id && (current?.step === "ocr" || record(revision.metadata).waitingForOcr === true)) {
    const { createTextbookRevision } = await import("./revisions");
    const pages = Array.isArray(record(revision.metadata).pages) ? (record(revision.metadata).pages as Array<{ pageNumber: number; status: string }>).filter(page => ["needs_review", "needs_ocr"].includes(page.status)).map(page => page.pageNumber) : [];
    if (pages.length) return createTextbookRevision({ textbookId: id, baseRevisionId: revision.id, userId: maintainerId, pages });
  }
  const vectorOnly = hasParsedStructure && (
    revision.status === "WAITING_EMBEDDING"
    || revision.status === "READY"
    || current?.step === "embedding"
  );
  const job = current
    ? await prisma.generationJob.update({ where: { id: current.id }, data: { status: "QUEUED", error: null, completedAt: null, retryAt: null, progress: vectorOnly ? 88 : 0, step: vectorOnly ? "embedding" : "validation" } })
    : await prisma.generationJob.create({ data: {
      targetType: "TEXTBOOK_REVISION", targetId: revision.id, jobType: "TEXTBOOK_INGEST", status: "QUEUED",
      step: vectorOnly ? "embedding" : "validation", progress: vectorOnly ? 88 : 0,
      request: json({ requestedBy: maintainerId, textbookId: id, revisionId: revision.id }),
    } });
  await prisma.textbookRevision.update({
    where: { id: revision.id },
    data: { status: vectorOnly ? "WAITING_EMBEDDING" : "PENDING", readyAt: null, error: null },
  });
  return { revisionId: revision.id, job: jobSnapshot(job) };
}

/** Queue vector-only rebuilds after the embedding model identity changes. */
export async function queueTextbookEmbeddingReindex(requestedBy: string): Promise<string[]> {
  const revisions = await prisma.textbookRevision.findMany({
    where: { status: { in: ["READY", "WAITING_EMBEDDING"] }, sections: { some: {} } },
    select: { id: true, textbookId: true },
  });
  const queued: string[] = [];
  for (const revision of revisions) {
    const current = await latestJob(revision.id);
    if (current && ["QUEUED", "RUNNING"].includes(current.status)) continue;
    if (current) {
      await prisma.generationJob.update({ where: { id: current.id }, data: {
        status: "QUEUED", step: "embedding", progress: 88, error: null, completedAt: null, retryAt: null,
        request: json({ requestedBy, textbookId: revision.textbookId, revisionId: revision.id, reason: "embedding-profile-changed" }),
      } });
    } else {
      await prisma.generationJob.create({ data: {
        targetType: "TEXTBOOK_REVISION", targetId: revision.id, jobType: "TEXTBOOK_INGEST", status: "QUEUED", step: "embedding", progress: 88,
        request: json({ requestedBy, textbookId: revision.textbookId, revisionId: revision.id, reason: "embedding-profile-changed" }),
      } });
    }
    await prisma.textbookRevision.update({
      where: { id: revision.id },
      data: { status: "WAITING_EMBEDDING", readyAt: null, error: null },
    });
    queued.push(revision.id);
  }
  return queued;
}

type RankedRow = {
  id: string; revisionId: string; sectionId: string | null; sourceBlockId: string | null; conceptId: string | null; exampleId: string | null;
  kind: string; title: string | null; content: string; rank: number | bigint;
};

function tsQuery(value: string): string {
  return chineseSearchTokens(value).slice(0, 80).map((token) => `'${token.replaceAll("'", "''")}'`).join(" | ");
}

function normalizeSearchQuery(query: string): string {
  return query.normalize("NFC").trim().slice(0, 2_000);
}

export type TextbookSearchContext = {
  query: string;
  signal: AbortSignal;
  metrics: { embeddingCalls: number };
  queryEmbedding: () => ReturnType<typeof embedTextbookTexts>;
  dispose: () => void;
};

/** One request shares its query vector and deadline across all permitted textbook scopes. */
export function createTextbookSearchContext(input: {
  query: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): TextbookSearchContext {
  const query = normalizeSearchQuery(input.query);
  const controller = new AbortController();
  const onAbort = () => controller.abort(input.signal?.reason);
  input.signal?.addEventListener("abort", onAbort, { once: true });
  if (input.signal?.aborted) onAbort();
  const timeout = setTimeout(() => controller.abort(new Error("教材检索等待预算已用尽。")), Math.max(0, input.timeoutMs ?? 1_200));
  const metrics = { embeddingCalls: 0 };
  let pending: ReturnType<typeof embedTextbookTexts> | undefined;
  return {
    query,
    signal: controller.signal,
    metrics,
    queryEmbedding: () => {
      controller.signal.throwIfAborted();
      if (!pending) {
        metrics.embeddingCalls += 1;
        pending = embedTextbookTexts([query], { signal: controller.signal });
      }
      return pending;
    },
    dispose: () => {
      clearTimeout(timeout);
      input.signal?.removeEventListener("abort", onAbort);
      controller.abort(new Error("教材检索已结束。"));
    },
  };
}

type TextbookSearchOptions = {
  signal?: AbortSignal;
  searchContext?: TextbookSearchContext;
};

/** Stop waiting on the shared deadline; completed branch results remain available. */
async function waitForSearch(work: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await work;
    return;
  }
  if (signal.aborted) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => { cleanup(); resolve(); };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(() => { cleanup(); resolve(); }, (error: unknown) => { cleanup(); reject(error); });
    if (signal.aborted) onAbort();
  });
}

export async function searchTextbookEvidence(input: {
  revisionIds: string[];
  sectionIds?: string[];
  includeDescendantSections?: boolean;
  query: string;
  limit?: number;
} & TextbookSearchOptions): Promise<TextbookEvidenceSearchResult> {
  return searchTextbookEvidenceWithScope(input);
}

/** Search the current, non-archived versions in the whole library without an ID cap. */
export async function searchLibraryTextbookEvidence(input: {
  query: string;
  limit?: number;
  lexicalQuery?: string;
  maxSemanticDistance?: number;
  lexicalOnly?: boolean;
} & TextbookSearchOptions): Promise<TextbookEvidenceSearchResult> {
  return searchTextbookEvidenceWithScope({ ...input, revisionIds: [], library: true });
}

async function searchTextbookEvidenceWithScope(input: {
  revisionIds: string[];
  sectionIds?: string[];
  includeDescendantSections?: boolean;
  query: string;
  limit?: number;
  library?: boolean;
  lexicalQuery?: string;
  maxSemanticDistance?: number;
  lexicalOnly?: boolean;
} & TextbookSearchOptions): Promise<TextbookEvidenceSearchResult> {
  const revisionIds = [...new Set(input.revisionIds)].slice(0, 20);
  const sectionIds = [...new Set(input.sectionIds ?? [])].slice(0, 200);
  const query = normalizeSearchQuery(input.query);
  if (input.searchContext && input.searchContext.query !== query) {
    throw new Error("共享教材检索上下文必须使用相同查询内容。");
  }
  const signal = input.signal && input.searchContext
    ? AbortSignal.any([input.signal, input.searchContext.signal])
    : input.signal ?? input.searchContext?.signal;
  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  if ((!input.library && !revisionIds.length) || !query) return { query, degraded: true, degradationReason: "没有可检索的教材版本或查询内容。", hits: [] };
  const queryExpression = tsQuery(input.lexicalQuery ?? query);
  const sectionFilter = !sectionIds.length ? Prisma.empty : input.includeDescendantSections
    ? Prisma.sql`AND ri."sectionId" IN (
      WITH RECURSIVE scope AS (
        SELECT "id", "revisionId" FROM "TextbookSection" WHERE "id" IN (${Prisma.join(sectionIds)})
        UNION
        SELECT child."id", child."revisionId" FROM "TextbookSection" child
        JOIN scope parent ON child."parentId" = parent."id" AND child."revisionId" = parent."revisionId"
      )
      SELECT "id" FROM scope
    )`
    : Prisma.sql`AND ri."sectionId" IN (${Prisma.join(sectionIds)})`;
  const revisionFilter = input.library
    ? Prisma.sql`ri."revisionId" IN (
      SELECT revision."id" FROM "TextbookRevision" revision
      JOIN "Textbook" textbook ON textbook."currentRevisionId" = revision."id"
      WHERE textbook."status" <> 'ARCHIVED'
        AND revision."status" IN ('READY', 'WAITING_EMBEDDING')
    )`
    : Prisma.sql`ri."revisionId" IN (${Prisma.join(revisionIds)})`;
  const eligible = Prisma.sql`NOT EXISTS (
    SELECT 1 FROM "TextbookSourceBlock" sb WHERE sb."revisionId" = ri."revisionId"
    AND (sb."metadata"->>'reviewStatus' IN ('needs_review', 'NEEDS_REVIEW') OR sb."metadata"->>'evidenceEligible' = 'false' OR sb."metadata"->>'isHeaderFooter' = 'true' OR sb."metadata"->>'isDirectory' = 'true')
    AND (sb."id" = ri."sourceBlockId" OR ri."metadata"->'sourceBlockIds' ? sb."id"
      OR EXISTS (SELECT 1 FROM "TextbookConceptEvidence" ce WHERE ce."conceptId" = ri."conceptId" AND ce."sourceBlockId" = sb."id")
      OR EXISTS (SELECT 1 FROM "TextbookExample" ex WHERE ex."id" = ri."exampleId" AND ex."sourceBlockId" = sb."id"))
  )`;
  let lexical: RankedRow[] = [];
  let lexicalError: unknown;
  const lexicalWork = (async () => {
    signal?.throwIfAborted();
    lexical = queryExpression ? await prisma.$queryRaw<RankedRow[]>(Prisma.sql`
    SELECT ri."id", ri."revisionId", ri."sectionId", ri."sourceBlockId", ri."conceptId", ri."exampleId",
      ri."kind", ri."title", ri."content",
      ROW_NUMBER() OVER (ORDER BY
        CASE WHEN LOWER(COALESCE(ri."title", '')) = LOWER(${query}) THEN 0 ELSE 1 END,
        ts_rank_cd(ri."searchVector", to_tsquery('simple', ${queryExpression})) DESC,
        ri."position" ASC) AS rank
    FROM "TextbookRetrievalItem" ri
    WHERE ${revisionFilter} AND ${eligible}
      ${sectionFilter}
      AND ri."searchVector" @@ to_tsquery('simple', ${queryExpression})
    ORDER BY rank
    LIMIT 30
    `) : [];
  })().catch((error: unknown) => { lexicalError = error; });

  let semantic: RankedRow[] = [];
  let degraded = false;
  let degradationReason: string | null = null;
  const semanticWork = input.lexicalOnly ? Promise.resolve() : (async () => {
    signal?.throwIfAborted();
    const embedded = input.searchContext
      ? await input.searchContext.queryEmbedding()
      : await embedTextbookTexts([query], { signal });
    signal?.throwIfAborted();
    const profile = await prisma.embeddingProfile.findUnique({ where: { configFingerprint: embedded.profile.fingerprint } });
    signal?.throwIfAborted();
    if (!profile || profile.status !== "ACTIVE" || !profile.isActive) {
      throw new TextbookEmbeddingUnavailableError("当前向量配置尚未完成全库索引和原子切换。");
    }
    const literal = vectorSqlLiteral(embedded.vectors[0]);
    const distanceFilter = input.maxSemanticDistance === undefined ? Prisma.empty
      : Prisma.sql`AND embedding.embedding <=> ${literal}::vector <= ${input.maxSemanticDistance}`;
    semantic = await prisma.$queryRaw<RankedRow[]>(Prisma.sql`
      SELECT ri."id", ri."revisionId", ri."sectionId", ri."sourceBlockId", ri."conceptId", ri."exampleId",
        ri."kind", ri."title", ri."content",
        ROW_NUMBER() OVER (ORDER BY embedding.embedding <=> ${literal}::vector, ri."position" ASC) AS rank
      FROM "TextbookEmbedding" embedding
      JOIN "TextbookRetrievalItem" ri ON ri."id" = embedding."retrievalItemId"
      WHERE embedding."profileId" = ${profile.id} AND embedding."status" = 'READY'
        AND ${revisionFilter} AND ${eligible} ${sectionFilter} ${distanceFilter}
      ORDER BY rank
      LIMIT 30
    `);
    if (!semantic.length && input.maxSemanticDistance === undefined) throw new TextbookEmbeddingUnavailableError("所选教材版本尚未完成当前模型的向量索引。");
  })().catch((error: unknown) => {
    degraded = true;
    degradationReason = error instanceof Error ? error.message.slice(0, 500) : "向量检索暂不可用。";
  });
  await waitForSearch(Promise.all([lexicalWork, semanticWork]), signal);
  if (signal?.aborted) {
    degraded = true;
    degradationReason = signal.reason instanceof Error ? signal.reason.message.slice(0, 500) : "教材检索已取消。";
  }
  if (lexicalError && !signal?.aborted) throw lexicalError;

  const fused = new Map<string, { row: RankedRow; score: number; lexicalRank: number | null; semanticRank: number | null }>();
  const add = (row: RankedRow, mode: "lexical" | "semantic", index: number) => {
    const current = fused.get(row.id) ?? { row, score: 0, lexicalRank: null, semanticRank: null };
    current.score += 1 / (60 + index + 1);
    if (mode === "lexical") current.lexicalRank = index + 1;
    else current.semanticRank = index + 1;
    fused.set(row.id, current);
  };
  lexical.forEach((row, index) => add(row, "lexical", index));
  semantic.forEach((row, index) => add(row, "semantic", index));
  const hits: TextbookEvidenceSearchHit[] = [...fused.values()]
    .sort((left, right) => right.score - left.score || Number(left.row.rank) - Number(right.row.rank))
    .slice(0, limit)
    .map(({ row, score, lexicalRank, semanticRank }) => ({
      retrievalItemId: row.id, revisionId: row.revisionId, sectionId: row.sectionId, sourceBlockId: row.sourceBlockId,
      conceptId: row.conceptId, exampleId: row.exampleId, kind: row.kind, title: row.title, content: row.content,
      score, lexicalRank, semanticRank,
    }));
  return { query, degraded, degradationReason, hits };
}

export async function readTextbookSourceFile(revisionId: string) {
  const revision = await prisma.textbookRevision.findUnique({ where: { id: revisionId }, include: { fileAsset: true, textbook: true } });
  if (!revision || path.basename(revision.fileAsset.storageKey) !== revision.fileAsset.storageKey) throw new TextbookError("TEXTBOOK_SOURCE_NOT_FOUND", "教材原文件不存在。", 404);
  const filePath = path.join(textbookDataDir(), revision.fileAsset.storageKey);
  const info = await stat(/* turbopackIgnore: true */ filePath).catch(() => null);
  if (!info?.isFile() || info.size !== Number(revision.fileAsset.size) || info.size > (revision.fileAsset.mimeType === "application/pdf" ? TEXTBOOK_PDF_LIMITS.bytes : TEXTBOOK_DOCX_LIMITS.compressedBytes)) throw new TextbookError("TEXTBOOK_SOURCE_UNAVAILABLE", "教材原文件缺失或已损坏。", 422);
  const bytes = await readFile(/* turbopackIgnore: true */ filePath);
  if (createHash("sha256").update(bytes).digest("hex") !== revision.sha256) throw new TextbookError("TEXTBOOK_SOURCE_CORRUPTED", "教材原文件校验失败。", 422);
  return { revision, bytes };
}
