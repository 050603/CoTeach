import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import type { Course } from '@/lib/session/types';
import type { Scene } from '@/lib/openmaic/types/stage';
import type { CourseGenerationJob } from './job-storage';
import type { PersistedCourseGenerationRequest } from './job-runner';
import * as manuscriptVisualActions from '@/lib/openmaic/generation/manuscript-visual-actions';
import { buildTeachingAnimationAuthoringCatalog, plannedFirstPassTeachingAnimationRules,
  structuredFirstPassTeachingAnimationRules, TEACHING_SINGLE_PASS_ANIMATION_AUTHORING_RULES,
  TEACHING_DESIGNED_ANIMATION_AUTHORING_RULES, teachingAnimationFirstPassBudgetReference } from '@/lib/openmaic/generation/manuscript-teaching-animations';
import { createCourseOutputBudget } from '@/lib/openmaic/generation/course-output-budget';
import { generationRecoveryState } from './recovery-policy';
import { animationManuscriptFingerprint } from '@/lib/openmaic/teaching-animation/resource';
import type { TeachingAnimationResource } from '@/lib/openmaic/teaching-animation/types';

const mocks = vi.hoisted(() => ({ course: {} as Course, job: {} as CourseGenerationJob,
  classroom: {} as { id: string; revision: number; stage: object; scenes: Scene[] }, states: new Map<string, unknown>(),
  calls: vi.fn(), replace: vi.fn(), update: vi.fn(), persist: vi.fn(), audit: vi.fn(), resolve: vi.fn(), poster: vi.fn(), prompt: vi.fn(), response: '', fail: false,
  recoveryCalls: [] as Array<{ cycleId: string }>, readFailure: false }));
vi.mock('@/lib/session/server-store', () => ({ getCourse: async () => {
  if (mocks.readFailure) throw Object.assign(new Error('database temporarily unavailable'), { code: 'P1001' });
  return mocks.course;
},
  updateCourse: async (_id: string, fn: (course: Course) => Course) => { mocks.course = fn(mocks.course); } }));
vi.mock('@/lib/course-generation/job-storage', () => ({ contentGenerationJobs: { findUnique: async () => mocks.job,
  replace: (...args: unknown[]) => mocks.replace(...args), update: (...args: unknown[]) => mocks.update(...args) } }));
vi.mock('@/lib/openmaic/server/classroom-storage', () => ({ readClassroom: async () => mocks.classroom,
  persistClassroom: (...args: unknown[]) => mocks.persist(...args) }));
vi.mock('@/lib/db/client', () => ({ prisma: { generationCheckpoint: { findUnique: async ({ where }: { where: { jobId_step: { step: string } } }) => {
  const state = mocks.states.get(where.jobId_step.step); return state ? { state } : null;
} } } }));
vi.mock('./checkpoint-storage', () => ({ countGenerationRecoveryCalls: async (_job: string, cycleId: string) => mocks.recoveryCalls.filter(row => row.cycleId === cycleId).length,
  saveGenerationCheckpoint: async (_id: string, step: string, state: unknown, options: { executionId?: string }) => {
    expect(options.executionId).toBe('execution'); mocks.states.set(step, structuredClone(state));
  } }));
vi.mock('@/lib/openmaic/server/resolve-model', () => ({ resolveModel: (...args: unknown[]) => mocks.resolve(...args) }));
vi.mock('@/lib/openmaic/server/provider-config', () => ({ resolveServerThinkingConfig: () => ({ enabled: true, budgetTokens: 12000 }) }));
vi.mock('@/lib/openmaic/server/course-generation-ai-call', () => ({
  createCourseGenerationAiCall: (options: unknown) => { mocks.calls(options); return vi.fn(); },
  withCourseGenerationAiCallContext: (_call: unknown, context: { onAttemptStarting: () => Promise<void>;
    onResponse: (value: { text: string; complete: boolean }) => Promise<void> }) => async (system: string, prompt: string) => {
    mocks.prompt(system, prompt);
    await context.onAttemptStarting();
    if (mocks.fail) throw new Error('network timeout');
    await context.onResponse({ text: mocks.response, complete: true }); return mocks.response;
  },
}));
vi.mock('@/lib/openmaic/teaching-animation/browser-audit', () => ({ auditTeachingAnimationInBrowser: (...args: unknown[]) => mocks.audit(...args) }));
vi.mock('@/lib/openmaic/server/animation-slide-poster', () => ({ createTeachingAnimationPosterSlide: (...args: unknown[]) => mocks.poster(...args) }));

import { queueTeachingAnimationResourceRepair, runTeachingAnimationResourceRepair, validateAnimationResourceRepair,
  continueTeachingAnimationResourceRecovery, teachingAnimationResourceRecoveryCapability, recoverTeachingAnimationResource } from './teaching-animation-resource-repair';
import { teachingAnimationRepairDiagnostics } from './teaching-animation-resource-state';

const text = '先看条件。随后比较。返回课件。';
const basis = '依据条件进行比较。';
const at = (quote: string) => ({ speechId: 'speech', speechAnchor: { quote, occurrence: 0 } });
function resource(): TeachingAnimationResource {
  return { kind: 'teaching-animation', version: 1, id: 'page:teaching-animation-0001', title: '比较条件',
    question: '条件如何影响结果？', rationale: '展示比较关系', sourceBasis: [basis], visualIdea: '同一对象比较',
    manuscriptFingerprint: animationManuscriptFingerprint([{ id: 'speech', text }]), width: 1280, height: 720,
    layers: [{ id: 'given', kind: 'text', label: '原始条件', text: '条件', fontSize: 32, width: 400, height: 60 }],
    beats: [{ id: 'given', goal: '建立前提', explanation: basis, durationMs: 800, ...at('先看条件'), poses: [{ layerId: 'given', x: 100, y: 100 }] },
      { id: 'compare', goal: '比较结果', explanation: basis, durationMs: 800, ...at('随后比较'), poses: [{ layerId: 'given', x: 200, y: 100 }] }],
    exit: at('返回课件') };
}
function scene(): Scene {
  return { id: 'scene', outlineId: 'page', title: '比较', type: 'slide', content: { type: 'slide', canvas: { elements: [] } },
    actions: [{ id: 'speech', type: 'speech', text, audioUrl: '/saved-audio.wav', audioDurationSec: 9,
      speechAlignment: { status: 'aligned' } }, { id: 'cue', type: 'spotlight', elementId: 'ppt', speechId: 'speech' }],
    teachingAnimations: [resource()], teachingAnimationDiagnostics: ['对象遮挡'],
    teachingAnimationAudits: [{ resourceId: resource().id, status: 'checked', method: 'teaching-animation-player-chromium-v1', issues: ['对象遮挡'], framesChecked: 12 }] } as unknown as Scene;
}
function command() { return { outlineId: 'page', requestId: 'teacher-authorization-001', expectedVersion: 4, expectedCourseVersion: 7 }; }
beforeEach(() => {
  vi.clearAllMocks(); mocks.states.clear(); mocks.fail = false; mocks.recoveryCalls = []; mocks.readFailure = false;
  mocks.resolve.mockReset().mockResolvedValue({ model: {}, providerId: 'saved',
    modelInfo: { contextWindow: 200000, outputWindow: 64000 } });
  mocks.classroom = { id: 'original', revision: 2, stage: {}, scenes: [scene(), { ...scene(), id: 'healthy', outlineId: 'other' }] };
  mocks.course = { id: 'course', name: '比较', version: 7, aiLearningClassroomId: 'original', content: {
    knowledgePoints: [], _openmaicSceneOutlines: [{ id: 'page', title: '比较', type: 'slide', keyPoints: [], description: basis, order: 0 }],
  } } as unknown as Course;
  mocks.job = { id: 'job', courseId: 'course', version: 4, status: 'completed', executionId: null,
    request: { courseId: 'course', requirement: '保留事实', sceneOutlines: mocks.course.content._openmaicSceneOutlines,
      teachingSourceContext: basis, generationModelString: 'saved:model', teachingAnimationPolicy: 'teaching-animation-v1' },
    tokenUsage: 12345, tokenUsageCalls: 3, result: { id: 'original' } } as unknown as CourseGenerationJob;
  mocks.replace.mockImplementation(({ where, data }) => {
    if (where.version !== mocks.job.version || where.status !== mocks.job.status) throw new Error('GENERATION_JOB_NOT_FOUND');
    mocks.job = { ...mocks.job, ...data, version: mocks.job.version + 1 }; return mocks.job;
  });
  mocks.update.mockImplementation(({ data }) => { mocks.job = { ...mocks.job, ...data, version: 7 }; return mocks.job; });
  mocks.response = JSON.stringify({ pageId: 'page', cues: [], teachingAnimations: [resource()] });
  mocks.audit.mockImplementation(async (resource) => ({ resourceId: resource.id, status: 'checked',
    method: 'teaching-animation-player-chromium-v1', issues: [], framesChecked: 12 }));
  mocks.poster.mockReset().mockResolvedValue({ elements: [{ id: 'new-final-frame', type: 'image',
    src: '/new-final-frame.png', left: 0, top: 0, width: 1000, height: 562.5, rotate: 0, fixedRatio: true }] });
});
describe('teacher explanation guidance during isolated resource recovery', () => {
  it.each([undefined, 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring',
    'course-first-pass-v58-teacher-explanation-and-guidance', 'course-first-pass-v59-ppt-case-context-planning'] as const)(
    'retains saved narration and applies only the pinned guidance contract: %s', async generationPolicyVersion => {
      mocks.job.request = { ...mocks.job.request as Prisma.JsonObject,
        ...(generationPolicyVersion ? { generationPolicyVersion } : {}) };
      const original = structuredClone(mocks.classroom);
      const author = vi.spyOn(manuscriptVisualActions, 'generateManuscriptVisualActions').mockImplementationOnce(async input => {
        expect(input.teacherExplanationGuidance).toBe(generationPolicyVersion === 'course-first-pass-v58-teacher-explanation-and-guidance'
          || generationPolicyVersion === 'course-first-pass-v59-ppt-case-context-planning' ? true : undefined);
        expect(input.narration.segments.map(segment => ({ id: segment.id, text: segment.text })))
          .toEqual([{ id: 'speech', text }]);
        throw new Error('guidance-contract-observed');
      });
      try {
        await expect(runTeachingAnimationResourceRepair(await queued(), new AbortController().signal))
          .rejects.toThrow('guidance-contract-observed');
        expect(mocks.calls).not.toHaveBeenCalled();
        expect(mocks.classroom).toEqual(original);
      } finally { author.mockRestore(); }
    });
});

function markAnimationPage() {
  const page = mocks.classroom.scenes[0];
  page.teachingSurface = 'animation';
  if (page.content.type !== 'slide') throw new Error('missing slide');
  page.content.canvas.id = 'original-canvas';
  page.content.canvas.background = { type: 'image', image: { src: '/old-unused-background.png', size: 'cover' } };
  page.content.canvas.elements = [{ id: 'old-poster', type: 'image', src: '/old-final-frame.png',
    left: 0, top: 0, width: 1000, height: 562.5, rotate: 0, fixedRatio: true }];
  return page;
}
async function queued() {
  const job = await queueTeachingAnimationResourceRepair(mocks.course, command());
  return { ...job, status: 'running', executionId: 'execution' } as CourseGenerationJob;
}
async function completeRejectedRepair(spent = 2) {
  const job = await queued();
  mocks.audit.mockImplementation(async (resource) => ({ resourceId: resource.id, status: 'checked',
    method: 'teaching-animation-player-chromium-v1', issues: ['旧布局诊断'], framesChecked: 12 }));
  await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal))
    .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
  mocks.job = { ...job, status: 'failed', version: 6, executionId: null, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
  const current = generationRecoveryState(job.request).current!;
  mocks.recoveryCalls = Array.from({ length: spent }, () => ({ cycleId: current.cycleId }));
  mocks.audit.mockImplementation(async (resource) => ({ resourceId: resource.id, status: 'checked',
    method: 'teaching-animation-player-chromium-v1', issues: [], framesChecked: 12 }));
  mocks.calls.mockClear();
  return { current, prefix: `animation-resource-repair:v1:${current.cycleId}:targeted-repair:` };
}

describe('durable animation resource recovery', () => {
  it.each([
    ['teaching-animation-v5', 'planned-first-pass-v1'],
    ['teaching-animation-v6', 'planned-first-pass-v2'],
    ['teaching-animation-v5', 'planned-ppt-routing-v1'],
    ['teaching-animation-v6', undefined],
    ['teaching-animation-v5', undefined],
  ] as const)('retains the original output allowance and exact saved repair data for %s / %s', async (teachingAnimationPolicy, teachingAnimationAuthoringVersion) => {
    const original = mocks.job.request as unknown as PersistedCourseGenerationRequest;
    original.teachingAnimationPolicy = teachingAnimationPolicy;
    if (teachingAnimationAuthoringVersion) original.teachingAnimationAuthoringVersion = teachingAnimationAuthoringVersion;
    mocks.resolve.mockResolvedValue({ model: {}, providerId: 'saved', modelInfo: { contextWindow: 1_000_000, outputWindow: 200_000 } });
    const structured = teachingAnimationAuthoringVersion === 'planned-first-pass-v2';
    const compact = teachingAnimationAuthoringVersion === 'planned-first-pass-v1' || structured || teachingAnimationPolicy === 'teaching-animation-v6';
    const source = '保留完整条件、真实关系和适用边界。'.repeat(800);
    const sourceValue = compact ? { sourceId: 'source-original' } : source;
    const structuredCatalog = structured ? buildTeachingAnimationAuthoringCatalog({
      adoptedOriginalSources: source, sourceClaims: [source, source], prerequisiteNodeIds: ['saved-prerequisite'],
    }, { pageId: 'page', segments: [{ id: 'speech', text, pageId: 'page', semanticIds: [] }] }, {
      partitionSourcePassages: true, preserveSourceStructure: true,
    }) : undefined;
    const prompt = JSON.stringify({ pageId: 'page', segments: [{ id: 'speech', text }],
      ...(structuredCatalog ? { ...structuredCatalog, authoringContractRevision: teachingAnimationAuthoringVersion }
        : { sourceEvidence: { adoptedOriginalSources: sourceValue, sourceClaims: [sourceValue, sourceValue] },
          ...(compact ? { sourceCatalog: [{ id: 'source-original', text: source }], anchorCatalog: [],
            authoringContractRevision: teachingAnimationAuthoringVersion ?? 'single-pass-owned-formulas-v4' }
            : { adoptedSourcePassages: [source] }) }),
    });
    const system = (structured ? structuredFirstPassTeachingAnimationRules(true)
      : teachingAnimationAuthoringVersion === 'planned-first-pass-v1' ? plannedFirstPassTeachingAnimationRules(false)
      : teachingAnimationPolicy === 'teaching-animation-v6' ? TEACHING_SINGLE_PASS_ANIMATION_AUTHORING_RULES
        : TEACHING_DESIGNED_ANIMATION_AUTHORING_RULES).join('\n\n');
    const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
    const author = vi.spyOn(manuscriptVisualActions, 'generateManuscriptVisualActions').mockImplementationOnce(async input => {
      await input.aiCall(system, prompt);
      throw new Error('isolated-after-budget-recording');
    });
    try {
      const job = await queued();
      await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toThrow('isolated-after-budget-recording');
      expect(mocks.prompt).toHaveBeenCalledOnce();
      const [actualSystem, actualPrompt] = mocks.prompt.mock.calls[0] as [string, string];
      expect(actualSystem.startsWith(system)).toBe(true);
      expect(actualPrompt.startsWith(prompt)).toBe(true);
      const systemSuffix = actualSystem.slice(system.length), promptSuffix = actualPrompt.slice(prompt.length);
      expect(systemSuffix).toContain('\nLOCAL_SAVED_ANIMATION_REPAIR:');
      expect(promptSuffix.startsWith('\nSAVED_ANIMATION_REPAIR_DATA\n')).toBe(true);
      expect(JSON.parse(promptSuffix.slice('\nSAVED_ANIMATION_REPAIR_DATA\n'.length))).toEqual({
        method: generationRecoveryState(job.request).current!.strategy,
        existingAnimations: mocks.classroom.scenes[0].teachingAnimations,
        diagnostics: teachingAnimationRepairDiagnostics(mocks.classroom.scenes[0]),
      });
      const options = mocks.calls.mock.calls[0][0];
      expect(options.thinking).toEqual({ enabled: true, budgetTokens: 12000 });
      expect(options.maxRetries).toBe(0);
      const budget = createCourseOutputBudget({ resource: 'teaching-animation', modelOutputWindow: 200_000, thinking: options.thinking });
      const actualBudget = budget(actualSystem, actualPrompt);
      const originalBudget = budget(reference.system + systemSuffix, reference.prompt + promptSuffix);
      const additionalBudgets = (reference.additionalReferences ?? []).map(previous =>
        budget(previous.system + systemSuffix, previous.prompt + promptSuffix));
      const repairBudget = options.outputBudget(actualSystem, actualPrompt);
      expect(repairBudget).toBe(Math.max(actualBudget, originalBudget, ...additionalBudgets));
      if (structured) {
        expect(reference.additionalReferences).toEqual(expect.arrayContaining([
          expect.objectContaining({ system: expect.stringMatching(/^PLANNED_FIRST_PASS_ANIMATION_V1:/) }),
        ]));
        for (const previousBudget of additionalBudgets) expect(repairBudget).toBeGreaterThanOrEqual(previousBudget);
      }
      if (compact) expect(originalBudget).toBeGreaterThan(actualBudget);
      else expect(originalBudget).toBe(actualBudget);
      expect([...mocks.states.entries()].find(([step]) => step.endsWith(':authoring'))?.[1]).toMatchObject({
        complete: true, text: mocks.response,
      });
    } finally { author.mockRestore(); }
  });
  it.each([undefined, 'planned-first-pass-v1', 'planned-first-pass-v2', 'planned-ppt-routing-v1'] as const)('passes through the saved authoring version %s during explicit resource recovery', async (teachingAnimationAuthoringVersion) => {
    const original = mocks.job.request as unknown as PersistedCourseGenerationRequest;
    if (teachingAnimationAuthoringVersion) original.teachingAnimationAuthoringVersion = teachingAnimationAuthoringVersion;
    const job = await queued();
    const persisted = job.request as unknown as PersistedCourseGenerationRequest;
    expect(persisted.teachingAnimationAuthoringVersion).toBe(teachingAnimationAuthoringVersion);
    expect(Object.hasOwn(persisted, 'teachingAnimationAuthoringVersion')).toBe(Boolean(teachingAnimationAuthoringVersion));
    const author = vi.spyOn(manuscriptVisualActions, 'generateManuscriptVisualActions')
      .mockRejectedValueOnce(new Error('isolated-before-authoring'));
    try {
      await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toThrow('isolated-before-authoring');
      expect(author).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teachingAnimationAuthoringVersion }));
      expect(mocks.prompt).not.toHaveBeenCalled();
    } finally { author.mockRestore(); }
  });
  it('rejects whiteboard generation for a course that opted out before spending a call', async () => {
    (mocks.job.request as unknown as PersistedCourseGenerationRequest).enableInteractiveWhiteboard = false;
    await expect(queueTeachingAnimationResourceRepair(mocks.course, command()))
      .rejects.toMatchObject({ code: 'ANIMATION_POLICY_UNAVAILABLE' });
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.calls).not.toHaveBeenCalled();
  });
  it('queues only the target and preserves usage, raw checkpoints, original policy and request receipt', async () => {
    await queued();
    expect(mocks.replace).toHaveBeenCalledWith(expect.objectContaining({ checkpointPolicy: { steps: [] },
      data: expect.objectContaining({ request: expect.objectContaining({ teachingAnimationPolicy: 'teaching-animation-v1',
        updateTarget: expect.objectContaining({ kind: 'teaching-animation', affectedOutlineIds: ['page'], baseClassroomRevision: 2 }) }) }) }));
    expect(mocks.replace.mock.calls[0][0].data).not.toHaveProperty('tokenUsage');
    await queueTeachingAnimationResourceRepair(mocks.course, command());
    expect(mocks.replace).toHaveBeenCalledOnce(); expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('saves raw before parsing and generates a measured candidate without changing live speech, cues, media or other pages', async () => {
    const job = await queued(); const before = structuredClone(mocks.classroom);
    await runTeachingAnimationResourceRepair(job, new AbortController().signal);
    expect(mocks.calls).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: 'scene-actions', maxRetries: 0,
      requireResponsePersistence: true, thinking: { enabled: true, budgetTokens: 12000 } }));
    expect([...mocks.states.entries()].find(([step]) => step.endsWith(':authoring'))?.[1]).toMatchObject({ complete: true, text: mocks.response });
    const candidate = mocks.persist.mock.calls[0][0];
    expect(candidate.scenes[0].content).toEqual(before.scenes[0].content);
    expect(candidate.scenes[0].actions).toEqual(before.scenes[0].actions);
    expect(candidate.scenes[1]).toEqual(before.scenes[1]);
    expect(candidate.scenes[0].teachingAnimationDiagnostics).toEqual([]);
    expect(mocks.course.aiLearningClassroomId).toBe('original');
    expect(mocks.course.content.designWorkspaceRevision?.candidateUpdates?.[0]).toMatchObject({ baseClassroomRevision: 2, affectedOutlineIds: ['page'] });
    expect(mocks.update.mock.calls[0][0].where).toEqual({ id: 'job', status: 'running', executionId: 'execution' });
  });

  it.each([undefined, 'planned-first-pass-v1', 'planned-first-pass-v2', 'planned-ppt-routing-v1'] as const)(
    'replays a complete saved response for %s after restart without calling the provider again', async (teachingAnimationAuthoringVersion) => {
    const original = mocks.job.request as unknown as PersistedCourseGenerationRequest;
    if (teachingAnimationAuthoringVersion) original.teachingAnimationAuthoringVersion = teachingAnimationAuthoringVersion;
    const job = await queued();
    await runTeachingAnimationResourceRepair(job, new AbortController().signal);
    mocks.calls.mockClear(); mocks.persist.mockClear();
    await runTeachingAnimationResourceRepair(job, new AbortController().signal);
    expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.persist).toHaveBeenCalledOnce();
  });
  it('derives the animation repair candidate poster from the new resources while preserving original speech, page identity and healthy pages', async () => {
    const original = markAnimationPage();
    original.actions!.unshift({ id: 'silent-record', type: 'speech', text: ' ' });
    const before = structuredClone(mocks.classroom);
    const originalContent = before.scenes[0].content;
    if (originalContent.type !== 'slide') throw new Error('missing slide');
    const job = await queued(); await runTeachingAnimationResourceRepair(job, new AbortController().signal);
    const candidate = mocks.persist.mock.calls[0][0];
    expect(candidate.scenes[0].content.canvas).toEqual({ ...originalContent.canvas, background: undefined,
      elements: (await mocks.poster.mock.results[0].value).elements });
    expect(candidate.scenes[0].actions).toEqual(before.scenes[0].actions);
    expect(candidate.scenes[0].id).toBe(before.scenes[0].id);
    expect(candidate.scenes[1]).toEqual(before.scenes[1]); expect(mocks.classroom).toEqual(before);
    expect(mocks.poster).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      resourceClassroomId: candidate.id, resources: candidate.scenes[0].teachingAnimations,
      outline: expect.objectContaining({ teachingBrief: expect.objectContaining({ teachingPlan: expect.objectContaining({ teachingSurface: 'animation' }) }) }),
    }));
    expect(mocks.prompt.mock.calls[0][0]).toContain('ANIMATION_ONLY_TEACHING_PAGE');
    expect(mocks.prompt.mock.calls[0][1]).not.toContain('old-final-frame.png');
    expect(mocks.prompt.mock.calls[0][1]).not.toContain('old-unused-background.png');
    expect([...mocks.states.entries()].find(([step]) => step.endsWith(':poster'))?.[1]).toMatchObject({ status: 'complete' });
  });
  it('uses the original speech execution order when choosing the last repaired animation for the poster', async () => {
    const page = markAnimationPage(); const completeSpeech = text + '接着观察。最后整理。全部结束。';
    if (page.actions![0].type !== 'speech') throw new Error('missing speech');
    page.actions![0].text = completeSpeech;
    const first = resource(), last = resource(); first.id = 'page:teaching-animation-0002';
    last.beats[0].speechAnchor = { quote: '接着观察', occurrence: 0 };
    last.beats[1].speechAnchor = { quote: '最后整理', occurrence: 0 };
    last.exit.speechAnchor = { quote: '全部结束', occurrence: 0 };
    for (const entry of [first, last]) entry.manuscriptFingerprint = animationManuscriptFingerprint([{ id: 'speech', text: completeSpeech }]);
    page.teachingAnimations = [last, first];
    mocks.response = JSON.stringify({ pageId: 'page', cues: [], teachingAnimations: [last, first] });
    await runTeachingAnimationResourceRepair(await queued(), new AbortController().signal);
    expect(mocks.poster.mock.calls[0][0].resources.map((entry: TeachingAnimationResource) => entry.id)).toEqual([first.id, last.id]);
    expect(mocks.persist.mock.calls[0][0].scenes[0].actions).toEqual(page.actions);
  });
  it.each(['ppt', 'mixed'] as const)('keeps the ordinary PPT content unchanged for a %s repair', async teachingSurface => {
    mocks.classroom.scenes[0].teachingSurface = teachingSurface;
    const original = structuredClone(mocks.classroom.scenes[0]);
    await runTeachingAnimationResourceRepair(await queued(), new AbortController().signal);
    expect(mocks.persist.mock.calls[0][0].scenes[0].content).toEqual(original.content);
    expect(mocks.poster).not.toHaveBeenCalled();
  });
  it('resumes only the failed poster from saved validated compiled output even after the content budget is exhausted', async () => {
    markAnimationPage(); const job = await queued();
    mocks.poster.mockRejectedValueOnce(new Error('Chromium timeout'));
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toThrow('Chromium timeout');
    expect(mocks.persist).not.toHaveBeenCalled();
    const current = generationRecoveryState(job.request).current!;
    const prefix = `animation-resource-repair:v1:${current.cycleId}:targeted-repair:`;
    const raw = structuredClone(mocks.states.get(prefix + 'authoring'));
    const compiled = structuredClone(mocks.states.get(prefix + 'candidate'));
    mocks.job = { ...job, status: 'failed', version: 6, executionId: null, error: 'Chromium timeout' };
    mocks.recoveryCalls = [{ cycleId: current.cycleId }, { cycleId: current.cycleId }];
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ strategy: 'resume', available: true, remainingContentCalls: 0 });
    mocks.calls.mockClear(); mocks.audit.mockClear(); mocks.poster.mockClear(); mocks.resolve.mockClear();
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-poster-only');
    expect(generationRecoveryState(replay.request).current?.strategy).toBe('resume');
    await runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal);
    expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.poster).toHaveBeenCalledOnce(); expect(mocks.persist).toHaveBeenCalledOnce();
    expect(mocks.states.get(prefix + 'authoring')).toEqual(raw);
    expect(mocks.states.get(prefix + 'candidate')).toEqual(compiled);
    expect(generationRecoveryState(replay.request).cycles[current.cycleId].attempts.some(attempt => attempt.strategy === 'recompile')).toBe(false);
  });
  it('never falls through to a model request if a poster-only resume loses its validated compiled draft', async () => {
    markAnimationPage(); const job = await queued();
    mocks.poster.mockRejectedValueOnce(new Error('Chromium timeout'));
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toThrow('Chromium timeout');
    mocks.job = { ...job, status: 'failed', version: 6, executionId: null, error: 'Chromium timeout' };
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-poster-missing-draft');
    for (const step of mocks.states.keys()) if (step.endsWith(':candidate')) mocks.states.delete(step);
    mocks.calls.mockClear(); mocks.audit.mockClear(); mocks.poster.mockClear();
    await expect(runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_POSTER_UNAVAILABLE' });
    expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.poster).not.toHaveBeenCalled(); expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('offers one durable deterministic recompile after both content calls are spent and keeps the budget exhausted', async () => {
    const { current, prefix } = await completeRejectedRepair();
    const raw = structuredClone(mocks.states.get(prefix + 'authoring'));
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({
      available: true, strategy: 'recompile', requestState: 'complete', remainingContentCalls: 0,
    });
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-recompile-001');
    const state = generationRecoveryState(replay.request);
    expect(state.current).toMatchObject({ strategy: 'recompile', replayStrategy: 'targeted-repair', cycleId: current.cycleId });
    expect(state.cycles[current.cycleId].attempts.filter((attempt) => attempt.strategy === 'recompile')).toHaveLength(1);
    await runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal);
    expect(mocks.calls).not.toHaveBeenCalled();
    expect(mocks.recoveryCalls).toHaveLength(2);
    expect(mocks.states.get(prefix + 'authoring')).toEqual(raw);
    expect(mocks.states.has(`animation-resource-repair:v1:${current.cycleId}:recompile:candidate`)).toBe(true);
    expect(mocks.persist).toHaveBeenCalledOnce();
  });

  it('does not default or spend a recovery receipt when the original task lacks a pinned model', async () => {
    delete (mocks.job.request as unknown as PersistedCourseGenerationRequest).generationModelString;
    const before = structuredClone(mocks.job);
    await expect(queueTeachingAnimationResourceRepair(mocks.course, command()))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_MODEL_REQUIRED', status: 409 });
    expect(mocks.job).toEqual(before);
    expect(mocks.replace).not.toHaveBeenCalled(); expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('reports missing pinned configuration on a failed repair without adding a strategy or changing the call budget', async () => {
    await completeRejectedRepair();
    delete (mocks.job.request as unknown as PersistedCourseGenerationRequest).generationModelString;
    const before = structuredClone(mocks.job), calls = structuredClone(mocks.recoveryCalls);
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job))
      .toMatchObject({ available: false, action: 'configure', category: 'configuration' });
    await expect(recoverTeachingAnimationResource(mocks.job, 'teacher-config-missing'))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_MODEL_REQUIRED', status: 409 });
    expect(mocks.job).toEqual(before); expect(mocks.recoveryCalls).toEqual(calls);
    expect(mocks.replace).toHaveBeenCalledOnce(); expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('resolves only the pinned configuration before CAS when a configuration failure is recovered', async () => {
    await completeRejectedRepair();
    mocks.job.error = 'INVALID_API_KEY 401';
    const before = structuredClone(mocks.job), calls = structuredClone(mocks.recoveryCalls);
    mocks.resolve.mockRejectedValueOnce(Object.assign(new Error('invalid credential'), { code: 'INVALID_API_KEY' }));
    await expect(recoverTeachingAnimationResource(mocks.job, 'teacher-config-unfixed'))
      .rejects.toMatchObject({ code: 'INVALID_API_KEY' });
    expect(mocks.resolve).toHaveBeenLastCalledWith({ modelString: 'saved:model' });
    expect(mocks.job).toEqual(before); expect(mocks.recoveryCalls).toEqual(calls);
    expect(mocks.replace).toHaveBeenCalledOnce(); expect(mocks.calls).not.toHaveBeenCalled();
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-config-fixed');
    expect(generationRecoveryState(replay.request).current?.strategy).toBe('recompile');
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('selects the complete saved strategy with fewer compiled and real browser issues', async () => {
    const { prefix } = await completeRejectedRepair();
    const alternate = prefix.replace(':targeted-repair:', ':alternate-generation:');
    const candidate = structuredClone(mocks.states.get(prefix + 'candidate')) as { fingerprint: string; compiled: {
      issues: unknown[]; teachingAnimationAudits: Array<{ issues: string[] }> } };
    candidate.compiled.issues = [];
    candidate.compiled.teachingAnimationAudits.forEach((audit) => { audit.issues = []; });
    mocks.states.set(alternate + 'candidate', candidate);
    mocks.states.set(alternate + 'authoring', structuredClone(mocks.states.get(prefix + 'authoring')));
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-recompile-best');
    expect(generationRecoveryState(replay.request).current).toMatchObject({ strategy: 'recompile', replayStrategy: 'alternate-generation' });
    await runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal);
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'partial', 'started-with-text', 'different-model', 'different-scene'])(
    'does not offer or purchase a recompile for %s raw data', async (failure) => {
      const { prefix } = await completeRejectedRepair();
      const raw = mocks.states.get(prefix + 'authoring') as Record<string, unknown>;
      if (failure === 'unknown') { raw.complete = false; delete raw.text; raw.status = 'started'; }
      if (failure === 'partial') raw.complete = false;
      if (failure === 'started-with-text') raw.status = 'started';
      if (failure === 'different-model') (mocks.job.request as unknown as PersistedCourseGenerationRequest).generationModelString = 'another:model';
      if (failure === 'different-scene') {
        const original = mocks.classroom.scenes[0];
        expect(original?.actions).toBeDefined();
        original!.actions!.push({ id: 'edited', type: 'speech', text: '另一段讲解。' });
      }
      expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ available: false, remainingContentCalls: 0 });
      await expect(recoverTeachingAnimationResource(mocks.job, 'teacher-invalid-replay'))
        .rejects.toMatchObject({ code: 'GENERATION_RECOVERY_BUDGET_EXHAUSTED' });
      expect(mocks.calls).not.toHaveBeenCalled();
    });

  it.each(['missing', 'partial', 'unknown'])(
    'never falls through to the provider when selected recompile data is %s at execution time', async (failure) => {
      const { prefix } = await completeRejectedRepair();
      const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-recompile-guard');
      const raw = mocks.states.get(prefix + 'authoring') as Record<string, unknown>;
      if (failure === 'missing') mocks.states.delete(prefix + 'authoring');
      else { raw.complete = false; if (failure === 'unknown') delete raw.text; }
      await expect(runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal))
        .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_REPLAY_UNAVAILABLE' });
      expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.persist).not.toHaveBeenCalled();
    });

  it('returns one receipt for simultaneous duplicate replay commands and rejects a stale new command', async () => {
    const { current } = await completeRejectedRepair();
    const original = mocks.job;
    const [first, duplicate] = await Promise.all([
      recoverTeachingAnimationResource(original, 'teacher-recompile-duplicate'),
      recoverTeachingAnimationResource(original, 'teacher-recompile-duplicate'),
    ]);
    expect(first.version).toBe(duplicate.version);
    expect(generationRecoveryState(mocks.job.request).cycles[current.cycleId].attempts
      .filter((attempt) => attempt.strategy === 'recompile')).toHaveLength(1);
    await expect(recoverTeachingAnimationResource(original, 'teacher-stale-recompile'))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_SOURCE_CHANGED' });
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('does not loop or buy another result when the current compiler still rejects a replay after exhausted content calls', async () => {
    const { current } = await completeRejectedRepair();
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-recompile-still-invalid');
    mocks.audit.mockResolvedValue({ resourceId: resource().id, status: 'checked', issues: ['仍然遮挡'], framesChecked: 12 });
    await expect(runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    mocks.job = { ...replay, status: 'failed', version: replay.version + 1, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ available: false, remainingContentCalls: 0 });
    expect(await continueTeachingAnimationResourceRecovery('course')).toBeNull();
    await expect(recoverTeachingAnimationResource(mocks.job, 'teacher-recompile-again'))
      .rejects.toMatchObject({ code: 'GENERATION_RECOVERY_BUDGET_EXHAUSTED' });
    expect(generationRecoveryState(mocks.job.request).cycles[current.cycleId].attempts
      .filter((attempt) => attempt.strategy === 'recompile')).toHaveLength(1);
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('can automatically replay once and then use a distinct alternate only while one content slot remains', async () => {
    await completeRejectedRepair(1);
    const replay = await continueTeachingAnimationResourceRecovery('course');
    expect(generationRecoveryState(replay!.request).current).toMatchObject({ strategy: 'recompile', replayStrategy: 'targeted-repair' });
    mocks.job = { ...replay!, status: 'failed', version: replay!.version + 1, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    const alternate = await continueTeachingAnimationResourceRecovery('course');
    expect(generationRecoveryState(alternate!.request).current?.strategy).toBe('alternate-generation');
    expect(mocks.calls).not.toHaveBeenCalled();
    expect(mocks.recoveryCalls).toHaveLength(1);
  });

  it.each(['unavailable', 'unverified-coverage'])('does not automatically buy or consume the explicit replay for %s-only audit failures', async failure => {
    const original = structuredClone(mocks.classroom);
    const job = await queued();
    mocks.audit.mockImplementation(async resource => failure === 'unavailable'
      ? { resourceId: resource.id, status: 'unavailable', method: 'teaching-animation-player-chromium-v2', issues: [], framesChecked: 0 }
      : { resourceId: resource.id, status: 'checked', method: 'teaching-animation-player-chromium-v2', issues: ['unverified paint capability'],
          diagnosticOnlyIssueIndexes: [0], framesChecked: 12 });
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    const current = generationRecoveryState(job.request).current!;
    const rawStep = `animation-resource-repair:v1:${current.cycleId}:targeted-repair:authoring`;
    const raw = structuredClone(mocks.states.get(rawStep));
    mocks.job = { ...job, status: 'failed', version: 6, executionId: null, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    mocks.recoveryCalls = [{ cycleId: current.cycleId }]; mocks.calls.mockClear();
    expect(await continueTeachingAnimationResourceRecovery('course')).toBeNull();
    expect(mocks.replace).toHaveBeenCalledOnce();
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ available: true, strategy: 'recompile',
      requestState: 'complete', remainingContentCalls: 1 });
    expect(generationRecoveryState(mocks.job.request).cycles[current.cycleId].attempts).toHaveLength(1);
    expect(mocks.classroom).toEqual(original); expect(mocks.states.get(rawStep)).toEqual(raw);
    expect(mocks.persist).not.toHaveBeenCalled(); expect(mocks.calls).not.toHaveBeenCalled();
    // The environment is fixed before the teacher explicitly resumes.
    mocks.audit.mockImplementation(async resource => ({ resourceId: resource.id, status: 'checked',
      method: 'teaching-animation-player-chromium-v2', issues: [], framesChecked: 12 }));
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-fixed-audit-environment');
    await runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal);
    expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.recoveryCalls).toHaveLength(1);
    expect(mocks.persist).toHaveBeenCalledOnce(); expect(mocks.states.get(rawStep)).toEqual(raw);
  });

  it('keeps audit-only failures inspectable after an unsuccessful explicit replay without falling through to paid alternatives', async () => {
    const job = await queued();
    mocks.audit.mockImplementation(async resource => ({ resourceId: resource.id, status: 'checked', method: 'teaching-animation-player-chromium-v2',
      issues: ['missing capability'], diagnosticOnlyIssueIndexes: [0], framesChecked: 12 }));
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    const current = generationRecoveryState(job.request).current!;
    mocks.job = { ...job, status: 'failed', version: 6, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    mocks.recoveryCalls = [{ cycleId: current.cycleId }]; mocks.calls.mockClear();
    const replay = await recoverTeachingAnimationResource(mocks.job, 'teacher-audit-still-unavailable');
    await expect(runTeachingAnimationResourceRepair({ ...replay, status: 'running', executionId: 'execution' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    mocks.job = { ...replay, status: 'failed', version: replay.version + 1, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ available: false, action: 'inspect', category: 'infrastructure', remainingContentCalls: 1 });
    expect(await continueTeachingAnimationResourceRecovery('course')).toBeNull();
    await expect(recoverTeachingAnimationResource(mocks.job, 'teacher-must-not-buy-for-audit'))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_AUDIT_UNAVAILABLE' });
    expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.recoveryCalls).toHaveLength(1); expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('keeps bounded alternate content repair available for a real browser issue mixed with diagnostic-only gaps', async () => {
    const job = await queued();
    mocks.audit.mockImplementation(async resource => ({ resourceId: resource.id, status: 'checked', method: 'teaching-animation-player-chromium-v2',
      issues: ['real overflow', 'missing capability'], diagnosticOnlyIssueIndexes: [1], framesChecked: 12 }));
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    const current = generationRecoveryState(job.request).current!;
    mocks.job = { ...job, status: 'failed', version: 6, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    mocks.recoveryCalls = [{ cycleId: current.cycleId }]; mocks.calls.mockClear();
    const replay = await continueTeachingAnimationResourceRecovery('course');
    expect(generationRecoveryState(replay!.request).current?.strategy).toBe('recompile');
    await expect(runTeachingAnimationResourceRepair({ ...replay!, status: 'running', executionId: 'execution' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    mocks.job = { ...replay!, status: 'failed', version: replay!.version + 1, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    const alternate = await continueTeachingAnimationResourceRecovery('course');
    expect(generationRecoveryState(alternate!.request).current?.strategy).toBe('alternate-generation');
    expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.recoveryCalls).toHaveLength(1);
  });

  it('never hides lost teaching facts behind otherwise diagnostic-only browser evidence', async () => {
    const job = await queued(); const changed = resource();
    if (changed.layers[0].kind === 'text') changed.layers[0].text = '另一个条件';
    mocks.response = JSON.stringify({ pageId: 'page', cues: [], teachingAnimations: [changed] });
    mocks.audit.mockImplementation(async resource => ({ resourceId: resource.id, status: 'checked', method: 'teaching-animation-player-chromium-v2',
      issues: ['unverified coverage'], diagnosticOnlyIssueIndexes: [0], framesChecked: 12 }));
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    const current = generationRecoveryState(job.request).current!;
    mocks.job = { ...job, status: 'failed', version: 6, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    mocks.recoveryCalls = [{ cycleId: current.cycleId }]; mocks.calls.mockClear();
    const replay = await continueTeachingAnimationResourceRecovery('course');
    expect(generationRecoveryState(replay!.request).current?.strategy).toBe('recompile');
    await expect(runTeachingAnimationResourceRepair({ ...replay!, status: 'running', executionId: 'execution' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED' });
    mocks.job = { ...replay!, status: 'failed', version: replay!.version + 1, error: 'ANIMATION_REPAIR_NOT_IMPROVED' };
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ available: true, strategy: 'alternate-generation' });
    expect(mocks.persist).not.toHaveBeenCalled(); expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('repairs with spoken segments only while preserving silent actions, all speech anchors and the exact playback manuscript identity', async () => {
    const original = mocks.classroom.scenes[0];
    expect(original?.actions).toBeDefined();
    original!.actions!.push({ id: 'silent-transition', type: 'speech', text: '' },
      { id: 'whitespace-transition', type: 'speech', text: ' \n\t ' });
    const before = structuredClone(original!);
    await runTeachingAnimationResourceRepair(await queued(), new AbortController().signal);
    const candidate = mocks.persist.mock.calls[0][0].scenes[0];
    expect(candidate.actions).toEqual(before.actions);
    expect(candidate.content).toEqual(before.content);
    expect(candidate.teachingAnimations[0].beats).toEqual(before.teachingAnimations![0].beats);
    expect(candidate.teachingAnimations[0].manuscriptFingerprint).toBe(animationManuscriptFingerprint(before.actions!.filter(
      (action): action is Extract<typeof action, { type: 'speech' }> => action.type === 'speech')));
  });

  it('retains an unknown request and never resends the same strategy', async () => {
    const job = await queued(); mocks.fail = true;
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toThrow('network timeout');
    mocks.fail = false; mocks.calls.mockClear();
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'LLM_RETRY_BUDGET_EXHAUSTED' });
    expect(mocks.calls).not.toHaveBeenCalled(); expect(mocks.persist).not.toHaveBeenCalled();
    expect(teachingAnimationRepairDiagnostics(mocks.classroom.scenes[0])).toContain('对象遮挡');
  });

  it.each(['unavailable', 'new-issue', 'deleted-fact', 'changed-anchor', 'empty'])(
    'retains the live draft when candidate has %s', async (failure) => {
      const job = await queued(); const candidate = resource();
      if (failure === 'deleted-fact') candidate.layers = [];
      if (failure === 'changed-anchor') candidate.beats[0].speechAnchor.quote = '随后比较';
      mocks.response = JSON.stringify({ pageId: 'page', cues: [], teachingAnimations: failure === 'empty' ? [] : [candidate] });
      if (failure === 'unavailable') mocks.audit.mockResolvedValue({ resourceId: resource().id, status: 'unavailable', issues: [], framesChecked: 0 });
      if (failure === 'new-issue') mocks.audit.mockResolvedValue({ resourceId: resource().id, status: 'checked', issues: ['新遮挡'], framesChecked: 12 });
      await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_NOT_IMPROVED', artifactId: 'page', stage: 'actions' });
      expect(mocks.calls).toHaveBeenCalledOnce(); expect(mocks.persist).not.toHaveBeenCalled();
      expect(mocks.classroom.scenes[0].teachingAnimationDiagnostics).toEqual(['对象遮挡']);
    });

  it('rejects a classroom edit and source revision before spending a content call', async () => {
    const job = await queued(); mocks.classroom.revision += 1;
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_SOURCE_CHANGED' });
    mocks.classroom.revision -= 1; mocks.course.content._openmaicSceneOutlines![0].title = '新确认的范围';
    await expect(runTeachingAnimationResourceRepair(job, new AbortController().signal)).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_SOURCE_CHANGED' });
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('blocks a third call across requests and restart while keeping original checkpoints', async () => {
    const job = await queued();
    const current = (job.request as unknown as { generationRecovery: { current: { cycleId: string } } }).generationRecovery.current;
    mocks.job = { ...job, status: 'failed', version: 6 };
    mocks.recoveryCalls = [{ cycleId: current.cycleId }, { cycleId: current.cycleId }];
    await expect(queueTeachingAnimationResourceRepair(mocks.course, { ...command(), requestId: 'another-explicit-command', expectedVersion: 6 }))
      .rejects.toMatchObject({ code: 'GENERATION_RECOVERY_BUDGET_EXHAUSTED' });
    expect(mocks.replace).toHaveBeenCalledOnce();
  });

  it('automatically uses one different method after the first paid request fails', async () => {
    const job = await queued(); const current = (job.request as unknown as { generationRecovery: { current: { cycleId: string } } }).generationRecovery.current;
    mocks.job = { ...job, status: 'failed', version: 6, error: 'invalid generated JSON' };
    mocks.recoveryCalls = [{ cycleId: current.cycleId }];
    const next = await continueTeachingAnimationResourceRecovery('course');
    expect((next?.request as unknown as { generationRecovery: { current: { strategy: string } } }).generationRecovery.current.strategy).toBe('alternate-generation');
  });

  it('keeps main recovery bound to the original classroom rather than adopting a changed baseline', async () => {
    const job = await queued(); mocks.job = { ...job, status: 'failed', version: 6 };
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ available: true, strategy: 'alternate-generation', remainingContentCalls: 1 });
    mocks.classroom.revision += 1;
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job)).toMatchObject({ available: false, action: 'confirm-source' });
    await expect(recoverTeachingAnimationResource(mocks.job, 'teacher-another-command')).rejects.toMatchObject({ code: 'ANIMATION_REPAIR_SOURCE_CHANGED' });
    expect(mocks.replace).toHaveBeenCalledOnce();
  });

  it('does not accept changed vector relations under a retained layer label', () => {
    const original = scene(); const saved = resource();
    saved.layers.push({ id: 'relation', kind: 'vector', label: '条件到结果', svg: '<path d="M0 0L100 100" stroke="black"/>', width: 200, height: 200 });
    original.teachingAnimations = [saved];
    const changed = structuredClone(saved);
    if (changed.layers[1].kind === 'vector') changed.layers[1].svg = '<circle cx="50" cy="50" r="20"/>';
    expect(() => validateAnimationResourceRepair(original, { actions: [], issues: [], teachingAnimations: [changed],
      teachingAnimationAudits: [{ resourceId: saved.id, status: 'checked', method: 'teaching-animation-player-chromium-v1', issues: [], framesChecked: 12 }] }))
      .toThrow('全部教学内容');
  });

  it('reports a transient database read failure without claiming the adopted source changed', async () => {
    const job = await queued(); mocks.job = { ...job, status: 'failed', version: 6 };
    mocks.readFailure = true;
    expect(await teachingAnimationResourceRecoveryCapability(mocks.job))
      .toMatchObject({ available: false, action: 'wait', category: 'infrastructure' });
    expect(mocks.calls).not.toHaveBeenCalled();
  });

  it('requires actual browser evidence even when a parsed candidate is structurally valid', () => {
    expect(() => validateAnimationResourceRepair(scene(), { actions: [], issues: [], teachingAnimations: [resource()] })).toThrow('实际播放器');
  });
});
