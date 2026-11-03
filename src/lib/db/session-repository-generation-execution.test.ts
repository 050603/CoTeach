import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithGenerationExecution } from '@/lib/course-generation/execution-context';

const mocks = vi.hoisted(() => ({ read: vi.fn(), persist: vi.fn(), job: vi.fn(), lock: vi.fn() }));
vi.mock('./transaction-retry', () => ({
  hasCourseMutationAdmission: () => true,
  runMutationTransaction: (work: (tx: unknown) => Promise<unknown>) => work({
    $queryRaw: mocks.lock, generationJob: { findUnique: mocks.job },
    classroomInstance: { findUnique: async () => ({ id: 'course' }) },
  }),
}));
vi.mock('./session-read-repository', () => ({
  loadCourse: mocks.read, stateFor: (courses: unknown[]) => ({ courses }), loadSessionState: vi.fn(),
}));
vi.mock('./v2-course-projection', () => ({ persistInstanceCourse: mocks.persist }));
vi.mock('@/lib/platform/pbl-template-repository', () => ({ savePblTemplateCourse: vi.fn() }));
import { updateCourse } from './session-repository';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockResolvedValue({ id: 'course', name: 'original' });
  mocks.job.mockResolvedValue({ status: 'RUNNING', targetType: 'CLASSROOM_TEMPLATE', targetId: 'course',
    trace: { state: { executionId: 'execution' } } });
});
const execution = { jobId: 'job', courseId: 'course', executionId: 'execution' };

describe('transactional generation course writes', () => {
  it.each(['CANCELLED', 'CANCELLING', 'COMPLETED'])('rejects a %s execution before reading or updating the course', async (status) => {
    mocks.job.mockResolvedValue({ status, targetId: 'course', targetType: 'CLASSROOM_TEMPLATE', trace: { state: { executionId: 'execution' } } });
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
    expect(mocks.job.mock.invocationCallOrder[0]).toBeLessThan(mocks.read.mock.invocationCallOrder[0]);
    expect(mocks.persist.mock.calls[0][2].name).toBe('new');
  });

  it('does not carry a completed generation context into ordinary teacher updates', async () => {
    await runWithGenerationExecution(execution, () => updateCourse('course', (course) => course));
    mocks.job.mockClear();
    await updateCourse('course', (course) => ({ ...course, name: 'teacher edit' }));
    expect(mocks.job).not.toHaveBeenCalled();
    expect(mocks.persist.mock.calls.at(-1)?.[2].name).toBe('teacher edit');
  });

  it('cannot write another course through a nested generation helper', async () => {
    await expect(runWithGenerationExecution(execution, () => updateCourse('other', (course) => course)))
      .rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect(mocks.persist).not.toHaveBeenCalled();
  });
});
