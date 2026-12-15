// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), heartbeat: vi.fn(), transaction: vi.fn(), disconnect: vi.fn(), provider: vi.fn(),
  initializeScheduling: vi.fn(), stopScheduling: vi.fn(), closeRedis: vi.fn(), sweep: vi.fn(),
  stopArchived: vi.fn(),
  startResource: vi.fn(), stopResource: vi.fn(), startContent: vi.fn(), stopContent: vi.fn(), startDesign: vi.fn(), stopDesign: vi.fn(), startReview: vi.fn(), stopReview: vi.fn() }));
vi.mock('@/lib/assignments/preview-worker', () => ({ startAssignmentPreviews: vi.fn(), stopAssignmentPreviews: vi.fn() }));
vi.mock('@/lib/db/client', () => { const prisma = { $transaction: mocks.transaction, $disconnect: mocks.disconnect }; return { prisma, providerPrisma: prisma }; });
vi.mock('@/lib/realtime/event-bus', () => ({ initializeEventBus: vi.fn(), closeEventBus: vi.fn() }));
vi.mock('@/lib/redis/client', () => ({ closeRedisClient: mocks.closeRedis }));
vi.mock('./scheduling-controller', () => ({ initializeGenerationScheduling: mocks.initializeScheduling, stopGenerationScheduling: mocks.stopScheduling }));
vi.mock('./provider-quota-reconciliation', () => ({ sweepAbandonedCourseProviderQuota: mocks.sweep }));
vi.mock('./job-storage', () => ({ stopArchivedTemplateGenerationJobs: mocks.stopArchived }));
vi.mock('@/lib/openmaic/generation/slide-layout-audit', () => ({ closeSlideLayoutAuditBrowser: vi.fn() }));
vi.mock('@/lib/openmaic/teaching-animation/browser-audit', () => ({ closeTeachingAnimationAuditBrowser: vi.fn() }));
vi.mock('@/lib/network/environment-http-proxy', () => ({ installEnvironmentHttpProxy: vi.fn() }));
vi.mock('@/lib/openmaic/server/provider-config', () => ({ initializeServerProviderConfig: mocks.provider }));
vi.mock('./resource-repair-queue', () => ({ startCourseResourceRepairWorker: mocks.startResource, stopCourseResourceRepairWorker: mocks.stopResource }));
vi.mock('./job-runner', () => ({ startCourseGenerationWorker: mocks.startContent, stopCourseGenerationWorker: mocks.stopContent }));
vi.mock('@/lib/course-design/job-runner', () => ({ startCourseDesignWorker: mocks.startDesign, stopCourseDesignWorker: mocks.stopDesign }));
vi.mock('@/lib/course-quality-review/job-runner', () => ({ startCourseQualityReviewWorker: mocks.startReview, stopCourseQualityReviewWorker: mocks.stopReview }));
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('DATABASE_URL', 'postgresql://test');
  mocks.initializeScheduling.mockReset().mockResolvedValue(undefined);mocks.stopScheduling.mockResolvedValue(undefined);
  mocks.sweep.mockReset().mockResolvedValue(0);
  mocks.query.mockReset().mockResolvedValue([{ acquired: true }]);
  mocks.heartbeat.mockReset().mockResolvedValue(0);
  mocks.transaction.mockImplementation((fn: (transaction: unknown) => Promise<void>) => fn({ $queryRaw: mocks.query, $executeRaw: mocks.heartbeat }));
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
it('holds the DB transaction leader lock while both durable queues run and drains them before releasing it', async () => {
  const controller = new AbortController();
  mocks.startResource.mockImplementationOnce(() => { controller.abort(); });
  const { runCourseGenerationWorker } = await import('./worker-runtime');
  await runCourseGenerationWorker(controller.signal);
  expect(mocks.query.mock.calls[0]![0].join('')).toContain('pg_try_advisory_xact_lock');
  expect(mocks.heartbeat.mock.calls[0]![0].join('')).toContain("SET LOCAL application_name = 'openpbl-course-worker-leader'");
  expect(mocks.heartbeat.mock.invocationCallOrder[0]).toBeLessThan(mocks.initializeScheduling.mock.invocationCallOrder[0]!);
  expect(mocks.transaction.mock.calls[0]?.[1]).toMatchObject({ isolationLevel: 'ReadCommitted' });
  expect(mocks.startContent).toHaveBeenCalledOnce(); expect(mocks.startDesign).toHaveBeenCalledOnce(); expect(mocks.startReview).toHaveBeenCalledOnce();
  expect(mocks.stopContent).toHaveBeenCalledOnce(); expect(mocks.stopDesign).toHaveBeenCalledOnce(); expect(mocks.stopReview).toHaveBeenCalledOnce();
  expect(mocks.startResource).toHaveBeenCalledOnce(); expect(mocks.stopResource).toHaveBeenCalledOnce();
  expect(mocks.disconnect).toHaveBeenCalledOnce();
  expect(mocks.initializeScheduling).toHaveBeenCalledOnce();expect(mocks.stopScheduling).toHaveBeenCalledOnce();
  expect(mocks.initializeScheduling.mock.invocationCallOrder[0]).toBeLessThan(mocks.startContent.mock.invocationCallOrder[0]!);
  expect(mocks.stopArchived.mock.invocationCallOrder[0]).toBeLessThan(mocks.startContent.mock.invocationCallOrder[0]!);
  expect(mocks.stopScheduling.mock.invocationCallOrder[0]).toBeLessThan(mocks.closeRedis.mock.invocationCallOrder[0]!);
  expect(mocks.stopScheduling.mock.invocationCallOrder[0]).toBeLessThan(mocks.disconnect.mock.invocationCallOrder[0]!);
});
it('a second process cannot start additional queues or paid calls', async () => {
  mocks.query.mockResolvedValue([{ acquired: false }]);
  const { runCourseGenerationWorker } = await import('./worker-runtime');
  await expect(runCourseGenerationWorker(new AbortController().signal)).rejects.toMatchObject({ code: 'COURSE_WORKER_ALREADY_RUNNING' });
  expect(mocks.startContent).not.toHaveBeenCalled(); expect(mocks.startDesign).not.toHaveBeenCalled(); expect(mocks.disconnect).toHaveBeenCalledOnce();
  expect(mocks.sweep).not.toHaveBeenCalled();
  expect(mocks.heartbeat).not.toHaveBeenCalled();
  expect(mocks.initializeScheduling).not.toHaveBeenCalled();expect(mocks.stopScheduling).not.toHaveBeenCalled();
});
it('leader connection loss stops every queue instead of continuing without global limits', async () => {
  mocks.heartbeat.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('leader connection lost'));
  const { runCourseGenerationWorker } = await import('./worker-runtime');
  await expect(runCourseGenerationWorker(new AbortController().signal)).rejects.toThrow('leader connection lost');
  expect(mocks.stopContent).toHaveBeenCalledOnce(); expect(mocks.stopDesign).toHaveBeenCalledOnce(); expect(mocks.stopReview).toHaveBeenCalledOnce();
  expect(mocks.sweep).toHaveBeenCalledOnce();
});
it('does not initialize scheduling just by importing the self-check dependency graph',async()=>{
  await import('./worker-runtime');
  expect(mocks.initializeScheduling).not.toHaveBeenCalled();expect(mocks.transaction).not.toHaveBeenCalled();
});
it('does not register queues when scheduling initialization fails and stops its timer before closing clients',async()=>{
  mocks.initializeScheduling.mockRejectedValue(new Error('scheduling configuration unavailable'));
  const {runCourseGenerationWorker}=await import('./worker-runtime');
  await expect(runCourseGenerationWorker(new AbortController().signal)).rejects.toThrow('scheduling configuration unavailable');
  expect(mocks.startContent).not.toHaveBeenCalled();expect(mocks.startDesign).not.toHaveBeenCalled();
  expect(mocks.stopScheduling).toHaveBeenCalledOnce();
  expect(mocks.stopScheduling.mock.invocationCallOrder[0]).toBeLessThan(mocks.closeRedis.mock.invocationCallOrder[0]!);
});

it('does not claim course work after a stop request during scheduler initialization', async () => {
  const controller = new AbortController();
  mocks.initializeScheduling.mockImplementationOnce(async () => { controller.abort(); });
  const { runCourseGenerationWorker } = await import('./worker-runtime');
  await runCourseGenerationWorker(controller.signal);
  expect(mocks.startContent).not.toHaveBeenCalled();
  expect(mocks.startDesign).not.toHaveBeenCalled();
  expect(mocks.startReview).not.toHaveBeenCalled();
  expect(mocks.startResource).not.toHaveBeenCalled();
  expect(mocks.stopScheduling).toHaveBeenCalledOnce();
});

it('keeps Redis, the database and the leader lock alive until the other queues drain after one stop fails', async () => {
  const controller = new AbortController();
  mocks.startResource.mockImplementationOnce(() => { controller.abort(); });
  const failure = new Error('content cleanup failed');
  mocks.stopContent.mockRejectedValueOnce(failure);
  let finishDesign!: () => void;
  mocks.stopDesign.mockImplementationOnce(() => new Promise<void>(resolve => { finishDesign = resolve; }));
  const unlock = vi.fn();
  mocks.transaction.mockImplementationOnce(async fn => {
    try { return await fn({ $queryRaw: mocks.query, $executeRaw: mocks.heartbeat }); } finally { unlock(); }
  });
  const { runCourseGenerationWorker } = await import('./worker-runtime');
  const stopped = runCourseGenerationWorker(controller.signal).catch(error => error);
  await vi.waitFor(() => expect(mocks.stopDesign).toHaveBeenCalledOnce());
  try {
    expect(unlock).not.toHaveBeenCalled();
    expect(mocks.closeRedis).not.toHaveBeenCalled();
    expect(mocks.disconnect).not.toHaveBeenCalled();
  } finally { finishDesign(); }
  expect(await stopped).toBe(failure);
  expect(mocks.disconnect).toHaveBeenCalledOnce();
});

it('closes shared clients if stopping the scheduling controller itself fails', async () => {
  const controller = new AbortController();
  mocks.startResource.mockImplementationOnce(() => { controller.abort(); });
  mocks.stopScheduling.mockRejectedValueOnce(new Error('scheduler cleanup failed'));
  const { runCourseGenerationWorker } = await import('./worker-runtime');
  await expect(runCourseGenerationWorker(controller.signal)).rejects.toThrow('scheduler cleanup failed');
  expect(mocks.closeRedis).toHaveBeenCalledOnce();
  expect(mocks.disconnect).toHaveBeenCalledOnce();
});
