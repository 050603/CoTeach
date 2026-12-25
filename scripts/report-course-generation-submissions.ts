// Read-only cohort report. It never returns user IDs, source material or model text.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  reportGenerationSubmissions, type SubmissionCharges, type SubmissionJobVersion, type SubmissionReceipt,
} from '../src/lib/course-generation/submission-report';

type ReadTx = Prisma.TransactionClient;
type Version = Omit<SubmissionJobVersion, 'teacherReviewAt' | 'firstPassSealRecorded'>;

async function versions(tx: ReadTx, since: Date) {
  return tx.$queryRaw<Version[]>`
    WITH jobs AS (
      SELECT j.* FROM "GenerationJob" j
      WHERE j."targetType" = 'CLASSROOM_TEMPLATE' AND j."jobType" IN ('COURSE_DESIGN', 'COURSE_CONTENT')
        AND EXISTS (SELECT 1 FROM "GenerationJob" d WHERE d."targetType" = j."targetType"
          AND d."targetId" = j."targetId" AND d."jobType" = 'COURSE_DESIGN' AND d."updatedAt" >= ${since})
    ), versions AS (
      SELECT j.id, j."targetId", j."jobType", COALESCE((j.trace #>> '{state,version}')::int, 1) AS version,
        j."createdAt", j."queueTicketId" AS ticket, j.status, j.attempt, j."completedAt",
        j.result->>'id' AS classroom, j.trace #>> '{state,requestedBy}' AS actor,
        (j.trace #>> '{state,tokenUsageIncomplete}')::boolean AS incomplete, j.request AS req
      FROM jobs j
      UNION ALL
      SELECT j.id, j."targetId", j."jobType", substring(split_part(c.step, ':', 2) FROM 2)::int,
        j."createdAt", (c.state->>'queueTicketId')::int, c.state->>'status', (c.state->>'attempt')::int,
        (c.state->>'completedAt')::timestamptz AT TIME ZONE 'UTC',
        c.state->>'classroomId', c.state->>'requestedBy', (c.state->>'tokenUsageIncomplete')::boolean, c.state->'request'
      FROM jobs j JOIN "GenerationCheckpoint" c ON c."jobId" = j.id
      WHERE c.step ~ '^authoring-history:v[0-9]+:usage-summary$'
    )
    SELECT v.id AS "jobId", v."targetId" AS "courseId", v."jobType" AS kind, v.version, v."createdAt",
      t."submittedAt" AS "ticketTime", v.status, v.attempt, v."completedAt", v.classroom AS "classroomId",
      v.actor AS "requestedBy", u.role = 'TEACHER' AS teacher, NOT v.incomplete AS "ledgerComplete",
      COALESCE((SELECT jsonb_object_agg(key, value) FROM jsonb_each(CASE jsonb_typeof(req)
        WHEN 'object' THEN req ELSE '{}'::jsonb END) WHERE key IN ('authoringRequestId', 'designHandoffId',
          'generationScope', 'testSectionId', 'confirmedPreparation', 'sourceContractRepair', 'generationRecovery')), '{}'::jsonb)
        || CASE WHEN jsonb_typeof(req->'resourcePackage') = 'object' THEN jsonb_build_object('resourcePackage',
          jsonb_build_object('id', req#>'{resourcePackage,id}', 'revision', req#>'{resourcePackage,revision}')) ELSE '{}'::jsonb END
        || jsonb_build_object('updateTarget', jsonb_typeof(req->'updateTarget') = 'object') AS request
    FROM versions v LEFT JOIN "GenerationQueueTicket" t ON t.id = v.ticket
    LEFT JOIN "User" u ON u.id = v.actor ORDER BY v.id, v.version`;
}

async function deliveryRecords(tx: ReadTx, rows: Version[]): Promise<SubmissionJobVersion[]> {
  const courses = [...new Set(rows.filter(row => row.kind === 'COURSE_CONTENT' && row.classroomId).map(row => row.courseId))];
  type Seal = { courseId: string; classroomId: string; teacherReviewAt: Date | null; firstPassSealRecorded: boolean };
  const seals = courses.length ? await tx.$queryRaw<Seal[]>`
    WITH records AS (
      SELECT "templateId" AS course, snapshot #> '{design,content,teacherReview}' AS review,
        snapshot #> '{design,content,classroomGenerationRun,firstPassDelivery}' AS delivery
      FROM "ClassroomTemplateVersion" WHERE "templateId" IN (${Prisma.join(courses)})
    ), receipts AS (
      SELECT course, review->>'classroomId' AS classroom,
        (review->>'confirmedAt')::timestamptz AS reviewed, false AS sealed
      FROM records WHERE review->>'courseId' = course AND length(review->>'teacherId') > 0
        AND review->>'seal' ~ '^[0-9a-f]{64}$' AND review->>'signature' ~ '^[0-9a-f]{64}$'
        AND review->>'confirmedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      UNION ALL SELECT course, delivery->>'classroomId', NULL, true FROM records WHERE delivery->>'courseId' = course
        AND delivery->>'signature' ~ '^[0-9a-f]{64}$' AND delivery->>'seal' ~ '^[0-9a-f]{64}$'
    )
    SELECT course AS "courseId", classroom AS "classroomId", min(reviewed) AS "teacherReviewAt",
      bool_or(sealed) AS "firstPassSealRecorded" FROM receipts GROUP BY course, classroom` : [];
  const byClassroom = new Map(seals.map(row => [JSON.stringify([row.courseId, row.classroomId]), row]));
  return rows.map(row => {
    const matched = byClassroom.get(JSON.stringify([row.courseId, row.classroomId]));
    return { ...row, teacherReviewAt: matched?.teacherReviewAt ?? null, firstPassSealRecorded: matched?.firstPassSealRecorded ?? false };
  });
}

async function callAndTimeReceipts(tx: ReadTx, jobIds: string[]) {
  if (!jobIds.length) return [];
  return tx.$queryRaw<SubmissionReceipt[]>`
    SELECT "jobId", step, state->>'designHandoffId' AS handoff, state->>'executionId' AS "executionId",
      COALESCE(state->>'providerCallId', state->>'callId') AS "callId",
      state->'transportCallIds' AS "reservedCallIds",
      COALESCE(state->>'recoveryRequestId', state->>'requestId') AS "recoveryId",
      (state->>'totalTokens')::float8 AS tokens, state->>'usageSource' AS source,
      state->>'source' AS stage, state->>'purpose' AS purpose,
      state->'attempt' AS attempt, state->'transportRetry' AS "transportRetry",
      state->'inputTokens' AS "inputTokens", state->'outputTokens' AS "outputTokens",
      state->'cacheReadTokens' AS "cacheReadTokens", state->'cacheWriteTokens' AS "cacheWriteTokens",
      state->'reasoningTokens' AS "reasoningTokens",
      (state #>> '{milestones,first-preview}')::float8 AS "firstPreview",
      (state #>> '{milestones,all-complete}')::float8 AS "allComplete", state->>'outcome' AS "providerOutcome"
    FROM "GenerationCheckpoint" WHERE "jobId" IN (${Prisma.join(jobIds)})
      AND ((step LIKE 'model-usage:%' AND step <> 'model-usage:status') OR step LIKE 'performance:v1:%' OR step LIKE 'recovery-call:v1:%')`;
}

async function spokenReceipts(tx: ReadTx, rows: Version[]) {
  const designIds = [...new Set(rows.filter(row => row.kind === 'COURSE_DESIGN').map(row => row.jobId))];
  if (!designIds.length) return [];
  // PostgreSQL encodes a JSON string as JSON.stringify does. Hash the quoted raw
  // string, and compute the projection on the database side to avoid exporting it.
  return tx.$queryRaw<SubmissionReceipt[]>`
    WITH checkpoints AS (
      SELECT c."jobId", c.step, c.state,
        COALESCE(((regexp_match(c.step, '^authoring-history:v([0-9]+):'))[1])::int,
          (j.trace #>> '{state,version}')::int, 1) AS version,
        regexp_replace(c.step, '^authoring-history:v[0-9]+:', '') AS active_step
      FROM "GenerationCheckpoint" c JOIN "GenerationJob" j ON j.id = c."jobId"
      WHERE c."jobId" IN (${Prisma.join(designIds)}) AND c.step ~
        '^(authoring-history:v[0-9]+:)?(course-design-attempt|course-design|design-authoring):spoken-section:[0-9]+$'
    ), stages AS (
      SELECT DISTINCT "jobId", version, split_part(active_step, ':', 3) AS seq FROM checkpoints
    )
    SELECT s."jobId", 'section-evidence:spoken-section:' || s.seq AS step, s.version AS "jobVersion",
      COALESCE(a.state->>'authoringRequestId', r.state->>'authoringRequestId', v.state->>'authoringRequestId') AS "authoringRequestId",
      NULL::text AS handoff, NULL::text AS "executionId", NULL::text AS "callId", NULL::text AS "recoveryId",
      NULL::float8 AS tokens, NULL::text AS source, NULL::float8 AS "firstPreview", NULL::float8 AS "allComplete",
      NULL::text AS "providerOutcome",
      CASE WHEN a.state->>'attemptsStarted' = '1' AND r.state->>'complete' = 'true' AND r.state->>'status' = 'response-complete'
        AND v.state->>'status' = 'validated' AND jsonb_typeof(r.state->'rawResponse') = 'string'
        AND length(r.state->>'rawResponse') > 0 AND jsonb_typeof(v.state #> '{section,pages,0}') = 'object'
        AND a.state->>'schemaVersion' = '1' AND r.state->>'schemaVersion' = '1' AND v.state->>'schemaVersion' = '1'
        AND v.state->>'rawFingerprint' = encode(sha256(convert_to((r.state->'rawResponse')::text,'UTF8')),'hex')
        AND a.state->>'inputFingerprint' = r.state->>'inputFingerprint' AND v.state->>'inputFingerprint' = r.state->>'inputFingerprint'
        AND a.state->>'modelFingerprint' = r.state->>'modelFingerprint' AND v.state->>'modelFingerprint' = r.state->>'modelFingerprint'
        AND a.state->>'authoringPolicy' IS NOT DISTINCT FROM r.state->>'authoringPolicy'
        AND v.state->>'authoringPolicy' IS NOT DISTINCT FROM r.state->>'authoringPolicy'
        AND a.state->>'authoringRequestId' IS NOT DISTINCT FROM r.state->>'authoringRequestId'
        AND v.state->>'authoringRequestId' IS NOT DISTINCT FROM r.state->>'authoringRequestId' THEN true
        WHEN a.state->>'attemptsStarted' = '1' AND a.state->>'status' IN ('failed','aborted')
          AND r.state->>'complete' = 'false' AND v.state IS NULL
          AND a.state->>'schemaVersion' = '1' AND r.state->>'schemaVersion' = '1'
          AND a.state->>'inputFingerprint' = r.state->>'inputFingerprint'
          AND a.state->>'modelFingerprint' = r.state->>'modelFingerprint'
          AND a.state->>'authoringPolicy' IS NOT DISTINCT FROM r.state->>'authoringPolicy'
          AND a.state->>'authoringRequestId' IS NOT DISTINCT FROM r.state->>'authoringRequestId' THEN false ELSE NULL END AS "sectionFirstExecutable"
    FROM stages s
      LEFT JOIN checkpoints a ON (a."jobId", a.version, a.active_step) = (s."jobId", s.version, 'course-design-attempt:spoken-section:' || s.seq)
      LEFT JOIN checkpoints r ON (r."jobId", r.version, r.active_step) = (s."jobId", s.version, 'design-authoring:spoken-section:' || s.seq)
      LEFT JOIN checkpoints v ON (v."jobId", v.version, v.active_step) = (s."jobId", s.version, 'course-design:spoken-section:' || s.seq)`;
}

async function localReplayReceipts(tx: ReadTx, rows: Version[]) {
  const designIds = [...new Set(rows.filter(row => row.kind === 'COURSE_DESIGN').map(row => row.jobId))];
  if (!designIds.length) return [];
  // The same event can exist both in the active slot and in immutable history.
  return tx.$queryRaw<SubmissionReceipt[]>`
    SELECT "jobId", regexp_replace(step, '^(authoring-history:v[0-9]+:)?course-design:', '') AS step,
      (state->>'originalJobVersion')::int AS "jobVersion", state->>'authoringRequestId' AS "authoringRequestId",
      CASE WHEN state->>'providerCalls' = '0' AND state->>'authorCalls' = '0'
        AND state->>'status' IN ('validated','rejected') THEN state->>'status' END AS "localReplayOutcome",
      NULL::text AS handoff, NULL::text AS "executionId", NULL::text AS "callId", NULL::text AS "recoveryId",
      NULL::float8 AS tokens, NULL::text AS source, NULL::float8 AS "firstPreview", NULL::float8 AS "allComplete",
      NULL::text AS "providerOutcome"
    FROM "GenerationCheckpoint" WHERE "jobId" IN (${Prisma.join(designIds)})
      AND step ~ '^(authoring-history:v[0-9]+:)?course-design:local-blueprint-replay:[0-9a-f-]+$'`;
}

async function main() {
  const { values } = parseArgs({ options: {
    since: { type: 'string' }, until: { type: 'string' }, charges: { type: 'string' },
    'deployment-secrets': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('pnpm exec tsx scripts/report-course-generation-submissions.ts --since <ISO日期> [--until <ISO日期>] [--charges <JSON>] [--deployment-secrets]');
    return;
  }
  const until = values.until ? new Date(values.until) : new Date();
  const since = new Date(values.since ?? '');
  if (!Number.isFinite(since.getTime()) || !Number.isFinite(until.getTime()) || since >= until || until.getTime() > Date.now()) {
    throw new Error('提供有效的 --since 和 --until（左闭右开，结束时间不晚于当前时间）');
  }
  const datasourceUrl = process.env.DATABASE_URL || (values['deployment-secrets'] ? (await readFile('deploy/secrets/database_url.txt', 'utf8')).trim() : '');
  if (!datasourceUrl) throw new Error('需要设置 DATABASE_URL，或明确提供 --deployment-secrets');
  const charges: SubmissionCharges = values.charges ? JSON.parse(await readFile(values.charges, 'utf8')) : [];
  if (!Array.isArray(charges)) throw new Error('账单应为含 callId 和整数 amountMicroCny 的 JSON 数组');
  const db = new PrismaClient({ datasourceUrl });
  try {
    const report = await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '50s'`;
      const [clock] = await tx.$queryRaw<Array<{ observedAt: Date }>>`SELECT transaction_timestamp() AS "observedAt"`;
      const records = await deliveryRecords(tx, await versions(tx, since));
      const callReceipts = await callAndTimeReceipts(tx, [...new Set(records.map(row => row.jobId))]);
      const sections = await spokenReceipts(tx, records);
      const replays = await localReplayReceipts(tx, records);
      return { observedAt: clock.observedAt.toISOString(),
        ...reportGenerationSubmissions(records, [...callReceipts, ...sections, ...replays], since, until, charges) };
    }, { isolationLevel: 'RepeatableRead', timeout: 60_000 });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await db.$disconnect();
  }
}
void main().catch(error => {
  console.error(error instanceof Error ? error.message : '生成提交统计失败');
  process.exitCode = 1;
});
