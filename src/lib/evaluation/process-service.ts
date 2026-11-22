import { isTeacherRole } from "@/lib/auth/roles";
import { prisma } from "@/lib/db/client";
import { Prisma } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { canAccessLegacyCourse, getPlatformUser } from "@/lib/platform/access";
import { PlatformError } from "@/lib/platform/repository";
import { readProcessEvidence, processHash, processObject } from "./process-evidence";
import type { ProcessEvaluationSnapshot, RawPblProcessReport } from "./process-contract";
import { checkpointStage, type ProcessCheckpoint } from "./process-checkpoints";
import { processJudgmentFingerprint } from "./process-judgment";

export const PROCESS_QUEUE = "pbl-process-evaluation";
export const PROCESS_REPORT_TYPE = "PBL_PROCESS_REPORT";
export const PROCESS_EXECUTION_VERSION = 1;
export const processJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
// A free coverage update must not hide a failed assessment that the teacher can retry.
const jobOrder = Prisma.sql`(status='COMPLETED' AND output->>'analysisKey' IS NULL),
  input->>'snapshotAt' DESC NULLS LAST, "updatedAt" DESC, id DESC`;

async function retryFailedReport(instanceId: string, participationId: string, requestingTeacher: { requestedByTeacherId?: string }, failedJobId?: string) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`process-evaluation:${participationId}`}, 0))`;
    // Retry the same frozen input that failed, even if the student's work has since changed.
    const [latest] = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status FROM "AiTask" WHERE "queueKey"=${PROCESS_QUEUE}
        AND input->>'instanceId'=${instanceId} AND input->>'participationId'=${participationId} AND status <> 'CANCELLED'
      ORDER BY ${jobOrder} LIMIT 1 FOR UPDATE`;
    if (latest?.status !== "FAILED" || (failedJobId && latest.id !== failedJobId)) return 0;
    const patch = JSON.stringify({ ...requestingTeacher, requestMode: "teacher", allowPaidRetry: true, executionVersion: PROCESS_EXECUTION_VERSION });
    return tx.$executeRaw`UPDATE "AiTask" SET status='PENDING', input=input || CASE
        WHEN input->>'requestMode' IS NULL AND input->>'requestedByTeacherId' IS NULL AND (output->>'dispatchedAt' IS NOT NULL OR error='PROCESS_MODEL_RESULT_UNKNOWN')
          THEN jsonb_build_object('automaticSpend', input->>'stageKey') ELSE '{}'::jsonb END || ${patch}::jsonb, output='{}'::jsonb,
      "attemptCount"=0, "startedAt"=NULL, "completedAt"=NULL, "leaseUntil"=NULL, error=NULL, "availableAt"=now(), "updatedAt"=now()
      WHERE id=${latest.id} AND status='FAILED'`;
  });
}

export async function requireProcessTeacher(claims: AuthClaims, instanceId: string) {
  if (!isTeacherRole(claims.role) || !claims.sub || !await canAccessLegacyCourse(claims, instanceId)) throw new PlatformError("FORBIDDEN", "只有本课堂教师可以读取过程评价", 403);
  const user = await getPlatformUser(claims);
  if (!user || (claims.sv !== undefined && user.sessionVersion !== claims.sv)) throw new PlatformError("FORBIDDEN", "登录状态已变化", 403);
  const instance = await prisma.classroomInstance.findUnique({ where: { id: instanceId }, select: { runtimeConfig: true, status: true } });
  if (!instance || processObject(instance.runtimeConfig).evaluationContractVersion !== 2) throw new PlatformError("EVALUATION_UNAVAILABLE", "该场次使用原有评价流程", 409);
  return instance;
}

export async function getProcessEvaluation(claims: AuthClaims, instanceId: string, participationId?: string, options: { includeReports?: boolean } = {}): Promise<ProcessEvaluationSnapshot> {
  await requireProcessTeacher(claims, instanceId);
  const participants = await prisma.classroomParticipation.findMany({ where: { instanceId, ...(participationId ? { id: participationId } : {}) },
    select: { id: true, enrollment: { select: { userId: true, user: { select: { displayName: true } } } } } });
  if (participationId && !participants.length) throw new PlatformError("NOT_FOUND", "学生不属于本场课堂", 404);
  const ids = participants.map(p => p.id);
  type StatusRow = { id: string; participationId: string; status: string; error: string | null; updatedAt: Date };
  const [reports, jobs] = await Promise.all([
    options.includeReports === false ? Promise.resolve([]) : prisma.aiSupportRecord.findMany({ where: { participationId: { in: ids }, type: PROCESS_REPORT_TYPE, status: "READY" },
      select: { participationId: true, structuredPayload: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    prisma.$queryRaw<StatusRow[]>`SELECT DISTINCT ON (input->>'participationId')
      id, input->>'participationId' AS "participationId", status, error, "updatedAt"
      FROM "AiTask" WHERE "queueKey"=${PROCESS_QUEUE} AND "createdById" = ANY(${participants.map(p => p.enrollment.userId)}::text[]) AND input->>'instanceId'=${instanceId}
        AND input->>'participationId' = ANY(${ids}::text[]) AND status <> 'CANCELLED'
      ORDER BY input->>'participationId', ${jobOrder}`,
  ]);
  const seen = new Set<string>();
  return { participants: participants.map(p => ({ participationId: p.id, studentId: p.enrollment.userId, name: p.enrollment.user.displayName })),
    reports: reports.flatMap(row => { if (!row.participationId || seen.has(row.participationId)) return []; seen.add(row.participationId); return [row.structuredPayload as unknown as RawPblProcessReport]; }),
    jobs: jobs.map(job => ({ id: job.id, participationId: job.participationId,
      status: job.status, ...(job.error ? { error: job.error } : {}), updatedAt: job.updatedAt.toISOString() })) };
}

/** Only committed records are loaded. No client-provided Course or evidence can reach a model. */
export async function enqueueProcessEvaluation(instanceId: string, options: {
  participationId?: string; immediate?: boolean; retryFailed?: boolean; failedJobId?: string; checkpoint?: ProcessCheckpoint; requestedByTeacherId?: string;
} = {}) {
  const instance = await prisma.classroomInstance.findUnique({ where: { id: instanceId }, select: { status: true, runtimeConfig: true } });
  if (!instance || processObject(instance.runtimeConfig).evaluationContractVersion !== 2 || !["TEACHING", "FINISHED"].includes(instance.status.toUpperCase())) return 0;
  const checkpoint = options.checkpoint;
  const requestingTeacher = options.requestedByTeacherId ? { requestedByTeacherId: options.requestedByTeacherId } : {};
  const participationId = checkpoint?.participationId ?? options.participationId;
  const participants = await prisma.classroomParticipation.findMany({ where: { instanceId,
    ...(participationId ? { id: participationId } : {}) }, select: { id: true } });
  if (!checkpoint && participationId && !participants.length) throw new PlatformError("NOT_FOUND", "学生不属于本场课堂", 404);
  if (options.retryFailed) {
    if (!participationId || checkpoint) throw new PlatformError("INVALID_INPUT", "请选择需要重试的单个学生", 400);
    return retryFailedReport(instanceId, participationId, requestingTeacher, options.failedJobId);
  }
  const stageKey = checkpoint && checkpointStage[checkpoint.kind];
  const requestMode = !checkpoint ? "teacher" : stageKey === "ai-learning" || stageKey === "make" ? "automatic" : "coverage";
  // Teachers and students can see late facts directly on the report; closing class
  // only fills in a free report for learners who have never received one.
  const covered = requestMode === "coverage" ? new Set((await prisma.aiSupportRecord.findMany({
    where: { participationId: { in: participants.map(p => p.id) }, type: PROCESS_REPORT_TYPE, status: "READY" },
    select: { participationId: true },
  })).map(row => row.participationId)) : undefined;
  let queued = 0;
  for (const p of participants) {
    if (covered?.has(p.id)) continue;
    const snapshot = await readProcessEvidence(p.id, checkpoint && stageKey ? {
      at: checkpoint.occurredAt, stageKey,
    } : undefined);
    if (snapshot.contractVersion !== 2) continue;
    const judgmentFingerprint = processJudgmentFingerprint(snapshot);
    const id = `pbl-process:${processHash([p.id, snapshot.fingerprint, requestMode])}`;
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`process-evaluation:${p.id}`}, 0))`;
      const scope = [{ input: { path: ["participationId"], equals: p.id } },
        ...(checkpoint ? [{ input: { path: ["stageKey"], equals: snapshot.stageKey } }] : [])];
      const newerTask = await tx.aiTask.findFirst({ where: { queueKey: PROCESS_QUEUE, status: { in: ["PENDING", "RUNNING", "COMPLETED"] },
        AND: [...scope, { input: { path: ["snapshotAt"], gt: snapshot.snapshotAt } }] }, select: { id: true } });
      if (newerTask) return;
      if (requestMode === "teacher") {
        const [latest] = await tx.$queryRaw<Array<{ blocked: boolean | null }>>`
          SELECT status='FAILED' AND input->>'judgmentFingerprint'=${judgmentFingerprint} AS blocked
          FROM "AiTask" WHERE "queueKey"=${PROCESS_QUEUE} AND "createdById"=${snapshot.studentId}
            AND input->>'participationId'=${p.id} AND status <> 'CANCELLED' ORDER BY ${jobOrder} LIMIT 1`;
        if (latest?.blocked) return;
      }
      const existing = await tx.aiTask.findUnique({ where: { id } });
      if (existing && existing.status !== "CANCELLED") {
        if (options.immediate && existing.status === "PENDING") await tx.aiTask.updateMany({
          where: { id, status: "PENDING" }, data: {
            availableAt: new Date(),
            ...(options.requestedByTeacherId ? { input: processJson({ ...processObject(existing.input), ...requestingTeacher }) } : {}),
          },
        });
        return;
      }
      // An interrupted legacy task with a start time might already have called the provider.
      if (existing?.status === "CANCELLED" && existing.startedAt
        && processObject(existing.input).executionVersion !== PROCESS_EXECUTION_VERSION) return;
      const availableAt = new Date();
      // An incoming checkpoint can replace its own unstarted work, never a teacher's explicit retry.
      await tx.aiTask.updateMany({ where: { queueKey: PROCESS_QUEUE, status: "PENDING", id: { not: id },
        AND: [...scope, { input: { path: ["requestMode"], equals: requestMode } }, { input: { path: ["allowPaidRetry"], equals: false } }] },
        data: { status: "CANCELLED", error: "PROCESS_SUPERSEDED", completedAt: availableAt } });
      const input = processJson({ ...snapshot, ...requestingTeacher, requestMode, allowPaidRetry: false, judgmentFingerprint, executionVersion: PROCESS_EXECUTION_VERSION });
      await tx.aiTask.upsert({ where: { id }, create: { id, createdById: snapshot.studentId, offeringId: snapshot.offeringId,
        taskType: "PBL_PROCESS_EVALUATION", queueKey: PROCESS_QUEUE, status: "PENDING", availableAt, input },
        update: { status: "PENDING", availableAt, startedAt: null, leaseUntil: null, completedAt: null, error: null, attemptCount: 0, input, output: {} } });
      queued++;
    });
  }
  return queued;
}
