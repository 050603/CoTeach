import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type GenerationJob } from "@prisma/client";
const mocks = vi.hoisted(() => ({ find: vi.fn(), create: vi.fn(), update: vi.fn(), template: vi.fn(), transaction: vi.fn(), lock: vi.fn(), deleteCheckpoints: vi.fn(), checkpoint: vi.fn(), saveCheckpoint: vi.fn(), drafts: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: { generationJob: { findMany: mocks.find }, $transaction: mocks.transaction } }));
import { contentGenerationJobs, designGenerationJobs, resourcePackageJobs, projectGenerationJob } from "./job-storage";
const now = new Date("2026-09-01T00:00:00Z");
function row(): GenerationJob { return { queueTicketId: 1, id: "job", targetId: "template", targetType: "CLASSROOM_TEMPLATE", jobType: "COURSE_CONTENT", status: "QUEUED", step: "queued", progress: 0, request: {}, result: null, trace: null, qualityReport: null, error: null, attempt: 0, startedAt: null, completedAt: null, heartbeatAt: null, retryAt: null, createdAt: now, updatedAt: now }; }
beforeEach(() => {
  vi.resetAllMocks(); mocks.find.mockResolvedValue([row()]); mocks.template.mockResolvedValue({ status: "ACTIVE" });
  mocks.update.mockImplementation(async ({ data }) => ({ ...row(), ...data, updatedAt: now }));
  mocks.create.mockResolvedValue(row());
  mocks.drafts.mockResolvedValue([]);
  mocks.transaction.mockImplementation((fn) => fn({ $executeRaw: mocks.lock, generationQueueTicket: { create: async () => ({ id: 2 }), updateMany: async () => ({ count: 1 }) }, generationJob: { findMany: mocks.find, create: mocks.create, update: mocks.update }, generationCheckpoint: { findMany: mocks.drafts, deleteMany: mocks.deleteCheckpoints, findUnique: mocks.checkpoint, upsert: mocks.saveCheckpoint }, classroomTemplate: { findUnique: mocks.template } }));
});
describe("V2 generation job persistence", () => {
  it.each(['ARCHIVED', 'deleted'])('rejects submission and removes a stale claim for a %s course', async (status) => {
    mocks.template.mockResolvedValue({ status });
    await expect(contentGenerationJobs.create({ data: { courseId: 'template' } })).rejects.toThrow('生成已停止');
    await expect(contentGenerationJobs.replace({ where: { id: 'job' }, checkpointPolicy: 'all',
      data: { status: 'queued' } })).rejects.toThrow('生成已停止');
    expect(mocks.deleteCheckpoints).not.toHaveBeenCalled();
    await expect(contentGenerationJobs.updateMany({ where: { id: 'job', status: 'queued' }, data: { status: 'running' } }))
      .resolves.toEqual({ count: 0 });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: expect.objectContaining({
      status: 'CANCELLED', trace: expect.objectContaining({ state: expect.objectContaining({ executionId: null, leaseExpiresAt: null }) }),
    }) }));
  });

  it.each(['QUEUED', 'RUNNING', 'COMPLETED'])('replays the same design handoff without resetting a %s content job', async (status) => {
    const current = { ...row(), status, request: { designHandoffId: 'same-delivery' }, progress: 73,
      result: { id: 'saved-classroom' }, trace: { state: { version: 8, executionId: 'active', tokenUsage: 1234 } } };
    mocks.find.mockResolvedValue([current]);
    const result = await contentGenerationJobs.replace({
      where: { id: 'job', status: 'queued', version: 1 },
      handoff: { courseId: 'template', identity: 'same-delivery' },
      checkpointPolicy: 'all', data: { status: 'queued', result: null, tokenUsage: 0, request: { designHandoffId: 'same-delivery' } },
    });
    expect(result).toMatchObject({ status: status.toLowerCase(), progress: 73, version: 8,
      executionId: 'active', tokenUsage: 1234, result: { id: 'saved-classroom' } });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.deleteCheckpoints).not.toHaveBeenCalled();
    expect(mocks.saveCheckpoint).not.toHaveBeenCalled();
  });

  it('does not mistake a different concurrently created content request for a completed handoff', async () => {
    mocks.find.mockResolvedValue([{ ...row(), request: { designHandoffId: 'other-request' } }]);
    await expect(contentGenerationJobs.create({
      handoff: { courseId: 'template', identity: 'delivery' },
      data: { courseId: 'template', request: { designHandoffId: 'delivery' } },
    })).rejects.toThrow('GENERATION_HANDOFF_CONFLICT');
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('reuses a concurrently created content job only for the exact design receipt', async () => {
    mocks.find.mockResolvedValue([{ ...row(), status: 'RUNNING', request: { designHandoffId: 'delivery' } }]);
    await expect(contentGenerationJobs.create({
      handoff: { courseId: 'template', identity: 'delivery' },
      data: { courseId: 'template', request: { designHandoffId: 'delivery' } },
    })).resolves.toMatchObject({ status: 'running' });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('archives the spent native render reservation before an explicit full replacement', async () => {
    const state = { status: 'claimed', sectionId: 'section', requestFingerprint: 'previous-request',
      canvasFingerprint: 'original-canvas', modelFingerprint: 'teacher-model' };
    mocks.drafts.mockResolvedValue([{ step: 'native-render-repair:section', state }]);
    await contentGenerationJobs.replace({ where: { id: 'job' }, checkpointPolicy: 'all', data: { status: 'queued' } });
    expect(mocks.drafts).toHaveBeenCalledWith({ where: { jobId: 'job', OR: expect.arrayContaining([
      { step: { startsWith: 'native-render-repair:' } },
    ]) } });
    expect(mocks.saveCheckpoint).toHaveBeenCalledWith(expect.objectContaining({
      create: { jobId: 'job', step: 'authoring-history:v1:native-render-repair:section', state }, update: {},
    }));
    expect(mocks.saveCheckpoint.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.deleteCheckpoints.mock.invocationCallOrder[0]);
  });
  it('archives raw drafts and spent requests before an explicit regeneration reset', async () => {
    mocks.drafts.mockResolvedValue([{ step: 'authoring-response:page:content', state: { text: '{invalid' } },
      { step: 'stage-attempt:page:content', state: { attemptsStarted: 1, status: 'response' } }]);
    await contentGenerationJobs.replace({ where: { id: 'job' },
      checkpointPolicy: { prefixes: ['authoring-response:', 'stage-attempt:'] }, data: { status: 'queued' } });
    expect(mocks.saveCheckpoint).toHaveBeenCalledWith(expect.objectContaining({
      create: { jobId: 'job', step: 'authoring-history:v1:authoring-response:page:content', state: { text: '{invalid' } }, update: {},
    }));
    expect(mocks.saveCheckpoint).toHaveBeenCalledWith(expect.objectContaining({
      create: { jobId: 'job', step: 'authoring-history:v1:stage-attempt:page:content', state: { attemptsStarted: 1, status: 'response' } }, update: {},
    }));
    expect(mocks.saveCheckpoint.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.deleteCheckpoints.mock.invocationCallOrder[0]);
  });
  it.each(['prepared-outlines', 'all'] as const)('archives trusted old classroom origins before %s replacement clears output', async (checkpointPolicy) => {
    mocks.find.mockResolvedValue([{ ...row(), status: 'COMPLETED', result: { id: 'old-test' }, request: { id: 'foreign-injected' } }]);
    mocks.checkpoint.mockResolvedValue({ state: { generated: { id: 'old-synthesis' }, split: { studentClassroomId: 'old-test', teacherClassroomId: 'old-test-teacher' } } });
    await contentGenerationJobs.replace({
      where: { id: 'job', status: 'completed', version: 1 }, checkpointPolicy,
      data: { status: 'queued', result: null },
    });
    expect(mocks.saveCheckpoint.mock.calls.map(([args]) => args.create).filter((saved) => saved.step.startsWith('classroom-media-origin:'))).toEqual([
      { jobId: 'job', step: 'classroom-media-origin:old-synthesis', state: { classroomId: 'old-synthesis' } },
      { jobId: 'job', step: 'classroom-media-origin:old-test', state: { classroomId: 'old-test' } },
      { jobId: 'job', step: 'classroom-media-origin:old-test-teacher', state: { classroomId: 'old-test-teacher' } },
    ]);
    expect(mocks.saveCheckpoint.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.deleteCheckpoints.mock.invocationCallOrder[0]);
    expect(mocks.deleteCheckpoints).toHaveBeenCalledWith({ where: checkpointPolicy === 'all'
      ? { jobId: 'job', NOT: [{ step: { startsWith: 'classroom-media-origin:' } }, { step: { startsWith: 'model-usage:' } }, { step: { startsWith: 'performance:v1:' } }, { step: { startsWith: 'provider-quota:' } }, { step: { startsWith: 'authoring-history:' } }, { step: { startsWith: 'recovery-call:' } }, { step: { startsWith: 'source-diagram-repair:' } }, { step: { startsWith: 'source-widget-repair:' } }, { step: { startsWith: 'animation-resource-repair:' } }, { step: { startsWith: 'adaptive-resource:' } }] }
      : { jobId: 'job', step: 'prepared-outlines' } });
    expect(mocks.deleteCheckpoints.mock.invocationCallOrder[0]).toBeLessThan(mocks.update.mock.invocationCallOrder[0]);
  });

  it('does not turn user-controlled request IDs into trusted media origins', async () => {
    mocks.find.mockResolvedValue([{ ...row(), request: { id: 'foreign', studentClassroomId: 'foreign' } }]);
    mocks.checkpoint.mockResolvedValue(null);
    await contentGenerationJobs.replace({ where: { id: 'job' }, checkpointPolicy: 'all', data: { result: null } });
    expect(mocks.saveCheckpoint.mock.calls.some(([args]) => args.create.step.startsWith('classroom-media-origin:'))).toBe(false);
  });

  it("scopes content and design workers to distinct job types", async () => {
    await contentGenerationJobs.findUnique({ where: { courseId: "template" } });
    await designGenerationJobs.findUnique({ where: { courseId: "template" } });
    expect(mocks.find.mock.calls.map(([input]) => input.where)).toEqual([
      { targetType: "CLASSROOM_TEMPLATE", jobType: "COURSE_CONTENT", targetId: "template" },
      { targetType: "CLASSROOM_TEMPLATE", jobType: "COURSE_DESIGN", targetId: "template" },
    ]);
  });
  it("atomically claims queued work and preserves review state with its heartbeat", async () => {
    const currentCall = { stage: "knowledgePoints", status: "reasoning", attempt: 1 };
    const result = await designGenerationJobs.updateMany({ where: { id: "job", status: "queued" }, data: { status: "running", reviewStatus: "available", reviewAvailableUntil: now, message: "Review", currentCall, lastHeartbeatAt: now, version: { increment: 1 }, attempt: { increment: 1 } } });
    expect(result.count).toBe(1); expect(mocks.lock).toHaveBeenCalledOnce();
    const data = mocks.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: "RUNNING", heartbeatAt: now, attempt: 1, trace: { state: { version: 2, reviewStatus: "available" } } });
    const decoded = projectGenerationJob({ ...row(), ...data });
    expect(decoded.reviewAvailableUntil).toEqual(now); expect(decoded.message).toBe("Review");
    expect(decoded.currentCall).toEqual(currentCall);
  });
  it("increments the persisted token estimate without a schema column", async () => {
    await contentGenerationJobs.update({
      where: { id: "job" },
      data: { tokenUsage: { increment: 1_240 }, tokenUsageCalls: { increment: 1 } },
    });
    const data = mocks.update.mock.calls[0][0].data;
    expect(data.trace.state).toMatchObject({ tokenUsage: 1_240, tokenUsageCalls: 1 });
    const decoded = projectGenerationJob({ ...row(), ...data });
    expect(decoded.tokenUsage).toBe(1_240);
    expect(decoded.tokenUsageCalls).toBe(1);
  });
  it('renews a design lease without fetching or returning saved course payloads', async () => {
    const existing = { ...row(), status: 'RUNNING', trace: { schemaVersion: 1,
      entries: [{ stage: 'saved-stage' }], state: { executionId: 'execution-1', version: 4,
        currentCall: { status: 'reasoning' }, preparedOutlines: [{ id: 'saved-page' }] } } };
    mocks.find.mockImplementation(async ({ omit }) => {
      expect(omit).toEqual({ request: true, result: true, qualityReport: true });
      return [Object.fromEntries(Object.entries(existing)
        .filter(([key]) => !['request', 'result', 'qualityReport'].includes(key)))];
    });
    mocks.update.mockResolvedValue({ id: existing.id });
    await expect(designGenerationJobs.updateMany({
      where: { id: 'job', status: 'running', executionId: 'execution-1' },
      data: { lastHeartbeatAt: now, leaseExpiresAt: now, version: { increment: 1 } },
    })).resolves.toEqual({ count: 1 });
    const update = mocks.update.mock.calls[0][0];
    expect(update.select).toEqual({ id: true });
    for (const field of ['request', 'result', 'qualityReport']) expect(update.data).not.toHaveProperty(field);
    expect(update.data.trace).toMatchObject({ entries: existing.trace.entries, state: {
      executionId: 'execution-1', version: 5, currentCall: { status: 'reasoning' },
      preparedOutlines: [{ id: 'saved-page' }],
    } });
  });
  it('keeps nested payload filters and explicit payload updates authoritative', async () => {
    mocks.find.mockResolvedValue([{ ...row(), request: 'adopted', result: 'saved', qualityReport: 'diagnostic' }]);
    await expect(designGenerationJobs.updateMany({
      where: { id: 'job', OR: [{ AND: [{ request: 'adopted' }, { result: 'saved' }] }] },
      data: { qualityReport: { reviewed: true } },
    })).resolves.toEqual({ count: 1 });
    expect(mocks.find.mock.calls[0][0].omit).toEqual({ request: false, result: false, qualityReport: false });
    expect(mocks.update.mock.calls[0][0].data.qualityReport).toEqual({ reviewed: true });
    await expect(designGenerationJobs.updateMany({
      where: { id: 'job', OR: [{ AND: [{ request: 'different' }] }] }, data: { status: 'running' },
    })).resolves.toEqual({ count: 0 });
    expect(mocks.update).toHaveBeenCalledOnce();
  });
  it.each([true, false, null, undefined])('projects and preserves usage completeness %s through progress writes', async (tokenUsageIncomplete) => {
    const existing = { ...row(), trace: { state: { tokenUsage: 100, tokenUsageCalls: 2, tokenUsageIncomplete } } };
    expect(projectGenerationJob(existing).tokenUsageIncomplete).toBe(tokenUsageIncomplete ?? null);
    mocks.find.mockResolvedValue([existing]);
    await contentGenerationJobs.update({ where: { id: 'job' }, data: { message: '继续生成' } });
    expect(mocks.update.mock.calls[0][0].data.trace.state).toMatchObject({
      tokenUsage: 100, tokenUsageCalls: 2, tokenUsageIncomplete: tokenUsageIncomplete ?? null,
    });
  });
  it('supports a completeness-only update and invalidates verified completeness after a direct counter reset', async () => {
    const existing = { ...row(), trace: { state: { tokenUsage: 100, tokenUsageCalls: 2, tokenUsageIncomplete: false } } };
    mocks.find.mockResolvedValue([existing]);
    await contentGenerationJobs.update({ where: { id: 'job' }, data: { tokenUsageIncomplete: true } });
    expect(mocks.update.mock.calls[0][0].data.trace.state.tokenUsageIncomplete).toBe(true);
    await contentGenerationJobs.update({ where: { id: 'job' }, data: { tokenUsage: 0, tokenUsageCalls: 0 } });
    expect(mocks.update.mock.calls[1][0].data.trace.state.tokenUsageIncomplete).toBeNull();
  });
  it.each(['lease', 'token', 'progress'] as const)("preserves large adopted input and saved output during a %s update", async (kind) => {
    const existing = {
      ...row(), status: 'RUNNING',
      request: { sourceText: '教材'.repeat(2_700_000) },
      result: { id: 'saved-classroom', pages: ['saved-page'] },
      qualityReport: { issues: ['saved-diagnostic'] },
      trace: { schemaVersion: 1, entries: [{ stage: 'saved-stage' }], state: {
        tokenUsage: 120, tokenUsageCalls: 3, executionId: 'execution-1', version: 4,
        preparedOutlines: [{ id: 'saved-outline' }],
      } },
    };
    mocks.find.mockResolvedValue([existing]);
    mocks.update.mockImplementation(async ({ data }) => ({ ...existing, ...data }));
    const data = kind === 'lease' ? { lastHeartbeatAt: now, leaseExpiresAt: new Date(now.getTime() + 30_000) }
      : kind === 'token' ? { tokenUsage: { increment: 1_240 }, tokenUsageCalls: { increment: 1 } }
        : { progress: 40, message: '正在生成页面', version: { increment: 1 } };
    const updated = await contentGenerationJobs.update({
      where: { id: 'job', status: 'running', executionId: 'execution-1', version: 4 }, data,
    });
    const sqlData = mocks.update.mock.calls[0][0].data;
    for (const field of ['request', 'result', 'qualityReport']) expect(sqlData).not.toHaveProperty(field);
    expect(updated.request).toBe(existing.request);
    expect(updated.result).toBe(existing.result);
    expect(updated.qualityReport).toBe(existing.qualityReport);
    expect(updated.trace).toEqual(existing.trace.entries);
    expect(updated.preparedOutlines).toEqual([{ id: 'saved-outline' }]);
    expect(updated.executionId).toBe('execution-1');
    expect(updated.tokenUsage).toBe(kind === 'token' ? 1_360 : 120);
    expect(updated.tokenUsageCalls).toBe(kind === 'token' ? 4 : 3);
    expect(updated.version).toBe(kind === 'progress' ? 5 : 4);
    expect(mocks.lock).toHaveBeenCalledOnce();
  });
  it("updates native columns without rewriting durable projected state", async () => {
    const existing = { ...row(), trace: { state: { version: 4, message: '已保存的状态' } } };
    mocks.find.mockResolvedValue([existing]);
    mocks.update.mockImplementation(async ({ data }) => ({ ...existing, ...data }));
    const updated = await contentGenerationJobs.update({ where: { id: 'job', version: 4 }, data: {
      status: 'running', step: 'generating_scenes', progress: 15, attempt: { increment: 1 },
      error: null, startedAt: now, completedAt: null, lastHeartbeatAt: now, retryAt: null,
      request: undefined, trace: undefined,
    } });
    expect(mocks.update.mock.calls[0][0].data).toEqual({
      status: 'RUNNING', step: 'generating_scenes', progress: 15, attempt: 1,
      error: null, startedAt: now, completedAt: null, heartbeatAt: now, retryAt: null,
    });
    expect(updated.version).toBe(4);
    expect(updated.message).toBe('已保存的状态');
  });
  it("persists explicitly replaced JSON input, output and diagnostics", async () => {
    const request = { sourceText: '新的教师要求' };
    const result = { id: 'new-classroom' };
    const qualityReport = { issues: [] };
    const updated = await contentGenerationJobs.update({ where: { id: 'job' }, data: { request, result, qualityReport } });
    expect(mocks.update.mock.calls[0][0].data).toEqual({ request, result, qualityReport });
    expect(updated.request).toEqual(request);
    expect(updated.result).toEqual(result);
    expect(updated.qualityReport).toEqual(qualityReport);
  });
  it.each([null, Prisma.JsonNull])("clears explicitly supplied JSON fields with %s", async (value) => {
    await contentGenerationJobs.update({ where: { id: 'job' }, data: {
      request: value, result: value, qualityReport: value, currentCall: value,
    } });
    expect(mocks.update.mock.calls[0][0].data).toMatchObject({
      request: Prisma.JsonNull, result: Prisma.JsonNull, qualityReport: Prisma.JsonNull,
      trace: { state: { currentCall: null } },
    });
  });
  it("does not claim a job whose status changed before the lock was acquired", async () => {
    mocks.find.mockResolvedValue([{ ...row(), status: "RUNNING" }]);
    expect(await contentGenerationJobs.updateMany({ where: { id: "job", status: "queued" }, data: { status: "running" } })).toEqual({ count: 0 });
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("rejects a stale execution's lease update after ownership changes", async () => {
    mocks.find.mockResolvedValue([{ ...row(), status: 'RUNNING', trace: { state: { executionId: 'new-execution' } } }]);
    expect(await contentGenerationJobs.updateMany({
      where: { id: 'job', status: 'running', executionId: 'old-execution' },
      data: { lastHeartbeatAt: now, leaseExpiresAt: new Date(now.getTime() + 30_000) },
    })).toEqual({ count: 0 });
    expect(mocks.lock).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("creates work only for a persisted template and reuses its existing job", async () => {
    const existing = await contentGenerationJobs.create({ data: { courseId: "template", request: {} } });
    expect(existing.id).toBe("job"); expect(mocks.create).not.toHaveBeenCalled();
    mocks.template.mockResolvedValue(null);
    await expect(contentGenerationJobs.create({ data: { courseId: "missing", request: {} } })).rejects.toThrow("GENERATION_TEMPLATE_NOT_FOUND");
  });
  it("does not resume a scheduled retry before its deadline", async () => {
    mocks.find.mockResolvedValue([{ ...row(), retryAt: new Date(now.getTime() + 10000) }]);
    expect(await designGenerationJobs.findFirst({ where: { status: "queued", OR: [{ retryAt: null }, { retryAt: { lte: now } }] } })).toBeNull();
  });
  it("does not replace a resource package that another request queued before the lock", async () => {
    await expect(resourcePackageJobs.upsert({ where: { courseId: "template" }, create: { courseId: "template" }, update: { request: { uploadId: "replacement" } }, rejectStatuses: ["queued", "running"] })).rejects.toThrow("GENERATION_JOB_BUSY");
    expect(mocks.lock).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("rejects a stale resource package confirmation after a new input version is saved", async () => {
    mocks.find.mockResolvedValue([{ ...row(), status: "READY", trace: { state: { version: 3 } } }]);
    await expect(resourcePackageJobs.update({ where: { id: "job", status: "ready", version: 2 }, data: { result: { package: "stale" } } })).rejects.toThrow("GENERATION_JOB_NOT_FOUND");
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("stores execution ownership and lease metadata inside the durable JSON state", async () => {
    const leaseExpiresAt = new Date(now.getTime() + 30_000);
    await contentGenerationJobs.update({
      where: { id: "job" },
      data: { executionId: "execution-1", executionOwner: "worker-1", leaseExpiresAt },
    });
    const data = mocks.update.mock.calls[0][0].data;
    expect(data.trace.state).toMatchObject({ executionId: "execution-1", executionOwner: "worker-1" });
    expect(projectGenerationJob({ ...row(), ...data })).toMatchObject({
      executionId: "execution-1",
      executionOwner: "worker-1",
      leaseExpiresAt,
    });
  });
  it("replaces a job and its selected checkpoints under the same CAS transaction", async () => {
    await contentGenerationJobs.replace({
      where: { id: "job", status: "queued", version: 1 },
      checkpointPolicy: { prefixes: ["stage-attempt:"] },
      data: { status: "running" },
    });
    expect(mocks.deleteCheckpoints).toHaveBeenCalledWith({
      where: { jobId: "job", NOT: [{ step: { startsWith: "model-usage:" } }, { step: { startsWith: "performance:v1:" } }, { step: { startsWith: "provider-quota:" } }, { step: { startsWith: "authoring-history:" } }, { step: { startsWith: "recovery-call:" } }, { step: { startsWith: "source-diagram-repair:" } }, { step: { startsWith: "source-widget-repair:" } }, { step: { startsWith: "animation-resource-repair:" } }, { step: { startsWith: "adaptive-resource:" } }], OR: [{ step: { startsWith: "stage-attempt:" } }] },
    });
    expect(mocks.deleteCheckpoints.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.update.mock.invocationCallOrder[0]!);
  });
  it("can clear completed-but-unvalidated model responses without deleting validated stages", async () => {
    await contentGenerationJobs.replace({
      where: { id: "job", status: "queued", version: 1 },
      checkpointPolicy: { prefixes: ["course-design-attempt:"], unvalidatedResponses: true },
      data: { status: "running" },
    });
    expect(mocks.deleteCheckpoints).toHaveBeenCalledWith({
      where: {
        jobId: "job",
        NOT: [{ step: { startsWith: "model-usage:" } }, { step: { startsWith: "performance:v1:" } }, { step: { startsWith: "provider-quota:" } }, { step: { startsWith: "authoring-history:" } }, { step: { startsWith: "recovery-call:" } }, { step: { startsWith: "source-diagram-repair:" } }, { step: { startsWith: "source-widget-repair:" } }, { step: { startsWith: "animation-resource-repair:" } }, { step: { startsWith: "adaptive-resource:" } }],
        OR: [
          { step: { startsWith: "course-design-attempt:" } },
          { state: { path: ["status"], equals: "response-complete" } },
        ],
      },
    });
  });
  it("pushes worker OR statuses and nested native retry deadlines into SQL", async () => {
    mocks.find.mockResolvedValue([]);
    await designGenerationJobs.findFirst({ where: { OR: [
      { status: "queued", OR: [{ retryAt: null }, { retryAt: { lte: now } }] },
      { status: "running", OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
    ] }, orderBy: { createdAt: "asc" } });
    expect(mocks.find).toHaveBeenCalledWith({ where: { targetType: "CLASSROOM_TEMPLATE", jobType: "COURSE_DESIGN", OR: [
      { AND: [{ status: "QUEUED" }, { OR: [{ retryAt: null }, { retryAt: { lte: now } }] }] },
      { status: "RUNNING" },
    ] }, orderBy: { createdAt: "asc" } });
  });

  it("retains unrestricted OR branches for residual JSON predicates and preserves first eligible order", async () => {
    mocks.find.mockResolvedValue([
      { ...row(), id: "leased", status: "RUNNING", trace: { state: { leaseExpiresAt: "2099-01-01T00:00:00.000Z" } } },
      { ...row(), id: "eligible", status: "RUNNING", trace: { state: { leaseExpiresAt: null } } },
    ]);
    const found = await contentGenerationJobs.findFirst({ where: { status: "running", OR: [{ leaseExpiresAt: null }, { retryAt: { lt: now } }] }, orderBy: { createdAt: "asc" } });
    expect(found?.id).toBe("eligible");
    mocks.find.mockClear();
    const eligible = await contentGenerationJobs.findFirst({ where: { status: "running", leaseExpiresAt: null }, orderBy: { createdAt: "asc" } });
    expect(eligible?.id).toBe("eligible");
    expect(mocks.find).toHaveBeenCalledWith({ where: { targetType: "CLASSROOM_TEMPLATE", jobType: "COURSE_CONTENT", status: "RUNNING" }, orderBy: { createdAt: "asc" } });
    expect(mocks.find.mock.calls[0][0]).not.toHaveProperty("take");
  });

  it("pushes AND/in and preserves nullable not semantics", async () => {
    mocks.find.mockResolvedValue([]);
    await contentGenerationJobs.findFirst({ where: { AND: [{ status: { in: ["queued", "running"] } }, { error: { not: "failed" } }] } });
    expect(mocks.find.mock.calls[0][0].where).toEqual({ targetType: "CLASSROOM_TEMPLATE", jobType: "COURSE_CONTENT", AND: [
      { status: { in: ["QUEUED", "RUNNING"] } }, { OR: [{ error: null }, { error: { not: "failed" } }] },
    ] });
  });

  it("keeps uppercase negative projected status as residual instead of excluding valid lowercase values", async () => {
    await contentGenerationJobs.findFirst({ where: { status: { not: "QUEUED" } } });
    expect(mocks.find.mock.calls[0][0].where).toEqual({ targetType: "CLASSROOM_TEMPLATE", jobType: "COURSE_CONTENT" });
  });

});
