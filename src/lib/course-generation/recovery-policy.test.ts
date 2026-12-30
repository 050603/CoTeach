import { PROVIDER_ADMISSION_TIMEOUT_MESSAGE } from './provider-admission-wait';
import { describe, expect, it } from 'vitest';
import type { CourseGenerationJob } from './job-storage';
import { INVALID_SPOKEN_SECTION_STRUCTURE } from '@/lib/course-design/spoken-section-response';
import { fingerprintGenerationValue } from './page-checkpoints';
import { fingerprintStageAuthoringInput } from './authoring-checkpoints';
import { advanceGenerationRecovery, classifyGenerationRecoveryFailure, generationRecoverySourceFingerprint, interruptedPageRecoveries, planGenerationRecovery,
  type SavedGenerationCheckpoints } from './recovery-policy';

function job(patch: Partial<CourseGenerationJob> = {}): CourseGenerationJob {
  return { id: 'job', version: 3, status: 'failed', stepIndex: 2, error: 'Scene content failed',
    request: { courseId: 'course', requirement: '保留分支与反馈', authoringRequestId: 'first' }, ...patch } as CourseGenerationJob;
}
function saved(patch: Partial<SavedGenerationCheckpoints> = {}): SavedGenerationCheckpoints {
  return { stages: [], stageAttempts: [], authoringResponses: [], spokenSections: [], recoveryCalls: [], ...patch } as unknown as SavedGenerationCheckpoints;
}
const attempted = () => saved({ stageAttempts: [{ schemaVersion: 1, pageKey: 'page-2', stage: 'content',
  attemptsStarted: 1, inputFingerprint: 'input' }] });
function next(previous: CourseGenerationJob, snapshots: SavedGenerationCheckpoints, requestId: string) {
  const capability = planGenerationRecovery('content', previous, snapshots);
  return { ...previous, version: previous.version + 2, request: { ...previous.request as object,
    generationRecovery: advanceGenerationRecovery(previous, capability, requestId) } } as CourseGenerationJob;
}

describe('durable generation recovery policy', () => {
  it('offers only the exact unfinished sibling when the job failed waiting for a permit', () => {
    const outline = { id: 'sibling', type: 'slide' };
    const attempt = { pageKey: outline.id, stage: 'content', attemptsStarted: 1, modelFingerprint: 'model',
      inputFingerprint: 'input', outlineFingerprint: fingerprintGenerationValue(outline) };
    const response = { ...attempt, text: '', complete: false };
    const initial = job({ error: PROVIDER_ADMISSION_TIMEOUT_MESSAGE, request: { sceneOutlines: [outline] } });
    const snapshot = saved({ stageAttempts: [attempt], authoringResponses: [response] });
    const primary = planGenerationRecovery('content', initial, snapshot);
    expect(primary.strategy).toBe('resume');
    const options = () => interruptedPageRecoveries(initial, snapshot, primary);
    expect(options()).toMatchObject([{ artifactId: 'sibling', stage: 'content', strategy: 'targeted-repair', remainingContentCalls: 2 }]);
    snapshot.authoringResponses = [{ ...response, modelFingerprint: 'other' }];
    expect(options()).toEqual([]);
    snapshot.authoringResponses = [response];
    snapshot.preparedOutlines = [{ ...outline, title: 'changed source' }];
    expect(options()).toEqual([]);
    snapshot.preparedOutlines = [];
    snapshot.pages = [{ pageKey: outline.id }];
    expect(options()).toEqual([]);
  });
  it('indexes sibling receipts by page and stage while preserving order, protocol hashes and paid budgets', () => {
    const outlines = ['decline', 'older-attempt', 'duplicate', 'budget', 'accepted', 'last', 'one:two'].map(id => ({ id, type: 'slide' }));
    const attempts = outlines.map(outline => ({ pageKey: outline.id, stage: 'content', attemptsStarted: 1, modelFingerprint: 'model',
      inputFingerprint: 'request', outlineFingerprint: fingerprintGenerationValue(outline) }));
    const responses = attempts.map(attempt => ({ ...attempt, complete: false, text: '',
      inputFingerprint: fingerprintStageAuthoringInput({ type: 'slide' }, 'content', attempt.inputFingerprint) }));
    const initial = job({ error: PROVIDER_ADMISSION_TIMEOUT_MESSAGE, request: { sceneOutlines: outlines } });
    const snapshot = saved({ stageAttempts: [...attempts, { ...attempts[1], modelFingerprint: 'later-model' }],
      authoringResponses: [...responses, { ...responses[2] }], pages: [{ pageKey: 'decline' }], stages: [attempts[4]] });
    const primary = planGenerationRecovery('content', initial, snapshot);
    const plans = interruptedPageRecoveries(initial, snapshot, primary);
    expect(plans.map(plan => plan.artifactId)).toEqual(['budget', 'last', 'one:two']);
    const cycleId = plans[0].cycleId!;
    snapshot.recoveryCalls = [{ cycleId }, { cycleId }];
    expect(interruptedPageRecoveries(initial, snapshot, primary)).toEqual(plans.slice(1));
  });

  it('matches a parallel failure to its own paid response before choosing a recovery method', () => {
    const attempt = (pageKey: string, stage: string) => ({ pageKey, stage, attemptsStarted: 1,
      inputFingerprint: `request:${pageKey}:${stage}`, outlineFingerprint: `outline:${pageKey}`, modelFingerprint: 'original-model' });
    const interaction = attempt('interaction', 'content');
    const sibling = attempt('quiz', 'content');
    const parallelActions = attempt('interaction', 'actions');
    const snapshots = saved({
      failureMetadata: { artifactId: 'interaction', stage: 'content', code: 'COURSE_GENERATION_INTERACTIVE_RUNTIME_INVALID' },
      stageAttempts: [interaction, sibling, parallelActions],
      authoringResponses: [{ ...interaction, complete: true, text: '<html>已保存互动</html>' }],
    });
    expect(planGenerationRecovery('content', job(), snapshots)).toMatchObject({
      artifactId: 'interaction', stage: 'content', strategy: 'recompile', requestState: 'complete',
    });
    snapshots.authoringResponses = [{ ...sibling, complete: true, text: '{"saved":"quiz"}' },
      { ...parallelActions, complete: true, text: '{"saved":"actions"}' }];
    expect(planGenerationRecovery('content', job(), snapshots)).toMatchObject({
      artifactId: 'interaction', stage: 'content', strategy: 'targeted-repair', requestState: 'unknown',
    });
  });

  it('selects the failed sibling in any row order when native compilation changed accepted input hashes', () => {
    const original = { schemaVersion: 1, pageKey: 'slide', stage: 'content', attemptsStarted: 1,
      modelFingerprint: 'model', outlineFingerprint: 'outline', inputFingerprint: 'authored' };
    const receipt = { ...original, accepted: true,
      inputFingerprint: fingerprintStageAuthoringInput({ type: 'slide' }, 'content', 'authored') };
    const parent = { ...original, pageKey: 'animation', stage: 'actions', inputFingerprint: 'parent' };
    const repair = { ...parent, inputFingerprint: 'patch', requestIdentity: { kind: 'local-repair', parentInputFingerprint: 'parent' } };
    const failed = { ...original, pageKey: 'quiz', status: 'failed' };
    const snapshots = saved({ preparedOutlines: [{ id: 'slide', type: 'slide' }], authoringAcceptances: [receipt],
      stages: [{ ...original, inputFingerprint: 'compiled' }, parent], stageAttempts: [failed, original, repair] });
    const first = planGenerationRecovery('content', job(), snapshots);
    expect(first).toMatchObject({ artifactId: 'quiz', stage: 'content', requestState: 'unknown' });
    snapshots.stageAttempts.reverse();
    expect(planGenerationRecovery('content', job(), snapshots)).toEqual(first);
    snapshots.stageAttempts = [failed, original];
    for (const mismatch of [{ accepted: false }, { inputFingerprint: 'other' }, { modelFingerprint: 'other' },
      { pageKey: 'other' }, { outlineFingerprint: 'other' }, { stage: 'actions' }]) {
      expect(planGenerationRecovery('content', job(), { ...snapshots, authoringAcceptances: [{ ...receipt, ...mismatch }] }))
        .toMatchObject({ artifactId: 'slide' });
    }
    snapshots.stageAttempts = [failed, repair];
    snapshots.stages = [{ ...parent, recoveryFirstDraft: true }];
    expect(planGenerationRecovery('content', job(), snapshots)).toMatchObject({ artifactId: 'animation' });
  });

  it.each(['narration', 'content'])('does not infer a failure from already delivered %s without a reported target', stage => {
    const attempt = { schemaVersion: 1, pageKey: 'slide', stage, attemptsStarted: 1, status: 'response',
      modelFingerprint: 'model', outlineFingerprint: 'source', inputFingerprint: 'authored' };
    const compiled = { ...attempt, inputFingerprint: 'compiled', outlineFingerprint: stage === 'content' ? 'paginated' : 'source' };
    const page = { ...compiled, recoveryHasScene: true };
    const snapshots = saved({ preparedOutlines: [{ id: 'slide', type: 'slide' }], stageAttempts: [attempt],
      stages: [compiled], pages: [page], courseFinalization: { recoveryHasScenes: true },
      authoringAcceptances: stage === 'content' ? [{ ...attempt, accepted: true,
        inputFingerprint: fingerprintStageAuthoringInput({ type: 'slide' }, 'content', 'authored') }] : [],
    });
    const initial = job({ error: 'LLM_RETRY_BUDGET_EXHAUSTED' });
    expect(planGenerationRecovery('content', initial, snapshots)).toMatchObject({
      artifactId: 'course-finalization', strategy: 'resume', remainingContentCalls: 2,
    });
    for (const patch of [{ failureMetadata: { artifactId: 'slide', stage } }, { pages: [] }, { courseFinalization: null },
      { courseFinalization: { generated: { scenes: [] } } }, { stageAttempts: [{ ...attempt, status: 'failed' }] },
      { stages: [{ ...compiled, modelFingerprint: 'other' }] }, { pages: [{ ...page, outlineFingerprint: 'other' }] },
      stage === 'content' ? { pages: [{ ...page, inputFingerprint: 'other' }] } : { stageAttempts: [{ ...attempt, requestScoped: true }] }]) {
      expect(planGenerationRecovery('content', initial, { ...snapshots, ...patch })).toMatchObject({ artifactId: 'slide', stage });
    }
  });

  it('resumes resource validation from the saved full classroom without replacing paid page content', () => {
    const snapshots = attempted();
    snapshots.failureMetadata = { code: 'COURSE_REQUIRED_RESOURCES_INCOMPLETE' };
    snapshots.courseFinalization = { schemaVersion: 1, inputFingerprint: 'adopted-input',
      generated: { scenes: [{ id: 'saved-page', actions: [{ audioUrl: '/saved.wav' }] }] },
      assetsCompletedAt: 'saved-assets' };
    const before = JSON.stringify(snapshots);
    const initial = job({ error: '课程草稿已保存，必需资源尚未就绪' });
    expect(planGenerationRecovery('content', initial, snapshots)).toMatchObject({
      category: 'finalization', strategy: 'resume', artifactId: 'course-resources', stage: 'resources',
      requestState: 'not-started', remainingContentCalls: 2,
    });
    expect(JSON.stringify(snapshots)).toBe(before);
    expect(planGenerationRecovery('content', next(initial, snapshots, 'resume-resource-audit'), snapshots))
      .toMatchObject({ available: false, action: 'inspect' });
  });
  it.each(['P1001', 'P1002', 'P1017', 'P2024', 'P2028', 'P2034'])(
    'resumes checkpoints after %s without authorizing a replacement of a paid draft', (code) => {
      const snapshots = attempted();
      snapshots.stages = [{ pageKey: 'page-2', stage: 'content', inputFingerprint: 'native-compiled-input' }];
      snapshots.authoringResponses = [{ pageKey: 'page-2', stage: 'content', inputFingerprint: 'authoring-input',
        complete: true, text: '{"retained":"paid draft"}' }];
      snapshots.failureMetadata = { code, artifactId: 'page-6', stage: 'restoring' };
      const initial = job({ error: 'Page content failed' });
      const before = JSON.stringify(snapshots);
      expect(planGenerationRecovery('content', initial, snapshots)).toMatchObject({
        category: 'infrastructure', strategy: 'resume', artifactId: 'job-persistence', stage: 'persistence',
        requestState: 'not-started', remainingContentCalls: 2,
      });
      expect(JSON.stringify(snapshots)).toBe(before);
      const resumed = next(initial, snapshots, 'resume-storage');
      expect(planGenerationRecovery('content', resumed, snapshots)).toMatchObject({ available: false, action: 'inspect' });
    });
  it('uses a persisted database code without page metadata and retains unknown request guards', () => {
    const initial = job({ error: 'OPENPBL_COURSE_GENERATION_FAILURE_V1:' + JSON.stringify({ code: 'P2028', message: 'Commit expired' }) });
    expect(planGenerationRecovery('content', initial, attempted())).toMatchObject({ strategy: 'resume', stage: 'persistence' });
    expect(planGenerationRecovery('content', job({ error: 'P2028 in original teaching material' }), attempted()))
      .toMatchObject({ strategy: 'targeted-repair', requestState: 'unknown' });
  });
  it('retains the design first-draft replay path and its source guards after a database failure', () => {
    const snapshots = saved({ failureMetadata: { code: 'P2028' },
      knowledgeStructureAttempt: { attemptsStarted: 1 },
      knowledgeStructure: { status: 'response-complete', complete: true, rawResponse: '{"saved":"design"}' },
    });
    expect(planGenerationRecovery('design', job(), snapshots)).toMatchObject({
      strategy: 'recompile', artifactId: 'knowledgePoints', stage: 'knowledge-structure', requestState: 'complete',
    });
  });
  it('resumes an unstarted request after runtime assets are restored without spending a replacement method', () => {
    const snapshots = saved({ failureMetadata: {
      code: 'COURSE_GENERATION_PROMPT_UNAVAILABLE', artifactId: 'page-1', stage: 'content',
    } });
    const initial = job();
    expect(planGenerationRecovery('content', initial, snapshots)).toMatchObject({
      category: 'infrastructure', artifactId: 'page-1', stage: 'content', strategy: 'resume',
      requestState: 'not-started', remainingContentCalls: 2,
    });
    expect(planGenerationRecovery('content', next(initial, snapshots, 'runtime-resume-1'), snapshots))
      .toMatchObject({ available: false, action: 'inspect' });
  });
  it('never treats an already sent request as an unstarted infrastructure failure', () => {
    expect(planGenerationRecovery('content', job({ error: 'ECONNRESET' }), attempted())).toMatchObject({
      category: 'infrastructure', strategy: 'targeted-repair', requestState: 'unknown',
    });
  });
  it('recompiles a complete paid response before opening a replacement', () => {
    const snapshots = attempted();
    snapshots.authoringResponses = [{ pageKey: 'page-2', stage: 'content', inputFingerprint: 'input', text: '{"nodes":[]}', complete: true }];
    expect(planGenerationRecovery('content', job(), snapshots)).toMatchObject({ available: true, strategy: 'recompile', requestState: 'complete' });
    expect(planGenerationRecovery('content', next(job(), snapshots, 'recompile-1'), snapshots)).toMatchObject({ strategy: 'targeted-repair' });
  });
  it.each([true, undefined])('preserves the attempt and classifies an interrupted empty receipt (headers timeout %s)', (headersTimedOut) => {
    const snapshots = attempted();
    snapshots.failureMetadata = { code: 'LLM_STREAM_INCOMPLETE', artifactId: 'page-2', stage: 'content' };
    snapshots.authoringResponses = [{ pageKey: 'page-2', stage: 'content', inputFingerprint: 'input', text: '', complete: false, headersTimedOut }];
    expect(planGenerationRecovery('content', job(), snapshots)).toMatchObject({ category: headersTimedOut ? 'infrastructure' : 'unknown-result',
      strategy: 'targeted-repair', requestState: 'unknown' });
  });
  it('treats a truncated response as a replacement, even when it looks like valid JSON', () => {
    const snapshots = attempted();
    snapshots.authoringResponses = [{ pageKey: 'page-2', stage: 'content', inputFingerprint: 'input', text: '{}', complete: false }];
    expect(planGenerationRecovery('content', job({ error: 'LLM_STREAM_TRUNCATED' }), snapshots)).toMatchObject({ strategy: 'targeted-repair', requestState: 'incomplete' });
  });
  it('keeps exactly two replacement methods across job versions, different request ids and changed error text', () => {
    const snapshots = attempted(); const initial = job();
    const first = next(initial, snapshots, 'replacement-1');
    expect(planGenerationRecovery('content', first, snapshots)).toMatchObject({ strategy: 'alternate-generation', remainingContentCalls: 1 });
    const second = next(first, snapshots, 'replacement-2'); second.error = 'different wrapped parser error';
    expect(planGenerationRecovery('content', second, snapshots)).toMatchObject({ available: false, action: 'inspect', remainingContentCalls: 0 });
  });

  it.each(['slide', 'interactive', 'quiz', 'pbl'] as const)('reuses a complete %s authoring response with its protocol fingerprint after paid repairs are exhausted', (type) => {
    const snapshots = attempted();
    const initial = job();
    const exhausted = next(next(initial, snapshots, 'repair-1'), snapshots, 'repair-2');
    snapshots.preparedOutlines = [{ id: 'page-2', type }];
    snapshots.authoringResponses = [{ pageKey: 'page-2', stage: 'content', complete: true, text: 'saved paid draft',
      inputFingerprint: fingerprintStageAuthoringInput({ type }, 'content', 'input') }];
    expect(planGenerationRecovery('content', exhausted, snapshots)).toMatchObject({
      available: true, strategy: 'recompile', remainingContentCalls: 0, requestState: 'complete',
    });
    const recompiled = next(exhausted, snapshots, 'reuse-paid-draft');
    expect(planGenerationRecovery('content', recompiled, snapshots)).toMatchObject({ available: false, remainingContentCalls: 0 });
    for (const patch of [{ inputFingerprint: 'another-request' }, { modelFingerprint: 'another-model' }, { outlineFingerprint: 'another-outline' }]) {
      const changed = { ...snapshots, authoringResponses: [{ ...snapshots.authoringResponses[0] as object, ...patch }] };
      expect(planGenerationRecovery('content', exhausted, changed)).toMatchObject({ available: false, requestState: 'unknown' });
    }
  });
  it('counts actual provider receipts, including source-graph repair plus page authoring', () => {
    const initial = job(); const snapshots = attempted(); const current = next(initial, snapshots, 'replacement-1');
    const cycleId = planGenerationRecovery('content', initial, snapshots).cycleId;
    snapshots.recoveryCalls = [{ cycleId }, { cycleId }];
    expect(planGenerationRecovery('content', current, snapshots).available).toBe(false);
  });
  it('isolates independent page budgets while retaining the complete previous history', () => {
    const first = next(job(), attempted(), 'page-2-repair');
    const snapshots = saved({ stageAttempts: [{ pageKey: 'page-3', stage: 'actions', attemptsStarted: 1 }] });
    expect(planGenerationRecovery('content', first, snapshots)).toMatchObject({ artifactId: 'page-3', strategy: 'targeted-repair', remainingContentCalls: 2 });
  });
  it('recognizes the source artifact before any page request starts', () => {
    expect(planGenerationRecovery('content', job(), saved({ failureMetadata: {
      code: 'diagram-edge-endpoint', artifactId: 'page-5', stage: 'diagram',
    } }))).toMatchObject({ category: 'diagram', artifactId: 'page-5', stage: 'content', strategy: 'targeted-repair' });
  });
  it.each([
    ['COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID', 'interactive'],
    ['diagram-edge-endpoint', 'diagram'],
    ['LLM_STREAM_TRUNCATED', 'invalid-output'],
    ['SOURCE_CHANGED', 'source-conflict'],
    ['TEST_LESSON_PLANNING_CONFLICT', 'source-conflict'],
    ['TEST_LESSON_REUSE_IDENTITY_CHANGED', 'source-conflict'],
  ])('selects the %s strategy from machine identity despite misleading display text', (code, category) => {
    expect(planGenerationRecovery('content', job({ error: '流程图容量不足；API key 相关信息见原始资料' }), saved({
      failureMetadata: { code, artifactId: 'page-5', stage: 'content' },
    }))).toMatchObject({ category });
  });
  it.each(['SERVICE_BUSY', 'SERVICE_UNAVAILABLE'])(
    'resumes assembling after %s without replacing completed authoring or media identities', (code) => {
      // Native compilation retains the paid authoring receipt while projecting
      // a different stage input. A stale authoring lookup must not own assembly.
      const snapshots = saved({
        stageAttempts: [{ schemaVersion: 1, pageKey: 'page-2', stage: 'content',
          attemptsStarted: 1, inputFingerprint: 'before-native-compile', modelFingerprint: 'model', outlineFingerprint: 'outline' }],
        stages: [{ schemaVersion: 1, pageKey: 'page-2', stage: 'content',
          inputFingerprint: 'compiled-native-input', modelFingerprint: 'model', outlineFingerprint: 'outline', payload: { content: {} } }],
        authoringResponses: [{ pageKey: 'page-2', stage: 'content', inputFingerprint: 'authoring-contract-input',
          text: '{"retained":"paid response"}', complete: true }],
        failureMetadata: { code, artifactId: 'page-1', stage: 'assembling' },
      });
      const initial = job({ error: `Speech alignment failed: ${code}` });
      const before = JSON.stringify({ initial, snapshots });
      const capability = planGenerationRecovery('content', initial, snapshots);
      expect(capability).toMatchObject({ category: 'infrastructure', strategy: 'resume',
        artifactId: 'page-1', stage: 'assembling', requestState: 'not-started' });
      expect(JSON.stringify({ initial, snapshots })).toBe(before);
      const continued = next(initial, snapshots, 'resume-alignment');
      expect(planGenerationRecovery('content', continued, snapshots)).toMatchObject({ available: false, action: 'inspect' });
    });
  it('does not grant a content replay to an unknown provider request on service failure', () => {
    const snapshots = attempted();
    snapshots.failureMetadata = { code: 'SERVICE_BUSY', artifactId: 'page-2', stage: 'content' };
    expect(planGenerationRecovery('content', job(), snapshots)).toMatchObject({
      category: 'infrastructure', strategy: 'targeted-repair', requestState: 'unknown', stage: 'content',
    });
  });
  it('uses the serialized machine code before legacy message matching', () => {
    expect(classifyGenerationRecoveryFailure('OPENPBL_COURSE_GENERATION_FAILURE_V1:' + JSON.stringify({
      code: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID', message: 'diagram capacity failed',
    }))).toBe('interactive');
  });
  it('does not present a saved-draft replay for missing or incomplete spoken sections', () => {
    const snapshots = saved({ spokenSections: [
      { step: 'course-design:spoken-section:1', state: { status: 'validated' } },
      { step: 'course-design-attempt:spoken-section:2', state: { attemptsStarted: 1 } },
      { step: 'design-authoring:spoken-section:2', state: { rawResponse: '{}', complete: false } },
    ] });
    expect(planGenerationRecovery('design', job(), snapshots)).toMatchObject({ artifactId: 'spoken-section:2', strategy: 'targeted-repair', requestState: 'incomplete' });
  });
  it('only skips replay for the exact unusable spoken response or a legacy mixed page array', () => {
    const rawResponse = JSON.stringify({ pages: [{ title: '可读的互动设计' }, 'title”:', '残缺的下一页'] });
    const snapshots = saved({ spokenSections: [
      { step: 'course-design:spoken-section:1', state: { status: 'validated' } },
      { step: 'design-authoring:spoken-section:2', state: { rawResponse, complete: true } },
    ] });
    expect(planGenerationRecovery('design', job({ error: '小节口播无法编译: 小节创作需要 JSON 对象' }), snapshots))
      .toMatchObject({ artifactId: 'spoken-section:2', strategy: 'targeted-repair', requestState: 'complete' });
    snapshots.failureMetadata = { code: INVALID_SPOKEN_SECTION_STRUCTURE, artifactId: 'spoken-section:2',
      responseFingerprint: fingerprintGenerationValue(rawResponse) };
    const failed = job({ error: 'pages[1] 必须是 JSON 对象' });
    expect(planGenerationRecovery('design', failed, snapshots))
      .toMatchObject({ artifactId: 'spoken-section:2', strategy: 'targeted-repair', requestState: 'complete' });
    snapshots.spokenSections![1]!.state = { rawResponse: '{"pages":[{"segments":[{"text":"新稿"}]}]}', complete: true };
    expect(planGenerationRecovery('design', failed, snapshots)).toMatchObject({ strategy: 'recompile', requestState: 'complete' });
  });
  it('requires confirmation when adopted sources changed and does not retry running jobs', () => {
    expect(planGenerationRecovery('content', job({ error: 'PREPARATION_SOURCE_CHANGED' }), attempted())).toMatchObject({ available: false, action: 'confirm-source' });
    expect(planGenerationRecovery('content', job({ status: 'running' }), attempted())).toMatchObject({ available: false, action: 'wait' });
  });
  it.each(['INVALID_API_KEY', 'INSUFFICIENT_BALANCE', 'IMAGE_PROVIDER_NOT_CONFIGURED', 'FORBIDDEN'])(
    'exposes the configuration entry for %s while retaining the explicit recovery command', (code) => {
      expect(planGenerationRecovery('content', job({ error: 'Provider request failed' }), saved({
        failureMetadata: { code, artifactId: 'page-2', stage: 'content' },
      }))).toMatchObject({ available: true, action: 'configure', category: 'configuration',
        artifactId: 'page-2', stage: 'content', remainingContentCalls: 2 });
    });
  it('does not turn a new authoring id or compiler diagnostic into a new source budget', () => {
    const first = generationRecoverySourceFingerprint(job().request);
    expect(generationRecoverySourceFingerprint({ ...job().request as object, authoringRequestId: 'replacement',
      managedRecoveryCount: 15, generationRecovery: { schemaVersion: 1, cycles: {} } })).toBe(first);
    expect(generationRecoverySourceFingerprint({ ...job().request as object, requirement: '新的确认范围' })).not.toBe(first);
  });
  it('does not let a stage for another input hide a newer failed request', () => {
    const snapshots = attempted();
    snapshots.stages = [{ pageKey: 'page-2', stage: 'content', inputFingerprint: 'old-input', modelFingerprint: 'old-model' }];
    expect(planGenerationRecovery('content', job(), snapshots)).toMatchObject({ artifactId: 'page-2', strategy: 'targeted-repair' });
  });
  it('resumes cancelled work under the same persisted resource budget', () => {
    const snapshots = attempted();
    const initial = job({ status: 'cancelled' });
    const first = next(initial, snapshots, 'cancel-recover-1');
    const second = next(first, snapshots, 'cancel-recover-2');
    expect(planGenerationRecovery('content', second, snapshots)).toMatchObject({ available: false, remainingContentCalls: 0 });
  });
  it('targets a failed auxiliary stage without reopening unrelated page requests', () => {
    const snapshots = attempted();
    snapshots.auxiliaryAuthoringStates = [{ key: 'search-query', attemptsStarted: 1, complete: false, rawResponse: 'partial query' }];
    expect(planGenerationRecovery('content', job({ error: '辅助阶段 search-query 首稿未完成' }), snapshots))
      .toMatchObject({ artifactId: 'aux:search-query', stage: 'search-query', strategy: 'targeted-repair', requestState: 'incomplete' });
  });
});
