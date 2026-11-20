import { isTeacherRole } from "@/lib/auth/roles";
import { prisma } from "@/lib/db/client";
import type { Prisma } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { canAccessLegacyCourse, getPlatformUser } from "@/lib/platform/access";
import { PlatformError } from "@/lib/platform/repository";
import { readProcessEvidence, processHash, processObject } from "./process-evidence";
import type { ProcessEvaluationSnapshot, RawPblProcessReport } from "./process-contract";
import { PROCESS_CHECKPOINT_QUEUE, type ProcessCheckpoint } from "./process-checkpoints";

export const PROCESS_QUEUE = "pbl-process-evaluation";
export const PROCESS_REPORT_TYPE = "PBL_PROCESS_REPORT";
export const PROCESS_EXECUTION_VERSION = 1;
export const processJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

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
  const [reports, jobs] = await Promise.all([
    options.includeReports === false ? Promise.resolve([]) : prisma.aiSupportRecord.findMany({ where: { participationId: { in: ids }, type: PROCESS_REPORT_TYPE, status: "READY" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    prisma.aiTask.findMany({ where: { queueKey: PROCESS_QUEUE, AND: [{ input: { path: ["instanceId"], equals: instanceId } }, ...(participationId ? [{ input: { path: ["participationId"], equals: participationId } }] : [])] }, orderBy: { updatedAt: "desc" }, take: 500 }),
  ]);
  const seen = new Set<string>();
  return { participants: participants.map(p => ({ participationId: p.id, studentId: p.enrollment.userId, name: p.enrollment.user.displayName })),
    reports: reports.flatMap(row => { if (!row.participationId || seen.has(row.participationId)) return []; seen.add(row.participationId); return [row.structuredPayload as unknown as RawPblProcessReport]; }),
    jobs: jobs.filter(job => ids.includes(String(processObject(job.input).participationId))).map(job => ({ id: job.id,
      participationId: String(processObject(job.input).participationId), status: job.status, ...(job.error ? { error: job.error } : {}), updatedAt: job.updatedAt.toISOString() })) };
}

/** Only committed records are loaded. No client-provided Course or evidence can reach a model. */
export async function enqueueProcessEvaluation(instanceId: string, options: {
  participationId?: string; immediate?: boolean; retryFailed?: boolean; checkpoint?: ProcessCheckpoint; requestedByTeacherId?: string;
} = {}) {
  const instance = await prisma.classroomInstance.findUnique({ where: { id: instanceId }, select: { status: true, runtimeConfig: true } });
  if (!instance || processObject(instance.runtimeConfig).evaluationContractVersion !== 2 || !["TEACHING", "FINISHED"].includes(instance.status.toUpperCase())) return 0;
  const checkpoint = options.checkpoint;
  const requestingTeacher = options.requestedByTeacherId ? { requestedByTeacherId: options.requestedByTeacherId } : {};
  const participationId = checkpoint?.participationId ?? options.participationId;
  const participants = await prisma.classroomParticipation.findMany({ where: { instanceId,
    ...(participationId ? { id: participationId } : {}) }, select: { id: true } });
  if (!checkpoint && participationId && !participants.length) throw new PlatformError("NOT_FOUND", "学生不属于本场课堂", 404);
  // A formal submission already supplies the student's practice checkpoint.
  // The classroom-wide close covers learners who didn't formally submit.
  const submitted = checkpoint?.kind === "practice-complete" ? new Set((await prisma.aiTask.findMany({
    where: { queueKey: PROCESS_CHECKPOINT_QUEUE, status: { not: "CANCELLED" }, AND: [
      { input: { path: ["instanceId"], equals: instanceId } },
      { input: { path: ["kind"], equals: "practice-submission" } },
    ] }, select: { input: true },
  })).map(row => processObject(row.input).participationId)) : undefined;
  let queued = 0;
  for (const p of participants) {
    if (submitted?.has(p.id)) continue;
    const snapshot = await readProcessEvidence(p.id, checkpoint ? {
      at: checkpoint.occurredAt, stageKey: checkpoint.kind === "learning-complete" ? "ai-learning" : "make",
    } : undefined);
    if (snapshot.contractVersion !== 2) continue;
    const id = `pbl-process:${processHash([p.id, snapshot.fingerprint])}`;
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`process-evaluation:${p.id}`}, 0))`;
      const scope = [{ input: { path: ["participationId"], equals: p.id } },
        ...(checkpoint ? [{ input: { path: ["stageKey"], equals: snapshot.stageKey } }] : [])];
      const newerTask = await tx.aiTask.findFirst({ where: { queueKey: PROCESS_QUEUE, status: { in: ["PENDING", "RUNNING", "COMPLETED"] },
        AND: [...scope, { input: { path: ["snapshotAt"], gt: snapshot.snapshotAt } }] }, select: { id: true } });
      if (newerTask) return;
      const existing = await tx.aiTask.findUnique({ where: { id } });
      if (existing && existing.status !== "CANCELLED" && !(existing.status === "FAILED" && options.retryFailed)) {
        if (options.immediate && existing.status === "PENDING") await tx.aiTask.updateMany({
          where: { id, status: "PENDING" }, data: {
            availableAt: new Date(),
            ...(options.requestedByTeacherId ? { input: processJson({ ...processObject(existing.input), ...requestingTeacher }) } : {}),
          },
        });
        return;
      }
      // An interrupted legacy task with a start time might already have called the provider.
      if (existing?.status === "CANCELLED" && existing.startedAt && !options.retryFailed
        && processObject(existing.input).executionVersion !== PROCESS_EXECUTION_VERSION) return;
      const availableAt = new Date();
      await tx.aiTask.updateMany({ where: { queueKey: PROCESS_QUEUE, status: "PENDING", AND: scope, id: { not: id } },
        data: { status: "CANCELLED", error: "PROCESS_SUPERSEDED", completedAt: availableAt } });
      const input = processJson({ ...snapshot, ...requestingTeacher, executionVersion: PROCESS_EXECUTION_VERSION,
        ...(options.retryFailed ? { allowPaidRetry: true } : {}) });
      await tx.aiTask.upsert({ where: { id }, create: { id, createdById: snapshot.studentId, offeringId: snapshot.offeringId,
        taskType: "PBL_PROCESS_EVALUATION", queueKey: PROCESS_QUEUE, status: "PENDING", availableAt, input },
        update: { status: "PENDING", availableAt, startedAt: null, leaseUntil: null, completedAt: null, error: null, attemptCount: 0, input, output: {} } });
      queued++;
    });
  }
  return queued;
}
