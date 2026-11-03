import { afterEach, describe, expect, it, vi } from 'vitest';
import { designGenerationJobs, type CourseDesignGenerationJob } from '@/lib/course-generation/job-storage';
import { claimQueuedCourseDesignJob, courseDesignHandoffIdentity } from './job-runner';

afterEach(() => vi.restoreAllMocks());
const queued = { id: 'design', courseId: 'course', status: 'queued', version: 4, executionId: null,
  request: { authoringRequestId: 'explicit-request', generationScope: 'test-lesson', testSectionId: 'section-1' } } as unknown as CourseDesignGenerationJob;

describe('course design delivery and request-bound execution', () => {
  it('only admits one of two requests holding the same queued snapshot', async () => {
    const claim = vi.spyOn(designGenerationJobs, 'updateMany').mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    vi.spyOn(designGenerationJobs, 'findUnique').mockImplementation(async (input) => ({ ...queued, status: 'running', executionId: input.where.executionId } as CourseDesignGenerationJob));
    const [first, second] = await Promise.all([claimQueuedCourseDesignJob(queued), claimQueuedCourseDesignJob(queued)]);
    expect(first?.executionId).toBeTruthy();
    expect(second).toBeNull();
    expect(claim.mock.calls[0][0].where).toEqual({ id: 'design', status: 'queued', version: 4, executionId: null });
    expect(claim.mock.calls[0][0].data.executionId).not.toBe(claim.mock.calls[1][0].data.executionId);
  });

  it('retains a delivery identity after heartbeat/version/lease recovery but changes it for explicit new work', () => {
    const original = courseDesignHandoffIdentity(queued, 'test-lesson');
    expect(courseDesignHandoffIdentity({ ...queued, version: 15, executionId: 'recovered', status: 'running' }, 'test-lesson')).toBe(original);
    expect(courseDesignHandoffIdentity(queued, 'full-course')).not.toBe(original);
    expect(courseDesignHandoffIdentity({ ...queued, request: { ...queued.request as object, authoringRequestId: 'new' } }, 'test-lesson')).not.toBe(original);
  });
});
