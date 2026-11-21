import { withTeacherOrganizationAi } from "@/lib/organizations/ai-context";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { parseTextbookPdf, type TextbookPdfCheckpoint, type TextbookPdfCheckpointChange } from "./pdf-parser";
import { decodeTextbookDocument } from "./document-state";
import { isTextbookBlockUsable } from "./quality";
import { resolvePDFApiKey, resolvePDFBaseUrl, ensureServerProviderConfigInitialized } from "@/lib/openmaic/server/provider-config";
import { parseTextbookDocx } from "./docx-parser";
import { parseTextbookMarkdown } from "./markdown-parser";
import { embeddingProfile, embedTextbookTexts, vectorSqlLiteral } from "./embedding";
import { extractTextbookKnowledge } from "./extraction";
import { buildRetrievalChunks, normalizeTextbookText, textbookSearchTokenText } from "./text";
import { readTextbookSourceFile, TEXTBOOK_EXTRACTION_VERSION, TEXTBOOK_PARSE_VERSION, textbookDataDir, record } from "./service";
import type { ParsedTextbookDocument } from "./types";

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value));
}

function stableUuid(value: string): string {
  const hex = createHash("sha256").update(value).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16);
  const compact = hex.join("");
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

export function textbookConceptEvidenceId(revisionId: string, conceptKey: string, blockKey: string): string {
  return stableUuid(`${revisionId}:evidence:${conceptKey}:${blockKey}`);
}

function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function loadJob(revisionId: string) {
  return prisma.generationJob.findFirst({
    where: { targetType: "TEXTBOOK_REVISION", targetId: revisionId, jobType: "TEXTBOOK_INGEST" },
    orderBy: { createdAt: "desc" },
  });
}

class TextbookLeaseLostError extends Error {}
class TextbookVersionConflictError extends Error {}
async function assertLease(tx: Prisma.TransactionClient, id: string, attempt: number) {
  const jobs = await tx.$queryRaw<Array<{ status: string; attempt: number }>>(Prisma.sql`SELECT "status", "attempt" FROM "GenerationJob" WHERE "id" = ${id} FOR UPDATE`);
  if (jobs[0]?.status !== "RUNNING" || jobs[0]?.attempt !== attempt) throw new TextbookLeaseLostError("教材任务已由另一个执行器接管。");
}
async function updateJob(id: string, data: Prisma.GenerationJobUpdateInput, attempt: number) {
  const updated = await prisma.generationJob.updateMany({ where: { id, status: "RUNNING", ...(attempt === undefined ? {} : { attempt }) }, data: { ...data, heartbeatAt: new Date() } });
  if (updated.count !== 1) throw new TextbookLeaseLostError("教材任务租约已失效。");
}

async function savePdfCheckpoint(jobId: string, attempt: number, checkpoint: TextbookPdfCheckpoint, change: TextbookPdfCheckpointChange | undefined, rebuildStructure: boolean) {
  const lease = Prisma.sql`SELECT "id" FROM "GenerationJob"
    WHERE "id" = ${jobId} AND "status" = 'RUNNING' AND "attempt" = ${attempt} FOR UPDATE`;
  // Store a page group without sending accumulated OCR images back through Prisma.
  // Lock the lease in the same statement and return only the affected row count.
  let written: number;
  if (change === undefined) {
    const state = JSON.stringify({ ...checkpoint, forcedPagesApplied: true, ...(rebuildStructure ? { structureRefreshApplied: true } : {}) });
    written = await prisma.$executeRaw`INSERT INTO "GenerationCheckpoint" ("id", "jobId", "step", "state")
      SELECT ${randomUUID()}, "id", 'pdf', ${state}::jsonb FROM (${lease}) AS active_job
      ON CONFLICT ("jobId", "step") DO UPDATE SET "state" = EXCLUDED."state"`;
  } else {
    const target = change === "pages" ? Prisma.sql`ARRAY['pages']` : Prisma.sql`ARRAY['groups', ${String(change.groupIndex)}]`;
    const state = JSON.stringify(change === "pages" ? checkpoint.pages : checkpoint.groups[change.groupIndex]);
    written = await prisma.$executeRaw`UPDATE "GenerationCheckpoint"
      SET "state" = jsonb_set("state", ${target}, ${state}::jsonb, false)
      WHERE "jobId" = (${lease}) AND "step" = 'pdf'`;
  }
  if (!written) {
    await updateJob(jobId, {}, attempt);
    throw new Error("教材解析检查点缺失。");
  }
}


async function prepareFigureAssets(document: ParsedTextbookDocument, revision: NonNullable<Awaited<ReturnType<typeof readTextbookSourceFile>>>["revision"]) {
  await mkdir(/* turbopackIgnore: true */ textbookDataDir(), { recursive: true });
  const ids = new Map<string, string>();
  for (const figure of document.figures) {
    if (figure.fileAssetId) { ids.set(figure.key, figure.fileAssetId); continue; }
    const sha256 = createHash("sha256").update(figure.bytes).digest("hex");
    const id = stableUuid(`${revision.id}:${figure.key}:${sha256}`);
    const extension = path.extname(figure.originalName).toLowerCase() || ".bin";
    const storageKey = `${id}${extension}`;
    const target = path.join(textbookDataDir(), storageKey);
    await writeFile(/* turbopackIgnore: true */ target, figure.bytes, { flag: "wx", mode: 0o600 }).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      const existing = await readFile(/* turbopackIgnore: true */ target);
      if (createHash("sha256").update(existing).digest("hex") !== sha256) throw new Error("教材图片文件校验失败。");
    });
    await chmod(/* turbopackIgnore: true */ target, 0o644);
    await prisma.fileAsset.upsert({
      where: { id },
      create: {
        id, storageKey, originalName: figure.originalName, mimeType: figure.mimeType, size: BigInt(figure.bytes.length), sha256,
        uploadedById: revision.textbook.maintainerId, sourceAssetId: revision.fileAssetId, assetRole: "TEXTBOOK_FIGURE",
        backupPolicy: "REQUIRED", regenerationRecipe: json({ schemaVersion: 1, operation: "extract-textbook-figure", revisionId: revision.id, relationshipId: figure.relationshipId, archivePath: figure.archivePath, ...figure.metadata }),
      },
      update: { deletedAt: null, size: BigInt(figure.bytes.length), sha256 },
    });
    ids.set(figure.key, id);
  }
  return ids;
}

async function persistStructure(revisionId: string, document: ParsedTextbookDocument, jobId: string, attempt: number, extraMetadata: Record<string, unknown> = {}) {
  const source = await readTextbookSourceFile(revisionId);
  const figureAssetIds = await prepareFigureAssets(document, source.revision);
  const knowledge = extractTextbookKnowledge(document);
  const chunks = buildRetrievalChunks(document.blocks, document.sections);
  const sectionIds = new Map(document.sections.map((section) => [section.key, stableUuid(`${revisionId}:${section.key}`)]));
  const blockIds = new Map(document.blocks.filter((block) => block.metadata.isDirectory !== true && block.sectionKey && (block.content.trim() || block.metadata.reviewStatus === "needs_review" || block.type === "IMAGE")).map((block) => [block.key, stableUuid(`${revisionId}:${block.key}`)]));
  const conceptIds = new Map(knowledge.concepts.map((concept) => [concept.key, stableUuid(`${revisionId}:${concept.key}`)]));
  const exampleIds = new Map(knowledge.examples.map((example) => [example.key, stableUuid(`${revisionId}:${example.key}`)]));
  const figureIds = new Map(document.figures.map((figure) => [figure.key, stableUuid(`${revisionId}:${figure.key}`)]));

  const result = await prisma.$transaction(async (tx) => {
    await assertLease(tx, jobId, attempt);
    const bound = await tx.courseTextbookBinding.count({ where: { revisionId } });
    if (bound) throw new Error("已被课程引用的教材版本不能重新解析，请创建新版本。");
    await tx.textbookRetrievalItem.deleteMany({ where: { revisionId } });
    await tx.textbookConceptRelation.deleteMany({ where: { revisionId } });
    await tx.textbookConceptEvidence.deleteMany({ where: { concept: { revisionId } } });
    await tx.textbookConceptFigure.deleteMany({ where: { concept: { revisionId } } });
    await tx.textbookConceptExample.deleteMany({ where: { concept: { revisionId } } });
    await tx.textbookFigure.deleteMany({ where: { revisionId } });
    await tx.textbookExample.deleteMany({ where: { revisionId } });
    await tx.textbookConcept.deleteMany({ where: { revisionId } });
    await tx.textbookSourceBlock.deleteMany({ where: { revisionId } });
    await tx.textbookSection.deleteMany({ where: { revisionId } });

    await tx.textbookSection.createMany({ data: document.sections.map((section) => ({
      id: sectionIds.get(section.key)!, revisionId, parentId: section.parentKey ? sectionIds.get(section.parentKey) ?? null : null,
      title: section.title, path: section.path, kind: section.kind, level: section.level, position: section.position,
    })) });
    const persistedBlocks = document.blocks.filter((block) => block.metadata.isDirectory !== true && block.sectionKey && (block.content.trim() || block.metadata.reviewStatus === "needs_review" || block.type === "IMAGE") && sectionIds.has(block.sectionKey));
    await tx.textbookSourceBlock.createMany({ data: persistedBlocks.map((block) => ({
      id: blockIds.get(block.key)!, revisionId, sectionId: sectionIds.get(block.sectionKey!)!, blockKey: block.key,
      blockType: block.type, position: block.position, content: block.content, normalizedContent: normalizeTextbookText(block.content), metadata: json(block.metadata),
    })) });
    await tx.textbookConcept.createMany({ data: knowledge.concepts.map((concept) => ({
      id: conceptIds.get(concept.key)!, revisionId, sectionId: sectionIds.get(concept.sectionKey)!, name: concept.name,
      normalizedName: concept.normalizedName, aliases: concept.aliases, kind: concept.kind, explanation: concept.explanation,
      origin: "TEXTBOOK", metadata: json({ extraction: "deterministic-heading" }),
    })) });
    const evidence = knowledge.concepts.flatMap((concept) => concept.evidenceBlockKeys.flatMap((blockKey) => {
      const blockId = blockIds.get(blockKey);
      const block = document.blocks.find((candidate) => candidate.key === blockKey);
      return blockId && block ? [{ id: textbookConceptEvidenceId(revisionId, concept.key, blockKey), conceptId: conceptIds.get(concept.key)!, sourceBlockId: blockId, quoteStart: 0, quoteEnd: block.content.length }] : [];
    }));
    if (evidence.length) await tx.textbookConceptEvidence.createMany({ data: evidence });
    if (knowledge.relations.length) await tx.textbookConceptRelation.createMany({ data: knowledge.relations.map((relation) => ({
      id: stableUuid(`${revisionId}:${relation.key}`), revisionId, sourceConceptId: conceptIds.get(relation.sourceConceptKey)!,
      targetConceptId: conceptIds.get(relation.targetConceptKey)!, relationType: relation.relationType, origin: "TEXTBOOK",
      sourceBlockId: relation.sourceBlockKey ? blockIds.get(relation.sourceBlockKey) ?? null : null,
    })) });
    if (knowledge.examples.length) await tx.textbookExample.createMany({ data: knowledge.examples.map((example) => ({
      id: exampleIds.get(example.key)!, revisionId, sectionId: sectionIds.get(example.sectionKey)!, sourceBlockId: blockIds.get(example.sourceBlockKey) ?? null,
      title: example.title, content: example.content, origin: "TEXTBOOK", metadata: json({ extraction: "deterministic-example-marker",
        sourceBlockIds: example.sourceBlockKeys.map(key => blockIds.get(key)).filter(Boolean) }),
    })) });
    const exampleLinks = knowledge.examples.flatMap((example) => example.conceptKeys.flatMap((conceptKey) => conceptIds.has(conceptKey) ? [{ conceptId: conceptIds.get(conceptKey)!, exampleId: exampleIds.get(example.key)! }] : []));
    if (exampleLinks.length) await tx.textbookConceptExample.createMany({ data: exampleLinks, skipDuplicates: true });
    if (document.figures.length) await tx.textbookFigure.createMany({ data: document.figures.map((figure) => ({
      id: figureIds.get(figure.key)!, revisionId, sectionId: figure.sectionKey ? sectionIds.get(figure.sectionKey) ?? null : null,
      sourceBlockId: figure.sourceBlockKey ? blockIds.get(figure.sourceBlockKey) ?? null : null, fileAssetId: figureAssetIds.get(figure.key)!,
      caption: figure.caption || null, position: figure.position, width: figure.width, height: figure.height,
      status: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"].includes(figure.mimeType) ? "AVAILABLE" : "UNSUPPORTED",
      metadata: json({ relationshipId: figure.relationshipId, archivePath: figure.archivePath, ...figure.metadata }),
    })) });
    const figureLinks = knowledge.conceptFigureKeys.flatMap((link) => conceptIds.has(link.conceptKey) && figureIds.has(link.figureKey) ? [{ conceptId: conceptIds.get(link.conceptKey)!, figureId: figureIds.get(link.figureKey)! }] : []);
    if (figureLinks.length) await tx.textbookConceptFigure.createMany({ data: figureLinks, skipDuplicates: true });

    const retrievalData: Prisma.TextbookRetrievalItemCreateManyInput[] = [];
    for (const [index, chunk] of chunks.entries()) retrievalData.push({
      id: stableUuid(`${revisionId}:retrieval:source:${chunk.key}`), revisionId,
      sectionId: chunk.sectionKey ? sectionIds.get(chunk.sectionKey) ?? null : null,
      sourceBlockId: blockIds.get(chunk.sourceBlockKeys[0]) ?? null, kind: "SOURCE_BLOCK", title: chunk.title,
      content: chunk.content, searchTokens: chunk.searchTokens, contentFingerprint: fingerprint(chunk.content), position: index,
      metadata: json({ sourceBlockIds: chunk.sourceBlockKeys.map((key) => blockIds.get(key)).filter(Boolean) }),
    });
    for (const [index, concept] of knowledge.concepts.entries()) retrievalData.push({
      id: stableUuid(`${revisionId}:retrieval:concept:${concept.key}`), revisionId, sectionId: sectionIds.get(concept.sectionKey)!,
      conceptId: conceptIds.get(concept.key)!, kind: "CONCEPT", title: concept.name, content: concept.explanation || concept.name,
      searchTokens: textbookSearchTokenText(`${concept.name} ${concept.aliases.join(" ")} ${concept.explanation}`),
      contentFingerprint: fingerprint(`${concept.name}\n${concept.explanation}`), position: index,
    });
    for (const [index, example] of knowledge.examples.entries()) retrievalData.push({
      id: stableUuid(`${revisionId}:retrieval:example:${example.key}`), revisionId, sectionId: sectionIds.get(example.sectionKey)!,
      sourceBlockId: blockIds.get(example.sourceBlockKey) ?? null, exampleId: exampleIds.get(example.key)!, kind: "EXAMPLE", title: example.title,
      content: example.content, searchTokens: textbookSearchTokenText(`${example.title} ${example.content}`),
      contentFingerprint: fingerprint(example.content), position: index,
      metadata: json({ sourceBlockIds: example.sourceBlockKeys.map(key => blockIds.get(key)).filter(Boolean) }),
    });
    if (retrievalData.length) await tx.textbookRetrievalItem.createMany({ data: retrievalData });
    const metadata = source.revision.metadata && typeof source.revision.metadata === "object" && !Array.isArray(source.revision.metadata) ? source.revision.metadata as Record<string, unknown> : {};
    if (!metadata.baseRevisionId) await tx.textbook.update({ where: { id: source.revision.textbookId }, data: {
      ...(!metadata.titleProvided && document.title ? { title: document.title } : {}),
      ...(!metadata.authorProvided && document.author ? { author: document.author } : {}),
    } });
    await tx.textbookRevision.update({ where: { id: revisionId }, data: {
      status: "WAITING_EMBEDDING", readyAt: null, error: null, parseVersion: TEXTBOOK_PARSE_VERSION, extractionVersion: TEXTBOOK_EXTRACTION_VERSION,
      contentFingerprint: fingerprint(JSON.stringify({ sections: document.sections, blocks: document.blocks, figures: document.figures.map(figure => ({ key: figure.key, caption: figure.caption, metadata: figure.metadata })) })),
      metadata: json({ ...metadata, ...extraMetadata, usableBlockCount: document.blocks.filter(block => block.content.trim() && block.type !== "HEADING" && block.type !== "TITLE" && isTextbookBlockUsable(block.metadata)).length, warnings: document.warnings, counts: { sections: document.sections.length, blocks: persistedBlocks.length, concepts: knowledge.concepts.length, examples: knowledge.examples.length, figures: document.figures.length, retrievalItems: retrievalData.length } }),
    } });
    return { sections: document.sections.length, blocks: persistedBlocks.length, concepts: knowledge.concepts.length, examples: knowledge.examples.length, figures: document.figures.length, retrievalItems: retrievalData.length };
  }, { timeout: 60_000, maxWait: 10_000 });
  return result;
}

async function buildEmbeddings(revisionId: string, jobId: string, attempt: number) {
  const configured = embeddingProfile();
  if (!configured) return null;
  const profile = await prisma.embeddingProfile.upsert({
      where: { configFingerprint: configured.fingerprint },
      create: { name: `${configured.providerId}/${configured.model}`, provider: configured.providerId, baseUrl: configured.baseUrl, model: configured.model, dimensions: configured.dimensions, textProcessingVersion: "textbook-retrieval-v1", configFingerprint: configured.fingerprint, status: "BUILDING", isActive: false },
      update: { name: `${configured.providerId}/${configured.model}`, baseUrl: configured.baseUrl, model: configured.model },
  });
  const items = await prisma.textbookRetrievalItem.findMany({
    where: { revisionId, NOT: { embeddings: { some: { profileId: profile.id, status: "READY" } } } },
    select: { id: true, content: true, contentFingerprint: true }, orderBy: [{ kind: "asc" }, { position: "asc" }],
  });
  // DashScope's OpenAI-compatible text-embedding-v4 accepts at most 10 inputs.
  const batchSize = configured.model === "text-embedding-v4" ? 10 : 32;
  for (let offset = 0; offset < items.length; offset += batchSize) {
    await updateJob(jobId, { step: "embedding", progress: Math.min(98, 88 + Math.floor((offset / Math.max(items.length, 1)) * 10)) }, attempt);
    const batch = items.slice(offset, offset + batchSize);
    const embedded = await embedTextbookTexts(batch.map((item) => item.content));
    await updateJob(jobId, {}, attempt);
    if (embedded.profile.fingerprint !== configured.fingerprint) {
      throw new Error("教材语义检索配置在索引构建期间发生变化，请重试。");
    }
    for (let index = 0; index < batch.length; index++) {
      const item = batch[index];
      const record = await prisma.textbookEmbedding.upsert({
        where: { retrievalItemId_profileId_contentFingerprint: { retrievalItemId: item.id, profileId: profile.id, contentFingerprint: item.contentFingerprint } },
        create: { retrievalItemId: item.id, profileId: profile.id, contentFingerprint: item.contentFingerprint, status: "PENDING", attempt: 1 },
        update: { status: "PENDING", error: null, attempt: { increment: 1 } },
      });
      const literal = vectorSqlLiteral(embedded.vectors[index]);
      await prisma.$executeRaw(Prisma.sql`UPDATE "TextbookEmbedding" SET "embedding" = ${literal}::vector, "status" = 'READY', "embeddedAt" = NOW(), "updatedAt" = NOW(), "error" = NULL WHERE "id" = ${record.id}`);
    }
  }
  const missing = await prisma.textbookRetrievalItem.count({
    where: {
      revision: { status: { in: ["READY", "WAITING_EMBEDDING"] } },
      NOT: {
        embeddings: { some: { profileId: profile.id, status: "READY" } },
      },
    },
  });
  if (!missing && !profile.isActive) {
    await prisma.$transaction([
      prisma.embeddingProfile.updateMany({ where: { isActive: true, id: { not: profile.id } }, data: { isActive: false } }),
      prisma.embeddingProfile.update({ where: { id: profile.id }, data: { isActive: true, status: "ACTIVE" } }),
    ]);
  }
  return { profileId: profile.id, count: items.length, activated: !missing, remainingCoverage: missing };
}

async function activateRevision(tx: Prisma.TransactionClient, revisionId: string) {
  const revision = await tx.textbookRevision.findUniqueOrThrow({ where: { id: revisionId }, include: { textbook: true } });
  const metadata = record(revision.metadata);
  const expected = typeof metadata.expectedCurrentRevisionId === "string" ? metadata.expectedCurrentRevisionId : null;
  const current = revision.textbook.currentRevisionId;
  if (current === revisionId) return true;
  if (current !== expected) return false;
  const switched = await tx.textbook.updateMany({ where: { id: revision.textbookId, currentRevisionId: expected }, data: { currentRevisionId: revisionId } });
  return switched.count === 1;
}

async function publishRevision(tx: Prisma.TransactionClient, revisionId: string) {
  if (!await activateRevision(tx, revisionId)) throw new TextbookVersionConflictError("教材当前版本已变化，保留候选解析结果，请刷新后检查版本。");
}

export async function runTextbookIngestJob(revisionId: string): Promise<void> {
  const job = await loadJob(revisionId);
  if (!job) return;
  const claimed = await prisma.generationJob.updateMany({ where: { id: job.id, status: "QUEUED", attempt: job.attempt }, data: { status: "RUNNING", attempt: { increment: 1 }, startedAt: job.startedAt ?? new Date(), heartbeatAt: new Date(), error: null } });
  if (claimed.count !== 1) return;
  const attempt = job.attempt + 1;
  const shouldPublish = record(job.request).reason !== "embedding-profile-changed";
  const controller = new AbortController();
  let heartbeatPending = false;
  const heartbeat = setInterval(() => {
    if (heartbeatPending) return;
    heartbeatPending = true;
    void updateJob(job.id, {}, attempt).catch(error => controller.abort(error)).finally(() => { heartbeatPending = false; });
  }, 20_000);
  heartbeat.unref?.();
  try {
    const existingSections = await prisma.textbookSection.count({ where: { revisionId } });
    const source = await readTextbookSourceFile(revisionId);
    const metadata = record(source.revision.metadata);
    const usableCount = typeof metadata.usableBlockCount === "number" ? metadata.usableBlockCount : (await prisma.textbookSourceBlock.findMany({ where: { revisionId }, select: { content: true, metadata: true } })).filter(block => block.content.trim() && isTextbookBlockUsable(block.metadata)).length;
    const canResumeEmbedding = existingSections > 0 && usableCount > 0 && job.step === "embedding";
    let counts: unknown = record(source.revision.metadata).counts;
    let waitingOcr = false;
    let parseFailure: string | null = null;
    let usable = usableCount > 0;
    if (!canResumeEmbedding) {
      await updateJob(job.id, { step: "validation", progress: 0 }, attempt);
      await prisma.$transaction(async tx => { await assertLease(tx, job.id, attempt); await tx.textbookRevision.update({ where: { id: revisionId }, data: { status: "PARSING", error: null } }); });
      const corrected = await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step: "corrected-document" } } });
      let document: ParsedTextbookDocument;
      let extra: Record<string, unknown> = {};
      if (corrected && !Array.isArray(metadata.reRecognizePages)) {
        document = decodeTextbookDocument(corrected.state);
        extra = { ...metadata, waitingForOcr: metadata.waitingForOcr === true && document.blocks.some(block => block.metadata.reviewStatus === "needs_review"), processedPages: metadata.pageCount, needsReviewCount: document.blocks.filter(block => block.metadata.reviewStatus === "needs_review").length,
          pages: Array.isArray(metadata.pages) ? (metadata.pages as Array<Record<string, unknown>>).map(page => ({ ...page, status: document.blocks.some(block => block.metadata.pageNumber === page.pageNumber && !isTextbookBlockUsable(block.metadata)) ? "needs_review" : page.status === "blank" ? "blank" : "recognized" })) : [] };
      } else if (source.revision.fileAsset.mimeType === "application/pdf") {
        const saved = await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step: "pdf" } } });
        await ensureServerProviderConfigInitialized();
        const requestedBy = record(job.request).requestedBy;
        const config = await withTeacherOrganizationAi(typeof requestedBy === "string" ? requestedBy : source.revision.textbook.maintainerId, () => {
          const apiKey = resolvePDFApiKey("mineru-cloud");
          return apiKey ? { providerId: "mineru-cloud" as const, apiKey, baseUrl: resolvePDFBaseUrl("mineru-cloud") } : undefined;
        });
        await updateJob(job.id, { step: "extracting", progress: 0 }, attempt);
        const parsed = await parseTextbookPdf(source.bytes, {
          fileName: source.revision.fileAsset.originalName,
          config,
          checkpoint: saved?.state as unknown as TextbookPdfCheckpoint | undefined,
          refreshStructuredResults: metadata.rebuildStructure === true && record(saved?.state).structureRefreshApplied !== true,
          forceOcrPages: Array.isArray(metadata.reRecognizePages) && !record(saved?.state).forcedPagesApplied ? metadata.reRecognizePages as number[] : undefined,
          onlyOcrPages: Array.isArray(metadata.reRecognizePages) ? metadata.reRecognizePages as number[] : undefined,
          signal: controller.signal,
          onProgress: async progress => { await updateJob(job.id, { step: "inspecting", result: json(progress) }, attempt); },
          onCheckpoint: async (checkpoint, change) => {
            controller.signal.throwIfAborted();
            const completedPages = checkpoint.pages.filter(page => page.status === "local" || page.status === "blank").length + checkpoint.groups.filter(group => group.artifact).reduce((total,group) => total + group.pages.length,0);
            await savePdfCheckpoint(job.id, attempt, checkpoint, change, metadata.rebuildStructure === true);
            await updateJob(job.id, { step: "extracting", result: json({ pageCount: checkpoint.pageCount, processedPages: Math.min(checkpoint.pageCount, completedPages) }) }, attempt);
          },
        });
        document = parsed;
        waitingOcr = parsed.waitingForConfiguration;
        parseFailure = parsed.pdfCheckpoint.groups.filter(group => group.error).map(group => group.error?.replace(/https?:\/\/[^\s]+/g, "[识别服务地址]")).join("；") || null;
        extra = { format: "PDF", waitingForOcr: parsed.waitingForConfiguration, pageCount: parsed.pageCount, processedPages: parsed.pdfPages.filter(page => ["local", "recognized", "blank"].includes(page.status)
          || parsed.pdfCheckpoint.groups.some(group => group.artifact && group.pages.includes(page.pageNumber))).length,
          pages: parsed.pdfPages.map(page => ({ pageNumber: page.pageNumber, status: page.status, diagnostics: page.diagnostics, printedPageLabel: page.printedPageLabel, width: page.width, height: page.height, rotation: page.rotation })), needsReviewCount: parsed.blocks.filter(block => block.metadata.reviewStatus === "needs_review").length };
        if (corrected) {
          const previous = decodeTextbookDocument(corrected.state);
          // A local retry must never overwrite human-corrected blocks or unrelated pages.
          const selected = new Set(Array.isArray(metadata.reRecognizePages) ? metadata.reRecognizePages as number[] : []);
          const correctedPages = new Set([...previous.blocks.filter(block => block.metadata.reviewStatus === "corrected").map(block => Number(block.metadata.pageNumber)), ...previous.figures.filter(figure => figure.metadata?.reviewStatus === "corrected").map(figure => Number(figure.metadata?.pageNumber))]);
          const preserved = previous.blocks.filter(block => correctedPages.has(Number(block.metadata.pageNumber)) || (selected.size > 0 && !selected.has(Number(block.metadata.pageNumber))));
          const sectionMap = new Map(previous.sections.map(section => [section.key, document.sections.find(item => item.path === section.path)?.key ?? section.key]));
          for (const block of preserved) if (block.sectionKey) block.sectionKey = sectionMap.get(block.sectionKey) ?? block.sectionKey;
          const preservedPages = new Set([...preserved.map(block => Number(block.metadata.pageNumber)), ...correctedPages]);
          document.blocks = [...document.blocks.filter(block => !preservedPages.has(Number(block.metadata.pageNumber))), ...preserved]
            .sort((a,b) => Number(a.metadata.pageNumber) - Number(b.metadata.pageNumber) || a.position - b.position).map((block, position) => ({...block,position}));
          for (const section of previous.sections) if (preserved.some(block => block.sectionKey === section.key) && !document.sections.some(item => item.key === section.key)) document.sections.push({ ...section, parentKey: section.parentKey ? sectionMap.get(section.parentKey) ?? null : null, path: `${section.path} · 保留`, position: document.sections.length + document.blocks.length });
          document.figures = [...document.figures.filter(figure => !preservedPages.has(Number(figure.metadata?.pageNumber))), ...previous.figures.filter(figure => preservedPages.has(Number(figure.metadata?.pageNumber))).map(figure => ({ ...figure, sectionKey: figure.sectionKey ? sectionMap.get(figure.sectionKey) ?? null : null }))].map((figure,position) => ({...figure,position}));
          if (correctedPages.size) document.warnings.push("已保留人工校对页面，自动重新识别未覆盖人工修订。");
        }
      } else if (["text/markdown", "text/x-markdown"].includes(source.revision.fileAsset.mimeType)) {
        document = parseTextbookMarkdown(source.bytes, source.revision.fileAsset.originalName);
        extra = { format: "MARKDOWN" };
      } else document = parseTextbookDocx(source.bytes);
      controller.signal.throwIfAborted();
      if (!document.blocks.length && !document.figures.length && !waitingOcr) throw new Error("教材没有可解析的正文、图片或可校对内容。");
      extra.needsReviewCount = document.blocks.filter(block => block.metadata.reviewStatus === "needs_review").length;
      if (waitingOcr && extra.needsReviewCount === 0) { waitingOcr = false; extra.waitingForOcr = false; }
      usable = document.blocks.some(block => block.content.trim() && block.type !== "TITLE" && block.type !== "HEADING" && block.metadata.isDirectory !== true && isTextbookBlockUsable(block.metadata));
      await updateJob(job.id, { step: "structure", progress: 0 }, attempt);
      counts = await persistStructure(revisionId, document, job.id, attempt, extra);
      await prisma.$transaction(async tx => { await assertLease(tx, job.id, attempt); await tx.generationCheckpoint.upsert({ where: { jobId_step: { jobId: job.id, step: "structure" } }, create: { jobId: job.id, step: "structure", state: json(counts) }, update: { state: json(counts) } }); });
    }
    if (parseFailure) {
      await prisma.$transaction(async tx => {
        await assertLease(tx, job.id, attempt);
        await tx.textbookRevision.update({ where: { id: revisionId }, data: { status: usable ? "WAITING_EMBEDDING" : "FAILED", error: parseFailure } });
        if (usable && shouldPublish) await publishRevision(tx, revisionId);
        await tx.generationJob.update({ where: { id: job.id }, data: { status: "FAILED", step: "ocr", error: parseFailure, heartbeatAt: new Date(), completedAt: new Date() } });
      });
      return;
    }
    if (!usable || waitingOcr) {
      await prisma.$transaction(async tx => {
        await assertLease(tx, job.id, attempt);
        await tx.textbookRevision.update({ where: { id: revisionId }, data: { status: usable ? "WAITING_EMBEDDING" : waitingOcr ? "WAITING_OCR" : "NEEDS_REVIEW", error: null } });
        if (usable && shouldPublish) await publishRevision(tx, revisionId);
        await tx.generationJob.update({ where: { id: job.id }, data: { status: waitingOcr ? "WAITING_CONFIGURATION" : "COMPLETED", step: waitingOcr ? "ocr" : "review", progress: 0,
          error: waitingOcr ? "扫描或复杂页面等待配置文档识别服务；可用正文已保留。" : null, completedAt: new Date(), heartbeatAt: new Date() } });
      });
      return;
    }
    await updateJob(job.id, { step: "embedding", progress: 0, result: counts === undefined ? undefined : json({ counts }) }, attempt);
    const embeddings = await buildEmbeddings(revisionId, job.id, attempt);
    controller.signal.throwIfAborted();
    await prisma.$transaction(async tx => {
      await assertLease(tx, job.id, attempt);
      await tx.textbookRevision.update({ where: { id: revisionId }, data: { status: embeddings ? "READY" : "WAITING_EMBEDDING", readyAt: embeddings ? new Date() : null, error: null } });
      if (shouldPublish) await publishRevision(tx, revisionId);
      await tx.generationJob.update({ where: { id: job.id }, data: {
        status: embeddings ? "COMPLETED" : "WAITING_CONFIGURATION", step: embeddings ? "ready" : "embedding", progress: embeddings ? 100 : 0,
        completedAt: new Date(), heartbeatAt: new Date(), error: embeddings ? null : "尚未配置可用的教材向量模型；关键词检索已可用。", result: json({ counts: counts ?? null, embeddings }),
      } });
    });
  } catch (error) {
    if (error instanceof TextbookLeaseLostError || controller.signal.aborted) return;
    const message = error instanceof Error ? error.message.slice(0, 4000) : "教材解析失败。";
    await prisma.$transaction(async tx => {
      await assertLease(tx, job.id, attempt);
      const current = await tx.generationJob.findUnique({ where: { id: job.id } });
      await tx.textbookRevision.update({ where: { id: revisionId }, data: { status: current?.step === "embedding" && !(error instanceof TextbookVersionConflictError) ? "WAITING_EMBEDDING" : "FAILED", readyAt: null, error: message } });
      if (shouldPublish && !(error instanceof TextbookVersionConflictError) && current?.step === "embedding" && Number(record((await tx.textbookRevision.findUnique({ where: { id: revisionId } }))?.metadata).usableBlockCount) > 0) await activateRevision(tx, revisionId);
      await tx.generationJob.update({ where: { id: job.id }, data: { status: "FAILED", error: message, completedAt: new Date(), heartbeatAt: new Date() } });
    }).catch(() => undefined);
  } finally {
    clearInterval(heartbeat);
  }
}

export async function claimNextTextbookIngestJob(): Promise<string | null> {
  const job = await prisma.generationJob.findFirst({ where: { targetType: "TEXTBOOK_REVISION", jobType: "TEXTBOOK_INGEST", status: "QUEUED", OR: [{ retryAt: null }, { retryAt: { lte: new Date() } }] }, orderBy: { createdAt: "asc" } });
  return job?.targetId ?? null;
}

let workerStarted = false;
let workerStopping = false;
let workerTimer: NodeJS.Timeout | null = null;
let activeRun: Promise<void> | null = null;

async function tick(): Promise<void> {
  if (workerStopping) return;
  try {
    await prisma.generationJob.updateMany({ where: { targetType: "TEXTBOOK_REVISION", jobType: "TEXTBOOK_INGEST", status: "RUNNING", heartbeatAt: { lt: new Date(Date.now() - 120_000) } }, data: { status: "QUEUED", retryAt: new Date() } });
    const revisionId = await claimNextTextbookIngestJob();
    if (revisionId) {
      activeRun = runTextbookIngestJob(revisionId);
      await activeRun;
      activeRun = null;
    }
  } catch (error) {
    console.warn("[textbook] ingest worker tick failed", error instanceof Error ? error.message : String(error));
  } finally {
    if (!workerStopping) {
      workerTimer = setTimeout(() => void tick(), 2_000);
      workerTimer.unref?.();
    }
  }
}

export async function startTextbookIngestWorker(): Promise<void> {
  if (workerStarted) return;
  workerStarted = true;
  workerStopping = false;
  // Reclaim only expired leases so overlapping rolling-deployment processes
  // cannot steal a live parser or embedding batch from each other.
  const staleHeartbeat = new Date(Date.now() - 2 * 60_000);
  await prisma.generationJob.updateMany({
    where: {
      targetType: "TEXTBOOK_REVISION",
      jobType: "TEXTBOOK_INGEST",
      status: "RUNNING",
      OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: staleHeartbeat } }],
    },
    data: { status: "QUEUED", retryAt: new Date() },
  });
  void tick();
}

export async function stopTextbookIngestWorker(): Promise<void> {
  workerStopping = true;
  workerStarted = false;
  if (workerTimer) clearTimeout(workerTimer);
  workerTimer = null;
  if (activeRun) await activeRun.catch(() => undefined);
}
