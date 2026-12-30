import { Prisma, type GenerationJob } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { CourseGenerationInactiveError, isGenerationCourseInactive, lockGenerationExecution } from './execution-context';
import { CLASSROOM_MEDIA_ORIGIN_PREFIX, preserveClassroomMediaOrigins } from './classroom-media-origin';
import { PROVIDER_QUOTA_RETIREMENT_STEP_PREFIX } from './provider-quota-admission';

const JOB_KINDS = ["COURSE_DESIGN", "COURSE_CONTENT", "COURSE_RESOURCE_PACKAGE", "COURSE_QUALITY_REVIEW", "COURSE_RESOURCE_REPAIR", "COURSE_SPEECH_SYNC"] as const;
type JobKind = typeof JOB_KINDS[number];
const STOPPABLE_STATUSES = ['PENDING', 'QUEUED', 'RUNNING', 'REVIEW_AVAILABLE', 'PAUSED', 'CANCELLING'];
const stoppedMessage = '课程已归档或删除，生成已停止，已保存内容保留。';
const writerKey = (kind: JobKind) => `generation-jobs:${kind}`;
type Json = Prisma.JsonValue;
export type CourseGenerationJob = {
  queueTicketId?: number | null;
  id: string; courseId: string; requestedBy: string | null; status: string; step: string; progress: number;
  message: string; scenesGenerated: number; totalScenes: number; estimatedRemainingSeconds: number | null;
  tokenUsage: number; tokenUsageCalls: number;
  /** null/absent means the historical aggregate has not been reconciled. */
  tokenUsageIncomplete?: boolean | null;
  activePages: Json; stageProgress: Json; currentStage: string | null; currentCall: Json;
  events: Json; trace: Json; request: Json; result: Json; qualityReport: Json; preparedOutlines: Json;
  reviewStatus: string; reviewAvailableUntil: Date | null; stepIndex: number; version: number; attempt: number;
  executionId: string | null; executionOwner: string | null; leaseExpiresAt: Date | null;
  error: string | null; startedAt: Date | null; completedAt: Date | null; lastHeartbeatAt: Date | null; retryAt: Date | null;
  createdAt: Date; updatedAt: Date;
};
export type CourseDesignGenerationJob = CourseGenerationJob;
export type WorkerClaimCandidate = Pick<CourseGenerationJob,
  'id' | 'courseId' | 'requestedBy' | 'status' | 'step' | 'version' | 'executionId' | 'reviewStatus' | 'reviewAvailableUntil' | 'startedAt'>;
type ProgressSnapshot = Pick<CourseGenerationJob,
  'step' | 'progress' | 'message' | 'scenesGenerated' | 'totalScenes' | 'estimatedRemainingSeconds'
  | 'activePages' | 'stageProgress' | 'currentStage' | 'events' | 'lastHeartbeatAt' | 'leaseExpiresAt'>;
type Filter = string | number | boolean | Date | null | { in?: string[]; not?: string; lt?: Date; lte?: Date; gt?: Date };
export type JobWhere = { [K in keyof CourseGenerationJob]?: Filter } & { OR?: JobWhere[]; AND?: JobWhere[] };
type Patch = Partial<{ [K in keyof CourseGenerationJob]: CourseGenerationJob[K] | null | { increment: number } | Prisma.InputJsonValue | typeof Prisma.JsonNull }>;
type Find = { where: JobWhere; select?: Record<string, boolean>; orderBy?: { createdAt?: "asc" | "desc" } };
export type GenerationCheckpointPolicy =
  | "all"
  | "prepared-outlines"
  | { steps?: readonly string[]; prefixes?: readonly string[]; unvalidatedResponses?: boolean };
function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function json(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value === Prisma.JsonNull ? null : value)); }
function date(value: unknown): Date | null { return typeof value === "string" ? new Date(value) : null; }
export function projectGenerationJob(row: GenerationJob): CourseGenerationJob {
  const envelope = object(row.trace); const state = object(envelope.state);
  return {
    queueTicketId: row.queueTicketId, id: row.id, courseId: row.targetId, requestedBy: typeof state.requestedBy === "string" ? state.requestedBy : null,
    status: row.status.toLowerCase(), step: row.step ?? "queued", progress: row.progress, message: String(state.message ?? "等待生成"),
    scenesGenerated: Number(state.scenesGenerated ?? 0), totalScenes: Number(state.totalScenes ?? 0),
    estimatedRemainingSeconds: state.estimatedRemainingSeconds == null ? null : Number(state.estimatedRemainingSeconds),
    tokenUsage: Number(state.tokenUsage ?? 0), tokenUsageCalls: Number(state.tokenUsageCalls ?? 0),
    tokenUsageIncomplete: typeof state.tokenUsageIncomplete === 'boolean' ? state.tokenUsageIncomplete : null,
    activePages: (state.activePages ?? []) as Json, stageProgress: (state.stageProgress ?? []) as Json,
    currentStage: typeof state.currentStage === "string" ? state.currentStage : null,
    currentCall: (state.currentCall ?? null) as Json,
    events: (state.events ?? []) as Json, trace: (envelope.entries ?? []) as Json, request: row.request, result: row.result, qualityReport: row.qualityReport,
    preparedOutlines: (state.preparedOutlines ?? null) as Json,
    reviewStatus: String(state.reviewStatus ?? "unavailable"), reviewAvailableUntil: date(state.reviewAvailableUntil), stepIndex: Number(state.stepIndex ?? 0), version: Number(state.version ?? 1),
    executionId: typeof state.executionId === "string" ? state.executionId : null,
    executionOwner: typeof state.executionOwner === "string" ? state.executionOwner : null,
    leaseExpiresAt: date(state.leaseExpiresAt),
    attempt: row.attempt, error: row.error, startedAt: row.startedAt, completedAt: row.completedAt, lastHeartbeatAt: row.heartbeatAt, retryAt: row.retryAt, createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}
function matches(row: CourseGenerationJob, where: JobWhere): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === "OR") return (filter as JobWhere[]).some((part) => matches(row, part));
    if (key === "AND") return (filter as JobWhere[]).every((part) => matches(row, part));
    const value = row[key as keyof CourseGenerationJob];
    if (filter === null || typeof filter !== "object" || filter instanceof Date) return value instanceof Date && filter instanceof Date ? value.getTime() === filter.getTime() : value === filter;
    const condition = filter as Exclude<Filter, string | number | boolean | Date | null>;
    if (condition.in && !condition.in.includes(String(value))) return false;
    if (condition.not !== undefined && value === condition.not) return false;
    if (condition.lt && !(value instanceof Date && value < condition.lt)) return false;
    if (condition.lte && !(value instanceof Date && value <= condition.lte)) return false;
    if (condition.gt && !(value instanceof Date && value > condition.gt)) return false;
    return true;
  });
}
/** SQL candidates are a superset of the projected predicate; matches remains authoritative.
 * Never apply a database take before residual JSON/default-value predicates are checked.
 */
function candidateWhere(where: JobWhere): Prisma.GenerationJobWhereInput {
  const fields: Record<string, { column: string; kind: "string" | "number" | "date"; nullable?: boolean }> = {
    id: { column: "id", kind: "string" }, courseId: { column: "targetId", kind: "string" },
    status: { column: "status", kind: "string" }, progress: { column: "progress", kind: "number" },
    attempt: { column: "attempt", kind: "number" }, error: { column: "error", kind: "string", nullable: true },
    startedAt: { column: "startedAt", kind: "date", nullable: true },
    completedAt: { column: "completedAt", kind: "date", nullable: true },
    lastHeartbeatAt: { column: "heartbeatAt", kind: "date", nullable: true },
    retryAt: { column: "retryAt", kind: "date", nullable: true },
    createdAt: { column: "createdAt", kind: "date" }, updatedAt: { column: "updatedAt", kind: "date" },
  };
  const terms: Prisma.GenerationJobWhereInput[] = [];
  for (const [key, filter] of Object.entries(where)) {
    if (key === "OR" || key === "AND") {
      const children = (filter as JobWhere[]).map(candidateWhere);
      // Prisma's empty OR objects are not logical TRUE: explicitly retain the
      // whole OR as residual if any branch has no safe SQL restriction.
      if (key === "OR") {
        if (!children.length) terms.push({ id: { in: [] } });
        else if (children.every(child => Object.keys(child).length)) terms.push({ OR: children });
      } else terms.push(...children.filter(child => Object.keys(child).length));
      continue;
    }
    const field = fields[key];
    if (!field) continue; // JSON projections and step's default remain residual.
    const normalized = (value: string) => key === "status" ? value.toUpperCase() : value;
    const condition = (value: unknown) => ({ [field.column]: value }) as Prisma.GenerationJobWhereInput;
    if (filter === null) {
      terms.push(field.nullable ? condition(null) : { id: { in: [] } });
    } else if (filter instanceof Date) {
      if (field.kind === "date" && Number.isFinite(filter.getTime())) terms.push(condition(filter));
    } else if (typeof filter === "string" && field.kind === "string") {
      terms.push(condition(normalized(filter)));
    } else if (typeof filter === "number" && field.kind === "number" && Number.isFinite(filter)) {
      terms.push(condition(filter));
    } else if (filter && typeof filter === "object" && !Array.isArray(filter)) {
      const native: Record<string, unknown> = {};
      if (field.kind === "string" && filter.in) native.in = filter.in.map(normalized);
      if (field.kind === "date") for (const operator of ["lt", "lte", "gt"] as const) {
        const date = filter[operator];
        if (date instanceof Date && Number.isFinite(date.getTime())) native[operator] = date;
      }
      if (Object.keys(native).length) terms.push(condition(native));
      if (field.kind === "string" && typeof filter.not === "string"
        && (key !== "status" || filter.not === filter.not.toLowerCase())) {
        const different = condition({ not: normalized(filter.not) });
        terms.push(field.nullable ? { OR: [condition(null), different] } : different);
      }
    }
  }
  if (!terms.length) return {};
  return terms.length === 1 ? terms[0] : { AND: terms };
}
function sqlWhere(kind: JobKind, where: JobWhere): Prisma.GenerationJobWhereInput {
  return { targetType: "CLASSROOM_TEMPLATE", jobType: kind, ...candidateWhere(where) };
}

function filtersField(where: JobWhere, field: keyof CourseGenerationJob): boolean {
  return Object.hasOwn(where, field)
    || (where.OR ?? []).some(part => filtersField(part, field))
    || (where.AND ?? []).some(part => filtersField(part, field));
}
function updateData(row: CourseGenerationJob, patch: Patch): Prisma.GenerationJobUncheckedUpdateInput {
  const values = { ...row } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    values[key] = value && typeof value === "object" && "increment" in value ? Number(values[key] ?? 0) + Number(value.increment) : value === Prisma.JsonNull ? null : value;
  }
  const next = values as CourseGenerationJob;
  // Direct counter resets/increments are not ledger reconciliation. Never
  // carry a previously verified completeness claim onto those new numbers.
  if (patch.tokenUsageIncomplete === undefined && (patch.tokenUsage !== undefined || patch.tokenUsageCalls !== undefined)) {
    next.tokenUsageIncomplete = null;
  }
  // Heartbeats and progress updates must leave the adopted request and saved
  // output in PostgreSQL: they can contain several megabytes of course input.
  const data: Prisma.GenerationJobUncheckedUpdateInput = {};
  if (patch.status !== undefined) data.status = next.status.toUpperCase();
  if (patch.step !== undefined) data.step = next.step;
  if (patch.progress !== undefined) data.progress = next.progress;
  if (patch.request !== undefined) data.request = next.request === null ? Prisma.JsonNull : json(next.request);
  if (patch.result !== undefined) data.result = next.result === null ? Prisma.JsonNull : json(next.result);
  if (patch.qualityReport !== undefined) data.qualityReport = next.qualityReport === null ? Prisma.JsonNull : json(next.qualityReport);
  if (patch.error !== undefined) data.error = next.error;
  if (patch.attempt !== undefined) data.attempt = next.attempt;
  if (patch.startedAt !== undefined) data.startedAt = next.startedAt;
  if (patch.completedAt !== undefined) data.completedAt = next.completedAt;
  if (patch.lastHeartbeatAt !== undefined) data.heartbeatAt = next.lastHeartbeatAt;
  if (patch.retryAt !== undefined) data.retryAt = next.retryAt;
  const stateFields: readonly (keyof CourseGenerationJob)[] = [
    "trace", "requestedBy", "message", "scenesGenerated", "totalScenes",
    "estimatedRemainingSeconds", "tokenUsage", "tokenUsageCalls", "tokenUsageIncomplete", "events", "reviewStatus",
    "activePages", "stageProgress", "currentStage", "currentCall", "reviewAvailableUntil",
    "stepIndex", "version", "preparedOutlines", "executionId", "executionOwner", "leaseExpiresAt",
  ];
  if (stateFields.some((key) => patch[key] !== undefined)) {
    data.trace = json({ schemaVersion: 1, entries: next.trace, state: {
        requestedBy: next.requestedBy, message: next.message, scenesGenerated: next.scenesGenerated, totalScenes: next.totalScenes,
        estimatedRemainingSeconds: next.estimatedRemainingSeconds, tokenUsage: next.tokenUsage, tokenUsageCalls: next.tokenUsageCalls,
        tokenUsageIncomplete: next.tokenUsageIncomplete ?? null,
        events: next.events, reviewStatus: next.reviewStatus,
        activePages: next.activePages, stageProgress: next.stageProgress, currentStage: next.currentStage,
        currentCall: next.currentCall,
        reviewAvailableUntil: next.reviewAvailableUntil, stepIndex: next.stepIndex, version: next.version, preparedOutlines: next.preparedOutlines,
        executionId: next.executionId, executionOwner: next.executionOwner, leaseExpiresAt: next.leaseExpiresAt,
    } });
  }
  return data;
}

/** Job writers serialize on their kind lock. Course and file writers lock the
 * execution row before the course, so removal must acquire locks in that order. */
export async function lockTemplateGenerationForRemoval(tx: Prisma.TransactionClient, courseIds: string[]) {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(writer.key, 0))
    FROM unnest(${JOB_KINDS.map(writerKey)}::text[]) WITH ORDINALITY AS writer(key, ordinal)
    ORDER BY writer.ordinal`;
  await tx.$executeRaw`
    SELECT id FROM "GenerationJob"
    WHERE "targetType" = 'CLASSROOM_TEMPLATE' AND "targetId" = ANY(${courseIds}::text[])
      AND "jobType" = ANY(${[...JOB_KINDS]}::text[]) AND status = ANY(${STOPPABLE_STATUSES}::text[])
    ORDER BY id FOR UPDATE`;
}

/** Keep the last durable draft, request, responses and billing ledger intact. */
export async function stopTemplateGenerationJobs(tx: Prisma.TransactionClient, courseIds: string[]) {
  await tx.$executeRaw`
    WITH course_jobs AS MATERIALIZED (
      SELECT id, status, trace#>>'{state,executionId}' AS execution
      FROM "GenerationJob"
      WHERE "targetType" = 'CLASSROOM_TEMPLATE' AND "targetId" = ANY(${courseIds}::text[])
        AND "jobType" = ANY(${[...JOB_KINDS]}::text[])
    ), retired AS (
      SELECT id, execution FROM course_jobs WHERE status = ANY(${STOPPABLE_STATUSES}::text[])
      UNION
      SELECT course_jobs.id, checkpoint.state->>'executionId'
      FROM course_jobs JOIN "GenerationCheckpoint" AS checkpoint ON checkpoint."jobId" = course_jobs.id
      WHERE checkpoint.step LIKE 'provider-quota:v1:%' AND checkpoint.state->>'outcome' IN ('reserved', 'unknown')
    ), retire_executions AS (
      INSERT INTO "GenerationCheckpoint" (id, "jobId", step, state)
      SELECT gen_random_uuid()::text, retired.id, ${PROVIDER_QUOTA_RETIREMENT_STEP_PREFIX} || retired.execution,
        jsonb_build_object('retiredAt', statement_timestamp())
      FROM retired WHERE retired.execution <> ''
      ON CONFLICT ("jobId", step) DO NOTHING
    )
    UPDATE "GenerationJob" AS job SET status = 'CANCELLED', step = 'cancelled', error = NULL,
      "retryAt" = NULL, "completedAt" = statement_timestamp(), "updatedAt" = statement_timestamp(),
      trace = COALESCE(job.trace, '{}'::jsonb) || jsonb_build_object('schemaVersion', 1, 'state',
        COALESCE(job.trace->'state', '{}'::jsonb) || jsonb_build_object(
          'version', COALESCE((job.trace#>>'{state,version}')::integer, 1) + 1,
          'message', ${stoppedMessage}::text, 'estimatedRemainingSeconds', NULL,
          'executionId', NULL, 'executionOwner', NULL, 'leaseExpiresAt', NULL,
          'activePages', '[]'::jsonb, 'currentStage', NULL, 'currentCall', NULL,
          'reviewAvailableUntil', NULL))
    FROM course_jobs WHERE job.id = course_jobs.id AND course_jobs.status = ANY(${STOPPABLE_STATUSES}::text[])`;
}

export async function stopArchivedTemplateGenerationJobs() {
  // Older builds could leave delayed, paused or queued work on removed templates.
  const inactive = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT DISTINCT template.id FROM "ClassroomTemplate" AS template JOIN "GenerationJob" AS job
      ON job."targetId" = template.id AND job."targetType" = 'CLASSROOM_TEMPLATE'
    WHERE upper(template.status) IN ('ARCHIVED', 'DELETED')
      AND job."jobType" = ANY(${[...JOB_KINDS]}::text[]) AND job.status = ANY(${STOPPABLE_STATUSES}::text[])`;
  for (let offset = 0; offset < inactive.length; offset += 50) {
    const ids = inactive.slice(offset, offset + 50).map(({ id }) => id);
    await runMutationTransaction(async tx => {
      await lockTemplateGenerationForRemoval(tx, ids);
      const stillInactive = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "ClassroomTemplate" WHERE id = ANY(${ids}::text[])
          AND upper(status) IN ('ARCHIVED', 'DELETED') ORDER BY id FOR UPDATE`;
      if (stillInactive.length) await stopTemplateGenerationJobs(tx, stillInactive.map(({ id }) => id));
    });
  }
}

function readTemplateStatus(tx: Prisma.TransactionClient, courseId: string) {
  return tx.classroomTemplate.findUnique({ where: { id: courseId }, select: { status: true } });
}

async function assertJobCanStart(tx: Prisma.TransactionClient, courseId: string) {
  const template = await readTemplateStatus(tx, courseId);
  if (!template) throw new Error('GENERATION_TEMPLATE_NOT_FOUND');
  if (isGenerationCourseInactive(template.status)) throw new CourseGenerationInactiveError();
}

function startsJob(status: Patch['status']): boolean {
  return status === 'queued' || status === 'running' || status === 'review_available' || status === 'paused';
}
async function deleteCheckpoints(
  tx: Prisma.TransactionClient,
  jobId: string,
  policy: GenerationCheckpointPolicy,
): Promise<void> {
  if (policy === "all") {
    await tx.generationCheckpoint.deleteMany({ where: { jobId, NOT: [
      { step: { startsWith: CLASSROOM_MEDIA_ORIGIN_PREFIX } },
      { step: { startsWith: 'model-usage:' } },
      { step: { startsWith: 'performance:v1:' } },
      { step: { startsWith: 'provider-quota:' } },
      { step: { startsWith: 'authoring-history:' } },
      { step: { startsWith: 'recovery-call:' } },
      { step: { startsWith: 'source-diagram-repair:' } },
      { step: { startsWith: 'source-widget-repair:' } }, { step: { startsWith: 'animation-resource-repair:' } }, { step: { startsWith: 'adaptive-resource:' } },
    ] } });
    return;
  }
  if (policy === "prepared-outlines") {
    await tx.generationCheckpoint.deleteMany({ where: { jobId, step: "prepared-outlines" } });
    return;
  }
  const steps = [...new Set(policy.steps ?? [])];
  const prefixes = [...new Set(policy.prefixes ?? [])];
  if (steps.length === 0 && prefixes.length === 0 && !policy.unvalidatedResponses) return;
  await tx.generationCheckpoint.deleteMany({
    where: {
      jobId,
      NOT: [{ step: { startsWith: 'model-usage:' } }, { step: { startsWith: 'performance:v1:' } }, { step: { startsWith: 'provider-quota:' } }, { step: { startsWith: 'authoring-history:' } },
        { step: { startsWith: 'recovery-call:' } }, { step: { startsWith: 'source-diagram-repair:' } }, { step: { startsWith: 'source-widget-repair:' } }, { step: { startsWith: 'animation-resource-repair:' } }, { step: { startsWith: 'adaptive-resource:' } }],
      OR: [
        ...(steps.length ? [{ step: { in: steps } }] : []),
        ...prefixes.map((prefix) => ({ step: { startsWith: prefix } })),
        ...(policy.unvalidatedResponses ? [{ state: { path: ["status"], equals: "response-complete" } }] : []),
      ],
    },
  });
}
function storage(kind: JobKind) {
  async function findIn(db: Prisma.TransactionClient, input: Find, omit?: Prisma.GenerationJobOmit) {
    if (!omit && input.select) {
      omit = Object.fromEntries((['request', 'result', 'qualityReport'] as const)
        .map(field => [field, !input.select?.[field] && !filtersField(input.where, field)]));
    }
    const records = await db.generationJob.findMany({ where: sqlWhere(kind, input.where), orderBy: { createdAt: input.orderBy?.createdAt ?? "desc" }, ...(omit ? { omit } : {}) });
    return records.map(record => projectGenerationJob({ ...record,
      request: record.request ?? null, result: record.result ?? null, qualityReport: record.qualityReport ?? null,
    })).filter((row) => matches(row, input.where));
  }
  async function lock(tx: Prisma.TransactionClient, id?: unknown) {
    if (typeof id !== 'string') {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${writerKey(kind)}, 0))`;
      return;
    }
    // Bulk replacement/removal owns the kind exclusively. A targeted writer
    // only contends with writers for its own row, including the usage ledger.
    await tx.$executeRaw`
      WITH writer AS MATERIALIZED (
        SELECT pg_advisory_xact_lock_shared(hashtextextended(${writerKey(kind)}, 0))
      )
      SELECT job.id FROM writer CROSS JOIN "GenerationJob" job
      WHERE job.id = ${id} AND job."jobType" = ${kind} FOR UPDATE OF job`;
  }
  async function allocateTicket(tx: Prisma.TransactionClient, courseId: string, handoff?: { courseId: string }) {
    if (!['COURSE_CONTENT', 'COURSE_DESIGN', 'COURSE_RESOURCE_REPAIR', 'COURSE_SPEECH_SYNC'].includes(kind)) return undefined;
    if (handoff) {
      const design = await tx.generationJob.findFirst({ where: { jobType: 'COURSE_DESIGN', targetType: 'CLASSROOM_TEMPLATE', targetId: courseId },
        orderBy: { createdAt: 'desc' }, select: { queueTicketId: true } });
      if (design?.queueTicketId) return design.queueTicketId;
    }
    return (await tx.generationQueueTicket.create({ data: {}, select: { id: true } })).id;
  }
  async function createIn(tx: Prisma.TransactionClient, data: Patch, handoff?: { courseId: string }) {
    if (typeof data.courseId !== "string") throw new Error("GENERATION_TEMPLATE_REQUIRED");
    await assertJobCanStart(tx, data.courseId);
    const existing = await findIn(tx, { where: { courseId: data.courseId } });
    if (existing[0]) return existing[0];
    const row = await tx.generationJob.create({ data: { queueTicketId: await allocateTicket(tx, data.courseId, handoff), targetType: "CLASSROOM_TEMPLATE", targetId: data.courseId, jobType: kind, status: "QUEUED", request: json(data.request ?? {}) } });
    return projectGenerationJob(await tx.generationJob.update({ where: { id: row.id }, data: updateData(projectGenerationJob(row), data) }));
  }
  return {
    async findIdByCourseId(courseId: string): Promise<string | null> {
      const row = await prisma.generationJob.findFirst({ where: sqlWhere(kind, { courseId }),
        orderBy: { createdAt: 'desc' }, select: { id: true } });
      return row?.id ?? null;
    },
    async findWorkerCandidate(input: Find): Promise<WorkerClaimCandidate | null> {
      const omit = Object.fromEntries((['request', 'result', 'qualityReport'] as const)
        .map(field => [field, !filtersField(input.where, field)]));
      if (Object.keys(input.where).length === 1 && typeof input.where.status === 'string') {
        const record = await prisma.generationJob.findFirst({ where: sqlWhere(kind, input.where),
          orderBy: { createdAt: input.orderBy?.createdAt ?? 'desc' }, omit });
        return record ? projectGenerationJob({ ...record, request: null, result: null, qualityReport: null }) : null;
      }
      return (await findIn(prisma, input, omit))[0] ?? null;
    },
    async findUnique(input: Find): Promise<CourseGenerationJob | null> { return (await findIn(prisma, input))[0] ?? null; },
    async findFirst(input: Find): Promise<CourseGenerationJob | null> { return (await findIn(prisma, input))[0] ?? null; },
    async create(input: { data: Patch; handoff?: { courseId: string; identity: string } }) { return runMutationTransaction(async (tx) => {
      await lock(tx);
      if (typeof input.data.courseId === 'string') await lockGenerationExecution(tx, input.data.courseId);
      if (input.handoff) {
        if (input.data.courseId !== input.handoff.courseId || object(input.data.request).designHandoffId !== input.handoff.identity) {
          throw new Error('GENERATION_HANDOFF_IDENTITY_MISMATCH');
        }
        const current = (await findIn(tx, { where: { courseId: input.handoff.courseId } }))[0];
        if (current) {
          if (object(current.request).designHandoffId === input.handoff.identity) return current;
          throw new Error('GENERATION_HANDOFF_CONFLICT');
        }
      }
      return createIn(tx, input.data, input.handoff);
    }); },
    async update(input: { where: JobWhere; data: Patch }) {
      return runMutationTransaction(async (tx) => {
        await lock(tx, input.where.id); const row = (await findIn(tx, { where: input.where }))[0];
        if (!row) throw new Error("GENERATION_JOB_NOT_FOUND");
        if (startsJob(input.data.status)) await assertJobCanStart(tx, row.courseId);
        return projectGenerationJob(await tx.generationJob.update({ where: { id: row.id }, data: updateData(row, input.data) }));
      });
    },
    /** Prisma DateTime uses timestamp without time zone. Bind UTC ISO text explicitly
     * so a local PostgreSQL session cannot shift the worker heartbeat. */
    async renewLease(id: string, executionId: string, heartbeatAt: Date, leaseExpiresAt: Date, statuses: string[]) {
      return prisma.$executeRaw`
        WITH writer AS MATERIALIZED (
          SELECT pg_advisory_xact_lock_shared(hashtextextended(${writerKey(kind)}, 0))
        )
        UPDATE "GenerationJob" AS job SET
          "heartbeatAt" = GREATEST(job."heartbeatAt", ${heartbeatAt.toISOString()}::timestamp), "updatedAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
          trace = CASE WHEN job."heartbeatAt" > ${heartbeatAt.toISOString()}::timestamp THEN job.trace
            ELSE jsonb_set(job.trace, '{state,leaseExpiresAt}', to_jsonb(${leaseExpiresAt.toISOString()}::text)) END
        FROM writer
        WHERE job.id = ${id} AND job."targetType" = 'CLASSROOM_TEMPLATE' AND job."jobType" = ${kind}
          AND job.status = ANY(${statuses}::text[]) AND job.trace#>>'{state,executionId}' = ${executionId}`;
    },
    /** Display snapshots never need the adopted request or saved classroom.
     * Keep the existing writer lock, but merge on the UPDATE target in one
     * statement: no client-side transaction can expire between SQL and COMMIT.
     * PostgreSQL rechecks the target's execution guard after a row-lock wait.
     */
    async updateProgress(input: { id: string; executionId: string; data: ProgressSnapshot }) {
      const { step, progress, lastHeartbeatAt, leaseExpiresAt, ...state } = input.data;
      const patch = JSON.stringify({ ...state, leaseExpiresAt });
      const rows = await prisma.$queryRaw<Array<{ progress: number; version: number; scenesGenerated: number }>>`
        WITH writer AS MATERIALIZED (
          SELECT pg_advisory_xact_lock_shared(hashtextextended(${writerKey(kind)}, 0))
        )
        UPDATE "GenerationJob" AS job SET
          step = ${step}, progress = GREATEST(job.progress, ${progress}),
          "heartbeatAt" = ${lastHeartbeatAt?.toISOString() ?? null}::timestamp, "updatedAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
          trace = COALESCE(job.trace, '{}'::jsonb) || jsonb_build_object(
            'schemaVersion', 1,
            'state', COALESCE(job.trace->'state', '{}'::jsonb) || ${patch}::jsonb || jsonb_build_object(
              'version', COALESCE((job.trace#>>'{state,version}')::integer, 1) + 1,
              'scenesGenerated', GREATEST(COALESCE((job.trace#>>'{state,scenesGenerated}')::integer, 0), ${state.scenesGenerated})
            )
          )
        FROM writer
        WHERE job.id = ${input.id} AND job."targetType" = 'CLASSROOM_TEMPLATE'
          AND job."jobType" = ${kind} AND job.status = 'RUNNING'
          AND job.trace#>>'{state,executionId}' = ${input.executionId}
        RETURNING job.progress, (job.trace#>>'{state,version}')::integer AS version,
          (job.trace#>>'{state,scenesGenerated}')::integer AS "scenesGenerated"`;
      if (!rows[0]) throw new Error('GENERATION_JOB_EXECUTION_LOST');
      return { ...input.data, ...rows[0] };
    },
    async updateMany(input: { where: JobWhere; data: Patch; newSubmission?: boolean }) {
      return runMutationTransaction(async (tx) => {
        // Lease/activity ticks only return a count. Do not detoast and transfer
        // complete course inputs/outputs on both the SELECT and UPDATE RETURNING.
        // A residual predicate or explicit mutation still receives its original
        // field, including when the predicate is nested under OR/AND.
        const omit = Object.fromEntries((["request", "result", "qualityReport"] as const)
          .map(field => [field, input.data[field] === undefined && !filtersField(input.where, field)]));
        await lock(tx, input.where.id); const rows = await findIn(tx, { where: input.where }, omit);
        let count = 0;
        for (const row of rows) {
          if (startsJob(input.data.status)) {
            const template = await readTemplateStatus(tx, row.courseId);
            if (!template || isGenerationCourseInactive(template.status)) {
              if (STOPPABLE_STATUSES.includes(row.status.toUpperCase())) {
                await tx.generationJob.update({ where: { id: row.id }, data: updateData(row, {
                  status: 'cancelled', step: 'cancelled', message: stoppedMessage, completedAt: new Date(), retryAt: null,
                  error: null, executionId: null, executionOwner: null, leaseExpiresAt: null, estimatedRemainingSeconds: null,
                  activePages: [], currentStage: null, currentCall: null, reviewAvailableUntil: null, version: { increment: 1 },
                }), select: { id: true } });
              }
              continue;
            }
          }
          const ticket = input.newSubmission || (!row.queueTicketId && input.data.status === 'queued')
            ? await allocateTicket(tx, row.courseId) : undefined;
          await tx.generationJob.update({ where: { id: row.id }, data: { ...updateData(row, input.data),
            ...(ticket ? { queueTicketId: ticket } : {}) }, select: { id: true } });
          if (input.data.status === 'running' && input.data.executionId && row.queueTicketId) {
            await tx.generationQueueTicket.updateMany({ where: { id: row.queueTicketId, startedAt: null }, data: { startedAt: new Date() } });
          }
          count += 1;
        }
        return { count };
      });
    },
    async replace(input: {
      where: JobWhere;
      data: Patch;
      newSubmission?: boolean;
      checkpointPolicy: GenerationCheckpointPolicy;
      /** Replaying a design handoff must never replace its current content job. */
      handoff?: { courseId: string; identity: string };
    }) {
      return runMutationTransaction(async (tx) => {
        await lock(tx, input.where.id);
        if (input.handoff) await lockGenerationExecution(tx, input.handoff.courseId);
        if (input.handoff) {
          if (object(input.data.request).designHandoffId !== input.handoff.identity) throw new Error('GENERATION_HANDOFF_IDENTITY_MISMATCH');
          const current = (await findIn(tx, { where: { courseId: input.handoff.courseId } }))[0];
          if (current && object(current.request).designHandoffId === input.handoff.identity) return current;
        }
        const row = (await findIn(tx, { where: input.where, select: { result: true } }))[0];
        if (!row) throw new Error("GENERATION_JOB_NOT_FOUND");
        if (startsJob(input.data.status)) await assertJobCanStart(tx, row.courseId);
        if (kind === 'COURSE_CONTENT' && input.data.result !== undefined) {
          await preserveClassroomMediaOrigins(tx, row);
        }
        // Explicit new authoring requests preserve raw drafts and their spent
        // attempts before replacing active checkpoints. Usage receipts survive
        // every checkpoint reset and are never folded into token totals twice.
        // Copy JSONB in PostgreSQL under the checked job row lock. A single
        // statement preserves the original drafts without transferring them
        // through the worker or serializing unrelated course replacements.
        await tx.$executeRaw`
          INSERT INTO "GenerationCheckpoint" (id, "jobId", step, state)
          SELECT gen_random_uuid()::text, "jobId", ${'authoring-history:v' + row.version + ':'} || step, state
          FROM "GenerationCheckpoint"
          WHERE "jobId" = ${row.id} AND (step = 'teaching-blueprint' OR step LIKE ANY(${[
            'authoring-response:%', 'aux-authoring:%', 'authoring-acceptance:%', 'stage-attempt:%',
            'native-render-repair:%', 'source-diagram-repair:%', 'source-widget-repair:%',
            'animation-resource-repair:%', 'adaptive-resource:%', 'stage:%', 'page:%',
            'design-authoring:%', 'design-page-capacity%', 'course-design%',
          ]}::text[]))
          ON CONFLICT ("jobId", step) DO NOTHING`;
        // Include the saved request verbatim, without round-tripping it through
        // application memory or reading back the new history entry.
        const usage = JSON.stringify({ tokenUsage: row.tokenUsage, tokenUsageCalls: row.tokenUsageCalls,
          tokenUsageIncomplete: row.tokenUsageIncomplete ?? null, queueTicketId: row.queueTicketId,
          requestedBy: row.requestedBy, status: row.status, attempt: row.attempt,
          completedAt: row.completedAt, classroomId: object(row.result).id });
        await tx.$executeRaw`
          INSERT INTO "GenerationCheckpoint" (id, "jobId", step, state)
          SELECT gen_random_uuid()::text, id, ${'authoring-history:v' + row.version + ':usage-summary'},
            ${usage}::jsonb || jsonb_build_object('request', request)
          FROM "GenerationJob" WHERE id = ${row.id}
          ON CONFLICT ("jobId", step) DO NOTHING`;
        await deleteCheckpoints(tx, row.id, input.checkpointPolicy);
        return projectGenerationJob(await tx.generationJob.update({
          where: { id: row.id },
          data: { ...updateData(row, input.data), ...(input.handoff || input.newSubmission || !row.queueTicketId
            ? { queueTicketId: await allocateTicket(tx, row.courseId, input.handoff) } : {}) },
        }));
      });
    },
    async upsert(input: { where: JobWhere; create: Patch; update: Patch; rejectStatuses?: readonly string[] }) {
      return runMutationTransaction(async (tx) => {
        await lock(tx, input.where.id); const row = (await findIn(tx, { where: input.where }))[0];
        if (row && input.rejectStatuses?.includes(row.status)) throw new Error("GENERATION_JOB_BUSY");
        if (!row) return createIn(tx, input.create);
        if (startsJob(input.update.status)) await assertJobCanStart(tx, row.courseId);
        return projectGenerationJob(await tx.generationJob.update({ where: { id: row.id }, data: updateData(row, input.update) }));
      });
    },
  };
}
/** A reclaimed design owner only needs the latest handoff identity. The
 * downstream result can already contain a complete classroom. */
export async function readCourseContentHandoff(courseId: string) {
  const [row] = await prisma.$queryRaw<Array<{ identity: string | null }>>`
    SELECT request->>'designHandoffId' AS identity FROM "GenerationJob"
    WHERE "targetType" = 'CLASSROOM_TEMPLATE' AND "jobType" = 'COURSE_CONTENT' AND "targetId" = ${courseId}
    ORDER BY "createdAt" DESC LIMIT 1`;
  return row?.identity ?? null;
}

export const contentGenerationJobs = storage("COURSE_CONTENT");
export const designGenerationJobs = storage("COURSE_DESIGN");
export const resourcePackageJobs = storage("COURSE_RESOURCE_PACKAGE");
export const qualityReviewJobs = storage("COURSE_QUALITY_REVIEW");

export const resourceRepairJobs = storage("COURSE_RESOURCE_REPAIR");
export const speechSyncRepairJobs = storage("COURSE_SPEECH_SYNC");
