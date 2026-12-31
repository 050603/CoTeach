import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { isAdminRole, isTeacherRole } from '@/lib/auth/roles';
import { getCourse } from '@/lib/session/server-store';
import type { Course } from '@/lib/session/types';
import { readClassroom } from '@/lib/openmaic/server/classroom-storage';
import { withClassroomMutationGuard, currentClassroomMutationTransaction } from '@/lib/openmaic/server/classroom-mutation-context';
import { runWithGenerationExecution } from './execution-context';
import { watchGenerationCancellation } from './cancellation-watch';
import { runWithCourseGenerationLlmContext } from './llm-concurrency';
import { createCourseGenerationUsageRecorder } from './usage-ledger';
import { fingerprintGenerationValue } from './page-checkpoints';
import { resourceRepairJobs, speechSyncRepairJobs, type CourseGenerationJob, type JobWhere } from './job-storage';
import { courseWorkerScheduler } from './worker-scheduler';
import { courseResourceRepairErrorCode, executeCourseResourceRepair, type CourseResourceRepairMode, type CourseResourceRepairStatus } from './resource-repair-job';

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const storage = (mode: CourseResourceRepairMode) => mode === 'speech-sync' ? speechSyncRepairJobs : resourceRepairJobs;
const WORKER_ID = `resource-repair:${process.pid}:${randomUUID()}`;
const LEASE_MS = 60_000;
type RepairRequest = { schemaVersion: 1; courseId: string; mode: CourseResourceRepairMode; baseUrl: string;
  requestId: string; actorId: string; sourceFingerprint: string; courseVersion: number;
  classroomId?: string; classroomRevision: number; retryUnknownMediaRequestId?: string };
export class CourseResourceRepairError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}
const stale = () => new CourseResourceRepairError('RESOURCE_REPAIR_SOURCE_CHANGED', '课程来源或课堂已变更，请重新读取后恢复资源。');
const lost = () => new CourseResourceRepairError('GENERATION_JOB_EXECUTION_LOST', '该资源修复的执行身份已失效。');
/** Omit only fields written by this repair itself. Confirmed teaching content,
 * media requests and branch objectives still own the durable request. */
export function courseResourceRepairSourceFingerprint(course: Course): string {
  return fingerprintGenerationValue({ name: course.name, subject: course.subject, grade: course.grade,
    classroomId: course.aiLearningClassroomId || course.content._openmaicClassroomId,
    outlines: course.content._openmaicSceneOutlines, evidence: course.content.courseEvidence,
    resourcePackage: course.content.resourcePackage, preparationSource: course.content.preparationSource,
    knowledgePoints: course.content.knowledgePoints, teachingRequirements: course.content.teachingRequirements,
    adaptiveLearningPlan: course.content.adaptiveLearningPlan ? {
      ...course.content.adaptiveLearningPlan, updatedAt: undefined,
      branches: course.content.adaptiveLearningPlan.branches.map(branch => ({ ...branch, preparedResource: undefined })),
    } : undefined });
}
async function assertActor(courseId: string, actorId: string, db: Prisma.TransactionClient = prisma) {
  const [template, user] = await Promise.all([
    db.classroomTemplate.findUnique({ where: { id: courseId }, select: { ownerId: true, status: true } }),
    db.user.findUnique({ where: { id: actorId }, select: { role: true, status: true } }),
  ]);
  if (!template || ['ARCHIVED', 'DELETED'].includes(template.status.toUpperCase()) || !user
    || user.status.toUpperCase() !== 'ACTIVE' || !isTeacherRole(user.role.toLowerCase())
    || !isAdminRole(user.role.toLowerCase()) && template.ownerId !== actorId) {
    throw new CourseResourceRepairError('RESOURCE_REPAIR_FORBIDDEN', '资源修复权限或课程归属已变更。', 403);
  }
}
function statusOf(job: CourseGenerationJob | null, mode: CourseResourceRepairMode): CourseResourceRepairStatus {
  if (!job) return { status: 'idle', mode };
  const result = job.result && typeof job.result === 'object' && !Array.isArray(job.result) ? job.result : {};
  const diagnostic = job.qualityReport && typeof job.qualityReport === 'object' && !Array.isArray(job.qualityReport) ? job.qualityReport : {};
  return { status: ['queued', 'running', 'cancelling'].includes(job.status) ? 'running'
    : job.status === 'completed' ? 'completed' : 'failed', mode, version: job.version,
    queued: job.status === 'queued', requestId: (job.request as unknown as RepairRequest).requestId,
    ...(job.startedAt ? { startedAt: job.startedAt.toISOString() } : {}),
    ...(job.completedAt ? { finishedAt: job.completedAt.toISOString() } : {}),
    ...(job.error ? { error: job.error } : {}),
    ...(job.status === 'failed' && typeof diagnostic.errorCode === 'string' ? { errorCode: diagnostic.errorCode } : {}),
    completed: Number(result.completed ?? 0), total: Number(result.total ?? 0), failed: Number(result.failed ?? 0) };
}
export async function readCourseResourceRepairStatus(courseId: string, mode: CourseResourceRepairMode = 'missing-resources') {
  return statusOf(await storage(mode).findUnique({ where: { courseId } }), mode);
}
export async function queueCourseResourceRepair(course: Course, command: { actorId: string; baseUrl: string;
  mode: CourseResourceRepairMode; requestId?: string; expectedVersion?: number; expectedCourseVersion?: number;
  retryUnknownMediaRequestId?: string }) {
  const jobs = storage(command.mode);
  await assertActor(course.id, command.actorId);
  const existing = await jobs.findUnique({ where: { courseId: course.id } });
  const prior = existing?.request as unknown as RepairRequest | undefined;
  if (command.requestId && prior?.requestId === command.requestId) {
    if (prior.actorId !== command.actorId || prior.mode !== command.mode
      || prior.retryUnknownMediaRequestId !== command.retryUnknownMediaRequestId) throw stale();
    return { started: false, status: statusOf(existing, command.mode) };
  }
  if (command.expectedVersion !== undefined && command.expectedVersion !== (existing?.version ?? 0)
    || command.expectedCourseVersion !== undefined && command.expectedCourseVersion !== (course.version ?? 0)) throw stale();
  const latest = await getCourse(course.id);
  if (!latest || courseResourceRepairSourceFingerprint(latest) !== courseResourceRepairSourceFingerprint(course)) throw stale();
  if (existing && ['queued', 'running', 'cancelling'].includes(existing.status)) {
    if (prior?.actorId !== command.actorId) throw new CourseResourceRepairError('RESOURCE_REPAIR_BUSY', '已有资源修复正在执行。');
    return { started: false, status: statusOf(existing, command.mode) };
  }
  const classroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
  const classroom = classroomId ? await readClassroom(classroomId) : null;
  const sourceFingerprint = courseResourceRepairSourceFingerprint(course);
  const requestId = command.requestId ?? fingerprintGenerationValue({ mode: command.mode, sourceFingerprint,
    classroomRevision: classroom?.revision ?? 0, authorization: command.retryUnknownMediaRequestId });
  if (prior?.requestId === requestId) return { started: false, status: statusOf(existing, command.mode) };
  const request: RepairRequest = { schemaVersion: 1, courseId: course.id, actorId: command.actorId,
    mode: command.mode, baseUrl: command.baseUrl, requestId, sourceFingerprint,
    courseVersion: course.version ?? 0, classroomRevision: classroom?.revision ?? 0,
    ...(classroomId ? { classroomId } : {}),
    ...(command.retryUnknownMediaRequestId ? { retryUnknownMediaRequestId: command.retryUnknownMediaRequestId } : {}) };
  const data = { courseId: course.id, requestedBy: command.actorId, request: json(request),
    status: 'queued', step: 'queued', progress: 0, result: json({ completed: 0, total: 0, failed: 0 }),
    error: null, qualityReport: json({}), completedAt: null, startedAt: null, executionId: null, executionOwner: null, leaseExpiresAt: null,
    message: '资源修复已排队，已生成内容会保留' };
  if (!existing) {
    const created = await jobs.create({ data });
    // Concurrent POSTs must not claim their unsaved request as accepted.
    const accepted = created.request as unknown as RepairRequest;
    if (accepted.requestId !== requestId) return { started: false, status: statusOf(created, command.mode) };
    return { started: true, status: statusOf(created, command.mode) };
  }
  const changed = await jobs.updateMany({ newSubmission: true, where: { id: existing.id, version: existing.version, status: existing.status },
    data: { ...data, version: { increment: 1 } } });
  if (!changed.count) {
    const current = await jobs.findUnique({ where: { courseId: course.id } });
    if ((current?.request as unknown as RepairRequest)?.requestId !== requestId) throw stale();
    return { started: false, status: statusOf(current, command.mode) };
  }
  return { started: true, status: statusOf(await jobs.findUnique({ where: { courseId: course.id } }), command.mode) };
}

const controllers = new Map<string, AbortController>();
let started = false;
let stopping = false;
export async function claimCourseResourceRepair(mode: CourseResourceRepairMode, exclusions: JobWhere[] = []) {
  const jobs = storage(mode), now = new Date();
  const candidate = await jobs.findWorkerCandidate({ where: { AND: exclusions, OR: [{ status: 'queued' },
    { status: 'running', OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }] }, orderBy: { createdAt: 'asc' } });
  if (!candidate) return null;
  const executionId = randomUUID();
  const claim = await jobs.updateMany({ where: { id: candidate.id, version: candidate.version,
    ...(candidate.status === 'queued' ? { status: 'queued' } : { status: 'running', executionId: candidate.executionId,
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }) }, data: { status: 'running',
    executionId, executionOwner: WORKER_ID, leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    lastHeartbeatAt: now, startedAt: candidate.startedAt ?? now, version: { increment: 1 }, attempt: { increment: 1 }, error: null } });
  return claim.count ? jobs.findUnique({ where: { id: candidate.id } }) : null;
}
export async function runCourseResourceRepairJob(job: CourseGenerationJob) {
  const request = job.request as unknown as RepairRequest;
  const jobs = storage(request.mode), executionId = job.executionId;
  if (!executionId || request.schemaVersion !== 1 || request.courseId !== job.courseId || request.actorId !== job.requestedBy) throw lost();
  const controller = new AbortController(); controllers.set(executionId, controller);
  const stopWatching = watchGenerationCancellation(job, controller);
  if (stopping) controller.abort(new Error('Resource repair worker is stopping'));
  const owner = { id: job.id, status: 'running', executionId, version: job.version };
  let expectedRevision = request.classroomRevision;
  const otherRevisions = new Map<string, number>();
  const assertCurrent = async () => {
    controller.signal.throwIfAborted();
    const tx = currentClassroomMutationTransaction();
    if (tx) {
      const current = await tx.generationJob.findUnique({ where: { id: job.id } });
      const trace = current?.trace as { state?: { version?: number; executionId?: string } } | undefined;
      if (current?.status !== 'RUNNING' || trace?.state?.executionId !== executionId || trace.state.version !== job.version
        || (current.request as unknown as RepairRequest).requestId !== request.requestId) throw lost();
    } else {
      const currentJob = await jobs.findUnique({ where: owner });
      if (!currentJob || (currentJob.request as unknown as RepairRequest).requestId !== request.requestId) throw lost();
    }
    await assertActor(job.courseId, request.actorId, tx ?? prisma);
    const course = await getCourse(job.courseId);
    if (!course || courseResourceRepairSourceFingerprint(course) !== request.sourceFingerprint) throw stale();
  };
  let progressTail = Promise.resolve();
  const heartbeat = setInterval(() => {
    void assertCurrent().then(async () => {
      const changed = await jobs.updateMany({ where: owner, data: { lastHeartbeatAt: new Date(), leaseExpiresAt: new Date(Date.now() + LEASE_MS) } });
      if (!changed.count) throw lost();
    }).catch(error => controller.abort(error));
  }, 10_000); heartbeat.unref?.();
  const usage = createCourseGenerationUsageRecorder({ jobId: job.id, executionId });
  try {
    const result = await runWithCourseGenerationLlmContext(() => runWithGenerationExecution({ jobId: job.id, queueTicketId: job.queueTicketId, courseId: job.courseId, executionId },
      () => withClassroomMutationGuard({ before: async (id, current) => {
        try {
          await assertCurrent();
          const expected = id === request.classroomId ? expectedRevision : otherRevisions.get(id);
          if (expected !== undefined && (current?.revision ?? 0) !== expected) throw stale();
          // A generated sibling may only be adopted when this execution first
          // creates it. Existing unrelated classrooms never become writable.
          if (id !== request.classroomId && expected === undefined && current) {
            const db = currentClassroomMutationTransaction() ?? prisma;
            const origin = await db.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step: 'classroom-media-origin:' + id } } });
            if (!origin) throw stale();
            otherRevisions.set(id, current.revision ?? 0);
          }
        } catch (error) { controller.abort(error); throw error; }
      }, after: async (id, saved) => {
        try {
          if (id === request.classroomId) {
            expectedRevision = saved.revision ?? 0;
            const tx = currentClassroomMutationTransaction();
            if (tx) await tx.generationJob.update({ where: { id: job.id }, data: { request: json({ ...request, classroomRevision: expectedRevision }) } });
            else {
              const changed = await jobs.updateMany({ where: owner, data: { request: json({ ...request, classroomRevision: expectedRevision }) } });
              if (!changed.count) throw lost();
            }
          } else {
            otherRevisions.set(id, saved.revision ?? 0);
            const db = currentClassroomMutationTransaction() ?? prisma;
            const step = 'classroom-media-origin:' + id;
            await db.generationCheckpoint.upsert({ where: { jobId_step: { jobId: job.id, step } },
              create: { jobId: job.id, step, state: { classroomId: id } }, update: {} });
          }
        } catch (error) { controller.abort(error); throw error; }
      } }, async () => {
        await assertCurrent();
        if (request.classroomId) {
          const classroom = await readClassroom(request.classroomId);
          if (!classroom || (classroom.revision ?? 0) !== expectedRevision) throw stale();
        }
        const completed = await executeCourseResourceRepair(job.courseId, request.baseUrl, request.mode,
          request.retryUnknownMediaRequestId, { signal: controller.signal, assertCurrent }, (count, total, failed) => {
            progressTail = progressTail.then(async () => {
              const changed = await jobs.updateMany({ where: owner, data: { result: json({ completed: count, total, failed }),
                progress: total ? Math.round(count / total * 100) : 0 } });
              if (!changed.count) throw lost();
            }).catch(error => { controller.abort(error); throw error; });
            // Keep rejection observed while the caller continues independent work.
            void progressTail.catch(() => undefined);
          });
        await progressTail; await assertCurrent(); return completed;
      })), { courseId: job.courseId, teacherId: request.actorId, onCallUsage: usage.onCallUsage });
    const changed = await jobs.updateMany({ where: owner, data: { status: 'completed', progress: 100,
      result: json({ ...result, completed: result.total }), completedAt: new Date(),
      executionId: null, executionOwner: null, leaseExpiresAt: null, message: '资源修复完成，请核对资源检查结果' } });
    if (!changed.count) throw lost();
  } catch (error) {
    await progressTail.catch(() => undefined);
    const interrupted = stopping && controller.signal.aborted;
    await jobs.updateMany({ where: owner, data: { status: interrupted ? 'queued' : 'failed',
      error: interrupted ? null : error instanceof Error ? error.message : '资源修复失败',
      qualityReport: json({ errorCode: interrupted ? undefined : courseResourceRepairErrorCode(error) }),
      message: interrupted ? '服务恢复后从已保存资源继续' : '修复未完成，已有资源已保留',
      completedAt: interrupted ? null : new Date(), executionId: null, executionOwner: null, leaseExpiresAt: null } });
  } finally { stopWatching(); clearInterval(heartbeat); controllers.delete(executionId); await usage.flush(); }
}
export async function startCourseResourceRepairWorker() {
  if (started) return;
  started = true; stopping = false;
  for (const mode of ['missing-resources', 'speech-sync'] as const) courseWorkerScheduler.register(`resource:${mode}`, {
    claim: exclusions => claimCourseResourceRepair(mode, exclusions), run: job => runCourseResourceRepairJob(job as CourseGenerationJob),
  });
}
export async function stopCourseResourceRepairWorker() {
  stopping = true;
  await Promise.all(['missing-resources', 'speech-sync'].map(mode => courseWorkerScheduler.unregister(`resource:${mode}`)));
  controllers.forEach(controller => controller.abort(new Error('Resource repair worker is stopping')));
  await Promise.all(['missing-resources', 'speech-sync'].map(mode => courseWorkerScheduler.drain(`resource:${mode}`)));
  started = false;
}

/** Call only after the existing course/template mutation authorization. The
 * durable cancellation fences the worker even when the Web process does not
 * own its AbortController. */
export async function cancelCourseResourceRepair(courseId: string): Promise<void> {
  for (const mode of ['missing-resources', 'speech-sync'] as const) {
    const jobs = storage(mode), job = await jobs.findUnique({ where: { courseId } });
    if (!job || !['queued', 'running', 'cancelling'].includes(job.status)) continue;
    const changed = await jobs.updateMany({ where: { id: job.id, version: job.version, status: job.status, executionId: job.executionId },
      data: { status: 'cancelled', version: { increment: 1 }, executionId: null, executionOwner: null, leaseExpiresAt: null,
        completedAt: new Date(), error: null, message: '资源修复已停止，已保存资源均保留' } });
    if (changed.count && job.executionId) controllers.get(job.executionId)?.abort(new Error('Resource repair cancelled'));
  }
}
