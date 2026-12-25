import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithGenerationExecution } from './execution-context';
import { isRecoveryAuthoringTarget, prepareAuthorizedRecoveryPrompt } from './recovery-authoring';
import type { GenerationRecoveryState } from './recovery-policy';
import { teachingAnimationFirstPassBudgetReference } from '@/lib/openmaic/generation/manuscript-teaching-animations';

const mocks = vi.hoisted(() => ({ history: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { generationCheckpoint: { findMany: mocks.history } } }));

function recovery(patch: Partial<NonNullable<GenerationRecoveryState['current']>> = {}) {
  return { cycleId: 'cycle', requestId: 'command', strategy: 'targeted-repair' as const,
    artifactId: 'page-2', stage: 'content', originalJobVersion: 8,
    failureDetail: 'unknown endpoint', automatic: false, ...patch };
}

describe('bounded recovery authoring scope', () => {
  beforeEach(() => { mocks.history.mockReset(); mocks.history.mockResolvedValue([{ state: { text: '完整原稿：事实、条件和例题', complete: true } }]); });
  it.each([
    ['aiDurationPlanning', 'ai-duration', 'ai-duration-planning', {}],
    ['classicOutline', 'classic-outline', 'classic-course-outline', {}],
    ['courseSeed', 'course-seed', 'course-seed', {}],
    ['aux:freeform-outlines', 'freeform-outlines', 'generate-classroom', {}],
    ['aux:agent-profiles', 'agent-profiles', 'agent-profiles', {}],
    ['aux:search-query', 'search-query', 'web-search-query-rewrite', {}],
    ['spoken-section:2', 'teaching-narration', 'teaching-narration', { sectionId: 'teaching-section-2' }],
    ['page-2', 'content', 'scene-content', { pageId: 'page-2' }],
    ['page-2', 'content', 'generate-classroom-interactive', { pageId: 'page-2' }],
    ['page-2', 'actions', 'scene-actions', { pageId: 'page-2' }],
  ])('grants only the actual %s authoring source', (artifactId, stage, source, call) => {
    const scope = recovery({ artifactId, stage });
    expect(isRecoveryAuthoringTarget(scope, source, call)).toBe(true);
    expect(isRecoveryAuthoringTarget(scope, source, { pageId: 'different-page' })).toBe(false);
    expect(isRecoveryAuthoringTarget({ ...scope, strategy: 'recompile' }, source, call)).toBe(false);
  });
  it('uses different methods without changing sources or trimming the archived response', async () => {
    const invoke = (strategy: 'targeted-repair' | 'alternate-generation') => runWithGenerationExecution({
      jobId: 'job', courseId: 'course', executionId: 'lease', recovery: recovery({ strategy }),
    }, () => prepareAuthorizedRecoveryPrompt('original source contract', 'full adopted sources', 'scene-content', { pageId: 'page-2' }));
    const targeted = await invoke('targeted-repair');
    const alternate = await invoke('alternate-generation');
    expect(targeted.system).toContain('LOCAL_FAILURE_REPAIR');
    expect(alternate.system).toContain('ALTERNATE_STRUCTURED_AUTHORING');
    for (const result of [targeted, alternate]) {
      expect(result.system).toContain('original source contract');
      expect(result.prompt).toContain('full adopted sources');
      expect(result.prompt).toContain('完整原稿：事实、条件和例题');
    }
    expect(mocks.history).toHaveBeenCalledWith(expect.objectContaining({ where: {
      jobId: 'job', OR: [{ step: 'authoring-history:v8:authoring-response:page-2:content' }, { step: { startsWith: 'authoring-history:v8:authoring-response:page-2:content:' } }],
    } }));
  });
  it.each(['targeted-repair', 'alternate-generation'] as const)('preserves a budgetable JSON animation request for %s', async strategy => {
    const request = { pageId: 'page-2', sourceCatalog: [{ id: 'origin', text: '起始读数' }],
      sourceEvidence: { adoptedOriginalSources: { sourceId: 'origin' } } };
    const result = await runWithGenerationExecution({
      jobId: 'job', courseId: 'course', executionId: 'lease', recovery: recovery({ stage: 'actions', strategy }),
    }, () => prepareAuthorizedRecoveryPrompt('PLANNED_PPT_GUIDANCE_V1: original contract',
      JSON.stringify(request), 'scene-actions', { pageId: 'page-2' }));
    expect(JSON.parse(result.prompt)).toMatchObject({ ...request, RECOVERY_DATA: { strategy } });
    const reference = teachingAnimationFirstPassBudgetReference(result.system, result.prompt);
    expect(JSON.parse(reference.prompt)).toMatchObject({ sourceEvidence: { adoptedOriginalSources: '起始读数' },
      RECOVERY_DATA: { priorDrafts: [{ complete: true, text: '完整原稿：事实、条件和例题' }] } });
  });
  it('isolates section 1 from section 10 and pins focused instructions only on new commands', async () => {
    const invoke = (briefVersion?: 'focused-v1') => runWithGenerationExecution({
      jobId: 'job', courseId: 'course', executionId: 'lease', recovery: recovery({
        stage: 'teaching-narration', artifactId: 'spoken-section:1', briefVersion }),
    }, () => prepareAuthorizedRecoveryPrompt('s', 'p', 'teaching-narration', { sectionId: 'teaching-section-1' }));
    expect((await invoke()).system).not.toContain('referenceScope');
    expect((await invoke('focused-v1')).system).toContain('referenceScope');
    const prefix = 'authoring-history:v8:design-authoring:spoken-section:1';
    expect(mocks.history.mock.calls[0][0].where.OR).toEqual([{ step: prefix }, { step: { startsWith: `${prefix}:` } }]);
  });
  it('loads the auxiliary archive and leaves independent calls unchanged', async () => {
    await runWithGenerationExecution({ jobId: 'job', courseId: 'course', executionId: 'lease',
      recovery: recovery({ artifactId: 'aux:search-query', stage: 'search-query' }),
    }, async () => {
      await prepareAuthorizedRecoveryPrompt('s', 'p', 'web-search-query-rewrite', {});
      expect(await prepareAuthorizedRecoveryPrompt('s', 'p', 'scene-content', { pageId: 'healthy' })).toEqual({ system: 's', prompt: 'p' });
    });
    expect(mocks.history).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: {
      jobId: 'job', OR: [{ step: 'authoring-history:v8:aux-authoring:search-query' }, { step: { startsWith: 'authoring-history:v8:aux-authoring:search-query:' } }],
    } }));
  });
});
