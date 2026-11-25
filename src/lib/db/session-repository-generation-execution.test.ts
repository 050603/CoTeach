import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithGenerationExecution } from '@/lib/course-generation/execution-context';

const mocks = vi.hoisted(() => ({ read: vi.fn(), persist: vi.fn(), lock: vi.fn() }));
vi.mock('./transaction-retry', () => ({
  hasCourseMutationAdmission: () => true,
  runMutationTransaction: (work: (tx: unknown) => Promise<unknown>) => work({
    $queryRaw: mocks.lock,
    classroomInstance: { findUnique: async () => ({ id: 'course' }) },
  }),
}));
vi.mock('./session-read-repository', () => ({
  loadCourse: mocks.read, stateFor: (courses: unknown[]) => ({ courses }), loadSessionState: vi.fn(),
}));
vi.mock('./v2-course-projection', () => ({ persistInstanceCourse: mocks.persist }));
vi.mock('@/lib/platform/pbl-template-repository', () => ({ savePblTemplateCourse: vi.fn() }));
import { updateCourse } from './session-repository';

const execution = { jobId: 'job', courseId: 'course', executionId: 'execution' };
let jobStatus: string;
beforeEach(() => {
  vi.clearAllMocks();
  jobStatus = 'RUNNING';
  mocks.read.mockResolvedValue({ id: 'course', name: 'original' });
  mocks.lock.mockImplementation(async (query: TemplateStringsArray, jobId: string, courseId: string, executionId: string) => {
    if (!query.join('').includes('"GenerationJob"')) return [];
    return jobStatus === 'RUNNING' && jobId === execution.jobId && courseId === execution.courseId
      && executionId === execution.executionId ? [{ id: jobId }] : [];
  });
});

describe('transactional generation course writes', () => {
  it.each(['CANCELLED', 'CANCELLING', 'COMPLETED'])('rejects a %s execution before reading or updating the course', async (status) => {
    jobStatus = status;
    const updater = vi.fn();
    await expect(runWithGenerationExecution(execution, () => updateCourse('course', updater)))
      .rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect(updater).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('rejects an old execution even when the source and course have not changed', async () => {
    await expect(runWithGenerationExecution({ ...execution, executionId: 'old' },
      () => updateCourse('course', (course) => ({ ...course, name: 'stale' }))))
      .rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('inherits the guard through asynchronous nested helpers and locks the job before the course', async () => {
    await runWithGenerationExecution(execution, async () => {
      await Promise.resolve();
      await updateCourse('course', (course) => ({ ...course, name: 'new' }));
    });
    expect(mocks.lock.mock.calls[0][0].join('')).toContain('GenerationJob');
    expect(mocks.lock.mock.calls[0][0].join('')).toContain('FOR UPDATE');
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(mocks.read.mock.invocationCallOrder[0]);
    expect(mocks.persist.mock.calls[0][2].name).toBe('new');
  });

  it('does not carry a completed generation context into ordinary teacher updates', async () => {
    await runWithGenerationExecution(execution, () => updateCourse('course', (course) => course));
    mocks.lock.mockClear();
    await updateCourse('course', (course) => ({ ...course, name: 'teacher edit' }));
    expect(mocks.lock.mock.calls.some(([query]) => query.join('').includes('"GenerationJob"'))).toBe(false);
    expect(mocks.persist.mock.calls.at(-1)?.[2].name).toBe('teacher edit');
  });

  it('cannot write another course through a nested generation helper', async () => {
    await expect(runWithGenerationExecution(execution, () => updateCourse('other', (course) => course)))
      .rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect(mocks.persist).not.toHaveBeenCalled();
  });
});
