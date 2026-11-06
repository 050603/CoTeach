// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PersistedClassroomData } from './classroom-storage';
import type { Scene, Stage } from '@/lib/openmaic/types/stage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ transaction: vi.fn(), query: vi.fn(), execute: vi.fn(), findJob: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { $transaction: mocks.transaction } }));
let directory = '';
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks(); directory = await mkdtemp(path.join(os.tmpdir(), 'classroom-guard-'));
  vi.stubEnv('CLASSROOM_DATA_DIR', directory); vi.stubEnv('DATABASE_URL', ''); vi.stubEnv('COURSE_GENERATION_WORKER_MODE', 'embedded');
  mocks.query.mockResolvedValue([]); mocks.execute.mockResolvedValue(1);
  mocks.findJob.mockResolvedValue({ status: 'RUNNING', targetType: 'CLASSROOM_TEMPLATE', targetId: 'course', trace: { state: { executionId: 'execution' } } });
  mocks.transaction.mockImplementation(async fn => fn({ $executeRaw: mocks.execute, $queryRaw: mocks.query, generationJob: { findUnique: mocks.findJob } }));
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(directory, { force: true, recursive: true }); });
const fixture = () => ({ id: 'classroom', stage: { id: 'classroom', name: '草稿' } as Stage, scenes: [{ id: 'page', actions: [], content: { type: 'slide' } }] as unknown as Scene[] });
describe('classroom mutation guards', () => {
  it('checks before disk replacement, preserves a stale teacher draft, and advances successful own revisions', async () => {
    const storage = await import('./classroom-storage'); const { withClassroomMutationGuard } = await import('./classroom-mutation-context');
    await storage.persistClassroom(fixture()); let revision = 1;
    const guard = { before: vi.fn(async (_id: string, current: PersistedClassroomData | null) => { if (current?.revision !== revision) throw new Error('stale guard'); }),
      after: vi.fn(async (_id: string, saved: PersistedClassroomData) => { revision = saved.revision ?? 0; }) };
    await withClassroomMutationGuard(guard, async () => {
      await storage.updatePersistedClassroomScenes('classroom', []);
      expect(revision).toBe(2);
      await storage.updatePersistedClassroomAssetStatus('classroom', { status: 'completed', requested: 0, completed: 0, failures: [], updatedAt: 'now' });
      expect(revision).toBe(3);
      revision = 2;
      await expect(storage.updatePersistedClassroomScenes('classroom', fixture().scenes)).rejects.toThrow('stale guard');
    });
    expect((await storage.readClassroom('classroom'))?.scenes).toEqual([]); expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it('shares the PG advisory lock with editing, holds execution ownership, and allows reentrant same-classroom writes', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://isolated-test'); vi.stubEnv('COURSE_GENERATION_WORKER_MODE', 'external');
    const storage = await import('./classroom-storage');
    const { withClassroomMutationGuard, currentClassroomMutationTransaction } = await import('./classroom-mutation-context');
    const { runWithGenerationExecution } = await import('@/lib/course-generation/execution-context');
    await storage.persistClassroom(fixture()); let nested = false;
    await runWithGenerationExecution({ jobId: 'job', courseId: 'course', executionId: 'execution' }, () => withClassroomMutationGuard({
      before: async () => { expect(currentClassroomMutationTransaction()).toBeTruthy(); },
      after: async () => { if (!nested) { nested = true; await storage.updatePersistedClassroomScenes('classroom', []); } },
    }, () => storage.updatePersistedClassroomScenes('classroom', [])));
    expect(mocks.transaction).toHaveBeenCalledTimes(2); // create + outer update; no nested connection
    expect(mocks.execute.mock.calls[1][0].join('')).toContain('pg_advisory_xact_lock');
    expect(mocks.query.mock.calls[0][0].join('')).toContain('FOR UPDATE');
    expect((await storage.readClassroom('classroom'))?.revision).toBe(3);
  });
  it('checks ownership immediately before provider I/O without saving or advancing revision', async () => {
    const storage = await import('./classroom-storage'); await storage.persistClassroom(fixture());
    const { withClassroomMutationGuard } = await import('./classroom-mutation-context');
    const before = vi.fn(), after = vi.fn();
    await withClassroomMutationGuard({ before, after }, () => storage.assertClassroomMutationOwnership('classroom'));
    expect(before).toHaveBeenCalledOnce(); expect(after).not.toHaveBeenCalled();
    expect((await storage.readClassroom('classroom'))?.revision).toBe(1);
  });
  it('refuses a lost execution before writing under the shared classroom lock', async () => {
    const storage = await import('./classroom-storage'); await storage.persistClassroom(fixture());
    vi.stubEnv('DATABASE_URL', 'postgresql://isolated-test'); vi.stubEnv('COURSE_GENERATION_WORKER_MODE', 'external');
    mocks.findJob.mockResolvedValue({ status: 'RUNNING', targetId: 'course', targetType: 'CLASSROOM_TEMPLATE', trace: { state: { executionId: 'replacement' } } });
    const { runWithGenerationExecution } = await import('@/lib/course-generation/execution-context');
    await expect(runWithGenerationExecution({ jobId: 'job', courseId: 'course', executionId: 'execution' }, () => storage.updatePersistedClassroomScenes('classroom', []))).rejects.toThrow('GENERATION_JOB_EXECUTION_LOST');
    expect((await storage.readClassroom('classroom'))?.revision).toBe(1);
  });
});
