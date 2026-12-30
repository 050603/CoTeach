import type { CourseGenerationJob } from './job-storage';
import type { loadGenerationCheckpoints } from './checkpoint-storage';
import { fingerprintGenerationValue, fingerprintSceneOutline, type SceneGenerationCheckpointStage } from './page-checkpoints';
import { fingerprintStageAuthoringInput, indexStageAuthoringAcceptances } from './authoring-checkpoints';
import { INVALID_SPOKEN_SECTION_STRUCTURE, spokenSectionPagesIssue } from '@/lib/course-design/spoken-section-response';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
import { PROVIDER_ADMISSION_STAGE, PROVIDER_ADMISSION_TIMEOUT, PROVIDER_ADMISSION_TIMEOUT_MESSAGE } from './provider-admission-wait';

export type RecoveryStrategy = 'recompile' | 'targeted-repair' | 'alternate-generation' | 'resume';
export type GenerationFailureCategory = 'configuration' | 'source-conflict' | 'diagram' | 'capacity'
  | 'invalid-output' | 'interactive' | 'infrastructure' | 'unknown-result' | 'finalization';
export type GenerationRecoveryAttempt = {
  requestId: string; strategy: RecoveryStrategy; originalJobVersion: number; at: string; automatic?: boolean;
};
export type GenerationRecoveryCycle = {
  artifactId: string; stage: string; category: GenerationFailureCategory;
  attempts: GenerationRecoveryAttempt[];
};
export type GenerationRecoveryState = {
  schemaVersion: 1;
  sourceFingerprint?: string;
  cycles: Record<string, GenerationRecoveryCycle>;
  current?: {
    cycleId: string; requestId: string; strategy: RecoveryStrategy; artifactId: string; stage: string;
    originalJobVersion: number; failureDetail: string; automatic: boolean;
    trigger?: 'invalid-spoken-section-structure';
    /** Animation-only deterministic replay reads this already paid strategy. */
    replayStrategy?: 'targeted-repair' | 'alternate-generation';
  };
};
export type GenerationRecoveryCapability = {
  available: boolean; action: 'recover' | 'configure' | 'confirm-source' | 'inspect' | 'wait';
  reason: string; strategy?: RecoveryStrategy; category?: GenerationFailureCategory;
  artifactId?: string; stage?: string; cycleId?: string; remainingContentCalls: number;
  interruptedPages?: Array<{ artifactId: string; stage: string; cycleId: string; remainingContentCalls: number }>;
  requestState?: 'complete' | 'incomplete' | 'unknown' | 'not-started';
};
export type SavedGenerationCheckpoints = Awaited<ReturnType<typeof loadGenerationCheckpoints>>;

export function recoveryRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function generationRecoveryState(request: unknown): GenerationRecoveryState {
  const state = recoveryRecord(recoveryRecord(request).generationRecovery);
  return state.schemaVersion === 1 && state.cycles && typeof state.cycles === 'object' && !Array.isArray(state.cycles)
    ? state as GenerationRecoveryState : { schemaVersion: 1, cycles: {} };
}

function structuredFailure(error: string | null): Record<string, unknown> {
  const prefix = 'OPENPBL_COURSE_GENERATION_FAILURE_V1:';
  if (error?.startsWith(prefix)) {
    try { return recoveryRecord(JSON.parse(error.slice(prefix.length))); }
    catch { /* Legacy text follows below. */ }
  }
  return {};
}

function failureDetail(error: string | null): string {
  const parsed = structuredFailure(error);
  return Object.keys(parsed).length ? `${parsed.code ?? ''} ${parsed.message ?? ''}`.trim() : error ?? '';
}

const DATABASE_FAILURE_CODE = /^P(?:1001|1002|1017|2024|2028|2034)$/u;

function failureCategoryFromCode(code: unknown): GenerationFailureCategory | undefined {
  if (typeof code !== 'string') return;
  if (code === PROVIDER_ADMISSION_TIMEOUT || DATABASE_FAILURE_CODE.test(code)) return 'infrastructure';
  if (code === 'COURSE_REQUIRED_RESOURCES_INCOMPLETE') return 'finalization';
  if (/^(?:PREPARATION_SOURCE_CHANGED|SOURCE_CHANGED|GENERATION_JOB_EXECUTION_LOST|ANIMATION_REPAIR_SOURCE_CHANGED|TEST_LESSON_PLANNING_CONFLICT|TEST_LESSON_REUSE_IDENTITY_CHANGED)$/u.test(code)) return 'source-conflict';
  if (/^(?:IMAGE_PROVIDER_NOT_CONFIGURED|VIDEO_PROVIDER_NOT_CONFIGURED|INVALID_API_KEY|INSUFFICIENT_BALANCE|UNAUTHORIZED|FORBIDDEN)$/u.test(code)) return 'configuration';
  if (/^diagram-(?:allocation|geometry)$/u.test(code)) return 'capacity';
  if (/^diagram-(?:topology|node-identity|edge-endpoint|edge-identity|group-membership|contract)$/u.test(code)) return 'diagram';
  if (code === 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID') return 'interactive';
  if (code === INVALID_SPOKEN_SECTION_STRUCTURE) return 'invalid-output';
  if (/^(?:LLM_STREAM_(?:INCOMPLETE|TRUNCATED)|INVALID_GENERATED_CONTENT|INVALID_CONTENT)$/u.test(code)) return 'invalid-output';
  if (/^(?:LLM_STREAM_NO_RESPONSE|LLM_RETRY_BUDGET_EXHAUSTED|GENERATION_RECOVERY_BUDGET_EXHAUSTED|REVIEW_AUTHORING_RESULT_UNKNOWN)$/u.test(code)) return 'unknown-result';
  if (/^(?:UND_ERR_HEADERS_TIMEOUT|SERVICE_BUSY|SERVICE_UNAVAILABLE|COURSE_GENERATION_PROMPT_UNAVAILABLE|LLM_(?:STREAM_IDLE_TIMEOUT|REQUEST_TIMEOUT|EXECUTION_BUDGET_EXCEEDED)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|P1001|P1002|P2024)$/u.test(code)) return 'infrastructure';
}

export function failureIsProviderAdmissionTimeout(error: string | null, code = structuredFailure(error).code): boolean {
  return code === PROVIDER_ADMISSION_TIMEOUT || error === PROVIDER_ADMISSION_TIMEOUT_MESSAGE;
}

export function classifyGenerationRecoveryFailure(error: string | null, code?: unknown): GenerationFailureCategory {
  const persisted = structuredFailure(error);
  // Structured identity owns strategy selection. A teacher-facing wrapper may
  // mention another resource or symptom and must not redirect source repair.
  const category = failureCategoryFromCode(code) ?? failureCategoryFromCode(persisted.code);
  if (category) return category;
  if ([401, 402, 403].includes(Number(persisted.status))) return 'configuration';
  const detail = failureDetail(error);
  if (/PREPARATION_SOURCE_CHANGED|SOURCE_CHANGED|身份.*变化|来源.*(?:变化|不一致|更新)|教材版本.*变化|GENERATION_JOB_EXECUTION_LOST/u.test(detail)) return 'source-conflict';
  if (/余额不足|Insufficient Balance|\b(?:401|402|403)\b|API.?key|invalid credential|IMAGE_PROVIDER_NOT_CONFIGURED|VIDEO_PROVIDER_NOT_CONFIGURED|配置或访问权限异常/iu.test(detail)) return 'configuration';
  if (/capacity|preflight|diagram-(?:allocation|geometry)|DiagramAllocationError|DiagramGeometryError|容量|无法容纳/iu.test(detail)) return 'capacity';
  if (/diagram|图示.*(?:结构|端点|节点)|流程图/iu.test(detail)) return 'diagram';
  if (/COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID/iu.test(detail)) return 'interactive';
  if (/STREAM_(?:INCOMPLETE|TRUNCATED)|截断|未完整返回|无法解析|invalid.content|invalid.generated|JSON|结构不完整/iu.test(detail)) return 'invalid-output';
  if (/RETRY_BUDGET_EXHAUSTED|already started|结果未知/iu.test(detail)) return 'unknown-result';
  if (/timeout|timed out|超时|网络|fetch failed|ECONN|socket|terminated|429|503|P1001|P1002|P2024/iu.test(detail)) return 'infrastructure';
  return 'finalization';
}

/** Only values that identify the confirmed source belong to the cycle. A new
 * request id, compiler diagnostic or restarted worker never grants a budget. */
export function generationRecoverySourceFingerprint(request: unknown): string {
  const prior = recoveryRecord(recoveryRecord(request).generationRecovery);
  if (typeof prior.sourceFingerprint === 'string') return prior.sourceFingerprint;
  const value = { ...recoveryRecord(request) };
  for (const key of ['generationRecovery', 'authoringRequestId', 'managedRecoveryCount', 'transientRecoveryCount',
    'capacityReplanRequestId', 'savedFirstDraftReplay']) delete value[key];
  return fingerprintGenerationValue(value);
}

function hasSavedClassroom(saved: SavedGenerationCheckpoints): boolean {
  const finalization = recoveryRecord(saved.courseFinalization);
  const scenes = recoveryRecord(finalization.generated).scenes;
  return finalization.recoveryHasScenes === true || Array.isArray(scenes) && scenes.length > 0;
}

function unfinishedArtifact(kind: 'design' | 'content', saved: SavedGenerationCheckpoints,
  job: CourseGenerationJob, metadata: Record<string, unknown>,
  pending?: { attempt?: Record<string, unknown>; response: Record<string, unknown>; outline: Record<string, unknown> }): { artifactId: string; stage: string; response: Record<string, unknown>; started: boolean } {
  if (kind === 'design') {
    const sections = new Map<number, { response?: Record<string, unknown>; compiled?: Record<string, unknown>; started?: boolean }>();
    for (const row of saved.spokenSections ?? []) {
      const match = /^(design-authoring|course-design-attempt|course-design):spoken-section:(\d+)$/u.exec(row.step);
      if (!match) continue;
      const section = sections.get(Number(match[2])) ?? {};
      const value = recoveryRecord(row.state);
      if (match[1] === 'design-authoring') section.response = value;
      if (match[1] === 'course-design') section.compiled = value;
      if (match[1] === 'course-design-attempt') section.started = Number(value.attemptsStarted) > 0;
      sections.set(Number(match[2]), section);
    }
    const unfinished = [...sections].filter(([, value]) => value.compiled?.status !== 'validated'
      && (value.response || value.started)).sort(([a], [b]) => a - b)[0];
    if (unfinished) return { artifactId: `spoken-section:${unfinished[0]}`, stage: 'teaching-narration',
      response: unfinished[1].response ?? {}, started: unfinished[1].started === true };
    const candidates = [
      ['knowledgePoints', 'knowledge-structure', saved.knowledgeStructure, saved.knowledgeStructureAttempt],
      ['aiDurationPlanning', 'ai-duration', saved.aiDuration, saved.aiDurationAttempt],
      ['teachingBlueprint', 'teaching-blueprint', saved.teachingBlueprint, saved.teachingBlueprintAttempt],
      ['classicOutline', 'classic-outline', saved.classicOutline, saved.classicOutlineAttempt],
      ['courseSeed', 'course-seed', saved.courseSeed, saved.courseSeedAttempt],
    ] as const;
    const candidate = candidates.find(([, , response, attempt]) => recoveryRecord(response).status !== 'validated'
      && (Number(recoveryRecord(attempt).attemptsStarted) > 0 || hasRawResponse(recoveryRecord(response))));
    if (candidate) return { artifactId: candidate[0], stage: candidate[1], response: recoveryRecord(candidate[2]),
      started: Number(recoveryRecord(candidate[3]).attemptsStarted) > 0 };
    return { artifactId: `design-stage:${job.stepIndex}`, stage: 'finalization', response: {}, started: false };
  }
  const artifactId = typeof metadata.artifactId === 'string' ? metadata.artifactId : undefined;
  const stage = artifactId && typeof metadata.stage === 'string'
    ? metadata.stage === 'diagram' ? 'content' : metadata.stage : undefined;
  const auxiliary = (saved.auxiliaryAuthoringStates ?? []).map(recoveryRecord).find((row) =>
    typeof row.key === 'string' && (!artifactId || artifactId === `aux:${row.key}`)
    && job.error?.includes(`辅助阶段 ${row.key}`));
  if (auxiliary && typeof auxiliary.key === 'string') return { artifactId: `aux:${auxiliary.key}`,
    stage: auxiliary.key, response: auxiliary, started: Number(auxiliary.attemptsStarted) > 0 };
  const requestedOutlines = recoveryRecord(job.request).sceneOutlines;
  const outlines = new Map((pending ? [pending.outline] : [...(Array.isArray(requestedOutlines) ? requestedOutlines : []),
    ...(Array.isArray(saved.preparedOutlines) ? saved.preparedOutlines : [])]).map(recoveryRecord).map(row => [row.id, row]));
  const authoringFingerprint = (row: Record<string, unknown>) => {
    const outline = outlines.get(row.pageKey);
    return typeof row.inputFingerprint === 'string' && outline && ['slide', 'interactive', 'quiz', 'pbl'].includes(String(outline.type))
      && ['content', 'reviewed-content', 'narration', 'actions'].includes(String(row.stage))
      ? fingerprintStageAuthoringInput(outline as Pick<SceneOutline, 'type'>,
        row.stage as SceneGenerationCheckpointStage, row.inputFingerprint) : undefined;
  };
  const stageKey = (row: Record<string, unknown>) => JSON.stringify([row.pageKey, row.stage]);
  const compiled = new Map((pending ? [] : saved.stages ?? []).map(recoveryRecord).map(row => [stageKey(row), row]));
  const accepted = indexStageAuthoringAcceptances(pending ? [] : saved.authoringAcceptances ?? []);
  const delivered = new Map((!artifactId && hasSavedClassroom(saved) ? saved.pages ?? [] : []).map(recoveryRecord)
    .filter(row => row.recoveryHasScene === true || row.scene && typeof row.scene === 'object' && !Array.isArray(row.scene))
    .map(row => [row.pageKey, row]));
  const attempts = pending ? (pending.attempt ? [pending.attempt] : []) : (saved.stageAttempts ?? []).map(recoveryRecord);
  // A parallel sibling can finish later than the reported failure. Never
  // infer a new failure from its native compiler changing the input hash.
  const failed = attempts.findLast(row => {
    if ((artifactId && row.pageKey !== artifactId) || (stage && row.stage !== stage) || !(Number(row.attemptsStarted) > 0)) return false;
    const checkpoint = compiled.get(stageKey(row));
    if (!checkpoint || checkpoint.modelFingerprint !== row.modelFingerprint || checkpoint.recoveryFirstDraft === true
      || recoveryRecord(recoveryRecord(checkpoint.payload).teachingAnimationGeneration).stage === 'first-draft') return true;
    const sameOutline = checkpoint.outlineFingerprint === row.outlineFingerprint;
    const identity = recoveryRecord(row.requestIdentity);
    if (sameOutline && (checkpoint.inputFingerprint === row.inputFingerprint
      || identity.kind === 'local-repair' && typeof identity.parentInputFingerprint === 'string'
        && checkpoint.inputFingerprint === identity.parentInputFingerprint)) return false;
    const paidDraftAccepted = accepted(row, authoringFingerprint(row));
    if (sameOutline && paidDraftAccepted) return false;
    // Historical completed classrooms can predate per-request receipts. An
    // already delivered narration or accepted paginated slide is not evidence
    // that this page failed. Replay still validates the current page identity.
    const page = delivered.get(row.pageKey);
    const deliveredStage = page && row.status === 'response' && typeof row.modelFingerprint === 'string'
      && page.modelFingerprint === row.modelFingerprint && typeof checkpoint.outlineFingerprint === 'string'
      && page.outlineFingerprint === checkpoint.outlineFingerprint;
    const legacyNarration = sameOutline && row.stage === 'narration' && row.requestScoped !== true
      && !saved.authoringResponses?.length && !saved.authoringAcceptances?.length;
    const paginatedSlide = paidDraftAccepted && row.stage === 'content' && outlines.get(row.pageKey)?.type === 'slide'
      && typeof checkpoint.inputFingerprint === 'string' && page?.inputFingerprint === checkpoint.inputFingerprint;
    return !(deliveredStage && (legacyNarration || paginatedSlide));
  });
  const responses = pending ? [pending.response] : (saved.authoringResponses ?? []).map(recoveryRecord);
  const authoringInput = failed && authoringFingerprint(failed);
  const response = failed ? responses.findLast((row) => row.pageKey === failed.pageKey && row.stage === failed.stage
    && row.outlineFingerprint === failed.outlineFingerprint && row.modelFingerprint === failed.modelFingerprint
    && (row.inputFingerprint === failed.inputFingerprint || authoringInput !== undefined
      && row.inputFingerprint === authoringInput)) ?? {} : {};
  return {
    artifactId: artifactId ?? (typeof failed?.pageKey === 'string' ? failed.pageKey : 'course-finalization'),
    stage: stage ?? (typeof failed?.stage === 'string' ? failed.stage : 'finalization'),
    response, started: Boolean(failed),
  };
}

function hasRawResponse(response: Record<string, unknown>) {
  return typeof response.rawResponse === 'string' || response.recoveryHasRawResponse === true;
}

function hasEmptyText(response: Record<string, unknown>) {
  return response.text === '' || response.recoveryText === 'empty';
}

/** Only spoken-section shape diagnostics inspect the saved body. All other
 * recovery decisions use immutable identities, completion and body presence. */
export function spokenRecoveryResponseStep(job: CourseGenerationJob, saved: SavedGenerationCheckpoints) {
  const metadata = recoveryRecord(saved.failureMetadata);
  const legacyShapeError = job.error?.includes('小节口播无法编译: 小节创作需要 JSON 对象');
  if (!legacyShapeError && metadata.code !== INVALID_SPOKEN_SECTION_STRUCTURE) return;
  const target = unfinishedArtifact('design', saved, job, metadata);
  if (target.stage === 'teaching-narration' && (legacyShapeError || metadata.artifactId === target.artifactId)
    && hasRawResponse(target.response)) return `design-authoring:${target.artifactId}`;
}

function cannotRecompileSpokenSection(response: Record<string, unknown>, metadata: Record<string, unknown>,
  artifactId: string, error: string | null): boolean {
  if (typeof response.rawResponse !== 'string') return false;
  if (metadata.code === INVALID_SPOKEN_SECTION_STRUCTURE && metadata.artifactId === artifactId
    && metadata.responseFingerprint === fingerprintGenerationValue(response.rawResponse)) return true;
  // Older jobs report this shape failure without a machine code. Only skip
  // replay when the saved JSON itself proves the page structure is unusable.
  if (!error?.includes('小节口播无法编译: 小节创作需要 JSON 对象')) return false;
  try { return Boolean(spokenSectionPagesIssue(JSON.parse(response.rawResponse))); }
  catch { return false; }
}

export function planGenerationRecovery(kind: 'design' | 'content', job: CourseGenerationJob,
  saved: SavedGenerationCheckpoints): GenerationRecoveryCapability {
  return planRecovery(kind, job, saved);
}

function planRecovery(kind: 'design' | 'content', job: CourseGenerationJob, saved: SavedGenerationCheckpoints,
  indexed?: { target: ReturnType<typeof unfinishedArtifact>; source: string; callsByCycle: Map<unknown, number> }): GenerationRecoveryCapability {
  const unavailable = { available: false, remainingContentCalls: 0 };
  if (job.status !== 'failed' && job.status !== 'cancelled') return { ...unavailable, action: 'wait', reason: job.status === 'completed'
    ? '课程生成已完成；具体资源可在预览中单独修复。' : '当前任务正在处理，请等待当前操作完成。' };
  const metadata = recoveryRecord(saved.failureMetadata);
  const failureCode = metadata.code ?? structuredFailure(job.error).code;
  if (failureIsProviderAdmissionTimeout(job.error, failureCode)) {
    const cycleId = fingerprintGenerationValue({ kind, source: generationRecoverySourceFingerprint(job.request), stage: PROVIDER_ADMISSION_STAGE });
    return { available: true, action: 'recover', category: 'infrastructure', strategy: 'resume', cycleId, artifactId: PROVIDER_ADMISSION_STAGE,
      stage: PROVIDER_ADMISSION_STAGE, requestState: 'not-started', remainingContentCalls: 0, reason: PROVIDER_ADMISSION_TIMEOUT_MESSAGE };
  }
  let category = classifyGenerationRecoveryFailure(job.error, metadata.code);
  if (category === 'source-conflict') return { ...unavailable, action: 'confirm-source', category,
    reason: '已确认来源或任务版本发生变化，请先核对并确认当前资料。' };
  const target = indexed?.target ?? unfinishedArtifact(kind, saved, job, metadata);
  const emptyInterrupted = target.response.complete === false && hasEmptyText(target.response);
  // Historical replay wrapped an empty interrupted receipt as truncated content.
  // It still proves an attempt, and cannot authorize a free resend.
  if (emptyInterrupted && failureCode === 'LLM_STREAM_INCOMPLETE') {
    category = target.response.headersTimedOut ? 'infrastructure' : 'unknown-result';
  }
  if (kind === 'content' && typeof failureCode === 'string' && DATABASE_FAILURE_CODE.test(failureCode)) {
    // A failed storage operation says nothing about the quality of a paid
    // draft. Resume its exact checkpoints; never reset an authoring identity.
    // Unknown provider results remain protected by their existing receipts.
    target.artifactId = 'job-persistence';
    target.stage = 'persistence';
    target.response = {};
    target.started = false;
  }
  if (kind === 'content' && failureCode === 'COURSE_REQUIRED_RESOURCES_INCOMPLETE'
    && hasSavedClassroom(saved)) {
    // Resource validation happens after the complete classroom is durable.
    // Restore it and recheck files; old native authoring hashes do not license
    // a replacement of already saved pages, narration or paid requests.
    target.artifactId = 'course-resources';
    target.stage = 'resources';
    target.response = {};
    target.started = false;
  }
  const source = indexed?.source ?? generationRecoverySourceFingerprint(job.request);
  const cycleId = fingerprintGenerationValue({ kind, source, artifactId: target.artifactId, stage: target.stage });
  const state = generationRecoveryState(job.request);
  const attempts = state.cycles[cycleId]?.attempts ?? [];
  const spent = Math.max(attempts.filter((attempt) => attempt.strategy === 'targeted-repair' || attempt.strategy === 'alternate-generation').length,
    indexed ? indexed.callsByCycle.get(cycleId) ?? 0 : (saved.recoveryCalls ?? []).map(recoveryRecord).filter((row) => row.cycleId === cycleId).length);
  const complete = (target.response.complete === true || target.response.complete === undefined
    && target.response.status === 'response-complete') && (typeof target.response.text === 'string'
    || target.response.recoveryText === 'present' || hasEmptyText(target.response) || hasRawResponse(target.response));
  const requestState = complete ? 'complete' : emptyInterrupted ? 'unknown' : target.response.complete === false ? 'incomplete'
    : target.started ? 'unknown' : 'not-started';
  const unexecutableSpokenSection = kind === 'design' && category === 'invalid-output'
    && target.stage === 'teaching-narration' && complete
    && cannotRecompileSpokenSection(target.response, metadata, target.artifactId, job.error);
  const canRecompile = complete && !unexecutableSpokenSection && !attempts.some((attempt) => attempt.strategy === 'recompile');
  const strategy: RecoveryStrategy = canRecompile ? 'recompile' : !target.started && !complete
    && (category === 'finalization' || category === 'infrastructure'
      || kind === 'content' && category === 'unknown-result' && target.artifactId === 'course-finalization' && hasSavedClassroom(saved))
    ? 'resume' : spent === 0 ? 'targeted-repair' : 'alternate-generation';
  if (!canRecompile && spent >= 2) return { ...unavailable, action: 'inspect', category, artifactId: target.artifactId,
    stage: target.stage, cycleId, requestState,
    reason: '该部分已完成两种局部修复尝试，原稿与诊断均已保留。请检查对应内容或服务状态后再处理，重复点击不会重新购买相同请求。' };
  if (strategy === 'resume' && attempts.some((attempt) => attempt.strategy === 'resume')) return { ...unavailable,
    action: 'inspect', category, cycleId, artifactId: target.artifactId, stage: target.stage, requestState,
    reason: '已尝试从保存结果继续，当前错误仍需处理；已保留原稿及具体诊断。' };
  return { available: true, action: category === 'configuration' ? 'configure' : 'recover', category, strategy, cycleId, artifactId: target.artifactId,
    stage: target.stage, requestState, remainingContentCalls: Math.max(0, 2 - spent), reason: category === 'configuration'
      ? '请先修正模型服务配置、访问权限或余额，再点击恢复生成；已完成内容均已保留。' : strategy === 'recompile'
      ? '优先复用完整首稿并重新编译；必要时只修复失败部分。'
      : strategy === 'resume' ? '复用已保存结果，继续未完成的处理。'
        : '仅修复失败部分，保留已完成的页面、讲稿与媒体。' };
}

/** Identify other interrupted authoring on this same job before starting the
 * worker. Inspecting the list grants no replacement permission. */
export function interruptedPageRecoveries(job: CourseGenerationJob, saved: SavedGenerationCheckpoints,
  primary: GenerationRecoveryCapability): GenerationRecoveryCapability[] {
  if (!['failed', 'cancelled'].includes(job.status) || recoveryRecord(job.request).updateTarget
    || !['unknown-result', 'infrastructure'].includes(primary.category ?? '')) return [];
  const responses = (saved.authoringResponses ?? []).map(recoveryRecord);
  if (!responses.some(row => row.complete === false && hasEmptyText(row))) return [];
  // Each candidate is an unfinished page/stage with a single paid response.
  // Keep the latest started attempt in checkpoint order, as findLast does.
  const pageStage = (page: unknown, stage: unknown) => JSON.stringify([page, stage]);
  const accepted = new Set((saved.stages ?? []).map(recoveryRecord).map(row => pageStage(row.pageKey, row.stage)));
  const finishedPages = new Set((saved.pages ?? []).map(recoveryRecord).map(row => row.pageKey));
  const uniqueResponses = new Map<string, Record<string, unknown> | null>();
  for (const response of responses) {
    const key = pageStage(response.pageKey, response.stage);
    uniqueResponses.set(key, uniqueResponses.has(key) && uniqueResponses.get(key) !== response ? null : response);
  }
  const attempts = new Map<string, Record<string, unknown>>();
  for (const attempt of saved.stageAttempts ?? []) {
    const row = recoveryRecord(attempt);
    if (Number(row.attemptsStarted) > 0) attempts.set(pageStage(row.pageKey, row.stage), row);
  }
  const callsByCycle = new Map<unknown, number>();
  for (const call of saved.recoveryCalls ?? []) {
    const { cycleId } = recoveryRecord(call);
    callsByCycle.set(cycleId, (callsByCycle.get(cycleId) ?? 0) + 1);
  }
  const requested = recoveryRecord(job.request).sceneOutlines;
  const outlines = new Map<string, { value: SceneOutline; fingerprint: string }>();
  for (const outline of [...(Array.isArray(requested) ? requested : []), ...(Array.isArray(saved.preparedOutlines) ? saved.preparedOutlines : [])]) {
    if (outline && typeof outline.id === 'string') outlines.set(outline.id, { value: outline, fingerprint: fingerprintSceneOutline(outline) });
  }
  const plans: GenerationRecoveryCapability[] = [];
  let source: string | undefined;
  for (const row of responses) {
    const { pageKey: artifactId, stage } = row;
    if (row.complete !== false || !hasEmptyText(row) || typeof artifactId !== 'string' || typeof stage !== 'string'
      || typeof row.inputFingerprint !== 'string' || typeof row.modelFingerprint !== 'string'
      || typeof row.outlineFingerprint !== 'string') continue;
    const outline = outlines.get(artifactId);
    const key = pageStage(artifactId, stage);
    if (!outline || outline.fingerprint !== row.outlineFingerprint || finishedPages.has(artifactId)
      || accepted.has(key) || uniqueResponses.get(key) !== row) continue;
    const failureMetadata = { artifactId, stage, code: row.headersTimedOut ? 'UND_ERR_HEADERS_TIMEOUT' : 'LLM_STREAM_NO_RESPONSE' };
    const pending = artifactId && stage ? { attempt: attempts.get(key), response: row, outline: recoveryRecord(outline.value) } : undefined;
    const target = unfinishedArtifact('content', saved, job, failureMetadata, pending);
    if (!target.started || target.response !== row) continue;
    source ??= generationRecoverySourceFingerprint(job.request);
    const capability = planRecovery('content', { ...job, error: null }, { ...saved, failureMetadata }, { target, source, callsByCycle });
    if (capability.available && capability.requestState === 'unknown') plans.push(capability);
  }
  return plans;
}

export function advanceGenerationRecovery(job: CourseGenerationJob, capability: GenerationRecoveryCapability,
  requestId: string, automatic = false): GenerationRecoveryState {
  if (!capability.available || !capability.cycleId || !capability.strategy || !capability.artifactId || !capability.stage) {
    throw Object.assign(new Error(capability.reason), { code: 'GENERATION_RECOVERY_UNAVAILABLE', status: 409 });
  }
  const previous = generationRecoveryState(job.request);
  const cycle = previous.cycles[capability.cycleId] ?? { artifactId: capability.artifactId,
    stage: capability.stage, category: capability.category!, attempts: [] };
  return { schemaVersion: 1, sourceFingerprint: generationRecoverySourceFingerprint(job.request),
    cycles: { ...previous.cycles, [capability.cycleId]: { ...cycle,
    attempts: [...cycle.attempts, { requestId, automatic, strategy: capability.strategy, originalJobVersion: job.version, at: new Date().toISOString() }] } },
    current: { cycleId: capability.cycleId, requestId, strategy: capability.strategy, artifactId: capability.artifactId,
      stage: capability.stage, originalJobVersion: job.version, failureDetail: failureDetail(job.error).slice(0, 2000), automatic } };
}
