import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { getCourse, updateCourse } from '@/lib/session/server-store';
import type { Course } from '@/lib/session/types';
import { assertCurrentPreparationSource } from '@/lib/course-design/preparation-source';
import { selectGenerationReferenceSources } from '@/lib/course-design/reference-source-context';
import { formatCourseEvidenceContext } from '@/lib/textbook/course-evidence-types';
import { readClassroom, persistClassroom } from '@/lib/openmaic/server/classroom-storage';
import { resolveModel } from '@/lib/openmaic/server/resolve-model';
import { resolveServerThinkingConfig } from '@/lib/openmaic/server/provider-config';
import { createCourseGenerationAiCall, withCourseGenerationAiCallContext } from '@/lib/openmaic/server/course-generation-ai-call';
import { createCourseOutputBudget, resolveCourseExecutionBudgetOptions } from '@/lib/openmaic/generation/course-output-budget';
import { generateManuscriptVisualActions, TEACHER_EXPLANATION_GUIDANCE_VERSION } from '@/lib/openmaic/generation/manuscript-visual-actions';
import { usesTeacherExplanationGuidancePolicy } from '@/lib/openmaic/generation/course-generation-policy';
import { preservesTeachingAnimationFacts, teachingAnimationFirstPassBudgetReference } from '@/lib/openmaic/generation/manuscript-teaching-animations';
import { auditTeachingAnimationInBrowser } from '@/lib/openmaic/teaching-animation/browser-audit';
import { createTeachingAnimationPosterSlide } from '@/lib/openmaic/server/animation-slide-poster';
import { planTeachingAnimations } from '@/lib/openmaic/teaching-animation/timeline';
import { isTeachingAnimationPolicy } from '@/lib/openmaic/teaching-animation/policy';
import { animationManuscriptFingerprint } from '@/lib/openmaic/teaching-animation/resource';
import { resolveLlmRequestTimeoutMs } from '@/lib/llm/request-policy';
import type { Scene } from '@/lib/openmaic/types/stage';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
import type { ActionCompilationResult } from '@/lib/openmaic/generation/action-bindings';
import { contentGenerationJobs, type CourseGenerationJob } from './job-storage';
import type { PersistedCourseGenerationRequest } from './job-runner';
import { saveGenerationCheckpoint, loadGenerationCheckpoints } from './checkpoint-storage';
import { fingerprintGenerationValue } from './page-checkpoints';
import { formatPersistedCourseGenerationErrorForTeacher } from './failure-policy';
import { animationResourceSourceFingerprint, teachingAnimationRepairDiagnostics } from './teaching-animation-resource-state';
import type { GenerationRecoveryCapability } from './recovery-policy';
import { advanceGenerationRecovery, generationRecoverySourceFingerprint, generationRecoveryState, recoveryRecord, classifyGenerationRecoveryFailure } from './recovery-policy';

const PREFIX = 'animation-resource-repair:v1:';
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export class TeachingAnimationRepairError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}
const neverSlide = (): never => { throw new Error('ANIMATION_PAGE_NOT_SLIDE'); };
const stale = () => new TeachingAnimationRepairError('ANIMATION_REPAIR_SOURCE_CHANGED', '页面、已确认来源或课堂已变化，请重新读取后修复。');
const missingModel = () => new TeachingAnimationRepairError('ANIMATION_REPAIR_MODEL_REQUIRED', '该课程没有锁定动画生成模型，请先确认模型配置，再恢复生成。');
type ContentStrategy = 'targeted-repair' | 'alternate-generation';
const contentStrategies: readonly ContentStrategy[] = ['alternate-generation', 'targeted-repair'];
const repairFingerprint = (scene: Scene, outline: SceneOutline, request: PersistedCourseGenerationRequest) => fingerprintGenerationValue({
  scene, outline, model: request.generationModelString, source: request.updateTarget!.baseSourceFingerprint,
  policy: request.teachingAnimationPolicy,
  ...(request.spotlightScopeVersion ? { spotlightScopeVersion: request.spotlightScopeVersion } : {}),
  ...(request.generationPolicyVersion && usesTeacherExplanationGuidancePolicy(request.generationPolicyVersion)
    ? { teacherExplanationGuidancePolicy: TEACHER_EXPLANATION_GUIDANCE_VERSION } : {}),
  ...(request.teachingAnimationAuthoringVersion ? { teachingAnimationAuthoringVersion: request.teachingAnimationAuthoringVersion } : {}),
});

/** A validated resource already paid for is sufficient to resume its local
 * static capture. This phase never consumes another model/recompile attempt. */
async function savedPosterDraft(jobId: string, cycleId: string, fingerprint: string, scene: Scene): Promise<ActionCompilationResult | undefined> {
  if (scene.teachingSurface !== 'animation') return;
  for (const strategy of ['resume', 'recompile', ...contentStrategies]) {
    const prefix = PREFIX + cycleId + ':' + strategy + ':';
    const [posterRow, candidateRow] = await Promise.all(['poster', 'candidate'].map((phase) =>
      prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId, step: prefix + phase } } })));
    const poster = recoveryRecord(posterRow?.state), candidate = recoveryRecord(candidateRow?.state);
    if (poster.fingerprint !== fingerprint || !['pending', 'complete'].includes(String(poster.status))
      || candidate.fingerprint !== fingerprint) continue;
    try {
      const compiled = candidate.compiled as ActionCompilationResult;
      validateAnimationResourceRepair(scene, compiled);
      return compiled;
    } catch { /* A failed content draft still needs its existing repair policy. */ }
  }
}

function repairOutlineForScene(outline: SceneOutline, scene: Scene): SceneOutline {
  if (scene.teachingSurface !== 'animation') return outline;
  const brief: NonNullable<SceneOutline['teachingBrief']> = outline.teachingBrief ?? { schemaVersion: 1 as const, explanation: outline.description,
    examples: [], conditions: [], evidence: [], assessmentFocus: '' };
  const plan = brief.teachingPlan ?? { purpose: outline.description, priorKnowledge: '', newContent: outline.keyPoints.join('；'),
    learnerQuestion: '', reasoningSteps: [], takeaway: '', visibleContent: [], narrationFocus: [] };
  return { ...outline, teachingBrief: { ...brief, teachingPlan: { ...plan, teachingSurface: 'animation' } } };
}

/** Inspect only complete, identity-matched paid responses. An unknown or
 * partial request is never a deterministic replay candidate. */
async function savedAnimationReplay(jobId: string, cycleId: string, fingerprint: string, scene: Scene): Promise<ContentStrategy | undefined> {
  const candidates = await Promise.all(contentStrategies.map(async (strategy) => {
    const prefix = PREFIX + cycleId + ':' + strategy + ':';
    const [rawRow, candidateRow] = await Promise.all(['authoring', 'candidate'].map((phase) =>
      prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId, step: prefix + phase } } })));
    const raw = recoveryRecord(rawRow?.state), candidate = recoveryRecord(candidateRow?.state);
    if (raw.fingerprint !== fingerprint || raw.status !== 'response' || raw.complete !== true || typeof raw.text !== 'string' || !raw.text.trim()) return;
    const compiled = candidate.fingerprint === fingerprint ? recoveryRecord(candidate.compiled) : {};
    const issues = Array.isArray(compiled.issues) ? compiled.issues.length : 10_000;
    const audits = Array.isArray(compiled.teachingAnimationAudits) ? compiled.teachingAnimationAudits.map(recoveryRecord) : [];
    const auditIssues = audits.reduce((count, audit) => count + (audit.status === 'checked' ? 0 : 1)
      + (Array.isArray(audit.issues) ? audit.issues.length : 1), audits.length ? 0 : 1);
    let preservationIssue = 1;
    try { validateAnimationResourceRepair(scene, compiled as unknown as ActionCompilationResult); preservationIssue = 0; }
    catch { /* Saved failed drafts remain eligible for the current compiler. */ }
    return { strategy, score: issues + auditIssues + preservationIssue };
  }));
  return candidates.filter((item): item is NonNullable<typeof item> => Boolean(item))
    .sort((left, right) => left.score - right.score)[0]?.strategy;
}

/** These exact IDs are emitted from structured audit capability fields.
 * Similar prose, a real geometry finding or semantic loss never qualifies. */
function onlyAuditCapabilityIssues(scene: Scene, compiled: ActionCompilationResult): boolean {
  const resources = compiled.teachingAnimations ?? [];
  if (!resources.length || !preservesOriginalAnimationResources(scene, resources)) return false;
  const allowed = new Set<string>(); let incomplete = false;
  for (const resource of resources) {
    const audit = compiled.teachingAnimationAudits?.find(entry => entry.resourceId === resource.id);
    if (!audit || !['checked', 'unavailable'].includes(audit.status)) return false;
    if (audit.status === 'unavailable') { incomplete = true; allowed.add(`${resource.id}:browser-unavailable`); }
    const diagnosticOnly = new Set(audit.diagnosticOnlyIssueIndexes ?? []);
    for (const [index] of audit.issues.entries()) {
      if (!diagnosticOnly.has(index)) return false;
      incomplete = true; allowed.add(`${resource.id}:browser-unavailable:${index}`);
    }
  }
  return incomplete && compiled.issues.every(issue => issue.severity === 'warning' && allowed.has(issue.id));
}
async function savedAuditCapabilityOnly(jobId: string, cycleId: string, strategy: string,
  fingerprint: string, scene: Scene): Promise<boolean> {
  const row = await prisma.generationCheckpoint.findUnique({ where: { jobId_step: {
    jobId, step: PREFIX + cycleId + ':' + strategy + ':candidate' } } });
  const saved = recoveryRecord(row?.state);
  if (saved.fingerprint !== fingerprint) return false;
  const compiled = recoveryRecord(saved.compiled);
  if (!Array.isArray(compiled.issues)) return false;
  try { return onlyAuditCapabilityIssues(scene, compiled as unknown as ActionCompilationResult); }
  catch { return false; }
}

export async function getTeachingAnimationResourceRepairStatus(courseId: string) {
  const job = await contentGenerationJobs.findUnique({ where: { courseId } });
  const request = job?.request as unknown as Partial<PersistedCourseGenerationRequest> | undefined;
  return { status: request?.updateTarget?.kind === 'teaching-animation' ? job!.status : 'idle',
    version: job?.version, outlineId: request?.updateTarget?.kind === 'teaching-animation' ? request.updateTarget.affectedOutlineIds[0] : undefined,
    error: request?.updateTarget?.kind === 'teaching-animation' && job?.status === 'failed' && job.error
      ? formatPersistedCourseGenerationErrorForTeacher(job.error) : undefined,
    candidateId: request?.updateTarget?.kind === 'teaching-animation' ? recoveryRecord(job?.result).candidateId : undefined };
}

/** Reuses the durable content worker and existing candidate adoption. No live
 * classroom, accepted page, speech, media or original attempt is reset. */
export async function queueTeachingAnimationResourceRepair(course: Course, command: {
  outlineId: string; requestId: string; expectedVersion: number; expectedCourseVersion: number;
}): Promise<CourseGenerationJob> {
  let job = await contentGenerationJobs.findUnique({ where: { courseId: course.id } });
  if (!job) throw new TeachingAnimationRepairError('GENERATION_JOB_NOT_FOUND', '没有找到课程生成配置。', 404);
  const prior = job.request as unknown as PersistedCourseGenerationRequest;
  const state = generationRecoveryState(prior);
  if (Object.values(state.cycles).some((cycle) => cycle.artifactId === command.outlineId
    && cycle.attempts.some((attempt) => attempt.requestId === command.requestId))) return job;
  if (job.version !== command.expectedVersion || course.version !== command.expectedCourseVersion) throw stale();
  if (prior.updateTarget?.kind === 'teaching-animation' && prior.updateTarget.affectedOutlineIds.includes(command.outlineId)) {
    const original = await readRepairBase(course.id, prior);
    if (original.course.version !== course.version) throw stale();
  }
  if (['queued', 'running', 'cancelling'].includes(job.status)) throw new TeachingAnimationRepairError('GENERATION_BUSY', '当前课程仍在生成，请等待完成。');
  if (prior.enableInteractiveWhiteboard === false || !isTeachingAnimationPolicy(prior.teachingAnimationPolicy)) throw new TeachingAnimationRepairError('ANIMATION_POLICY_UNAVAILABLE', '当前课程未启用互动白板生成或没有独立动画合同，请在课堂编辑器中处理对应资源。');
  if (!prior.generationModelString?.trim()) throw missingModel();
  if (classifyGenerationRecoveryFailure(job.error) === 'configuration') {
    // Validate the already pinned configuration before adding a logical
    // recovery receipt. Resolving a model never issues a provider request.
    await resolveModel({ modelString: prior.generationModelString });
  }
  assertCurrentPreparationSource(course, prior.preparationIdentity);
  const outline = course.content._openmaicSceneOutlines?.find((entry) => entry.id === command.outlineId);
  const classroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
  const classroom = classroomId ? await readClassroom(classroomId) : null;
  const scene = classroom?.scenes.find((entry) => (entry.outlineId ?? entry.id) === command.outlineId);
  if (!outline || !classroom || !scene || scene.content.type !== 'slide') throw new TeachingAnimationRepairError('ANIMATION_PAGE_NOT_FOUND', '未找到可修复的原始课堂页面。', 404);
  if (!teachingAnimationRepairDiagnostics(scene).length) throw new TeachingAnimationRepairError('ANIMATION_REPAIR_UNNECESSARY', '此页面没有待修复的动画诊断。');
  const saved = await loadGenerationCheckpoints(job.id);
  const source = generationRecoverySourceFingerprint(prior);
  const cycleId = fingerprintGenerationValue({ kind: 'content', source, artifactId: outline.id, stage: 'actions' });
  const attempts = state.cycles[cycleId]?.attempts ?? [];
  const spent = Math.max(attempts.filter((attempt) => ['targeted-repair', 'alternate-generation'].includes(attempt.strategy)).length,
    saved.recoveryCalls.filter((row) => recoveryRecord(row).cycleId === cycleId).length);
  const updateTarget: NonNullable<PersistedCourseGenerationRequest['updateTarget']> = {
    kind: 'teaching-animation', baseDesignRevision: course.content.designWorkspaceRevision?.revision ?? 0,
    baseClassroomId: classroom.id, baseClassroomRevision: classroom.revision ?? 0,
    baseSourceFingerprint: animationResourceSourceFingerprint(course, outline.id),
    affectedOutlineIds: [outline.id], affectedSectionIds: outline.lectureSectionId ? [outline.lectureSectionId] : [],
  };
  const posterDraft = await savedPosterDraft(job.id, cycleId,
    repairFingerprint(scene, outline as SceneOutline, { ...prior, updateTarget }), scene);
  const replayStrategy = !posterDraft && !attempts.some((attempt) => attempt.strategy === 'recompile')
    ? await savedAnimationReplay(job.id, cycleId, repairFingerprint(scene, outline as SceneOutline, { ...prior, updateTarget }), scene) : undefined;
  if (!posterDraft && !replayStrategy && state.current?.cycleId === cycleId
    && await savedAuditCapabilityOnly(job.id, cycleId, state.current.strategy,
      repairFingerprint(scene, outline as SceneOutline, { ...prior, updateTarget }), scene)) {
    throw new TeachingAnimationRepairError('ANIMATION_REPAIR_AUDIT_UNAVAILABLE', '实际播放器覆盖检查尚未完成；原稿与响应已保留，不会用新的内容调用替代审计能力。请恢复审计环境后检查原稿。');
  }
  if (spent >= 2 && !replayStrategy && !posterDraft) throw new TeachingAnimationRepairError('GENERATION_RECOVERY_BUDGET_EXHAUSTED', '该动画已用完两次局部内容调用及可用的首稿重编译；原稿、诊断与候选均已保留。');
  const generationRecovery = advanceGenerationRecovery(job, { available: true, action: 'recover',
    strategy: posterDraft ? 'resume' : replayStrategy ? 'recompile' : spent ? 'alternate-generation' : 'targeted-repair',
    category: posterDraft ? 'infrastructure' : 'invalid-output', artifactId: outline.id,
    stage: 'actions', cycleId, remainingContentCalls: Math.max(0, 2 - spent), reason: teachingAnimationRepairDiagnostics(scene).join('；') }, command.requestId);
  generationRecovery.current!.failureDetail = teachingAnimationRepairDiagnostics(scene).join('；');
  if (replayStrategy) generationRecovery.current!.replayStrategy = replayStrategy;
  const request: PersistedCourseGenerationRequest = { ...prior, generationRecovery, updateTarget };
  try {
    job = await contentGenerationJobs.replace({ where: { id: job.id, version: job.version, status: job.status },
      checkpointPolicy: { steps: [] }, data: { status: 'queued', step: 'queued', progress: 0,
        message: '等待局部修复教学动画，原课堂保持可用', request: json(request),
        startedAt: null, completedAt: null, error: null, currentCall: Prisma.JsonNull,
        executionId: null, executionOwner: null, leaseExpiresAt: null, lastHeartbeatAt: null, version: { increment: 1 } } });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'GENERATION_JOB_NOT_FOUND') throw error;
    const current = await contentGenerationJobs.findUnique({ where: { courseId: course.id } });
    if (current && Object.values(generationRecoveryState(current.request).cycles).some((cycle) => cycle.artifactId === command.outlineId
      && cycle.attempts.some((attempt) => attempt.requestId === command.requestId))) return current;
    throw stale();
  }
  return job;
}

async function readRepairBase(courseId: string, request: PersistedCourseGenerationRequest) {
  const course = await getCourse(courseId);
  if (!course || request.updateTarget?.kind !== 'teaching-animation') throw stale();
  assertCurrentPreparationSource(course, request.preparationIdentity);
  const target = request.updateTarget;
  const outlineId = target.affectedOutlineIds[0];
  const classroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
  const classroom = classroomId ? await readClassroom(classroomId) : null;
  if (!outlineId || target.affectedOutlineIds.length !== 1 || classroomId !== target.baseClassroomId
    || !classroom || (classroom.revision ?? 0) !== target.baseClassroomRevision
    || (course.content.designWorkspaceRevision?.revision ?? 0) !== target.baseDesignRevision
    || animationResourceSourceFingerprint(course, outlineId) !== target.baseSourceFingerprint) throw stale();
  const outline = course.content._openmaicSceneOutlines?.find((entry) => entry.id === outlineId);
  const scene = classroom.scenes.find((entry) => (entry.outlineId ?? entry.id) === outlineId);
  if (!outline || !scene || scene.content.type !== 'slide') throw stale();
  return { course, classroom, outline: outline as SceneOutline, scene };
}

async function guardedBase(job: CourseGenerationJob, request: PersistedCourseGenerationRequest) {
  if (!job.executionId) throw new Error('GENERATION_JOB_EXECUTION_LOST');
  return readRepairBase(job.courseId, request);
}

export async function teachingAnimationResourceRecoveryCapability(job: CourseGenerationJob): Promise<GenerationRecoveryCapability> {
  const unavailable = { available: false, remainingContentCalls: 0 };
  const request = job.request as unknown as PersistedCourseGenerationRequest;
  const current = request.generationRecovery?.current;
  if (!['failed', 'cancelled'].includes(job.status) || request.updateTarget?.kind !== 'teaching-animation' || !current) {
    return { ...unavailable, action: 'wait', reason: job.status === 'completed' ? '动画候选已生成，请预览并确认采用。' : '动画局部修复正在排队或执行。' };
  }
  let base: Awaited<ReturnType<typeof readRepairBase>>;
  try { base = await readRepairBase(job.courseId, request); }
  catch (error) {
    const code = recoveryRecord(error).code;
    return code === 'ANIMATION_REPAIR_SOURCE_CHANGED' || code === 'PREPARATION_SOURCE_CHANGED'
      ? { ...unavailable, action: 'confirm-source', category: 'source-conflict', artifactId: current.artifactId,
          stage: 'actions', reason: '动画采用的来源或原课堂已改变，请重新核对当前版本。' }
      : { ...unavailable, action: 'wait', category: 'infrastructure', artifactId: current.artifactId,
          stage: 'actions', reason: '暂时无法读取原课堂或来源状态，请稍后重新读取；原有内容已保留。' };
  }
  if (!request.generationModelString?.trim()) return { ...unavailable, action: 'configure', category: 'configuration',
    artifactId: current.artifactId, stage: 'actions', reason: missingModel().message };
  const saved = await loadGenerationCheckpoints(job.id);
  const attempts = generationRecoveryState(request).cycles[current.cycleId]?.attempts ?? [];
  const spent = Math.max(attempts.filter((attempt) => ['targeted-repair', 'alternate-generation'].includes(attempt.strategy)).length,
    saved.recoveryCalls.filter((row) => recoveryRecord(row).cycleId === current.cycleId).length);
  const category = classifyGenerationRecoveryFailure(job.error);
  if (await savedPosterDraft(job.id, current.cycleId, repairFingerprint(base.scene, base.outline, request), base.scene)) {
    return { available: true, action: 'recover', category: 'infrastructure', artifactId: current.artifactId, stage: 'actions',
      cycleId: current.cycleId, strategy: 'resume', requestState: 'complete', remainingContentCalls: Math.max(0, 2 - spent),
      reason: '复用已保存并通过检查的动画，仅恢复最终画面与候选保存；本次不调用模型。' };
  }
  const auditCapabilityOnly = await savedAuditCapabilityOnly(job.id, current.cycleId, current.strategy,
    repairFingerprint(base.scene, base.outline, request), base.scene);
  if (!attempts.some((attempt) => attempt.strategy === 'recompile')
    && await savedAnimationReplay(job.id, current.cycleId, repairFingerprint(base.scene, base.outline, request), base.scene)) {
    return { available: true, action: 'recover', category, artifactId: current.artifactId, stage: 'actions',
      cycleId: current.cycleId, strategy: 'recompile', requestState: 'complete', remainingContentCalls: Math.max(0, 2 - spent),
      reason: auditCapabilityOnly ? '请先恢复实际播放器的审计能力，再复用已保存响应重编译；本次不调用模型，原稿与未核验诊断保留。'
        : '复用已保存的完整动画首稿，用当前编译器重新检查；本次不调用模型，原页面保持可用。' };
  }
  if (auditCapabilityOnly) return { available: false, remainingContentCalls: Math.max(0, 2 - spent),
    action: 'inspect', category: 'infrastructure', artifactId: current.artifactId, stage: 'actions', cycleId: current.cycleId,
    reason: '实际播放器覆盖检查仍未完成；已保存响应与原课堂均保留，不会购买新的动画。当前周期的重编译已使用或缺少可复用响应，请恢复审计环境后检查已保存内容。' };
  return spent >= 2 ? { ...unavailable, action: 'inspect', category, artifactId: current.artifactId, stage: 'actions', cycleId: current.cycleId,
    reason: '该动画的两次有界修复已用完，原页面、首稿与诊断均已保留。' } : {
    available: true, action: category === 'configuration' ? 'configure' : 'recover', category,
    artifactId: current.artifactId, stage: 'actions', cycleId: current.cycleId, strategy: spent ? 'alternate-generation' : 'targeted-repair',
    remainingContentCalls: 2 - spent, reason: category === 'configuration' ? '请先修正动画模型服务配置，再恢复局部修复。' : '使用另一种局部方法修复动画，保留原页面、讲稿与媒体。',
  };
}

export async function recoverTeachingAnimationResource(job: CourseGenerationJob, requestId: string): Promise<CourseGenerationJob> {
  const request = job.request as unknown as PersistedCourseGenerationRequest;
  const { course } = await readRepairBase(job.courseId, request);
  return queueTeachingAnimationResourceRepair(course, { outlineId: request.updateTarget!.affectedOutlineIds[0]!, requestId,
    expectedVersion: job.version, expectedCourseVersion: course.version ?? 0 });
}

export async function runTeachingAnimationResourceRepair(job: CourseGenerationJob, signal: AbortSignal): Promise<void> {
  const request = job.request as unknown as PersistedCourseGenerationRequest;
  const current = request.generationRecovery?.current;
  if (!current || !job.executionId || !['targeted-repair', 'alternate-generation', 'recompile', 'resume'].includes(current.strategy)
    || !isTeachingAnimationPolicy(request.teachingAnimationPolicy)) throw stale();
  if (!request.generationModelString?.trim()) throw missingModel();
  const executionId = job.executionId;
  try {
    signal.throwIfAborted();
    const { course, classroom, outline, scene } = await guardedBase(job, request);
    const fingerprint = repairFingerprint(scene, outline, request);
    const prefix = PREFIX + current.cycleId + ':' + current.strategy + ':';
    const posterDraft = await savedPosterDraft(job.id, current.cycleId, fingerprint, scene);
    if (current.strategy === 'resume' && !posterDraft) throw new TeachingAnimationRepairError('ANIMATION_REPAIR_POSTER_UNAVAILABLE',
      '缺少可复用的已验证动画，不能仅恢复最终画面；原课堂与动画响应均已保留。');
    if (current.strategy === 'recompile' && !contentStrategies.includes(current.replayStrategy!)) {
      throw new TeachingAnimationRepairError('ANIMATION_REPAIR_REPLAY_UNAVAILABLE', '缺少已授权的完整动画首稿，不能重新请求模型。');
    }
    const rawPrefix = current.strategy === 'recompile' ? PREFIX + current.cycleId + ':' + current.replayStrategy + ':' : prefix;
    const callFor = (phase: string) => async (system: string, prompt: string): Promise<string> => {
      const step = rawPrefix + phase;
      const row = await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step } } });
      const saved = recoveryRecord(row?.state);
      if (row && saved.fingerprint !== fingerprint) throw stale();
      if (saved.complete === true && typeof saved.text === 'string'
        && (current.strategy !== 'recompile' || saved.status === 'response' && saved.text.trim())) return saved.text;
      if (current.strategy === 'recompile') throw new TeachingAnimationRepairError('ANIMATION_REPAIR_REPLAY_UNAVAILABLE', '动画首稿未完整返回或已不可复用；原请求保留，本次不会调用模型。');
      if (row) throw new TeachingAnimationRepairError('LLM_RETRY_BUDGET_EXHAUSTED', '该动画修复请求已发出但结果未知，原请求保留，不能重复发送。');
    const resolved = await resolveModel({ modelString: request.generationModelString });
    const thinking = resolveServerThinkingConfig(resolved.providerId, 'scene-actions')
      ?? resolveServerThinkingConfig(resolved.providerId, 'scene-content') ?? resolved.thinkingConfig;
      // Resolve the original JSON contract before appending saved repair data.
      // Both budget candidates include the exact same immutable draft and
      // instructions; compression cannot reduce this explicit recovery's room.
      const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
      const systemSuffix = '\nLOCAL_SAVED_ANIMATION_REPAIR: Repair only this independent resource. Preserve the immutable slide, narration, all correct facts, conditions, real relationships, source quotations, semantic node IDs, teaching beats and their timing boundaries. Preserve resource order and identity. Existing animations are saved drafts, never source authority. Do not return an empty substitute for an existing teaching animation. The local repair validator requires exact per-node readable text, tag names, data-node IDs, descendant teaching-text ownership and semantic hierarchy, every sourceBasis entry, and every beat ID, order, goal, explanation, speech anchor, end anchor and exit. Do not clarify, expand, paraphrase, reparent or move teaching text into another semantic node even when the wording remains true. For layout-only defects preserve the original HTML semantic tree and change only CSS or geometry. Retain every existing vector relationship and complete teaching object; geometry fixes must not remove or replace a path or arrow with an unrelated shape.';
      const promptSuffix = '\nSAVED_ANIMATION_REPAIR_DATA\n' + JSON.stringify({ method: current.strategy,
        existingAnimations: scene.teachingAnimations, diagnostics: teachingAnimationRepairDiagnostics(scene) });
      const budget = createCourseOutputBudget({ resource: 'teaching-animation', modelOutputWindow: resolved.modelInfo?.outputWindow, thinking });
      const call = withCourseGenerationAiCallContext(createCourseGenerationAiCall({ model: resolved.model,
        modelContextWindow: resolved.modelInfo?.contextWindow, vision: false, source: 'scene-actions', signal,
        thinking, outputBudget: (actualSystem, actualPrompt) => Math.max(budget(actualSystem, actualPrompt),
          budget(reference.system + systemSuffix, reference.prompt + promptSuffix),
          ...(reference.additionalReferences ?? []).map(previous => budget(previous.system + systemSuffix, previous.prompt + promptSuffix))),
        timeoutMs: resolveLlmRequestTimeoutMs('long-generation'), executionBudget: resolveCourseExecutionBudgetOptions(),
        maxRetries: 0, streamResponse: true, responseFormat: 'json', requireResponsePersistence: true,
      }), { pageId: outline.id, purpose: 'teaching-animation-resource-' + phase, requestFingerprint: fingerprint,
        onAttemptStarting: async () => { signal.throwIfAborted(); await guardedBase(job, request);
          await saveGenerationCheckpoint(job.id, step, { fingerprint, status: 'started', complete: false }, { executionId }); },
        onResponse: async ({ text, complete }) => { await saveGenerationCheckpoint(job.id, step,
          { fingerprint, status: 'response', text, complete }, { executionId }); },
      });
      const text = await call(system + systemSuffix, prompt + promptSuffix);
      await saveGenerationCheckpoint(job.id, step, { fingerprint, status: 'response', text, complete: true }, { executionId });
      return text;
    };
    const references = selectGenerationReferenceSources(request.referenceMaterials ?? [], { queries: [outline.title, outline.description, ...outline.keyPoints] }).blocks;
    const source = [request.teachingSourceContext, formatCourseEvidenceContext(course.content.courseEvidence, { deduplicateItems: true }),
      JSON.stringify(references)].filter(Boolean).join('\n\n');
    const savedSegments = (scene.actions ?? []).flatMap((action) => action.type === 'speech'
      ? [{ id: action.id, pageId: outline.id, text: action.text, semanticIds: [] }] : []);
    const narration = { pageId: outline.id, segments: savedSegments.filter((segment) => segment.text.trim()) };
    if (!narration.segments.length) throw new TeachingAnimationRepairError('ANIMATION_NARRATION_MISSING', '原页面没有可绑定的完整讲稿，不能局部修复动画。');
    const authoringOutline = repairOutlineForScene(outline, scene);
    const compiled = posterDraft ?? await generateManuscriptVisualActions({ outline: authoringOutline,
      content: scene.teachingSurface === 'animation' ? { elements: [] } : scene.content.type === 'slide' ? scene.content.canvas : neverSlide(),
      narration, teachingSourceContext: source, teachingAnimationPolicy: request.teachingAnimationPolicy,
      spotlightScopeVersion: request.spotlightScopeVersion,
      ...(request.generationPolicyVersion && usesTeacherExplanationGuidancePolicy(request.generationPolicyVersion)
        ? { teacherExplanationGuidance: true } : {}),
      teachingAnimationAuthoringVersion: request.teachingAnimationAuthoringVersion,
      aiCall: callFor('authoring'), skipLocalRepair: true,
      onFirstDraft: async (draft) => { await saveGenerationCheckpoint(job.id, prefix + 'draft', { fingerprint, draft }, { executionId }); },
      auditAnimation: (resource) => auditTeachingAnimationInBrowser(resource, { signal }),
    });
    // The author does not need silent transition records. Playback still
    // verifies the exact unchanged saved action list, including historical
    // whitespace-only records; retain that identity without rewriting speech.
    for (const resource of compiled.teachingAnimations ?? []) resource.manuscriptFingerprint = animationManuscriptFingerprint(savedSegments);
    await saveGenerationCheckpoint(job.id, prefix + 'candidate', { fingerprint, compiled }, { executionId });
    validateAnimationResourceRepair(scene, compiled);
    signal.throwIfAborted();
    await guardedBase(job, request);
    const candidateClassroomId = 'animation-repair-' + fingerprintGenerationValue({ job: job.id, cycle: current.cycleId, strategy: current.strategy }).slice(0, 32);
    const candidateScene: Scene = { ...scene, teachingAnimations: compiled.teachingAnimations,
      teachingAnimationDiagnostics: [], teachingAnimationAudits: compiled.teachingAnimationAudits,
      teachingAnimationGeneration: compiled.teachingAnimationGeneration };
    if (scene.teachingSurface === 'animation') {
      const resources = planTeachingAnimations({ actions: scene.actions,
        teachingSurface: 'animation', teachingAnimations: compiled.teachingAnimations }).resources.map(({ resource }) => resource);
      if (resources.length !== compiled.teachingAnimations?.length) throw new TeachingAnimationRepairError('ANIMATION_REPAIR_NOT_EXECUTABLE',
        '修复后的动画与原讲稿不能完整衔接；原课堂、首稿与诊断均已保留。');
      await saveGenerationCheckpoint(job.id, prefix + 'poster', { fingerprint, status: 'pending' }, { executionId });
      const poster = await createTeachingAnimationPosterSlide({ outline: authoringOutline, resources,
        resourceClassroomId: candidateClassroomId, signal });
      signal.throwIfAborted(); await guardedBase(job, request);
      candidateScene.teachingAnimations = resources;
      const content = scene.content.type === 'slide' ? scene.content : neverSlide();
      candidateScene.content = { ...content, canvas: { ...content.canvas, elements: poster.elements, background: poster.background } };
      await saveGenerationCheckpoint(job.id, prefix + 'poster', { fingerprint, status: 'complete' }, { executionId });
    }
    await persistClassroom({ id: candidateClassroomId, stage: classroom.stage,
      scenes: classroom.scenes.map((entry) => entry.id === scene.id ? candidateScene : entry), assetGeneration: classroom.assetGeneration });
    const candidateId = candidateClassroomId;
    await updateCourse(job.courseId, (latest) => {
      assertCurrentPreparationSource(latest, request.preparationIdentity);
      const target = request.updateTarget!;
      if ((latest.aiLearningClassroomId || latest.content._openmaicClassroomId) !== target.baseClassroomId
        || (latest.content.designWorkspaceRevision?.revision ?? 0) !== target.baseDesignRevision
        || animationResourceSourceFingerprint(latest, outline.id) !== target.baseSourceFingerprint) throw stale();
      const revision = latest.content.designWorkspaceRevision ?? { schemaVersion: 1 as const, revision: 0,
        updatedAt: new Date().toISOString(), sections: {}, pendingUpdates: [] };
      return { ...latest, content: { ...latest.content, designWorkspaceRevision: { ...revision,
        candidateUpdates: [...(revision.candidateUpdates ?? []).filter((item) => item.id !== candidateId),
          { id: candidateId, target: 'classroom' as const, classroomId: candidateClassroomId,
            baseClassroomId: target.baseClassroomId, baseClassroomRevision: target.baseClassroomRevision,
            baseSourceFingerprint: target.baseSourceFingerprint, baseRevision: target.baseDesignRevision,
            affectedOutlineIds: target.affectedOutlineIds, affectedSectionIds: target.affectedSectionIds,
            generatedAt: new Date().toISOString() }] } } };
    });
    await contentGenerationJobs.update({ where: { id: job.id, status: 'running', executionId }, data: {
      status: 'completed', step: 'candidate_ready', progress: 100, message: '动画局部修复候选已就绪，请预览并确认采用。',
      result: json({ id: candidateClassroomId, candidateId, updateTarget: request.updateTarget }),
      completedAt: new Date(), lastHeartbeatAt: new Date(), leaseExpiresAt: null, executionId: null, executionOwner: null,
      version: { increment: 1 } } });
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    Object.assign(failure, { artifactId: current.artifactId, stage: 'actions' });
    throw failure;
  }
}

function preservesOriginalAnimationResources(scene: Scene, resources: NonNullable<ActionCompilationResult['teachingAnimations']>): boolean {
  return !(scene.teachingAnimations ?? []).some((resource) => !resources.some((next) => resource.id === next.id
      && (resource.version !== 1 || resource.layers.every((layer) => layer.kind !== 'vector'
        || next.layers.some((candidate) => candidate.id === layer.id && candidate.kind === 'vector' && candidate.svg === layer.svg)))
      && fingerprintGenerationValue(resource.exit) === fingerprintGenerationValue(next.exit)
      && resource.beats.every((beat) => next.beats.some((candidate) => beat.id === candidate.id
        && beat.speechId === candidate.speechId && fingerprintGenerationValue(beat.speechAnchor) === fingerprintGenerationValue(candidate.speechAnchor)
        && fingerprintGenerationValue(beat.endSpeechAnchor ?? null) === fingerprintGenerationValue(candidate.endSpeechAnchor ?? null)))
      && preservesTeachingAnimationFacts(resource, next)));
}

/** Accept only an executable, actually measured improvement that retains the
 * original facts, conditions, relationships, beats and immutable speech. */
export function validateAnimationResourceRepair(scene: Scene, compiled: ActionCompilationResult): void {
  const resources = compiled.teachingAnimations ?? [];
  const audits = compiled.teachingAnimationAudits ?? [];
  if (compiled.issues.length || !resources.length || resources.some(resource => !audits.some(audit =>
    audit.resourceId === resource.id && audit.status === 'checked' && audit.issues.length === 0))
    || !preservesOriginalAnimationResources(scene, resources)) {
    throw new TeachingAnimationRepairError('ANIMATION_REPAIR_NOT_IMPROVED', '动画候选尚未保留全部教学内容并通过实际播放器检查；原页面、首稿和诊断均已保留。');
  }
}


/** An initial click authorizes at most one distinct alternate construction.
 * Started/unknown requests stay saved; configuration/source faults wait for a
 * changed condition. The ordinary main-course planner never resets this job. */
export async function continueTeachingAnimationResourceRecovery(courseId: string): Promise<CourseGenerationJob | null> {
  const job = await contentGenerationJobs.findUnique({ where: { courseId } });
  const request = job?.request as unknown as PersistedCourseGenerationRequest | undefined;
  const current = request?.generationRecovery?.current;
  if (!job || job.status !== 'failed' || request?.updateTarget?.kind !== 'teaching-animation'
    || !current || ['configuration', 'source-conflict', 'infrastructure'].includes(classifyGenerationRecoveryFailure(job.error))) return null;
  const saved = await loadGenerationCheckpoints(job.id);
  const spent = saved.recoveryCalls.filter((row) => recoveryRecord(row).cycleId === current.cycleId).length;
  // Capability-only failures cannot improve through authoring. Keep the
  // one explicit zero-provider replay for after the environment is repaired.
  try {
    const base = await readRepairBase(courseId, request);
    if (await savedAuditCapabilityOnly(job.id, current.cycleId, current.strategy,
      repairFingerprint(base.scene, base.outline, request), base.scene)) return null;
  } catch { return null; }
  const capability = await teachingAnimationResourceRecoveryCapability(job);
  if (!capability.available || capability.strategy !== 'recompile'
    && !(capability.strategy === 'alternate-generation' && spent === 1 && current.strategy !== 'alternate-generation')) return null;
  const course = await getCourse(courseId);
  if (!course || animationResourceSourceFingerprint(course, current.artifactId) !== request.updateTarget.baseSourceFingerprint) return null;
  const classroom = await readClassroom(request.updateTarget.baseClassroomId);
  if (!classroom || (classroom.revision ?? 0) !== request.updateTarget.baseClassroomRevision) return null;
  return queueTeachingAnimationResourceRepair(course, { outlineId: current.artifactId,
    requestId: 'animation-auto-' + current.cycleId + '-' + capability.strategy, expectedVersion: job.version, expectedCourseVersion: course.version ?? 0 });
}
