import { prisma } from '@/lib/db/client';
import { INTERACTIVE_GENERATION_POLICY_V3 } from '@openmaic/generation';
import { getCourse } from '@/lib/session/server-store';
import type { Course, AdaptiveBranchOutline } from '@/lib/session/types';
import type { GenerateClassroomOptions, GenerateClassroomResult } from '@/lib/openmaic/server/classroom-generation';
import type { ServerClassroomSplitResult } from '@/lib/openmaic-bridge/server-classroom-split';
import { readClassroom } from '@/lib/openmaic/server/classroom-storage';
import { currentGenerationExecution, lockGenerationExecution } from './execution-context';
import { runMutationTransaction } from '@/lib/db/transaction-retry';
import type { Prisma } from '@prisma/client';
import { contentGenerationJobs } from './job-storage';
import { fingerprintGenerationValue, fingerprintSceneOutline } from './page-checkpoints';
import { adaptiveBranchGenerationSignature } from '@/lib/teacher/adaptive-resource-generation';
import { buildAdaptiveBranchTeachingContext } from './adaptive-teaching-context';
import { resolveCourseGenerationMode } from '@/lib/openmaic/generation/outline-prompt-plan';
import { recoveryRecord } from './recovery-policy';
import { resolveCourseGenerationPolicyPins, type CourseGenerationPolicyPins } from '@/lib/openmaic/generation/course-generation-policy';

export const ADAPTIVE_RESOURCE_CHECKPOINT_PREFIX = 'adaptive-resource:v1:';
const strict = (code: string, message: string) => Object.assign(new Error(message), { code, isRetryable: false });
const unknown = () => strict('ADAPTIVE_RESOURCE_RESULT_UNKNOWN', '个性化资源的请求结果未知，已保存阶段和媒体均保留；请核对供应商记录或重新确认来源，不能重复购买同一阶段。');
export function adaptiveResourceSourceFingerprint(course: Course, branch: AdaptiveBranchOutline) {
  return fingerprintGenerationValue({ branch: adaptiveBranchGenerationSignature(branch),
    teachingContext: buildAdaptiveBranchTeachingContext(course, branch, course.content.adaptiveLearningPlan!),
    courseName: course.name, evidence: course.content.courseEvidence, preparationSource: course.content.preparationSource,
    resourcePackage: course.content.resourcePackage });
}
/** Every production caller (main generation as well as resource repair) uses
 * the owning execution. Request IDs and process restarts never create fresh
 * authoring slots. Embedded/offline callers retain the original interface. */
export async function durableAdaptiveResource(course: Course, branch: AdaptiveBranchOutline) {
  const execution = currentGenerationExecution();
  if (!execution) return null;
  const sourceFingerprint = adaptiveResourceSourceFingerprint(course, branch);
  const prefix = ADAPTIVE_RESOURCE_CHECKPOINT_PREFIX + fingerprintGenerationValue({ branchId: branch.id, sourceFingerprint }) + ':';
  const content = await contentGenerationJobs.findUnique({ where: { courseId: course.id } });
  // A resource-repair request is a new execution, not a fresh purchase budget.
  // Main generation and later repairs share the original content job's stage
  // ledger; the currently running job still owns every checkpoint mutation.
  const ledgerJobId = content?.id ?? execution.jobId;
  const rows = await prisma.generationCheckpoint.findMany({ where: { jobId: ledgerJobId, step: { startsWith: prefix } } });
  const state = new Map(rows.map(row => [row.step.slice(prefix.length), recoveryRecord(row.state)]));
  const assertCurrent = async () => {
    const [row, latest] = await Promise.all([
      prisma.generationJob.findUnique({ where: { id: execution.jobId }, select: { status: true, trace: true } }),
      getCourse(course.id),
    ]);
    if (row?.status !== 'RUNNING' || recoveryRecord(recoveryRecord(row.trace).state).executionId !== execution.executionId) {
      throw strict('GENERATION_JOB_EXECUTION_LOST', '个性化资源执行身份已失效。');
    }
    const currentBranch = latest?.content.adaptiveLearningPlan?.branches.find(candidate => candidate.id === branch.id);
    if (!latest || !currentBranch || currentBranch.enabled === false || currentBranch.status !== 'teacher-confirmed'
      || adaptiveResourceSourceFingerprint(latest, currentBranch) !== sourceFingerprint) {
      throw strict('ADAPTIVE_RESOURCE_SOURCE_CHANGED', '个性化资源的确认来源已变化。');
    }
  };
  const save = async (key: string, value: unknown) => {
    await assertCurrent();
    const step = prefix + key, saved = JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
    await runMutationTransaction(async tx => {
      await lockGenerationExecution(tx, course.id, execution);
      await tx.generationCheckpoint.upsert({ where: { jobId_step: { jobId: ledgerJobId, step } },
        create: { jobId: ledgerJobId, step, state: saved }, update: { state: saved } });
    });
    state.set(key, recoveryRecord(value));
  };
  const pinned = state.get('configuration');
  const current = await prisma.generationJob.findUnique({ where: { id: execution.jobId }, select: { request: true } });
  const model = pinned?.generationModelString ?? recoveryRecord(current?.request).generationModelString
    ?? recoveryRecord(content?.request).generationModelString;
  if (typeof model !== 'string' || !model.trim()) throw strict('ADAPTIVE_RESOURCE_CONFIGURATION_REQUIRED', '个性化资源缺少已锁定的课程模型，请先确认生成配置。');
  // Freeze the original course's effective mode with a new branch request.
  // A paid historical configuration without this field retains its original
  // input shape; never retrofit the current default into its fingerprints.
  const savedMode = pinned?.generationMode;
  const parentRequest = recoveryRecord(content?.request);
  const generationMode = pinned
    ? savedMode === 'deep-interaction' || savedMode === 'standard' ? savedMode : undefined
    : resolveCourseGenerationMode(parentRequest);
  const newExploration = generationMode === 'deep-interaction'
    && parentRequest.interactiveGenerationPolicy === INTERACTIVE_GENERATION_POLICY_V3;
  const requestPins = pinned ?? (newExploration ? { interactiveGenerationPolicy: INTERACTIVE_GENERATION_POLICY_V3 } : undefined);
  const policyPins = resolveCourseGenerationPolicyPins(requestPins as CourseGenerationPolicyPins | undefined,
    pinned ? 'saved-job' : 'new-request');
  if (!pinned) await save('configuration', { generationModelString: model, sourceFingerprint, ...policyPins, generationMode });
  const key = (...parts: unknown[]) => fingerprintGenerationValue(parts);
  const matches = (saved: Record<string, unknown> | undefined, outline: { id: string }, modelFingerprint: string, inputFingerprint?: string) =>
    saved && saved.pageKey === outline.id && saved.modelFingerprint === modelFingerprint && saved.inputFingerprint === inputFingerprint;
  const options: GenerateClassroomOptions = {
    onAuthoringResponse: async response => save('raw:' + key(response.source, response.system, response.prompt), response),
    onOutlinesPrepared: outlines => save('outlines', { outlines }),
    ...(Array.isArray(state.get('outlines')?.outlines) ? { preparedOutlines: state.get('outlines')!.outlines as GenerateClassroomOptions['preparedOutlines'] } : {}),
    loadAuxiliaryAuthoringState: identity => {
      const saved = state.get('aux:' + identity.key);
      return saved ? saved as unknown as Awaited<ReturnType<NonNullable<GenerateClassroomOptions['loadAuxiliaryAuthoringState']>>> : null;
    },
    onAuxiliaryAuthoringAttempt: async attempt => {
      const previous = state.get('aux:' + attempt.key);
      if (attempt.attemptsStarted > 2 || previous && previous.executionId !== execution.executionId && !previous.complete) throw unknown();
      await save('aux:' + attempt.key, { ...attempt, executionId: execution.executionId });
    },
    onAuxiliaryAuthoringResponse: async response => save('aux:' + response.key, { ...response,
      rawResponse: response.text, attemptsStarted: state.get('aux:' + response.key)?.attemptsStarted ?? 1, executionId: execution.executionId }),
    loadStageAuthoringResponse: (outline, stage, modelFingerprint, inputFingerprint) => {
      const saved = state.get('response:' + key(outline.id, stage, inputFingerprint));
      if (saved && saved.modelFingerprint !== modelFingerprint) throw strict('ADAPTIVE_RESOURCE_CONFIGURATION_REQUIRED', '模型执行配置与已保存阶段不同，请核对原配置，不能重置已使用的请求。');
      return matches(saved, outline, modelFingerprint, inputFingerprint) && saved!.outlineFingerprint === fingerprintSceneOutline(outline)
        && typeof saved!.text === 'string' ? { text: saved!.text, complete: saved!.complete === true } : null;
    },
    onStageAuthoringResponse: async response => {
      const attempt = [...state.entries()].reverse().find(([id, saved]) => id.startsWith('attempt:')
        && saved.pageKey === response.outline.id && saved.stage === response.stage
        && saved.executionId === execution.executionId && saved.status === 'started');
      await save('response:' + key(response.outline.id, response.stage, response.inputFingerprint), {
        ...response, pageKey: response.outline.id, outlineFingerprint: fingerprintSceneOutline(response.outline),
        attemptInputFingerprint: attempt?.[1].inputFingerprint,
      });
    },
    onStageAuthoringValidated: response => save('validated:' + key(response.outline.id, response.stage, response.inputFingerprint), response),
    loadSceneStageAttemptCount: (outline, stage, modelFingerprint, inputFingerprint) => {
      const saved = state.get('attempt:' + key(outline.id, stage, inputFingerprint));
      return matches(saved, outline, modelFingerprint, inputFingerprint) ? Number(saved!.attemptsStarted ?? 0) : 0;
    },
    onSceneStageAttempt: async (outline, stage, attemptsStarted, modelFingerprint, inputFingerprint, requestIdentity) => {
      const attemptKey = 'attempt:' + key(outline.id, stage, inputFingerprint), previous = state.get(attemptKey);
      const family = [...state.entries()].filter(([id, saved]) => id.startsWith('attempt:') && saved.pageKey === outline.id && saved.stage === stage);
      // No new request identity is allowed to turn an unknown stage into an
      // unbounded branch rewrite. Complete raw drafts recompile before here.
      if (family.some(([, value]) => value.modelFingerprint !== modelFingerprint)) throw strict('ADAPTIVE_RESOURCE_CONFIGURATION_REQUIRED', '模型执行配置已变化，已保存阶段和请求次数均保留，请确认原生成配置。');
      const hasCompleteRaw = (attempt: Record<string, unknown>) => [...state.entries()].some(([id, raw]) => id.startsWith('response:')
        && raw.pageKey === outline.id && raw.stage === stage && raw.modelFingerprint === attempt.modelFingerprint
        && raw.attemptInputFingerprint === attempt.inputFingerprint && raw.complete === true);
      if (family.some(([, value]) => !hasCompleteRaw(value)
        && (value.executionId !== execution.executionId || value.inputFingerprint !== inputFingerprint))
        || attemptsStarted > 2 || family.reduce((sum, [, value]) => sum + Number(value.attemptsStarted ?? 0), 0)
        - Number(previous?.attemptsStarted ?? 0) + attemptsStarted > 2
        || previous && (previous.executionId !== execution.executionId || attemptsStarted <= Number(previous.attemptsStarted))) throw unknown();
      await save(attemptKey, { pageKey: outline.id, stage, attemptsStarted, modelFingerprint, inputFingerprint,
        requestIdentity, executionId: execution.executionId, status: 'started' });
    },
    onSceneStageAttemptSettled: (outline, stage, attemptsStarted, outcome, modelFingerprint, inputFingerprint) => {
      const attemptKey = 'attempt:' + key(outline.id, stage, inputFingerprint);
      return save(attemptKey, { ...state.get(attemptKey), pageKey: outline.id, stage, attemptsStarted,
        modelFingerprint, inputFingerprint, executionId: execution.executionId, status: outcome });
    },
    loadSceneStageCheckpoint: (outline, stage, modelFingerprint, inputFingerprint) => {
      const saved = state.get('stage:' + key(outline.id, stage));
      return matches(saved, outline, modelFingerprint, inputFingerprint) && saved!.outlineFingerprint === fingerprintSceneOutline(outline) ? saved!.payload : null;
    },
    onSceneStageCompleted: (outline, stage, payload, modelFingerprint, inputFingerprint) => save('stage:' + key(outline.id, stage), {
      pageKey: outline.id, stage, payload, modelFingerprint, inputFingerprint, outlineFingerprint: fingerprintSceneOutline(outline),
    }),
    loadSceneCheckpoint: (outline, _index, stageId, modelFingerprint, inputFingerprint) => {
      const saved = state.get('page:' + outline.id);
      return matches(saved, outline, modelFingerprint, inputFingerprint) && saved!.outlineFingerprint === fingerprintSceneOutline(outline)
        ? { ...(saved!.scene as GenerateClassroomResult['scenes'][number]), stageId } : null;
    },
    onSceneCompleted: (outline, scene, _index, modelFingerprint, inputFingerprint) => save('page:' + outline.id, {
      pageKey: outline.id, scene, modelFingerprint, inputFingerprint, outlineFingerprint: fingerprintSceneOutline(outline),
    }),
    hasSceneContentCheckpoint: (outline, modelFingerprint) => {
      const saved = state.get('stage:' + key(outline.id, 'content'));
      return Boolean(saved?.outlineFingerprint === fingerprintSceneOutline(outline) && saved?.modelFingerprint === modelFingerprint);
    },
    loadNativeRenderRepairCheckpoint: sectionId => state.get('native:' + sectionId) ?? null,
    onNativeRenderRepairCheckpoint: checkpoint => save('native:' + checkpoint.sectionId, checkpoint),
    loadSectionCapacityCheckpoint: (sectionId, source, input, model) => {
      const saved = state.get('capacity:' + sectionId);
      return saved?.sourceFingerprint === source && saved?.inputFingerprint === input && saved?.modelFingerprint === model
        ? saved as unknown as Awaited<ReturnType<NonNullable<GenerateClassroomOptions['loadSectionCapacityCheckpoint']>>> : null;
    },
    onSectionCapacityCheckpoint: checkpoint => save('capacity:' + checkpoint.sectionId, checkpoint),
    loadSourceContentCheckpoint: (sectionId, source, input, model) => {
      const saved = state.get('source:' + sectionId);
      return saved?.sourceFingerprint === source && saved?.inputFingerprint === input && saved?.modelFingerprint === model
        ? saved as unknown as Awaited<ReturnType<NonNullable<GenerateClassroomOptions['loadSourceContentCheckpoint']>>> : null;
    },
    onSourceContentCheckpoint: checkpoint => save('source:' + checkpoint.sectionId, checkpoint),
    loadTeachingSectionCheckpoint: (sectionId, input, model) => {
      const saved = state.get('teaching:' + sectionId);
      return saved?.input === input && saved?.model === model ? saved.briefs as Array<[string, unknown]> : null;
    },
    onTeachingSectionCompleted: (sectionId, input, model, briefs) => save('teaching:' + sectionId, { input, model, briefs }),
  };
  return { options, generationModelString: model, policyPins, generationMode, sourceFingerprint, assertCurrent,
    loadGenerated: async () => state.get('generated')?.value as GenerateClassroomResult | undefined,
    saveGenerated: (value: GenerateClassroomResult) => save('generated', { value }),
    loadSplit: async () => {
      const saved = state.get('split')?.value as ServerClassroomSplitResult | undefined;
      if (!saved) return;
      const student = await readClassroom(saved.studentClassroomId);
      const teacher = saved.teacherClassroomId ? await readClassroom(saved.teacherClassroomId) : null;
      if (!student || saved.teacherClassroomId && !teacher) throw strict('ADAPTIVE_RESOURCE_PERSISTENCE_FAILED', '已保存分支课堂文件缺失，不能重新购买已完成内容。');
      return { ...saved, studentScenes: student.scenes, teacherScenes: teacher?.scenes ?? saved.teacherScenes };
    },
    saveSplit: (value: ServerClassroomSplitResult) => save('split', { value }),
  };
}
