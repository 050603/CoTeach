import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '@prisma/client';

export type GenerationExecution = {
  jobId: string;
  courseId: string;
  executionId: string;
  recovery?: import('./recovery-policy').GenerationRecoveryState['current'];
};

const key = Symbol.for('openpbl.generation-execution-context.v1');
const shared = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<GenerationExecution> };
const context = shared[key] ??= new AsyncLocalStorage<GenerationExecution>();

export function runWithGenerationExecution<T>(execution: GenerationExecution, operation: () => T): T {
  return context.run(execution, operation);
}

export function currentGenerationExecution(): GenerationExecution | undefined { return context.getStore(); }

export class CourseGenerationInactiveError extends Error {
  constructor() { super('课程已归档或删除，生成已停止，已保存内容保留。'); }
}

export function isGenerationCourseInactive(status: string): boolean {
  return ['ARCHIVED', 'DELETED'].includes(status.toUpperCase());
}

export async function assertGenerationCourseActive(courseId: string): Promise<void> {
  const { prisma } = await import('@/lib/db/client');
  const template = await prisma.classroomTemplate.findUnique({ where: { id: courseId }, select: { status: true } });
  if (!template || isGenerationCourseInactive(template.status)) throw new CourseGenerationInactiveError();
}

/** Hold the job row until the course mutation commits. Cancellation and lease
 * replacement must then serialize with the adopted course write itself. */
export async function lockGenerationExecution(
  tx: Prisma.TransactionClient,
  courseId: string,
  execution = context.getStore(),
): Promise<void> {
  if (!execution) return;
  if (execution.courseId !== courseId || !execution.executionId) throw new Error('GENERATION_JOB_EXECUTION_LOST');
  await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${execution.jobId} FOR UPDATE`;
  const job = await tx.generationJob.findUnique({ where: { id: execution.jobId } });
  const trace = job?.trace && typeof job.trace === 'object' && !Array.isArray(job.trace) ? job.trace : {};
  const state = trace.state && typeof trace.state === 'object' && !Array.isArray(trace.state) ? trace.state : {};
  if (job?.status !== 'RUNNING' || job.targetType !== 'CLASSROOM_TEMPLATE'
    || job.targetId !== courseId || state.executionId !== execution.executionId) {
    throw new Error('GENERATION_JOB_EXECUTION_LOST');
  }
}
