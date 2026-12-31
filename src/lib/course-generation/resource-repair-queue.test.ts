// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Course } from '@/lib/session/types';
import type { CourseGenerationJob, JobWhere } from './job-storage';
import { courseGenerationSchedulingKey } from './llm-concurrency';
const mocks = vi.hoisted(() => ({ course: vi.fn(), classroom: vi.fn(), execute: vi.fn(), guard: undefined as undefined | {
  before: (id: string, current: unknown) => Promise<void>; after: (id: string, saved: unknown) => Promise<void> },
  rows: new Map<string, Record<string, unknown>>(), registers: new Map<string, unknown>(),
  template: vi.fn(), user: vi.fn(), flush: vi.fn() }));
function matches(row: Record<string, unknown>, where: JobWhere): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return (value as JobWhere[]).every(part => matches(row, part));
    if (key === 'OR') return (value as JobWhere[]).some(part => matches(row, part));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('not' in value) return row[key] !== value.not;
      if ('lte' in value) return row[key] instanceof Date && (row[key] as Date) <= value.lte!;
    }
    return row[key] === value;
  });
}
vi.mock('./job-storage', () => {
  const store = (kind: string) => ({
    findUnique: async ({ where }: { where: JobWhere }) => [...mocks.rows.values()].find(row => row.kind === kind && matches(row, where)) ?? null,
    findWorkerCandidate: async ({ where }: { where: JobWhere }) => [...mocks.rows.values()].find(row => row.kind === kind && matches(row, where)) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const prior = [...mocks.rows.values()].find(row => row.kind === kind && row.courseId === data.courseId);
      if (prior) return prior;
      const value = { id: kind, kind, version: 1, attempt: 0, executionId: null, ...data };
      mocks.rows.set(kind, value); return value;
    },
    updateMany: async ({ where, data }: { where: JobWhere; data: Record<string, unknown> }) => {
      const rows = [...mocks.rows.values()].filter(row => row.kind === kind && matches(row, where));
      rows.forEach(row => Object.entries(data).forEach(([key, value]) => {
        row[key] = value && typeof value === 'object' && 'increment' in value ? Number(row[key] ?? 0) + Number(value.increment) : value;
      })); return { count: rows.length };
    },
  });
  return { resourceRepairJobs: store('missing'), speechSyncRepairJobs: store('sync') };
});
vi.mock('@/lib/db/client', () => ({ prisma: { classroomTemplate: { findUnique: mocks.template }, user: { findUnique: mocks.user } } }));
vi.mock('@/lib/session/server-store', () => ({ getCourse: mocks.course }));
vi.mock('@/lib/openmaic/server/classroom-storage', () => ({ readClassroom: mocks.classroom }));
vi.mock('@/lib/openmaic/server/classroom-mutation-context', () => ({ currentClassroomMutationTransaction: () => undefined,
  withClassroomMutationGuard: async (guard: typeof mocks.guard, fn: () => Promise<unknown>) => { mocks.guard = guard; return fn(); } }));
vi.mock('./resource-repair-job', () => ({ executeCourseResourceRepair: mocks.execute, courseResourceRepairErrorCode: (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined }));
vi.mock('./usage-ledger', () => ({ createCourseGenerationUsageRecorder: () => ({ onCallUsage: vi.fn(), flush: mocks.flush }) }));
vi.mock('./worker-scheduler', () => ({ courseWorkerScheduler: {
  register: (name: string, source: unknown) => mocks.registers.set(name, source),
  unregister: async (name: string) => mocks.registers.delete(name), drain: vi.fn(),
} }));
import { cancelCourseResourceRepair, claimCourseResourceRepair, courseResourceRepairSourceFingerprint, queueCourseResourceRepair,
  readCourseResourceRepairStatus, runCourseResourceRepairJob, startCourseResourceRepairWorker, stopCourseResourceRepairWorker } from './resource-repair-queue';
const course = () => ({ id: 'course', version: 7, name: '课程', subject: '科学', grade: '七年级', aiLearningClassroomId: 'classroom',
  content: { _openmaicSceneOutlines: [{ id: 'page' }], knowledgePoints: [] } }) as unknown as Course;
const command = { actorId: 'teacher', baseUrl: '', mode: 'missing-resources' as const, requestId: 'teacher-command-0001' };
beforeEach(async () => {
  vi.clearAllMocks(); mocks.rows.clear(); mocks.registers.clear(); mocks.guard = undefined;
  mocks.course.mockResolvedValue(course()); mocks.classroom.mockResolvedValue({ id: 'classroom', revision: 4, scenes: [] });
  mocks.template.mockResolvedValue({ ownerId: 'teacher', status: 'DRAFT' }); mocks.user.mockResolvedValue({ status: 'ACTIVE', role: 'TEACHER' });
  mocks.execute.mockResolvedValue({ total: 0, failed: 0 }); mocks.flush.mockResolvedValue(undefined);
  await startCourseResourceRepairWorker();
});
afterEach(async () => { await stopCourseResourceRepairWorker(); });
describe('durable resource repair queues', () => {
  it.each(['missing-resources', 'speech-sync'] as const)('shares the requesting teacher’s scheduling key for %s', async mode => {
    const observed: Array<string | undefined> = [];
    mocks.execute.mockImplementationOnce(async () => {
      observed.push(courseGenerationSchedulingKey());
      return { total: 0, failed: 0 };
    });
    await queueCourseResourceRepair(course(), { ...command, mode });
    const job = await claimCourseResourceRepair(mode);
    await runCourseResourceRepairJob(job as CourseGenerationJob);
    expect(observed).toEqual([command.actorId]);
  });
  it('persists duplicate clicks once, including unknown-media authorization, without Web execution', async () => {
    const authorized = { ...command, retryUnknownMediaRequestId: command.requestId };
    await queueCourseResourceRepair(course(), authorized); await queueCourseResourceRepair(course(), authorized);
    expect(mocks.rows.size).toBe(1); expect(mocks.execute).not.toHaveBeenCalled();
    expect(await readCourseResourceRepairStatus('course')).toMatchObject({ status: 'running', queued: true, requestId: command.requestId });
    const job = await claimCourseResourceRepair('missing-resources');
    await runCourseResourceRepairJob(job as CourseGenerationJob);
    expect(mocks.execute).toHaveBeenCalledWith('course', '', 'missing-resources', command.requestId,
      expect.objectContaining({ signal: expect.any(AbortSignal), assertCurrent: expect.any(Function) }), expect.any(Function));
    expect(await readCourseResourceRepairStatus('course')).toMatchObject({ status: 'completed' });
  });
  it('rejects stale CAS, actor changes and mutations of an accepted authorization', async () => {
    await queueCourseResourceRepair(course(), command);
    await expect(queueCourseResourceRepair(course(), { ...command, retryUnknownMediaRequestId: command.requestId })).rejects.toMatchObject({ code: 'RESOURCE_REPAIR_SOURCE_CHANGED' });
    await expect(queueCourseResourceRepair(course(), { ...command, requestId: 'another-command-0001', expectedVersion: 0 })).rejects.toMatchObject({ code: 'RESOURCE_REPAIR_SOURCE_CHANGED' });
    mocks.template.mockResolvedValue({ ownerId: 'other', status: 'DRAFT' });
    await expect(queueCourseResourceRepair(course(), command)).rejects.toMatchObject({ code: 'RESOURCE_REPAIR_FORBIDDEN' });
  });
  it('uses a durable lease and never claims a nonexpired or excluded course', async () => {
    await queueCourseResourceRepair(course(), command);
    expect(await claimCourseResourceRepair('missing-resources', [{ courseId: { not: 'course' } }])).toBeNull();
    const claimed = await claimCourseResourceRepair('missing-resources'); const priorExecutionId = claimed?.executionId; expect(priorExecutionId).toBeTruthy();
    expect(await claimCourseResourceRepair('missing-resources')).toBeNull();
    mocks.rows.get('missing')!.leaseExpiresAt = new Date(0);
    const next = await claimCourseResourceRepair('missing-resources'); expect(next?.executionId).not.toBe(priorExecutionId);
  });
  it('blocks stale classroom edits before any supplier work and keeps the existing draft', async () => {
    await queueCourseResourceRepair(course(), command); const job = await claimCourseResourceRepair('missing-resources');
    mocks.classroom.mockResolvedValue({ id: 'classroom', revision: 5, scenes: [] });
    await runCourseResourceRepairJob(job as CourseGenerationJob);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(await readCourseResourceRepairStatus('course')).toMatchObject({ status: 'failed', error: expect.stringContaining('课堂已变更') });
  });
  it('advances only its own successful revision and refuses a later teacher edit', async () => {
    await queueCourseResourceRepair(course(), command); const job = await claimCourseResourceRepair('missing-resources');
    mocks.execute.mockImplementation(async () => {
      await mocks.guard!.before('classroom', { revision: 4 });
      await mocks.guard!.after('classroom', { revision: 5 });
      await mocks.guard!.before('classroom', { revision: 5 });
      await mocks.guard!.before('classroom', { revision: 6 });
      return { total: 0, failed: 0 };
    });
    await runCourseResourceRepairJob(job as CourseGenerationJob);
    expect((mocks.rows.get('missing')!.request as Record<string, unknown>).classroomRevision).toBe(5);
    expect(await readCourseResourceRepairStatus('course')).toMatchObject({ status: 'failed' });
  });
  it('preserves both modes while registering them with the shared teacher/course scheduler', async () => {
    await queueCourseResourceRepair(course(), command);
    await queueCourseResourceRepair(course(), { ...command, mode: 'speech-sync' });
    expect(mocks.rows.size).toBe(2);
    await startCourseResourceRepairWorker(); expect([...mocks.registers.keys()]).toEqual(['resource:missing-resources', 'resource:speech-sync']);
  });
  it('cancels a running repair through durable ownership even from a separate Web lifecycle', async () => {
    await queueCourseResourceRepair(course(), command); const job = await claimCourseResourceRepair('missing-resources');
    let finish!: () => void; const gate = new Promise<void>(resolve => { finish = resolve; });
    mocks.execute.mockImplementation(async () => { await gate; return { total: 0, failed: 0 }; });
    const running = runCourseResourceRepairJob(job as CourseGenerationJob);
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    await cancelCourseResourceRepair('course'); finish(); await running;
    expect(mocks.rows.get('missing')).toMatchObject({ status: 'cancelled', executionId: null, leaseExpiresAt: null });
    expect(await claimCourseResourceRepair('missing-resources')).toBeNull();
  });
  it('source identity ignores repair progress, but includes branch facts and adopted source', () => {
    const first = course(); first.content.adaptiveLearningPlan = { updatedAt: 'before', branches: [{ id: 'branch', title: 'same', preparedResource: { status: 'failed' } }] } as never;
    const next = structuredClone(first); next.content.adaptiveLearningPlan!.updatedAt = 'after'; next.content.adaptiveLearningPlan!.branches[0].preparedResource = { status: 'ready', classroomId: 'done' };
    expect(courseResourceRepairSourceFingerprint(next)).toBe(courseResourceRepairSourceFingerprint(first));
    next.content.adaptiveLearningPlan!.branches[0].title = 'changed';
    expect(courseResourceRepairSourceFingerprint(next)).not.toBe(courseResourceRepairSourceFingerprint(first));
  });
});
