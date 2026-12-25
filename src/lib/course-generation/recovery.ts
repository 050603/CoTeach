import { Prisma } from '@prisma/client';
import { contentGenerationJobs, designGenerationJobs, type CourseGenerationJob } from './job-storage';
import { loadGenerationRecoveryCheckpoints } from './checkpoint-storage';
import { isBackgroundCourseGenerationEnabled } from './capability';
import { PROVIDER_ADMISSION_STAGE } from './provider-admission-wait';
import { failedCourseDesignAuthoringSteps } from '@/lib/course-design/failed-stage-regeneration';
import { advanceGenerationRecovery, failureIsProviderAdmissionTimeout, generationRecoveryState, interruptedPageRecoveries, planGenerationRecovery, recoveryRecord,
  spokenRecoveryResponseStep, type GenerationRecoveryCapability, type GenerationRecoveryState, type SavedGenerationCheckpoints } from './recovery-policy';

export class GenerationRecoveryError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); this.name = 'GenerationRecoveryError'; }
}

function readRecoveryEvidence(kind: 'design' | 'content', job: CourseGenerationJob) {
  return loadGenerationRecoveryCheckpoints(job.id, kind, kind === 'design' ? saved => spokenRecoveryResponseStep(job, saved) : undefined);
}

export async function courseGenerationRecoveryCapability(kind: 'design' | 'content', job: CourseGenerationJob): Promise<GenerationRecoveryCapability> {
  if (job.status !== 'failed' && job.status !== 'cancelled') return { available: false, action: 'wait', remainingContentCalls: 0,
    reason: job.status === 'completed' ? '课程已完成，具体资源可在预览中修复。' : '任务正在处理。' };
  if (!failureIsProviderAdmissionTimeout(job.error)
    && kind === 'content' && recoveryRecord(recoveryRecord(job.request).updateTarget).kind === 'teaching-animation') {
    const { teachingAnimationResourceRecoveryCapability } = await import('./teaching-animation-resource-repair');
    return teachingAnimationResourceRecoveryCapability(job);
  }
  const saved = await readRecoveryEvidence(kind, job);
  const primary = planGenerationRecovery(kind, job, saved);
  const interrupted = kind === 'content' ? interruptedPageRecoveries(job, saved, primary) : [];
  if (interrupted.length) primary.interruptedPages = interrupted.map(page => ({
    artifactId: page.artifactId!, stage: page.stage!, cycleId: page.cycleId!, remainingContentCalls: page.remainingContentCalls,
  }));
  return primary;
}

type RecoveryCommand = { requestId?: unknown; expectedVersion?: unknown; interruptedPageCycleId?: unknown;
  expectedJobId?: string; expectedCycleId?: string; expectedStrategy?: string };

function validateRecoveryInput(input: RecoveryCommand): asserts input is RecoveryCommand & { requestId: string; expectedVersion: number } {
  if (typeof input.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_-]{7,127}$/u.test(input.requestId)
    || !Number.isInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) {
    throw new GenerationRecoveryError('INVALID_RECOVERY_REQUEST', '恢复请求需要有效的请求编号与任务版本。', 400);
  }
}

function targetedDesignSteps(steps: string[], artifactId: string): string[] {
  if (artifactId.startsWith('spoken-section:')) return steps.filter((step) => step.endsWith(`:${artifactId}`));
  const names: Record<string, string[]> = {
    knowledgePoints: ['knowledge-structure', 'knowledgePoints'], aiDurationPlanning: ['ai-duration', 'aiDurationPlanning'],
    teachingBlueprint: ['teaching-blueprint', 'teachingBlueprint', 'design-page-capacity'],
    classicOutline: ['classic-outline', 'classicOutline'], courseSeed: ['course-seed', 'courseSeed'],
  };
  return steps.filter((step) => names[artifactId]?.some((name) => step.includes(name)));
}

async function replaceDesignFailure(job: CourseGenerationJob, recovery: GenerationRecoveryState, saved: SavedGenerationCheckpoints, admissionResume = false) {
  const current = recovery.current!;
  const reset: string[] = [];
  if (!admissionResume && current.strategy !== 'resume' && current.strategy !== 'recompile') {
    reset.push(...targetedDesignSteps(failedCourseDesignAuthoringSteps(saved, job.trace), current.artifactId));
    if (!reset.length) throw new GenerationRecoveryError('GENERATION_RECOVERY_SOURCE_REQUIRED', '无法定位需要替换的失败稿件，已保留当前内容与诊断。');
  }
  const request: Record<string, unknown> = { ...recoveryRecord(job.request), generationRecovery: recovery };
  // A replacement grants exactly the selected source stage a fresh identity.
  // Earlier accepted sections remain bound to their original response hashes.
  if (!admissionResume) delete request.savedFirstDraftReplay;
  return designGenerationJobs.replace({ where: { id: job.id, status: job.status, version: job.version, executionId: job.executionId },
    checkpointPolicy: { steps: reset }, data: { status: 'queued', step: 'recovering',
      message: admissionResume ? '正在从已保存阶段继续等待模型名额' : current.strategy === 'recompile' ? '正在复用已保存首稿重新编译'
        : '正在使用替代方法修复失败部分',
      request: request as unknown as Prisma.InputJsonValue, currentCall: Prisma.JsonNull,
      error: null, completedAt: null, retryAt: null, executionId: null, executionOwner: null,
      leaseExpiresAt: null, lastHeartbeatAt: new Date(), version: { increment: 1 } } });
}

async function recoverCourseGenerationCommand(kind: 'design' | 'content', courseId: string,
  input: RecoveryCommand, actorId?: string,
  automatic = false): Promise<CourseGenerationJob | null> {
  validateRecoveryInput(input);
  const storage = kind === 'design' ? designGenerationJobs : contentGenerationJobs;
  const job = await storage.findUnique({ where: { courseId } });
  if (!job) return null;
  if (input.expectedJobId && input.expectedJobId !== job.id) throw new GenerationRecoveryError('GENERATION_JOB_CONFLICT', '任务身份已变化。');
  const previous = generationRecoveryState(job.request);
  // Lost response/repeated click returns the same receipt, including after a
  // worker has claimed it and incremented the job version.
  if (Object.values(previous.cycles).some((cycle) => cycle.attempts.some((attempt) => attempt.requestId === input.requestId))) return job;
  if (job.version !== input.expectedVersion) throw new GenerationRecoveryError('GENERATION_JOB_CONFLICT', '任务已更新，请重新读取生成状态。');
  if (job.status !== 'failed' && job.status !== 'cancelled') return job;
  if (input.interruptedPageCycleId !== undefined && (kind !== 'content' || automatic
    || typeof input.interruptedPageCycleId !== 'string' || !/^[0-9a-f]{64}$/u.test(input.interruptedPageCycleId)
    || recoveryRecord(job.request).updateTarget)) {
    throw new GenerationRecoveryError('INVALID_RECOVERY_REQUEST', '无效的页面恢复请求。', 400);
  }
  if (!failureIsProviderAdmissionTimeout(job.error)
    && kind === 'content' && recoveryRecord(recoveryRecord(job.request).updateTarget).kind === 'teaching-animation') {
    const { teachingAnimationResourceRecoveryCapability, recoverTeachingAnimationResource } = await import('./teaching-animation-resource-repair');
    const capability = await teachingAnimationResourceRecoveryCapability(job);
    if (!capability.available) throw new GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', capability.reason);
    if (input.expectedCycleId && (capability.cycleId !== input.expectedCycleId || capability.strategy !== input.expectedStrategy)) {
      throw new GenerationRecoveryError('GENERATION_JOB_CONFLICT', '资源恢复范围已变化。');
    }
    return recoverTeachingAnimationResource(job, input.requestId);
  }
  const saved = await readRecoveryEvidence(kind, job);
  let capability = planGenerationRecovery(kind, job, saved);
  if (input.interruptedPageCycleId !== undefined) {
    const selected = interruptedPageRecoveries(job, saved, capability).find(page => page.cycleId === input.interruptedPageCycleId);
    if (!selected) throw new GenerationRecoveryError('GENERATION_JOB_CONFLICT', '待恢复的页面或请求身份已变化，请重新读取状态。');
    capability = selected;
  }
  if (!capability.available) throw new GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', capability.reason);
  if (input.expectedCycleId && (capability.cycleId !== input.expectedCycleId || capability.strategy !== input.expectedStrategy)) {
    throw new GenerationRecoveryError('GENERATION_JOB_CONFLICT', '恢复范围或策略已变化。');
  }
  if (automatic && !canContinueAutomatically(capability)) throw new GenerationRecoveryError('GENERATION_RECOVERY_UNAVAILABLE', capability.reason);
  if (capability.category === 'configuration') {
    const { resolveModel } = await import('@/lib/openmaic/server/resolve-model');
    const request = recoveryRecord(job.request);
    await resolveModel({ modelString: typeof request.generationModelString === 'string' ? request.generationModelString : undefined,
      ...(kind === 'design' ? { stage: capability.stage === 'teaching-narration' ? 'scene-content' as const : 'scene-outlines-stream' as const } : {}) });
    const { assertRequestedClassroomMediaProviders } = await import('@/lib/openmaic/server/classroom-media-readiness');
    assertRequestedClassroomMediaProviders(kind === 'design' ? recoveryRecord(request.options) : request);
  }
  let recovery = advanceGenerationRecovery(job, capability, input.requestId, automatic);
  if (input.interruptedPageCycleId !== undefined && recovery.current) {
    recovery.current.failureDetail = `Page ${capability.artifactId} ${capability.stage}: 原请求未收到正文，执行结果未知。`;
  }
  const admissionResume = capability.stage === PROVIDER_ADMISSION_STAGE;
  if (admissionResume && previous.current) recovery = { ...recovery, current: previous.current };
  if (kind === 'design') {
    if (!admissionResume && capability.strategy === 'recompile' && job.stepIndex === 2) {
      const { resumeSavedCourseDesignFirstDraft, SavedCourseDesignFirstDraftResumeError } = await import('@/lib/course-design/saved-first-draft-resume');
      try { return await resumeSavedCourseDesignFirstDraft(courseId, actorId, { expectedVersion: job.version, state: recovery }); }
      catch (error) {
        if (!(error instanceof SavedCourseDesignFirstDraftResumeError)
          || !['SAVED_FIRST_DRAFT_INCOMPLETE', 'SAVED_FIRST_DRAFT_INVALID', 'SAVED_FIRST_DRAFT_NOT_SUPPORTED'].includes(error.code)) throw error;
        // A missing/incompatible saved draft cannot prove a content defect.
        if (!automatic || error.code !== 'SAVED_FIRST_DRAFT_INVALID') throw error;
        const withReplay = { ...job, request: { ...recoveryRecord(job.request), generationRecovery: recovery } } as CourseGenerationJob;
        capability = planGenerationRecovery(kind, withReplay, saved);
        if (automatic && !canContinueAutomatically(capability)) throw error;
        recovery = advanceGenerationRecovery(withReplay, capability, input.requestId, automatic);
      }
    }
    return replaceDesignFailure(job, recovery, saved, admissionResume);
  }
  const { requeueCourseGenerationFromCheckpoints } = await import('./job-runner');
  return requeueCourseGenerationFromCheckpoints(courseId, { expectedVersion: job.version,
    regenerateFailedStages: capability.strategy === 'targeted-repair' || capability.strategy === 'alternate-generation',
    generationRecovery: recovery });
}

export async function recoverCourseGeneration(kind: 'design' | 'content', courseId: string,
  input: RecoveryCommand, actorId?: string,
  automatic = false): Promise<CourseGenerationJob | null> {
  try { return await recoverCourseGenerationCommand(kind, courseId, input, actorId, automatic); }
  catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (error instanceof Error && (error.message === 'GENERATION_JOB_NOT_FOUND'
      || code === 'SAVED_FIRST_DRAFT_JOB_CONFLICT' || code === 'GENERATION_JOB_CONFLICT')) {
      const storage = kind === 'design' ? designGenerationJobs : contentGenerationJobs;
      const current = await storage.findUnique({ where: { courseId } });
      if (current && Object.values(generationRecoveryState(current.request).cycles)
        .some((cycle) => cycle.attempts.some((attempt) => attempt.requestId === input.requestId))) return current;
      throw new GenerationRecoveryError('GENERATION_JOB_CONFLICT', '任务已更新，请重新读取生成状态。');
    }
    throw error;
  }
}

async function retainAuthorizedRecovery(kind: 'design' | 'content', courseId: string, queued: CourseGenerationJob | null): Promise<void> {
  // Request-bound environments must retain the next authorized method within
  // the same after() lifetime too. Production leaves it in the durable queue.
  if (queued?.status === 'queued' && !isBackgroundCourseGenerationEnabled()) {
    if (kind === 'content') {
      const { runQueuedCourseGenerationToCompletion } = await import('./job-runner');
      await runQueuedCourseGenerationToCompletion(courseId);
    } else {
      const { claimQueuedCourseDesignJob, runCourseDesignJob } = await import('@/lib/course-design/job-runner');
      const claimed = await claimQueuedCourseDesignJob(queued);
      if (claimed) await runCourseDesignJob(claimed);
    }
  }
}

// Provider failures, partial streams and unknown results are never evidence
// that the model produced a defective artifact. Only a complete matching
// response can admit a local replay followed by one failure-specific brief.
export function canContinueAutomatically(capability: GenerationRecoveryCapability): boolean {
  return capability.available && capability.action === 'recover' && capability.requestState === 'complete'
    && !/^LLM_STREAM_(?:INCOMPLETE|TRUNCATED)$/u.test(capability.failureCode ?? '')
    && ['diagram', 'interactive', 'invalid-output'].includes(capability.category ?? '')
    && ['content', 'actions', 'teaching-narration'].includes(capability.stage ?? '')
    && (capability.strategy === 'recompile' || capability.strategy === 'targeted-repair');
}

export async function continueAuthorizedGenerationRecovery(kind: 'design' | 'content', courseId: string, completedJobId?: string, finishedAttempt?: number): Promise<void> {
  const storage = kind === 'design' ? designGenerationJobs : contentGenerationJobs;
  const job = await storage.findUnique({ where: { courseId } });
  if (!job || job.status !== 'failed' || (completedJobId && job.id !== completedJobId)
    || (finishedAttempt !== undefined && job.attempt !== finishedAttempt) || failureIsProviderAdmissionTimeout(job.error)) return;
  if (kind === 'content' && recoveryRecord(recoveryRecord(job.request).updateTarget).kind === 'teaching-animation') {
    if (completedJobId && !generationRecoveryState(job.request).current) return;
    const { continueTeachingAnimationResourceRecovery } = await import('./teaching-animation-resource-repair');
    await retainAuthorizedRecovery(kind, courseId, await continueTeachingAnimationResourceRecovery(courseId));
    return;
  }
  const current = generationRecoveryState(job.request).current;
  if (current?.trigger === 'invalid-spoken-section-structure') return;
  const capability = await courseGenerationRecoveryCapability(kind, job);
  if (!canContinueAutomatically(capability)) return;
  if (current && current.cycleId === capability.cycleId
    && (current.strategy === 'targeted-repair' || current.strategy === 'alternate-generation')) return;
  const queued = await recoverCourseGeneration(kind, courseId, {
    requestId: `automatic:${job.version}:${capability.cycleId}`, expectedVersion: job.version,
  }, job.requestedBy ?? undefined, true);
  await retainAuthorizedRecovery(kind, courseId, queued);
}
