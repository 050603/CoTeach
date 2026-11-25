import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CourseGenerationJob } from './job-storage';
const storage = vi.hoisted(() => ({ design: vi.fn(), content: vi.fn() }));
vi.mock('./job-storage', () => ({ designGenerationJobs: { updateMany: storage.design }, contentGenerationJobs: { updateMany: storage.content } }));
import { deferUnsentCourseGeneration } from './admission-requeue';

const job = { id: 'job', courseId: 'course', executionId: 'execution', attempt: 2 } as CourseGenerationJob;
const redis = { code: 'PROVIDER_QUOTA_UNAVAILABLE', admissionStage: '领取派发名额', cause: { code: 'REDIS_COMMAND_TIMEOUT' } };
beforeEach(() => { vi.stubEnv('COURSE_GENERATION_BACKGROUND_ENABLED', 'true'); storage.design.mockResolvedValue({ count: 1 }); storage.content.mockResolvedValue({ count: 1 }); });
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it.each(['design', 'content'] as const)('requeues an unsent %s request without replacing any checkpoint or spend identity', async kind => {
  expect(await deferUnsentCourseGeneration(kind, job, new Error('Scene failed', { cause: redis }))).toBe(true);
  const { data, where } = storage[kind].mock.calls[0][0];
  expect(where).toEqual({ id: job.id, executionId: job.executionId, status: 'running' });
  expect(data).toMatchObject({ status: 'queued', step: 'waiting_for_admission', executionId: null, completedAt: null });
  expect(data).not.toHaveProperty('request'); expect(data.retryAt.getTime()).toBeGreaterThan(Date.now());
});
it.each([{ code: 'REDIS_COMMAND_TIMEOUT' }, { status: 429 }, { code: 'LLM_STREAM_NO_RESPONSE' },
  { ...redis, admissionStage: '核对发送前许可', cause: { code: 'PROVIDER_QUOTA_BINDING_CONFLICT' } }])('leaves ambiguous failures to checkpoint recovery', async error => {
  expect(await deferUnsentCourseGeneration('content', job, error)).toBe(false); expect(storage.content).not.toHaveBeenCalled();
});
it('retains the failure if there is no durable dispatcher to wake a delayed job', async () => {
  vi.stubEnv('COURSE_GENERATION_BACKGROUND_ENABLED', 'false');
  expect(await deferUnsentCourseGeneration('content', job, { code: 'PROVIDER_ADMISSION_TIMEOUT' })).toBe(false);
});
