import "server-only";
import { Prisma } from "@prisma/client";
import { isDatabaseConfigured, prisma } from "@/lib/db/client";
import { isBackgroundAiCapacityError } from "@/lib/llm/classroom-capacity";
import { executeShowcaseRecommendationAnalysis, ShowcaseRecommendationScopeChanged, ShowcaseUnreadableArtifact } from "./recommendation-analysis";
import { SHOWCASE_RECOMMENDATION_MAX_ATTEMPTS, SHOWCASE_RECOMMENDATION_QUEUE, type ShowcaseRecommendationTask } from "./recommendation-service";
import type { ShowcaseQualityAnalysis } from "./recommendation-types";

type Job = { id: string; input: unknown; attemptCount: number; startedAt: Date };
const LEASE_MS = 120_000;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export async function claimShowcaseRecommendation(): Promise<Job | null> {
  // Exhausted leases must become terminal instead of being left RUNNING forever.
  await prisma.aiTask.updateMany({ where: { queueKey: SHOWCASE_RECOMMENDATION_QUEUE, status: "RUNNING", leaseUntil: { lt: new Date() }, attemptCount: { gte: SHOWCASE_RECOMMENDATION_MAX_ATTEMPTS } },
    data: { status: "FAILED", error: "QUALITY_RETRIES_EXHAUSTED", completedAt: new Date(), leaseUntil: null } });
  const rows = await prisma.$queryRaw<Job[]>`WITH next AS (
    SELECT id FROM "AiTask" WHERE "queueKey" = ${SHOWCASE_RECOMMENDATION_QUEUE}
      AND "attemptCount" < ${SHOWCASE_RECOMMENDATION_MAX_ATTEMPTS}
      AND ((status = 'PENDING' AND ("availableAt" IS NULL OR "availableAt" <= now())) OR (status = 'RUNNING' AND "leaseUntil" < now()))
    ORDER BY "createdAt", id LIMIT 1 FOR UPDATE SKIP LOCKED
  ) UPDATE "AiTask" t SET status = 'RUNNING', "attemptCount" = "attemptCount" + 1,
      "startedAt" = date_trunc('milliseconds', clock_timestamp()), "leaseUntil" = clock_timestamp() + ${LEASE_MS} * interval '1 millisecond', "updatedAt" = clock_timestamp()
    FROM next WHERE t.id = next.id RETURNING t.id, t.input, t."attemptCount", t."startedAt"`;
  return rows[0] ?? null;
}

export async function runShowcaseRecommendationJob(job: Job, stopSignal: AbortSignal,
  execute = executeShowcaseRecommendationAnalysis): Promise<void> {
  const lease = new AbortController();
  const signal = AbortSignal.any([stopSignal, lease.signal]);
  const guard = { id: job.id, status: "RUNNING", startedAt: job.startedAt };
  let renewal: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (renewal) return;
    renewal = prisma.aiTask.updateMany({ where: guard, data: { leaseUntil: new Date(Date.now() + LEASE_MS) } })
      .then(result => { if (!result.count) lease.abort(new Error("QUALITY_LEASE_LOST")); })
      .catch(error => lease.abort(error)).finally(() => { renewal = undefined; });
  }, 30_000);
  timer.unref?.();
  try {
    const task = job.input as ShowcaseRecommendationTask;
    if (!task || task.schemaVersion !== 1 || !task.courseId || !task.studentId || !task.artifactVersionId) throw new ShowcaseRecommendationScopeChanged("QUALITY_TASK_INVALID");
    const result: ShowcaseQualityAnalysis = await execute(task, signal);
    signal.throwIfAborted();
    // The task id includes the immutable artifact and rubric fingerprint; a stale result cannot replace a newer version's analysis.
    await prisma.aiTask.updateMany({ where: guard, data: { status: "COMPLETED", output: json(result), error: null, completedAt: new Date(), leaseUntil: null } });
  } catch (error) {
    const stopped = stopSignal.aborted;
    const capacity = isBackgroundAiCapacityError(error);
    const unreadable = error instanceof ShowcaseUnreadableArtifact;
    const stale = error instanceof ShowcaseRecommendationScopeChanged;
    const terminal = unreadable || stale || (!stopped && !capacity && job.attemptCount >= SHOWCASE_RECOMMENDATION_MAX_ATTEMPTS);
    await prisma.aiTask.updateMany({ where: guard, data: {
      status: unreadable ? "UNREADABLE" : stale ? "CANCELLED" : terminal ? "FAILED" : "PENDING",
      error: unreadable || stale ? error.message : stopped ? "QUALITY_WORKER_STOPPED" : capacity ? "QUALITY_CAPACITY_BUSY" : "QUALITY_ANALYSIS_FAILED",
      leaseUntil: null, completedAt: terminal ? new Date() : null,
      availableAt: terminal ? null : new Date(Date.now() + (capacity ? error.retryAfterMs : Math.min(60_000, 5_000 * job.attemptCount))),
      ...(stopped || capacity ? { attemptCount: { decrement: 1 } } : {}),
    } });
  } finally { clearInterval(timer); await renewal; }
}

type Runtime = { controller?: AbortController; timer?: ReturnType<typeof setTimeout>; active?: Promise<void> };
declare global { var __openPblShowcaseRecommendationWorker: Runtime | undefined; }
const state = globalThis.__openPblShowcaseRecommendationWorker ??= {};

export function startShowcaseRecommendationWorker(): void {
  if (state.controller && !state.controller.signal.aborted) return;
  if (!isDatabaseConfigured() || process.env.NEXT_PHASE === "phase-production-build") return;
  const controller = state.controller = new AbortController();
  const tick = async () => {
    try {
      const job = await claimShowcaseRecommendation();
      if (job) await runShowcaseRecommendationJob(job, controller.signal);
    } catch { console.error("[showcase-recommendation] durable queue unavailable; retrying"); }
    finally {
      state.active = undefined;
      if (!controller.signal.aborted) { state.timer = setTimeout(() => { state.active = tick(); }, 1_000); state.timer.unref?.(); }
    }
  };
  state.active = tick();
}

export async function stopShowcaseRecommendationWorker(): Promise<void> {
  state.controller?.abort();
  if (state.timer) clearTimeout(state.timer);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([state.active, new Promise<void>(resolve => { timer = setTimeout(resolve, 5_000); })]); }
  finally { if (timer) clearTimeout(timer); }
}
