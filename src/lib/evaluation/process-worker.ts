import { prisma, isDatabaseConfigured } from "@/lib/db/client";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { isBackgroundAiCapacityError } from "@/lib/llm/classroom-capacity";
import { analyzeProcessEvidence, hasProcessJudgmentEvidence, processJudgmentFingerprint, projectProcessEvidence,
  rebaseProcessReport, ProcessModelError, resolveProcessModel, type ProcessEvidenceSnapshot } from "./process-analysis";
import type { Prisma } from "@prisma/client";
import { withTeacherOrganizationAi } from "@/lib/organizations/ai-context";
import { PROCESS_EXECUTION_VERSION, PROCESS_QUEUE, PROCESS_REPORT_TYPE, enqueueProcessEvaluation, processJson } from "./process-service";
import { PROCESS_CHECKPOINT_QUEUE, type ProcessCheckpoint } from "./process-checkpoints";
import { processHash, processObject } from "./process-evidence";
import type { RawPblProcessReport } from "./process-contract";

const LEASE_MS = 180_000;
const MAX_ATTEMPTS = 3;
const WORKER_CONCURRENCY = 4;
type Job = { id: string; input: unknown; startedAt: Date; attemptCount: number };
type AnalyzeProcessJob = (snapshot: ProcessEvidenceSnapshot, id: string, signal: AbortSignal,
  options: NonNullable<Parameters<typeof analyzeProcessEvidence>[4]>) => Promise<RawPblProcessReport>;
const analyzeJob: AnalyzeProcessJob = (snapshot, id, signal, options) => analyzeProcessEvidence(snapshot, id, signal, undefined, options);

export async function claimProcessJob(): Promise<Job | null> {
  return prisma.$transaction(async tx => {
    // Serialize the short claims across Web processes. With that lock the
    // active-participant check sees all earlier claims.
    const [locked] = await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtextextended(${PROCESS_QUEUE}, 0)) AS acquired`;
    if (!locked?.acquired) return null;
    // A lease expiry cannot establish that an older worker never sent a request.
    // The dispatch marker fences repurchase even after a process crash.
    await tx.$executeRaw`UPDATE "AiTask" SET "status" = 'FAILED', "leaseUntil" = NULL, "completedAt" = now(), "updatedAt" = now(),
      "error" = CASE WHEN "output"->>'dispatchedAt' IS NOT NULL OR "input"->>'executionVersion' IS DISTINCT FROM ${String(PROCESS_EXECUTION_VERSION)}
        THEN 'PROCESS_MODEL_RESULT_UNKNOWN' ELSE 'PROCESS_RETRIES_EXHAUSTED' END
      WHERE "queueKey" = ${PROCESS_QUEUE} AND
        ((status='RUNNING' AND "leaseUntil" < now() AND ("output"->>'dispatchedAt' IS NOT NULL
          OR "input"->>'executionVersion' IS DISTINCT FROM ${String(PROCESS_EXECUTION_VERSION)} OR "attemptCount" >= ${MAX_ATTEMPTS}))
        OR (status='PENDING' AND "startedAt" IS NOT NULL AND "input"->>'executionVersion' IS DISTINCT FROM ${String(PROCESS_EXECUTION_VERSION)}))`;
    const rows = await tx.$queryRaw<Job[]>`WITH candidate AS (
      SELECT task.id FROM "AiTask" task WHERE task."queueKey" = ${PROCESS_QUEUE} AND task."attemptCount" < ${MAX_ATTEMPTS}
      AND ((task.status='PENDING' AND (task."availableAt" IS NULL OR task."availableAt" <= now()))
        OR (task.status='RUNNING' AND task."leaseUntil" < now()
          AND task."input"->>'executionVersion' = ${String(PROCESS_EXECUTION_VERSION)} AND task."output"->>'dispatchedAt' IS NULL))
      AND NOT EXISTS (SELECT 1 FROM "AiTask" active WHERE active."queueKey" = ${PROCESS_QUEUE}
        AND active."createdById" = task."createdById" AND active.status='RUNNING' AND active."leaseUntil" >= now()
        AND active."input"->>'participationId' = task."input"->>'participationId')
      ORDER BY task."availableAt", task."createdAt", task.id LIMIT 1 FOR UPDATE OF task SKIP LOCKED
    ) UPDATE "AiTask" task SET status='RUNNING', "startedAt"=date_trunc('milliseconds', clock_timestamp()),
      input=CASE WHEN jsonb_typeof(task.input)='object' AND task.input->>'executionVersion' IS NULL
        THEN jsonb_set(task.input, '{executionVersion}', to_jsonb(${PROCESS_EXECUTION_VERSION}::int)) ELSE task.input END,
      "leaseUntil"=clock_timestamp()+${LEASE_MS}*interval '1 millisecond', "attemptCount"="attemptCount"+1, "updatedAt"=clock_timestamp()
      FROM candidate WHERE task.id=candidate.id RETURNING task.id, task.input, task."startedAt", task."attemptCount"`;
    return rows[0] ?? null;
  });
}

async function readReusableProcessReport(snapshot: ProcessEvidenceSnapshot, analysisKey: string): Promise<RawPblProcessReport | undefined> {
  const cached = await prisma.aiTask.findFirst({
    where: { queueKey: PROCESS_QUEUE, createdById: snapshot.studentId, offeringId: snapshot.offeringId, status: "COMPLETED",
      input: { path: ["participationId"], equals: snapshot.participationId }, output: { path: ["analysisKey"], equals: analysisKey } },
    orderBy: { completedAt: "desc" }, select: { output: true },
  });
  const reportId = processObject(cached?.output).reportId;
  if (typeof reportId !== "string") return;
  const row = await prisma.aiSupportRecord.findUnique({ where: { id: reportId }, select: { type: true, participationId: true, structuredPayload: true } });
  const report = row?.structuredPayload as RawPblProcessReport | undefined;
  if (row?.type === PROCESS_REPORT_TYPE && row.participationId === snapshot.participationId && report?.instanceId === snapshot.instanceId
    && report.participationId === snapshot.participationId && report.studentId === snapshot.studentId) return report;
}

async function automaticStageSpent(db: Pick<Prisma.TransactionClient, "$queryRaw">, snapshot: ProcessEvidenceSnapshot) {
  // Older workers kept the dispatch marker on failure and only a report reference on success.
  // A reused or locally generated insufficient-evidence report never spent a stage allowance.
  const [row] = await db.$queryRaw<Array<{ spent: boolean }>>`SELECT EXISTS (
    SELECT 1 FROM "AiTask" task WHERE task."queueKey"=${PROCESS_QUEUE}
      AND task."createdById"=${snapshot.studentId} AND task.input->>'participationId'=${snapshot.participationId}
      AND (task.input->>'automaticSpend'=${snapshot.stageKey}
        OR (task.input->>'requestMode' IS NULL AND task.input->>'requestedByTeacherId' IS NULL
          AND task.input->>'stageKey'=${snapshot.stageKey} AND (task.output->>'dispatchedAt' IS NOT NULL
            OR task.error='PROCESS_MODEL_RESULT_UNKNOWN' OR (task.status='COMPLETED' AND task.output->>'reusedFromReportId' IS NULL
              AND EXISTS (SELECT 1 FROM "AiSupportRecord" report WHERE report.id=task.output->>'reportId'
                AND report."structuredPayload"->>'source'='llm')))))) AS spent`;
  return row.spent;
}

export async function runProcessJob(job: Job, stopSignal: AbortSignal, analyze = analyzeJob) {
  const snapshot = job.input as ProcessEvidenceSnapshot;
  const teacherId = processObject(job.input).requestedByTeacherId;
  const guard = { id: job.id, status: "RUNNING", startedAt: job.startedAt };
  const lease = new AbortController();
  const signal = AbortSignal.any([stopSignal, lease.signal]);
  let renewal: Promise<void> | undefined;
  let dispatched = false;
  const timer = setInterval(() => {
    if (renewal) return;
    renewal = prisma.aiTask.updateMany({ where: guard, data: { leaseUntil: new Date(Date.now() + LEASE_MS) } })
      .then(r => { if (!r.count) lease.abort(); }).catch(() => lease.abort()).finally(() => { renewal = undefined; });
  }, 30_000);
  timer.unref?.();
  async function execute() {
    const instance = await prisma.classroomInstance.findUnique({ where: { id: snapshot.instanceId }, select: { runtimeConfig: true, status: true } });
    if (!instance || processObject(instance.runtimeConfig).evaluationContractVersion !== 2 || !["TEACHING", "FINISHED"].includes(instance.status.toUpperCase())) throw new Error("PROCESS_SCOPE_CLOSED");
    if (!await prisma.aiTask.findFirst({ where: guard, select: { id: true } })) return;
    signal.throwIfAborted();
    const taskInput = processObject(job.input);
    const explicitRetry = taskInput.requestMode === "teacher" && taskInput.allowPaidRetry === true;
    const coverageOnly = taskInput.requestMode === "coverage";
    const automatic = taskInput.requestMode === "automatic" || (!taskInput.requestMode && !teacherId && ["ai-learning", "make"].includes(snapshot.stageKey));
    const readPrevious = async () => {
      const previous = await prisma.aiSupportRecord.findFirst({ where: { participationId: snapshot.participationId, type: PROCESS_REPORT_TYPE,
        status: { in: ["READY", "SUPERSEDED"] }, structuredPayload: { path: ["snapshotAt"], lte: snapshot.snapshotAt } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { structuredPayload: true } });
      return previous?.structuredPayload as RawPblProcessReport | undefined;
    };
    const eligible = !coverageOnly && hasProcessJudgmentEvidence(snapshot);
    const model = eligible ? await resolveProcessModel() : undefined;
    const analysisKey = model && processHash([model.key, processJudgmentFingerprint(snapshot)]);
    const cached = analysisKey ? await readReusableProcessReport(snapshot, analysisKey) : undefined;
    const shouldAnalyze = eligible && !cached && (!automatic || (
      hasProcessJudgmentEvidence({ evidence: snapshot.evidence.filter(row => row.stageKey === snapshot.stageKey) })
      && !await automaticStageSpent(prisma, snapshot)));
    if (shouldAnalyze && analysisKey && !explicitRetry) {
      const prior = await prisma.aiTask.findFirst({
        where: { queueKey: PROCESS_QUEUE, createdById: snapshot.studentId, offeringId: snapshot.offeringId, status: "FAILED",
          input: { path: ["participationId"], equals: snapshot.participationId }, output: { path: ["analysisKey"], equals: analysisKey } },
        select: { id: true },
      });
      if (prior) throw new ProcessModelError("PROCESS_MODEL_RESULT_UNKNOWN");
    }
    let budgetExhausted = false;
    async function beforeProviderRequest() {
      signal.throwIfAborted();
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`process-evaluation:${snapshot.participationId}`}, 0))`;
        if (automatic && await automaticStageSpent(tx, snapshot)) {
          budgetExhausted = true;
          throw new Error("PROCESS_STAGE_ALREADY_ANALYZED");
        }
        const output = JSON.stringify({ dispatchedAt: new Date().toISOString(), analysisKey });
        const spend = JSON.stringify(automatic ? { automaticSpend: snapshot.stageKey } : {});
        const saved = await tx.$executeRaw`UPDATE "AiTask" SET output=${output}::jsonb, input=input || ${spend}::jsonb, "updatedAt"=now()
          WHERE id=${job.id} AND status='RUNNING' AND "startedAt"=${job.startedAt}
            AND "leaseUntil">=clock_timestamp() AND output->>'dispatchedAt' IS NULL`;
        if (!saved) throw new Error("PROCESS_LEASE_LOST");
      });
      dispatched = true;
    }
    let report: RawPblProcessReport;
    if (cached) {
      report = rebaseProcessReport(cached, snapshot, job.id);
    } else if (shouldAnalyze) {
      try { report = await analyze(snapshot, job.id, signal, { model, beforeProviderRequest }); }
      catch (error) {
        if (!budgetExhausted) throw error;
        report = projectProcessEvidence(snapshot, job.id, await readPrevious());
      }
    } else {
      report = projectProcessEvidence(snapshot, job.id, await readPrevious());
    }
    signal.throwIfAborted();
    await runMutationTransaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`process-evaluation:${snapshot.participationId}`}, 0))`;
      // Keep the original publication and privacy guards on reused results.
      const [current] = await tx.$queryRaw<Array<{ runtimeConfig: unknown; status: string }>>`SELECT "runtimeConfig", status FROM "ClassroomInstance" WHERE id=${snapshot.instanceId} FOR SHARE`;
      if (!current || processObject(current.runtimeConfig).evaluationContractVersion !== 2 || !["TEACHING", "FINISHED"].includes(current.status.toUpperCase())) throw new Error("PROCESS_SCOPE_CLOSED");
      const latest = await tx.aiSupportRecord.findFirst({ where: { participationId: snapshot.participationId, type: PROCESS_REPORT_TYPE, status: "READY" }, orderBy: { createdAt: "desc" } });
      const latestReport = latest?.structuredPayload as RawPblProcessReport | undefined;
      const recoveredJudgment = explicitRetry && report.source === "llm"
        && latestReport?.pendingJudgment === true && (!latestReport.judgmentThrough || (report.judgmentThrough ?? "") >= latestReport.judgmentThrough);
      // A later coverage-only projection must not conceal a teacher's successful recovery.
      const newerExists = (latestReport?.snapshotAt ?? "") > snapshot.snapshotAt && !recoveredJudgment;
      if (coverageOnly && latest) {
        await tx.aiTask.updateMany({ where: guard, data: { status: "COMPLETED", output: processJson({ reportId: latest.id }),
          error: null, completedAt: new Date(), leaseUntil: null } });
        return;
      }
      const saved = await tx.aiTask.updateMany({ where: guard, data: { status: "COMPLETED", output: processJson({
        reportId: report.id, ...(cached || shouldAnalyze && !budgetExhausted ? { analysisKey } : {}), ...(cached ? { reusedFromReportId: cached.id } : {}) }),
        error: null, completedAt: new Date(), leaseUntil: null } });
      if (!saved.count) return;
      await tx.aiSupportRecord.upsert({ where: { id: report.id }, create: { id: report.id, offeringId: snapshot.offeringId,
        participationId: snapshot.participationId, createdById: snapshot.studentId, type: PROCESS_REPORT_TYPE,
        status: newerExists ? "SUPERSEDED" : "READY", summary: report.summary, structuredPayload: processJson(report) }, update: {} });
      if (!newerExists) await tx.aiSupportRecord.updateMany({ where: { participationId: snapshot.participationId, type: PROCESS_REPORT_TYPE,
        status: "READY", id: { not: report.id } }, data: { status: "SUPERSEDED" } });
    });
  }
  try {
    await withTeacherOrganizationAi(typeof teacherId === "string" ? teacherId : undefined, execute);
  } catch (error) {
    const capacity = isBackgroundAiCapacityError(error);
    const cooldown = error instanceof ProcessModelError && error.code === "PROCESS_MODEL_COOLDOWN";
    const defer = !dispatched && (capacity || cooldown || stopSignal.aborted);
    const code = capacity ? "PROCESS_CAPACITY_BUSY" : error instanceof ProcessModelError ? error.code
      : error instanceof Error && error.message === "PROCESS_SCOPE_CLOSED" ? error.message
      : dispatched ? "PROCESS_MODEL_RESULT_UNKNOWN" : "PROCESS_ANALYSIS_FAILED";
    await prisma.aiTask.updateMany({ where: guard, data: { status: defer ? "PENDING" : "FAILED", leaseUntil: null,
      error: code, ...(defer ? { attemptCount: { decrement: 1 }, availableAt: new Date(Date.now() + (capacity || cooldown ? error.retryAfterMs ?? 2_000 : 0)) } : {}),
      completedAt: defer ? null : new Date() } });
  } finally { clearInterval(timer); await renewal; }
}

/** Checkpoint jobs spend no model quota and can recover after an expired lease. */
export async function dispatchProcessCheckpoint() {
  const [job] = await prisma.$queryRaw<Job[]>`WITH candidate AS (
    SELECT id FROM "AiTask" WHERE "queueKey"=${PROCESS_CHECKPOINT_QUEUE} AND
      ((status='PENDING' AND "availableAt"<=now()) OR (status='RUNNING' AND "leaseUntil"<now()))
    ORDER BY "availableAt", "createdAt", id LIMIT 1 FOR UPDATE SKIP LOCKED
  ) UPDATE "AiTask" task SET status='RUNNING', "startedAt"=date_trunc('milliseconds', clock_timestamp()),
    "leaseUntil"=clock_timestamp()+${LEASE_MS}*interval '1 millisecond', "attemptCount"="attemptCount"+1, "updatedAt"=clock_timestamp()
    FROM candidate WHERE task.id=candidate.id RETURNING task.id, task.input, task."startedAt", task."attemptCount"`;
  if (!job) return;
  const checkpoint = job.input as ProcessCheckpoint;
  const guard = { id: job.id, status: "RUNNING", startedAt: job.startedAt };
  try {
    await enqueueProcessEvaluation(checkpoint.instanceId, { checkpoint });
    await prisma.aiTask.updateMany({ where: guard, data: { status: "COMPLETED", leaseUntil: null, completedAt: new Date(), error: null } });
  } catch {
    await prisma.aiTask.updateMany({ where: guard, data: { status: "PENDING", leaseUntil: null,
      availableAt: new Date(Date.now() + 10_000), error: "PROCESS_CHECKPOINT_ENQUEUE_FAILED" } });
  }
}

type Worker = { controller?: AbortController; timer?: ReturnType<typeof setTimeout>; tick?: Promise<void>; dispatch?: Promise<void>; jobs: Set<Promise<void>> };
declare global { var __pblProcessWorker: Worker | undefined; }
const worker: Worker = globalThis.__pblProcessWorker ??= { jobs: new Set() };
export function startProcessEvaluationWorker() {
  if (!isDatabaseConfigured() || process.env.NEXT_PHASE === "phase-production-build" || worker.controller && !worker.controller.signal.aborted) return;
  const controller = worker.controller = new AbortController();
  const reportFailure = () => { console.error("[pbl-process-evaluation] durable queue unavailable; retrying"); };
  const tick = async () => {
    try {
      worker.dispatch ??= dispatchProcessCheckpoint().catch(reportFailure).finally(() => { worker.dispatch = undefined; });
      while (!controller.signal.aborted && worker.jobs.size < WORKER_CONCURRENCY) {
        const job = await claimProcessJob();
        if (!job) break;
        const pending = runProcessJob(job, controller.signal).catch(reportFailure).finally(() => { worker.jobs.delete(pending); });
        worker.jobs.add(pending);
      }
    } catch { reportFailure(); }
    finally { if (!controller.signal.aborted) { worker.timer = setTimeout(run, 2_000); worker.timer.unref?.(); } }
  };
  const run = () => { worker.tick = tick(); };
  run();
}
export async function stopProcessEvaluationWorker() {
  worker.controller?.abort();
  if (worker.timer) clearTimeout(worker.timer);
  await worker.tick;
  await Promise.all([worker.dispatch, ...worker.jobs]);
}
